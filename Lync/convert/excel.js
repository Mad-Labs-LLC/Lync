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
const path = require('path')

const { yellow, green, fileError, shortList } = require('../output.js')
const { mistakesIn } = require('../validator/excel.js')
const { luauModule } = require('./luau.js')
const { parseJson } = require('./parse.js')

/**
 * Excel does not tell names of sheets and ranges apart that differ only in upper and lower case.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function isSameName(a, b) {
	return a.toLowerCase() == b.toLowerCase()
}

/**
 * @param {any} cell
 * @returns {boolean}
 */
function isBlank(cell) {
	return cell === null || cell === ''
}

/**
 * @param {Object} sheet
 * @param {{ r: number, c: number }} start The first cell of the rows
 * @param {any[][]} rows The values read from there, null where there is none
 * @returns {string[]} The cells that show an error instead of a value, such as 'B2 (#REF!)'
 */
function errorsIn(sheet, start, rows) {
	const { encode_cell } = require('xlsx').utils
	const errors = []
	rows.forEach((cells, row) => cells.forEach((value, column) => {
		if (value !== null) return
		const address = encode_cell({ r: start.r + row, c: start.c + column })
		if (sheet[address]?.t == 'e') errors.push(`${address} (${sheet[address].w})`)
	}))
	return errors
}

/**
 * Reads the cells a table definition refers to.
 * @param {string} localPath The path of the definition
 * @param {{ spreadsheet: string, ref: string }} definition
 * @returns {{ number: number, cells: any[] }[]} The rows with their numbers in the sheet and their values, null for an empty cell
 * @throws {Error} With a message for people
 */
function readRows(localPath, { spreadsheet, ref }) {
	const XLSX = require('xlsx')
	let workbook;
	try {
		workbook = XLSX.readFile(path.resolve(localPath, '..', spreadsheet))
	} catch (err) {
		throw new Error(`'${spreadsheet}' cannot be read: ${err.message}`)
	}

	// A range can have a name in the workbook. The library leaves out the list of names for .xls files without any.
	// When somebody copies a sheet, the copy gets names of its own with the same spelling. They belong to that sheet, so one without a sheet goes first
	const wanted = ref.trim().replace(/^=/, '')
	const definedNames = workbook.Workbook?.Names?.filter(({ Name }) => isSameName(Name, wanted)) ?? []
	const definedName = definedNames.find(({ Sheet }) => Sheet == undefined) ?? definedNames[0]
	if (definedName?.Sheet != undefined && definedNames.length > 1) {
		console.error(fileError(localPath), yellow(`'${ref}' is a name on ${definedNames.length} sheets of '${spreadsheet}'; the one on '${workbook.SheetNames[definedName.Sheet]}' is used`))
	}
	const target = definedName ? String(definedName.Ref) : wanted
	if (target.includes('#REF!')) throw new Error(`The cells of '${ref}' were deleted from '${spreadsheet}'`)

	// Like A1:C9, A2:C (down to the last row), A:C, or A1
	const [ , sheetRef, cellsRef ] = /^(?:(.*)!)?(.*)$/.exec(target)
	const range = cellsRef.replace(/[$\s]/g, '').toUpperCase()
	const { s: start, e: end } = XLSX.utils.decode_range(range)
	const isInOrder = start.c <= end.c && (start.r <= end.r || end.r == -1)
	if (!/^[A-Z]{1,3}\d*:[A-Z]{1,3}\d*$|^[A-Z]{1,3}\d+$/.test(range) || !isInOrder) {
		throw new Error(`'${ref}' is neither a range such as Sheet1!A1:C9 nor the name of one in '${spreadsheet}'`)
	}

	const { Sheets, SheetNames } = workbook
	let sheetName = sheetRef ?? SheetNames[0]
	if (sheetRef?.startsWith("'")) sheetName = sheetRef.slice(1, -1).replaceAll("''", "'") // Excel writes 'Dana''s List'
	const sheet = Sheets[SheetNames.find(name => isSameName(name, sheetName))]
	if (!sheet) throw new Error(`'${spreadsheet}' has no sheet '${sheetName}', only ${SheetNames.map(name => `'${name}'`).join(', ')}`)

	if (start.r == -1) start.r = 0
	if (end.r == -1) end.r = XLSX.utils.decode_range(sheet['!ref'] ?? 'A1').e.r
	const rows = XLSX.utils.sheet_to_json(sheet, { range: { s: start, e: end }, header: 1, defval: null })
	const errors = errorsIn(sheet, start, rows)
	if (errors.length > 0) console.error(fileError(localPath), yellow(`These cells of '${spreadsheet}' show an error, so they have no value: ${shortList(errors)}`))
	return rows.map((cells, index) => ({ number: start.r + index + 1, cells }))
}

