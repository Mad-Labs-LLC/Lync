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
const { yellow, green, fileError, shortList } = require('../output.js')

// The columns of a translation file that are not languages
const FIELDS = [ 'Key', 'Source', 'Context', 'Example' ]

/**
 * Splits a CSV file into rows of cells, by the rules of spreadsheet programs and of Roblox. Blank lines and an empty last cell are left out.
 * @param {string} text
 * @param {string} separator
 * @returns {string[][]}
 */
function readCells(text, separator) {
	// A text in quotation marks, in which two of them stand for one, or else everything up to the next separator; then that separator
	const pattern = new RegExp(`(?:[ \\t]*"([^"]*(?:""[^"]*)*)"[ \\t]*|([^${separator}\\r\\n]*))(${separator}|\\r\\n|\\r|\\n|$)`, 'g')
	const rows = []
	let row = []
	for (const [ , quoted, plain, end ] of text.matchAll(pattern)) {
		if (quoted != undefined) row.push(quoted.replaceAll('""', '"'))
		else if (plain || end == separator) row.push(plain)
		if (end == separator) continue
		if (row.length > 0) rows.push(row)
		row = []
	}
	return rows
}

/**
 * @param {string} text A CSV file with the columns Key, Source, Context, Example, and one for each language
 * @param {string} localPath The path of that file, for messages
 * @returns {Object[]} The entries of a LocalizationTable
 * @throws {Error} With a message for people
 */
function localizationEntries(text, localPath) {
	// Excel writes semicolons in countries where the comma is the decimal sign
	const separator = /^[^,\r\n]*;/.test(text) ? ';' : ','
	let [ header = [], ...rows ] = readCells(text, separator)

	// Whoever puts a space in front of every column name does the same with every cell, and does not mean it as a part of the text
	if (header.length > 1 && header.slice(1).every(name => name.startsWith(' '))) rows = rows.map(row => row.map(cell => cell.trim()))

	const columns = header.map((name) => {
		name = name.trim()
		return FIELDS.find(field => field.toLowerCase() == name.toLowerCase()) ?? name
	})
	if (!columns.includes('Key') && !columns.includes('Source')) {
		throw new Error('The first line has to name the columns, and one of them has to be Key or Source')
	}

	const entries = []
	const known = new Set()
	const repeated = new Set() // Keys, or sources of rows without one
	const leftOut = [] // The first text in each of these rows
	for (const row of rows) {
		const fields = {}
		const values = {}
		columns.forEach((column, index) => {
			const cell = row[index]
			if (!column || cell == undefined) return
			if (FIELDS.includes(column)) fields[column] = cell
			else values[column] = cell
		})
		// Studio refuses the whole table for one entry without key and source, such as a blank row between two groups of texts
		if (!fields.Key?.trim() && !fields.Source?.trim()) {
			leftOut.push(...row.filter(cell => cell.trim() != '').slice(0, 1))
			continue
		}
		if (row.slice(columns.length).some(cell => cell)) {
			console.error(fileError(localPath), yellow('Too many cells in the row'), green(row[0]) + yellow('; put quotation marks around a text that contains'), green(separator))
		}
		// Studio refuses the whole table when a key is there twice, or without a key the same source with the same context
		const identity = JSON.stringify(fields.Key ? [ fields.Key ] : [ fields.Source, fields.Context || '' ])
		if (known.has(identity)) {
			repeated.add(fields.Key || fields.Source)
			continue
		}
		known.add(identity)
		entries.push({ Key: fields.Key, Source: fields.Source, Context: fields.Context, Example: fields.Example, Values: values })
	}
	if (repeated.size > 0) console.error(fileError(localPath), yellow('There is more than one row for'), shortList([ ...repeated ].map(text => green(text))) + yellow('; only the first one is used'))
	if (leftOut.length > 0) console.error(fileError(localPath), yellow('Left out rows that have neither a Key nor a Source, but'), shortList(leftOut.map(text => green(text))))
	return entries
}

module.exports = { localizationEntries }
