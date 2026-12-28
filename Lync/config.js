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
const os = require('os')
const path = require('path')
const process = require('process')

const { replaceFile } = require('./files.js')
const { yellow, cyan } = require('./output.js')

const PLATFORM = process.platform == 'win32' && 'windows' || process.platform == 'darwin' && 'macos' || 'linux'
const LYNC_INSTALL_DIR = path.dirname(process.execPath)
const CONFIG_NAME = 'lync-config.json'

const DEFAULTS = {
	Debug: false,
	BindHost: '',
	GenerateSourcemap: true,
	GithubAccessToken: '',
	GitCheckSeconds: 20,
	AutoUpdate: false,
	AutoUpdate_UsePrereleases: false,
	AutoUpdate_Repo: 'Mad-Labs-LLC/Lync',
	AutoUpdate_LatestId: 0,
	Path_RobloxPlugins: { windows: '%LOCALAPPDATA%/Roblox/Plugins', macos: '$HOME/Documents/Roblox/Plugins', linux: '' }[PLATFORM],
	Path_Lune: 'lune',
	JobCommands: {}
}

/**
 * @returns {string} The folder for the settings of this user. It stays the same when a new version of Lync comes in a folder of its own
 */
function userFolder() {
	switch (PLATFORM) {
		case 'windows':
			return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'Lync')
		case 'macos':
			return path.join(os.homedir(), 'Library/Application Support/Lync')
		default:
			return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'lync')
	}
}

const configNextToProgram = path.join(LYNC_INSTALL_DIR, CONFIG_NAME)
const CONFIG_PATH = fs.existsSync(configNextToProgram) ? configNextToProgram : path.join(userFolder(), CONFIG_NAME)

/**
 * @returns {Object} The settings in the file. It has only those that somebody changed, so that the others follow the defaults of a new version
 */
function readConfig() {
	if (!fs.existsSync(CONFIG_PATH)) return {}
	return JSON.parse(fs.readFileSync(CONFIG_PATH, { encoding: 'utf8' }).replace(/^\ufeff/, ''))
}

/**
 * Changes settings in the file and leaves everything else in it alone. Lync works without the file, so a failure is only a warning.
 * @param {Object} changes
 */
function writeConfig(changes) {
	try {
		const config = { ...readConfig(), ...changes }
		fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
		replaceFile(CONFIG_PATH, JSON.stringify(config, null, '\t'))
	} catch (err) {
		console.error(yellow('Could not write the settings file'), cyan(CONFIG_PATH) + yellow(':'), yellow(err.message))
	}
}

/**
 * @param {any} config What the file holds
 * @returns {Object} The same
 * @throws {Error} When Lync could not work with it
 */
function checked(config) {
	if (typeof config != 'object' || config === null || Array.isArray(config)) throw new Error('It must be an object')
	const typeNames = { string: 'text', number: 'a number', boolean: 'true or false', object: 'an object' }
	for (const key in DEFAULTS) {
		if (!(key in config)) continue
		const type = typeof DEFAULTS[key]
		if (typeof config[key] != type || config[key] === null || Array.isArray(config[key])) throw new Error(`'${key}' must be ${typeNames[type]}`)
	}
	return config
}

const CONFIG = { ...DEFAULTS }
let CONFIG_ERROR;
try {
	Object.assign(CONFIG, checked(readConfig()))
} catch (err) {
	CONFIG_ERROR = err.message
}

/**
 * Makes sure that there is a file to open and to change.
 */
function createConfig() {
	if (!fs.existsSync(CONFIG_PATH)) writeConfig({})
}

/**
 * Changes a setting and stores it in the settings file.
 * @param {string} key
 * @param {any} value
 */
function setConfigValue(key, value) {
	CONFIG[key] = value
	writeConfig({ [key]: value })
}

module.exports = { CONFIG, CONFIG_ERROR, CONFIG_PATH, DEFAULTS, LYNC_INSTALL_DIR, PLATFORM, createConfig, setConfigValue }
