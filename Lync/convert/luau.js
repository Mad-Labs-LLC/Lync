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

// These need brackets and quotation marks when they are keys
const KEYWORDS = new Set([
	'and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return',
	'then', 'true', 'until', 'while'
])

/**
 * @param {string} text
 * @returns {string}
 */
function writeString(text) {
	const escaped = text.replace(/[\\"\x00-\x08\x0A-\x1F]/g, (character) => {
		if (character == '\n') return '\\n'
		if (character == '\r') return '\\r'
		if (character == '\\' || character == '"') return '\\' + character
		return '\\' + String(character.charCodeAt(0)).padStart(3, '0')
	})
	return `"${escaped}"`
}

/**
 * @param {number} number
 * @returns {string}
 */
function writeNumber(number) {
	if (Number.isNaN(number)) return '0/0'
	if (number == Infinity) return 'math.huge'
	if (number == -Infinity) return '-math.huge'
	return String(number)
}

/**
 * @param {any} key
 * @param {string} indent
 * @returns {string}
 */
function writeKey(key, indent) {
	if (key === null || Number.isNaN(key)) key = String(key ?? '') // Luau has no such keys, so they become text
	if (typeof key == 'string' && /^[A-Za-z_][A-Za-z_0-9]*$/.test(key) && !KEYWORDS.has(key)) return key
	return `[${writeValue(key, indent)}]`
}

/**
 * @param {Object | Map<any, any> | Set<any>} table
 * @returns {[any, any][]}
 */
function entriesOf(table) {
	if (table instanceof Set) return [ ...table ].map(item => [ item, true ])
	if (!(table instanceof Map)) return Object.entries(table)
	const entries = [ ...table ]
	// With text keys alone, a Map is written in the order of an object, so that the same data gives the same module in every format
	return entries.every(([ key ]) => typeof key == 'string') ? Object.entries(Object.fromEntries(entries)) : entries
}

/**
 * @param {any} value
 * @param {string} indent The indentation of the line the value stands in
 * @returns {string}
 */
function writeValue(value, indent) {
	if (value === null || value === undefined) return 'nil'
	if (typeof value == 'string') return writeString(value)
	if (typeof value == 'number') return writeNumber(value)
	if (typeof value == 'boolean') return String(value)
	if (value instanceof Date) return writeString(value.toISOString())
	const inner = indent + '\t'
	const lines = Array.isArray(value)
		? value.map(item => writeValue(item, inner))
		: entriesOf(value).map(([ key, item ]) => `${writeKey(key, inner)} = ${writeValue(item, inner)}`)
	if (lines.length == 0) return '{}'
	return `{\n${lines.map(line => `${inner}${line},\n`).join('')}${indent}}`
}

/**
 * Writes data as the source of a ModuleScript that returns the same data.
 * @param {any} data Text, numbers, booleans, null, dates (they become text), and lists, objects, Maps and Sets of these. The keys of a Map
 * keep their type, those of an object are text
 * @returns {string}
 */
function luauModule(data) {
	return 'return ' + writeValue(data, '')
}

module.exports = { luauModule, writeNumber }
