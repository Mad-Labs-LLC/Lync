/*
	Lync Server
	https://github.com/Iron-Stag-Games/Lync
	Copyright (C) 2025  Iron Stag Games

	This library is free software; you can redistribute it and/or
	modify it under the terms of the GNU Lesser General Public
	License as published by the Free Software Foundation; either
	version 2.1 of the License, or (at your option) any later version.

	This library is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
	Lesser General Public License for more details.

	You should have received a copy of the GNU Lesser General Public
	License along with this library; if not, write to the Free Software
	Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301
	USA
*/
const fs = require('fs')
const path = require('path')
const process = require('process')
const { promisify } = require('util')

const yauzl = require('yauzl')

const { yellow, cyan } = require('./output.js')

const DOS_FOLDER = 0x10

// Errors for a path at which nothing is. After any other error, nobody can tell
const NOTHING_THERE = [ 'ENOENT', 'ENOTDIR', 'ELOOP', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE' ]

/**
 * @param {string} localPath
 * @returns {string | undefined} The code of the error when nobody can tell what is there, for example because a folder around it cannot be read
 */
function obstacleTo(localPath) {
	try {
		fs.statSync(localPath)
	} catch (err) {
		if (!NOTHING_THERE.includes(err.code)) return err.code
	}
}

/**
 * Writes a file in one step, so that a full disk or a crash never leaves half of it. A symbolic link stays one.
 * @param {string} localPath
 * @param {string | Buffer | function(string): void} contents What belongs into it, or a function that writes this to the path it gets
 */
function replaceFile(localPath, contents) {
	const write = typeof contents == 'function' ? contents : filePath => fs.writeFileSync(filePath, contents)
	const exists = fs.existsSync(localPath)
	const target = exists ? fs.realpathSync(localPath) : localPath
	const temporary = `${target}.lync-${process.pid}`
	if (exists) fs.accessSync(target, fs.constants.W_OK) // Renaming alone would also replace a read-only file
	try {
		write(temporary)
		if (exists) fs.chmodSync(temporary, fs.statSync(target).mode)
		fs.renameSync(temporary, target)
		return
	} catch (err) {
		if (!exists || err.code == 'ENOSPC' || err.code == 'EDQUOT') {
			fs.rmSync(temporary, { force: true })
			throw err
		}
	}

	// Only the folder is write-protected, or another program has the file open, which Windows does not replace then. It can still be written to
	try {
		write(target)
	} catch (err) {
		if (fs.existsSync(temporary)) err.message += `. What belongs into it is in '${temporary}'`
		throw err
	}
	fs.rmSync(temporary, { force: true })
}

/**
 * @param {Error} err From replaceFile
 * @returns {string} What people can do something with
 */
function writeFailure(err) {
	return err.code == 'EACCES' || err.code == 'EPERM' ? 'The file is write-protected'
		: err.code == 'ENOSPC' ? 'The disk is full'
		: err.code ? `The file could not be written (${err.message})`
		: err.message
}

/**
 * @returns {Error} For a client that wants to replace a version of a file which it has never got, with the `status` of the answer
 */
function outdatedError() {
	return Object.assign(new Error('The file has changed on disk since this Studio got it'), { status: 409, isOutdated: true })
}

const temporaryFolders = new Set()

/**
 * @param {string} folder
 */
function removeTemporaryFolder(folder) {
	temporaryFolders.delete(folder)
	try {
		fs.rmSync(folder, { force: true, recursive: true, maxRetries: 3 })
	} catch (err) {
		console.error(yellow('Could not remove the folder'), cyan(folder) + yellow(':'), yellow(err.message))
	}
}

process.on('exit', () => temporaryFolders.forEach(removeTemporaryFolder))

/**
 * Gives `work` a new folder that no other Lync uses, and removes it afterwards, also when Lync is stopped meanwhile.
 * @param {string} parent Where to make it. What is ready can be moved from there to a place next to it in one step
 * @param {function(string): Promise<any>} work Gets the absolute path of the folder
 * @returns {Promise<any>} What `work` returns
 */
async function withTemporaryFolder(parent, work) {
	fs.mkdirSync(parent, { recursive: true })
	const folder = fs.mkdtempSync(path.join(path.resolve(parent), '.lync-'))
	temporaryFolders.add(folder)
	try {
		return await work(folder)
	} finally {
		removeTemporaryFolder(folder)
	}
}

/**
 * @param {Buffer} archive
 * @param {function(Object, Buffer): void} onEntry Gets each entry of the ZIP archive with its contents
 */
async function readArchive(archive, onEntry) {
	const zip = await promisify(yauzl.fromBuffer)(archive, { lazyEntries: true })
	await new Promise((resolve, reject) => {
		zip.on('entry', (entry) => {
			zip.openReadStream(entry, (err, stream) => {
				if (err) {
					reject(err)
					return
				}
				const parts = []
				stream.on('data', part => parts.push(part))
				stream.on('error', reject)
				stream.on('end', () => {
					try {
						onEntry(entry, Buffer.concat(parts))
						zip.readEntry()
					} catch (err) {
						reject(err)
					}
				})
			})
		})
		zip.on('error', reject)
		zip.on('end', resolve)
		zip.readEntry()
	})
}

/**
 * Unpacks a ZIP archive. No symbolic link is ever made, because other files of the archive could go through it to any place on this
 * computer. What a link points to is copied instead.
 * @param {Buffer} archive
 * @param {string} folder An absolute path, where nothing is yet
 * @throws {Error} When the archive is damaged, or when a link in it leads out of it
 */
async function unpack(archive, folder) {
	const links = []
	fs.mkdirSync(folder)
	try {
		await readArchive(archive, ({ fileName, externalFileAttributes }, contents) => {
			if (fileName.startsWith('__MACOSX/')) return // Added by the Finder
			const localPath = path.join(folder, fileName)
			if (fileName.endsWith('/') || externalFileAttributes & DOS_FOLDER) {
				fs.mkdirSync(localPath, { recursive: true })
				return
			}
			fs.mkdirSync(path.dirname(localPath), { recursive: true })
			if ((externalFileAttributes >>> 16 & fs.constants.S_IFMT) == fs.constants.S_IFLNK) {
				links.push({ link: localPath, target: path.resolve(path.dirname(localPath), contents.toString()) })
			} else {
				fs.writeFileSync(localPath, contents)
			}
		})
	} catch (err) {
		throw new Error(`The archive could not be unpacked (${err.message})`)
	}
	for (const { link, target } of links) {
		const name = path.relative(folder, link)
		if (!target.startsWith(folder + path.sep)) throw new Error(`The archive has a symbolic link that leads out of it: ${name}`)
		if (fs.existsSync(target) && !link.startsWith(target + path.sep)) {
			fs.cpSync(target, link, { recursive: true })
		} else {
			console.error(yellow('Left out a symbolic link that leads nowhere:'), cyan(name))
		}
	}
}

module.exports = { NOTHING_THERE, obstacleTo, replaceFile, writeFailure, outdatedError, withTemporaryFolder, unpack }
