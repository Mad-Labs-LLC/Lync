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
const TOML = require('smol-toml')
const YAML = require('yaml')

/**
 * @param {string} text
 * @returns {any}
 * @throws {Error} With a message for people, like the functions below
 */
function parseJson(text) {
	text = text.replace(/^\uFEFF/, '')
	try {
		return JSON.parse(text)
	} catch (err) {
		// Older versions of Node only count the characters up to the mistake
		const [ , position ] = /at position (\d+)$/.exec(err.message) ?? []
		const line = position ? ` (line ${text.slice(0, position).split('\n').length})` : ''
		throw new Error(`Malformed JSON: ${err.message}${line}`)
	}
}

/**
 * @param {string} text
 * @param {{ mapAsMap: boolean }?} options With `mapAsMap`, every table is a Map, in which keys such as 1 and true keep their type
 * @returns {any} An empty object for a file without content
 * @throws {Error}
 */
function parseYaml(text, options) {
	try {
		// Entries often start from a block of defaults (<<: *defaults), and there may be hundreds of them
		return YAML.parse(text, { ...options, merge: true, maxAliasCount: -1 }) ?? {}
	} catch (err) {
		throw new Error(`Malformed YAML: ${err.message}`)
	}
}

/**
 * Replaces what no other format has: dates by text, and integers beyond 2^53 by the nearest number.
 * @param {any} value
 * @returns {any}
 */
function simplifyToml(value) {
	if (typeof value == 'bigint') return Number(value)
	if (value instanceof TOML.TomlDate) {
		// DateTime.fromIsoDate expects UTC. A date or time that belongs to no time zone stays as it is written
		return value.isLocal() ? value.toISOString().replace(/\.000$/, '') : new Date(value).toISOString()
	}
	if (typeof value == 'object') {
		for (const key in value) value[key] = simplifyToml(value[key])
	}
	return value
}

/**
 * @param {string} text
 * @returns {Object}
 * @throws {Error}
 */
function parseToml(text) {
	try {
		// As in YAML, a text of several lines does not depend on the line endings of the file
		return simplifyToml(TOML.parse(text.replace(/\r\n/g, '\n'), { integersAsBigInt: 'asNeeded' }))
	} catch (err) {
		if (!(err instanceof TOML.TomlError)) throw err
		const reason = err.message.split('\n')[0].replace('Invalid TOML document: ', '')
		throw new Error(`Malformed TOML: ${reason} (line ${err.line}, column ${err.column})`)
	}
}

module.exports = { parseJson, parseToml, parseYaml }
