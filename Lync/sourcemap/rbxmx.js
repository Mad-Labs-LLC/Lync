const XML = require('xml-js')

const { childOf } = require('./child.js')

/**
 * @param {Object} target
 * @param {Object} xml
 */
function recurse(target, xml) {
	target.className = xml.attributes.class || 'Folder'

	for (const xmlChild of xml.elements || []) {
		if (xmlChild.name != 'Item') continue
		const properties = xmlChild.elements?.find(element => element.name == 'Properties')
		const nameProperty = properties?.elements?.find(property => property.attributes?.name == 'Name')
		recurse(childOf(target, nameProperty?.elements?.[0]?.text ?? ''), xmlChild)
	}
}

/**
 * @param {Object} target
 * @param {string} fileRead
 */
module.exports.fill = function(target, fileRead) {
	const roblox = XML.xml2js(fileRead).elements?.[0]
	if (!roblox) throw new Error('This is not an XML Roblox model')
	const root = roblox.elements?.find(element => element.name == 'Item')
	if (root) recurse(target, root)
}