/**
 * Puts the values of a row where its keys say.
 * @param {Map<any, any> | any[]} table A list when there are no keys left
 * @param {any[]} keys
 * @param {Map<any, any> | any[]} values
 * @param {boolean} isListed Whether the last key leads to a list of rows instead of a single one
 * @returns {string | undefined} 'added', 'replaced' when there was a row with the same keys, or nothing when a key is missing
 */
function insertRow(table, keys, values, isListed) {
	if (keys.length == 0) {
		table.push(values)
		return 'added'
	}
	const [ key, ...otherKeys ] = keys
	if (isBlank(key)) return
	if (otherKeys.length == 0 && !isListed) {
		const result = table.has(key) ? 'replaced' : 'added'
		table.set(key, values)
		return result
	}
	if (!table.has(key)) table.set(key, otherKeys.length == 0 ? [] : new Map())
	return insertRow(table.get(key), otherKeys, values, isListed)
}

/**
 * @param {string} localPath An .excel.json file
 * @param {string} definitionText The text of that file
 * @returns {Buffer} The source of a ModuleScript that returns the cells the definition selects
 * @throws {Error} With a message for people
 */
function convertExcel(localPath, definitionText) {
	const definition = parseJson(definitionText)
	const mistakes = mistakesIn(definition, localPath)
	if (mistakes.length > 0) throw new Error(mistakes.join('. '))

	const { ref, hasHeader, numColumnKeys, lastColumnKeyUsesIndices } = definition
	const rows = readRows(localPath, definition)
	if (rows.length > 0 && numColumnKeys >= rows[0].cells.length) {
		throw new Error(`'numColumnKeys' must be less than the ${rows[0].cells.length} columns of '${ref}', or no column is left for values`)
	}

	// The values of a column without a name go by its position
	const names = hasHeader && rows.shift()?.cells.slice(numColumnKeys).map((name, index) => isBlank(name) ? String(index) : name)
	const table = numColumnKeys > 0 ? new Map() : []
	const rowsWithoutKey = []
	const repeated = new Set()
	for (const { number, cells } of rows) {
		if (cells.every(cell => cell === null)) continue // For Excel, a row is also in use when it only has borders or colors
		const values = cells.slice(numColumnKeys)
		const entry = names ? new Map(values.map((value, index) => [ names[index], value ])) : values
		const keys = cells.slice(0, numColumnKeys)
		const result = insertRow(table, keys, entry, lastColumnKeyUsesIndices)
		if (result == 'replaced') repeated.add(keys.join(' / '))
		if (!result && !values.every(isBlank)) rowsWithoutKey.push(number)
	}
	if (repeated.size > 0) console.error(fileError(localPath), yellow('There is more than one row for'), shortList([ ...repeated ].map(text => green(text))) + yellow('; only the last one is used'))
	if (rowsWithoutKey.length > 0) {
		const names = `${rowsWithoutKey.length == 1 ? 'row' : 'rows'} ${shortList(rowsWithoutKey)}`
		console.error(fileError(localPath), yellow(`Left out ${names}: there are values, but no key. Of merged cells, only the first has a value`))
	}
	return Buffer.from(luauModule(table), 'utf8')
}

module.exports = { convertExcel }
