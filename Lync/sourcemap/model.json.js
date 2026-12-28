const { childOf } = require('./child.js')

/**
 * @param {Object} target
 * @param {Object} json
 */
function recurse(target, json) {
	target.className = json.className || 'Folder'

	for (const jsonChild of json.children || []) recurse(childOf(target, jsonChild.name || jsonChild.className || 'Folder'), jsonChild)
}

/**
 * @param {Object} target
 * @param {string} fileRead
 */
module.exports.fill = function(target, fileRead) {
	recurse(target, JSON.parse(fileRead))
}
