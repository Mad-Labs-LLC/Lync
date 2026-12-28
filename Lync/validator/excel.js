const fs = require('fs')
const path = require('path')

const { obstacleTo } = require('../files.js')
const { yellow, fileError } = require('../output.js')

const KEY_TYPES = {
	spreadsheet: 'string',
	ref: 'string',
	hasHeader: 'boolean',
	numColumnKeys: 'number',
	lastColumnKeyUsesIndices: 'boolean'
}

/**
 * @param {any} json
 * @param {string} localPath
 * @returns {string[]} What is wrong with the definition of an Excel table, for people
 */
function mistakesIn(json, localPath) {
	if (typeof json != 'object' || json === null) return [ 'Must be an object' ]
	const mistakes = []
	for (const key in KEY_TYPES) {
		if (!(key in json)) mistakes.push(`Missing key '${key}'`)
		else if (typeof json[key] != KEY_TYPES[key]) mistakes.push(`'${key}' must be a ${KEY_TYPES[key]}`)
	}
	if (typeof json.numColumnKeys == 'number' && !(Number.isInteger(json.numColumnKeys) && json.numColumnKeys >= 0)) {
		mistakes.push(`'numColumnKeys' must be a whole number that is not negative`)
	}
	if (typeof json.spreadsheet == 'string') {
		const spreadsheetPath = path.resolve(localPath, '..', json.spreadsheet)
		if (!fs.existsSync(spreadsheetPath) && !obstacleTo(spreadsheetPath)) mistakes.push(`Spreadsheet '${json.spreadsheet}' does not exist`)
	}
	return mistakes
}

/**
 * @param {Object} json
 * @param {string} localPath
 * @returns {Object | undefined}
 */
function validate(json, localPath) {
	const mistakes = mistakesIn(json, localPath)
	for (const mistake of mistakes) console.error(fileError(localPath), yellow(mistake))
	if (mistakes.length == 0) return json
}

module.exports = { mistakesIn, validate }
