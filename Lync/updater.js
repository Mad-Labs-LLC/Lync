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
const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')

const { CONFIG, LYNC_INSTALL_DIR, PLATFORM, setConfigValue } = require('./config.js')
const { unpack, withTemporaryFolder } = require('./files.js')
const { askGitHub, compareVersions } = require('./github.js')
const { red, yellow, green, cyan } = require('./output.js')
const { version } = require('./package.json')

/**
 * The environment for another Lync program. The packager (pkg) writes PKG_EXECPATH into the environment of every child process, and a Lync
 * that finds its own path there takes its first argument for a script to run. So that variable is one that cannot be set here.
 */
const ENVIRONMENT = {
	...process.env,
	LYNC_UPDATED: 'true',
	get PKG_EXECPATH() { return undefined },
	set PKG_EXECPATH(_path) {}
}

/** When the program file was written that this process was started from. Another Lync can replace it while this one runs */
const PROGRAM_TIME = fs.statSync(process.execPath, { throwIfNoEntry: false })?.mtimeMs

/**
 * @returns {Promise<Object | undefined>} The latest release, if it is newer than this version
 */
async function findUpdate() {
	const { AutoUpdate_Repo: repository, AutoUpdate_UsePrereleases: usePrereleases, AutoUpdate_LatestId: installedId } = CONFIG
	const answer = JSON.parse(await askGitHub(`${repository}/releases${usePrereleases ? '' : '/latest'}`))
	const release = usePrereleases ? answer.find(({ draft }) => !draft) : answer
	if (!release) throw new Error(`There is no release of ${repository}`)

	if (!/^v?\d/.test(release.tag_name) || compareVersions(release.tag_name, version) <= 0) return // Not every tag begins with a version
	// The program that comes with 0.32.0.1 calls itself 0.32.0, so only the stored ID tells whether it is installed. For any other release the
	// ID says nothing, because another copy of Lync may use the same settings
	const isSameVersion = compareVersions(release.tag_name.split('.').slice(0, 3).join('.'), version) == 0
	if (!isSameVersion || release.id != installedId) return release
}

/**
 * @param {string} program
 * @throws {Error} When it does not run on this computer
 */
function tryProgram(program) {
	const { status, signal, error, stderr } = spawnSync(program, [ 'help' ], { env: ENVIRONMENT, timeout: 30 * 1000, windowsHide: true })
	if (status == 0) return
	const reason = error ? error.code : signal || `exit code ${status}`
	throw new Error(`The new version does not start on this computer (${reason})\n${stderr || ''}`.trim())
}

/**
 * Puts a new program in the place of this one, which is kept next to it.
 * @param {string} program
 * @returns {boolean} False when another Lync, which was started at the same time, has done it already
 */
function replaceProgram(program) {
	const previous = process.execPath + '.temp'
	let place = `${process.execPath}.${process.pid}`

	// Windows does not overwrite a program while it runs, but it can be moved. Only one of several Lyncs that do this at the same time gets the
	// old program; the others find nothing, or the new one
	try {
		fs.renameSync(process.execPath, place)
	} catch (err) {
		if (err.code == 'ENOENT') return false
		throw err
	}
	if (fs.statSync(place).mtimeMs != PROGRAM_TIME) {
		fs.renameSync(place, process.execPath)
		return false
	}

	try {
		fs.renameSync(place, previous)
		place = previous
		fs.renameSync(program, process.execPath)
	} catch (err) {
		fs.renameSync(place, process.execPath)
		throw err
	}
	console.log('The previous version is now', cyan(previous))
	return true
}

/**
 * Downloads a release and installs it when it works.
 * @param {Object} release
 */
async function install(release) {
	const assetName = `lync-${release.tag_name}-${PLATFORM}-${os.arch()}.zip`
	const asset = release.assets.find(({ name }) => name == assetName)
	if (!asset) throw new Error(`The release has no file '${assetName}'`)
	await withTemporaryFolder(LYNC_INSTALL_DIR, async (temporaryFolder) => {
		const folder = path.join(temporaryFolder, 'release')
		await unpack(await askGitHub(`${CONFIG.AutoUpdate_Repo}/releases/assets/${asset.id}`, 'application/octet-stream'), folder)
		const program = path.join(folder, PLATFORM == 'windows' ? 'lync.exe' : 'lync')
		fs.chmodSync(program, 0o755)
		tryProgram(program)

		if (replaceProgram(program)) setConfigValue('AutoUpdate_LatestId', release.id)
	})
}

/**
 * Runs the program that was just installed with the arguments of this one. This process only waits for it, passes signals on, and ends with
 * its exit code.
 * @returns {Promise<never>}
 */
function runInstalled() {
	return new Promise((_resolve, reject) => {
		let child;
		// Before it starts, because one that comes in between would only end this process
		const signals = [ 'SIGINT', 'SIGTERM', 'SIGHUP' ].map(signal => ({ signal, former: process.listeners(signal) }))
		for (const { signal } of signals) {
			process.removeAllListeners(signal)
			process.on(signal, () => {
				// On Windows the child gets these itself, and `kill` would not let it clean up
				if (PLATFORM != 'windows') child.kill(signal)
			})
		}
		child = spawn(process.execPath, process.argv.slice(2), { env: ENVIRONMENT, stdio: 'inherit' })
		child.on('error', (err) => {
			for (const { signal, former } of signals) {
				process.removeAllListeners(signal)
				for (const listener of former) process.on(signal, listener)
			}
			reject(err)
		})
		child.on('exit', (code, signal) => process.exit(signal ? 128 + os.constants.signals[signal] : code))
	})
}

/**
 * Installs the latest release if it is newer than this version, and then runs it instead of this one.
 * @returns {Promise<void>} When this version is to go on
 */
async function updateLync() {
	if (process.env.LYNC_UPDATED) return // This is the new version, started by the old one
	console.log('Checking for updates . . .')
	try {
		const release = await findUpdate()
		if (!release) return
		console.log(`Updating to ${green(release.name || release.tag_name)} . . .`)
		await install(release)
		await runInstalled()
	} catch (err) {
		console.error(red('Failed to update:'), yellow(err.message))
		console.log()
	}
}

module.exports = { updateLync }
