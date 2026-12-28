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

const { yellow, withholdErrors } = require('../output.js')
const { validate } = require('../validator/validator.js')
const { localizationEntries } = require('./csv.js')
const { convertExcel } = require('./excel.js')
const { luauModule } = require('./luau.js')
const { parseJson, parseToml, parseYaml } = require('./parse.js')

/**
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function withoutByteOrderMark(bytes) {
	return bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? bytes.subarray(3) : bytes
}

/**
 * Scripts are sent the way Studio keeps them: without carriage returns, and without the byte order mark some editors write.
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function scriptBytes(bytes) {
	bytes = withoutByteOrderMark(bytes)
	return bytes.includes(13) ? Buffer.from(bytes.filter(byte => byte != 13)) : bytes
}

/**
 * When git cannot merge a text file by itself, it leaves both versions in it, between lines that no script or data file has otherwise.
 * @param {Buffer} bytes
 * @returns {boolean} Whether this is such a file
 */
function hasConflict(bytes) {
	return bytes.includes('<<<<<<< ') && /^<{7} [^]*^={7}\r?$[^]*^>{7} /m.test(bytes.toString('latin1'))
}

/**
 * @param {Buffer} bytes
 * @throws {Error} When both versions are in it, with `isInConflict` and a message for people
 */
function refuseConflict(bytes) {
	if (!hasConflict(bytes)) return
	const message = 'The file has a merge conflict: both versions are in it, between lines with <<<<<<< and >>>>>>>. Studio keeps what it has until somebody has resolved that in an editor'
	throw Object.assign(new Error(message), { isInConflict: true })
}

/**
 * @param {Buffer} bytes
 * @param {string?} advice Added to the message
 * @returns {string} Without a byte order mark
 * @throws {Error} When the file has another encoding or a merge conflict, with a message for people
 */
function textOf(bytes, advice = '') {
	refuseConflict(bytes)
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	} catch (err) {
		throw new Error('The file is not saved as UTF-8, so its accents cannot be read. Save it as UTF-8' + advice)
	}
}

/**
 * @param {string} localPath
 * @returns {Buffer}
 * @throws {Error} With a message for people
 */
function readSource(localPath) {
	try {
		return fs.readFileSync(localPath)
	} catch (err) {
		throw new Error(`The file cannot be read (${err.code})`)
	}
}

/**
 * Turns a file of the project into what a client installs. Mistakes in single rows of a table are printed, not thrown.
 * @param {string} dataType The `Type` of the map entry, or 'TerrainRegion' for the file of a terrain region
 * @param {string} localPath
 * @param {Buffer?} bytes The contents of the file, if they have been read already
 * @returns {Buffer}
 * @throws {Error} When the file cannot be read or converted. The message is meant for people and does not name the file. Where that is not
 * enough, `report` says for the terminal what is wrong at which place.
 */
function convertSource(dataType, localPath, bytes = readSource(localPath)) {
	switch (dataType) {
		case 'Lua':
			refuseConflict(bytes)
			return scriptBytes(bytes)
		case 'JSON':
			return Buffer.from(luauModule(parseJson(textOf(bytes))), 'utf8')
		case 'YAML':
			return Buffer.from(luauModule(parseYaml(textOf(bytes), { mapAsMap: true })), 'utf8')
		case 'TOML':
			return Buffer.from(luauModule(parseToml(textOf(bytes))), 'utf8')
		case 'Excel':
			return convertExcel(localPath, textOf(bytes))
		case 'Localization':
			return Buffer.from(JSON.stringify(localizationEntries(textOf(bytes, ', which Excel calls "CSV UTF-8"'), localPath)), 'utf8')
		case 'JsonModel': {
			// A client would build what it understands of a model with a mistake, while the others keep the version from before
			const text = textOf(bytes)
			const { result, errors } = withholdErrors(() => validate('Model', localPath, text))
			if (result) return Buffer.from(text, 'utf8')
			throw Object.assign(new Error('The file has a mistake, see above'), { report: errors.join('\n') + yellow('\n └── Until this is corrected, no Studio gets it') })
		}
		case 'PlainText':
			return Buffer.from(textOf(bytes), 'utf8')
		default: // Model, TerrainRegion
			return bytes
	}
}

module.exports = { convertSource, hasConflict, readSource, refuseConflict, textOf }
