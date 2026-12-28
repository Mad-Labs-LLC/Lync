const path = require('path')

const { yellow, jsonError } = require('../output.js')

/**
 * @param {Object} json
 * @param {Object} root
 * @param {string} localPath
 * @returns {boolean}
 */
function scan(json, root, localPath) {
	let failed = false

	for (const key in json) {
		if (key == 'name') {
			if (typeof json.name != 'string') {
				console.error(jsonError(localPath, root, json, 'name'), yellow('Must be a string'))
				failed = true
			}
	
		} else if (key == 'className') {
			if (typeof json.className != 'string') {
				console.error(jsonError(localPath, root, json, 'className'), yellow('Must be a string'))
				failed = true
			}

		} else if (key == 'properties') {
			if (!(typeof json.properties == 'object' && !Array.isArray(json.properties))) {
				console.error(jsonError(localPath, root, json, 'properties'), yellow('Must be an object'))
				failed = true
			} else {
				for (const property in json.properties) {
					if (typeof json.properties[property] == 'object' && Array.isArray(json.properties[property]) && json.properties[property].length > 1) {
						console.error(jsonError(localPath, root, json, property), yellow('Write this value as a list with one Luau expression, such as [ "Vector3.new(1, 2, 3)" ]'))
						failed = true
					} else if (property == 'Name') {
						const advice = json == root ? 'rename the file' : `give the child a 'name' next to its 'className'`
						console.error(jsonError(localPath, root, json, property), yellow(`Cannot be set as a property; ${advice}`))
					}
				}
			}

		} else if (key == 'attributes') {
			if (!(typeof json.attributes == 'object' && !Array.isArray(json.attributes))) {
				console.error(jsonError(localPath, root, json, 'attributes'), yellow('Must be an object'))
				failed = true
			}

		} else if (key == 'tags') {
			if (!Array.isArray(json.tags)) {
				console.error(jsonError(localPath, root, json, 'tags'), yellow('Must be an array'))
				failed = true
			}

		} else if (key == 'children') {
			if (!(typeof json.children == 'object' && Array.isArray(json.children))) {
				console.error(jsonError(localPath, root, json, 'children') , yellow('Must be an array'))
				failed = true
			} else {
				json.children.forEach((child, index) => {
					if (typeof child != 'object' || child === null || Array.isArray(child)) {
						console.error(jsonError(localPath, root, json.children, index), yellow('Must be an object'))
						failed = true
					} else if (scan(child, root, localPath)) {
						failed = true
					}
				})
			}

		} else {
			console.error(jsonError(localPath, root, json, key), yellow('Unexpected key'))
		}
	}

	return failed
}

/**
 * @param {Object} json
 * @param {string} localPath
 * @returns {Object | undefined}
 */
module.exports.validate = function(json, localPath) {
	if (scan(json, json, localPath)) return
	if (json.name && json.name != path.basename(localPath).replace(/\.model\.json$/i, '')) {
		console.error(jsonError(localPath, json, json, 'name'), yellow('Has no effect; the instance is named after the file or its entry in the project file'))
	}
	return json
}
