const { yellow, fileError } = require('../output.js')
const { parseJson, parseToml, parseYaml } = require('../convert/parse.js')

const meta = require('./meta.js')
const project = require('./project.js')
const model = require('./model.js')
const excel = require('./excel.js')

/**
 * @param {string?} type
 * @param {string} localPath Its ending says whether it is JSON, YAML or TOML
 * @param {string} fileRead
 * @returns {any | undefined} Undefined after printing what is wrong
 */
module.exports.validate = function(type, localPath, fileRead) {
	const parse = /\.yaml$/i.test(localPath) ? parseYaml : /\.toml$/i.test(localPath) ? parseToml : parseJson
	let json;
	try {
		json = parse(fileRead)
	} catch (err) {
		console.error(fileError(localPath), yellow(err.message))
		return
	}
	if (type && (typeof json != 'object' || json === null || Array.isArray(json))) {
		console.error(fileError(localPath), yellow('Must be an object'))
		return
	}
	switch (type) {
		case 'Meta':
			return meta.validate(json, localPath)
		case 'MainProject':
		case 'SubProject':
			return project.validate(type, json, localPath)
		case 'Model':
			return model.validate(json, localPath)
		case 'Excel':
			return excel.validate(json, localPath)
		default:
			return json
	}
}
