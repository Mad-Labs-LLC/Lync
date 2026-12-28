const fs = require('fs')
const path = require('path')

const { replaceFile } = require('../files.js')
const { sourceHash } = require('../hash.js')
const { classNameOf } = require('../mapper.js')
const { red, yellow, cyan, fileError } = require('../output.js')

const RBXM = require('./rbxm.js')
const RBXMX = require('./rbxmx.js')
const modelJSON = require('./model.json.js')

const SOURCEMAP_PATH = 'sourcemap.json'

// The contents of all models by path, each with the hash of its file, because reading them takes much longer than all the rest
let models = new Map()

/**
 * @param {Object} entry A map entry of type Model or JsonModel
 * @param {Map} lastModels
 * @returns {{ className: string, children: Object[] }} The root instance of the model
 */
function readModel({ Path, Hash, Stamp }, lastModels) {
	const hash = Hash || Stamp
	if (lastModels.get(Path)?.hash == hash) {
		models.set(Path, lastModels.get(Path))
		return models.get(Path).root
	}

	const root = { className: 'Folder', children: [] }
	let bytes;
	try {
		bytes = fs.readFileSync(Path)
	} catch (err) {
		return root // It has gone since the project was mapped, so the sourcemap is written again soon
	}
	try {
		const extension = path.extname(Path).toLowerCase()
		if (extension == '.rbxm') RBXM.fill(root, bytes)
		else if (extension == '.rbxmx') RBXMX.fill(root, bytes.toString('utf8'))
		else modelJSON.fill(root, bytes.toString('utf8').replace(/^\ufeff/, ''))
	} catch (err) {
		console.error(fileError(Path), yellow(`Its contents are missing in sourcemap.json: ${err.message}`))
	}
	if (sourceHash(bytes) == hash) models.set(Path, { hash, root }) // Otherwise it has changed since
	return root
}

/**
 * @param {Object} entry A map entry
 * @returns {string} What the sourcemap says about it. As long as this is the same for all entries, the file does not have to be written
 */
function sourcemapPartOf(entry) {
	return JSON.stringify([ classNameOf(entry) ?? [ entry.Hash, entry.Stamp ], entry.Path, entry.Meta, entry.ProjectJson ])
}

/**
 * Writes sourcemap.json, which tells editors about the instances of the project and their files.
 * @param {string} projectFile
 * @param {Object} mapping From mapper.js
 * @returns {boolean} False after printing why it could not be written
 */
function generateSourcemap(projectFile, { tree, project, info }) {
	const isExpanded = ({ Type, Path }) => {
		return Type == 'JsonModel' || Type == 'Model' && (!project.sourcemapEnabled || project.sourcemapEnabled[path.extname(Path).slice(1).toUpperCase()])
	}
	try {
		const lastModels = models
		models = new Map()
		const root = { 'name': info.Name, 'className': 'DataModel', 'filePaths': [ projectFile ], 'children': [] }
		const nodes = new Map([ [ 'tree', root ] ])
		const nodesWithParts = new Set() // Only the parts of a model can have the name of an entry, and searching all entries of a large folder takes long
		for (const key in tree) {
			const entry = tree[key]
			const model = isExpanded(entry) ? readModel(entry, lastModels) : { className: classNameOf(entry) || 'Folder', children: [] }
			const node = {
				'name': key.slice(key.lastIndexOf('/') + 1),
				'className': key == 'tree/Workspace/Terrain' ? 'Terrain' : model.className,
				'filePaths': [ entry.Path, entry.Meta, entry.ProjectJson ].filter(localPath => localPath),
				'children': [ ...model.children ] // A list of its own, because the model is used again next time
			}
			const parent = nodes.get(key.slice(0, key.lastIndexOf('/')))
			const siblings = parent.children
			const index = nodesWithParts.has(parent) ? siblings.findIndex(({ name }) => name == node.name) : -1
			if (index == -1) {
				siblings.push(node)
			} else { // A project file can also add to an instance that is part of a model
				node.children.push(...siblings[index].children)
				siblings[index] = node
			}
			nodes.set(key, node)
			if (node.children.length > 0) nodesWithParts.add(node)
		}

		replaceFile(SOURCEMAP_PATH, JSON.stringify(root, null, '\t'))
		return true
	} catch (err) {
		console.error(red('Could not write'), cyan(SOURCEMAP_PATH) + red(':'), err.code ? yellow(err.message) : err) // Without a code it is a bug
		return false
	}
}

module.exports = { generateSourcemap, sourcemapPartOf }
