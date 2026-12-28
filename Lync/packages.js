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

const { obstacleTo, unpack, withTemporaryFolder } = require('./files.js')
const { askGitHub, compareVersions } = require('./github.js')
const { red, yellow, green, cyan } = require('./output.js')

const RETRY_AFTER = 5 * 60 * 1000

/**
 * The versions of a package that are in the project folder.
 * @param {string} repository
 * @param {string} type
 */
function createCache(repository, type) {
	const folder = `.lync-packages/${repository}`
	const isFolder = type == 'repo' || type == 'zip'
	const extension = type == 'repo' ? '' : '.' + type // One release can have packages of several types

	// A slash in a tag must not make another folder
	const pathOf = tag => `${folder}/${tag.replace(/\//g, '%2F')}${extension}`

	/**
	 * @param {string} tag
	 * @returns {boolean} Whether this version is there. It gets its name only when it is complete
	 */
	function has(tag) {
		const stats = fs.statSync(pathOf(tag), { throwIfNoEntry: false })
		return stats != undefined && stats.isDirectory() == isFolder
	}

	/**
	 * @returns {string | undefined} The tag of the newest version
	 */
	function newest() {
		if (!fs.existsSync(folder)) return
		const changed = tag => fs.statSync(pathOf(tag)).mtimeMs
		return fs.readdirSync(folder)
			// Neither what an interrupted download left, by this or by an earlier version of Lync, nor packages of another type
			.filter(name => !name.startsWith('.') && !name.endsWith('-unzipped') && name.endsWith(extension) && (type != 'repo' || !name.endsWith('.zip')))
			.map(name => name.slice(0, name.length - extension.length).replace(/%2F/g, '/'))
			.filter(has)
			.sort((a, b) => compareVersions(a, b) || changed(a) - changed(b))
			.pop()
	}

	/**
	 * @param {string} tag
	 * @param {string} downloaded The complete version, on the same disk
	 */
	function add(tag, downloaded) {
		try {
			fs.renameSync(downloaded, pathOf(tag))
		} catch (err) {
			if (has(tag)) return // Another Lync that was started at the same time was faster
			fs.rmSync(pathOf(tag), { force: true, recursive: true }) // Something else is in the way
			fs.renameSync(downloaded, pathOf(tag))
		}
	}

	return { folder, pathOf, has, newest, add }
}

/**
 * @param {Buffer} archive
 * @param {string} folder Where to unpack it
 * @returns {Promise<string>} The folder with the package. GitHub puts a repository into a folder at the top of the archive, as many others do
 */
async function unpackPackage(archive, folder) {
	await unpack(archive, folder)
	const names = fs.readdirSync(folder).filter(name => !name.startsWith('._')) // macOS makes these on some drives
	const top = path.join(folder, names[0] || '')
	return names.length == 1 && fs.statSync(top).isDirectory() ? top : folder
}

/**
 * Downloads a version of a package to the cache.
 * @param {string} repository
 * @param {string} type
 * @param {Object} cache
 * @param {string} tag
 * @param {Object[]} assets The files of the release
 */
async function download(repository, type, cache, tag, assets) {
	await withTemporaryFolder(cache.folder, async (temporaryFolder) => {
		const place = path.join(temporaryFolder, 'package')
		if (type == 'repo') {
			const archive = await askGitHub(`${repository}/zipball/${encodeURIComponent(tag)}`)
			cache.add(tag, await unpackPackage(archive, place))
			return
		}
		const asset = assets.filter(({ name }) => path.extname(name) == '.' + type).pop()
		if (!asset) throw new Error(`The release '${tag}' has no .${type} file`)
		const contents = await askGitHub(`${repository}/releases/assets/${asset.id}`, 'application/octet-stream')
		if (type == 'zip') {
			cache.add(tag, await unpackPackage(contents, place))
		} else {
			fs.writeFileSync(place, contents)
			cache.add(tag, place)
		}
	})
}

/**
 * Finds a package in the cache, and downloads it when it is not there or when its latest version is asked for.
 * @param {string} name
 * @param {string} type
 * @returns {Promise<{ localPath: string } | { error: string }>}
 */
async function findPackage(name, type) {
	const [ , repository, wantedTag ] = /^([^/@]+\/[^/@]+)(?:@(.+))?$/.exec(name) || []
	if (!repository) return { error: 'It must be written as owner/repository or owner/repository@tag' }
	const cache = createCache(repository, type)
	const isPinned = wantedTag != undefined && wantedTag != 'latest'
	try {
		if (isPinned && cache.has(wantedTag)) return { localPath: cache.pathOf(wantedTag) }

		console.log(`Looking up package ${green(name)} . . .`)
		const release = JSON.parse(await askGitHub(`${repository}/releases/${isPinned ? 'tags/' + encodeURIComponent(wantedTag) : 'latest'}`))
		const tag = isPinned ? wantedTag : release.tag_name
		if (cache.has(tag)) {
			console.log(`Package ${green(name)} is up to date`)
		} else {
			console.log(`Downloading ${green(repository + '@' + tag)} . . .`)
			await download(repository, type, cache, tag, release.assets)
			console.log(`Downloaded ${green(name)} to ${cyan(cache.pathOf(tag))}`)
		}
		return { localPath: cache.pathOf(tag) }
	} catch (err) {

		// An offline or rate-limited run still maps the package if a version of it was downloaded before
		const tag = isPinned ? undefined : cache.newest()
		if (tag == undefined) return { error: err.message }
		console.error(red('Failed to download package'), green(name) + red(':'), yellow(err.message))
		console.log(yellow('Using previously downloaded'), green(repository + '@' + tag))
		return { localPath: cache.pathOf(tag) }
	}
}

const packages = new Map()

/**
 * Looks for a package. What is known about it stays valid until that is done.
 * @param {{ answer: Object?, askedAt: number?, lookup: Promise? }} known
 * @param {string} name
 * @param {string} type
 */
async function lookUp(known, name, type) {
	const lastError = known.answer?.error
	known.askedAt = Date.now()
	try {
		known.answer = await findPackage(name, type)
	} catch (err) {
		known.answer = { error: err.message }
	}
	if (lastError && known.answer.error == lastError) console.error(yellow('Still cannot download package'), green(name)) // Nobody reports the same reason twice
}

/**
 * Finds a package of the project. The project is mapped again and again while Lync runs, so a package is looked up only once. When there is
 * none, Lync tries again after some minutes, and the project does not wait for that.
 * @param {{ package: string, type: string }} source The `$path` of a project node
 * @param {boolean?} waits Whether to wait for a package that was not asked for before
 * @returns {Promise<{ localPath: string } | { error: string } | {}>} Where the package is, relative to the project folder, or the reason why
 * there is none, for the caller to report. Neither of them as long as it is on its way
 */
async function resolvePackage({ package: name, type }, waits = true) {
	const key = `${name} ${type}`
	let known = packages.get(key)
	const { localPath } = known?.answer || {}
	if (!known || localPath && !fs.existsSync(localPath) && !obstacleTo(localPath)) { // Somebody can have deleted it
		known = {}
		packages.set(key, known)
		known.lookup = lookUp(known, name, type)
	} else if (known.answer?.error && Math.abs(Date.now() - known.askedAt) > RETRY_AFTER) { // Clocks can also be set back
		lookUp(known, name, type)
	}
	if (waits) await known.lookup
	return known.answer || {}
}

module.exports = { resolvePackage }
