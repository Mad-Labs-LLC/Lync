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
const fs = require('fs')
const path = require('path')
const process = require('process')

const picomatch = require('picomatch')

const { convertSource, refuseConflict, textOf } = require('./convert/index.js')
const { writeNumber } = require('./convert/luau.js')
const { NOTHING_THERE, obstacleTo } = require('./files.js')
const { sourceHash } = require('./hash.js')
const { red, yellow, green, cyan, fileError, withholdErrors } = require('./output.js')
const { validate } = require('./validator/validator.js')

// What a file is, by the end of its name; the first one that fits counts. The rest of the name is the name of the instance.
const FILE_TYPES = [
	[ 'Lua', /\.luau?$/i ],
	[ 'Model', /\.rbxmx?$/i ],
	[ 'Meta', /\.meta\.(json|yaml|toml)$/i ],
	[ 'Project', /\.project\.json$/i ],
	[ 'JsonModel', /\.model\.json$/i ],
	[ 'Excel', /\.excel\.json$/i ],
	[ 'JSON', /\.json$/i ],
	[ 'YAML', /\.yaml$/i ],
	[ 'TOML', /\.toml$/i ],
	[ 'PlainText', /\.txt$/i ],
	[ 'Localization', /\.csv$/i ]
]
const TYPES_WITH_META = [ 'Lua', 'Model', 'PlainText', 'Localization' ]
const META_ENDINGS = [ '.meta.json', '.meta.yaml', '.meta.toml' ]

const RUN_CONTEXTS = {
	'--@script': 'Legacy',
	'--@script:legacy': 'Legacy',
	'--@script:server': 'Server',
	'--@script:client': 'Client',
	'--@localscript': 'LocalScript',
	'--@script:localscript': 'LocalScript'
}

const MAX_BLOCKING_TIME = 50

// What git, macOS, package managers, Emacs, and Office leave in a project
const ALWAYS_IGNORED = /(^|\/)(\.git|\.DS_Store|\._[^/]*|\.#[^/]*|~\$[^/]*)$|^[^/]*\.lock$/

/**
 * @typedef {Object} Mapping
 * @property {Object} tree Every mapped instance by its path, such as 'tree/Workspace/Map'. `Missing` stands at those of which nobody knows what
 * they are or have inside, because a package could not be downloaded, or because a folder or a file cannot be read. It is the path of the meta file
 * when that is all that cannot be read. Clients leave alone what they have there
 * @property {Object} project The validated project file
 * @property {{ Name: string, ExperienceId: number, PlaceId: number }} info The parts of it that clients need
 * @property {Object?} collisionGroups What their file says
 * @property {string?} collisionGroupsFile
 * @property {Set<string>} files Every local file the map refers to. A client gets and saves no others
 * @property {Map<string, string>} hashes A hash for each file that was read, including meta files and project files
 * @property {{ message: string, fatal: boolean }[]} problems What could not be mapped as it should. As long as there is no fatal one, and no
 * package is on its way, the same files always give the same map
 */

/**
 * The one spelling local paths are compared in: relative to the project folder, with forward slashes.
 * @param {string} localPath
 * @returns {string}
 */
function normalizeLocalPath(localPath) {
	return path.relative('', localPath).replace(/\\/g, '/')
}

/**
 * @param {string} folder An absolute path
 * @param {string} place Likewise
 * @returns {boolean} Whether the place is the folder or lies in it
 */
function isInside(folder, place) {
	const relativePath = path.relative(folder, place)
	return !path.isAbsolute(relativePath) && relativePath.split(path.sep)[0] != '..'
}

/**
 * @param {string} localPath A symbolic link to a folder
 * @param {string[]} openFolders The folders it was found through
 * @returns {boolean} Whether it leads to one of them or to a folder around them, so that following it would never end
 */
function leadsBack(localPath, openFolders) {
	const realPath = fs.realpathSync(localPath)
	return openFolders.some(folder => isInside(realPath, fs.realpathSync(folder)))
}

/**
 * @param {any} value
 * @returns {boolean}
 */
function isObject(value) {
	return typeof value == 'object' && value != null && !Array.isArray(value)
}

/**
 * @param {string} folder
 * @param {string} name
 * @returns {string}
 */
function joinPath(folder, name) {
	return folder == '.' ? name : `${folder}/${name}`
}

/**
 * Windows and macOS ignore the case of a name, and macOS also in which of two ways an accent is stored.
 * @param {string} name
 * @returns {string} The same for every spelling
 */
function spellingOf(name) {
	return name.normalize().toLowerCase()
}

/**
 * @param {string} place An absolute path
 * @returns {string} The same place, spelled like on disk
 */
function spelledAsOnDisk(place) {
	const { dir, base } = path.parse(place)
	if (base == '') return place.toUpperCase() // The letter of a drive
	let names = []
	try {
		names = fs.readdirSync(dir)
	} catch (err) {
		// Some folders can only be passed through
	}
	const name = names.includes(base) ? base : names.find(name => spellingOf(name) == spellingOf(base)) ?? base
	return path.join(spelledAsOnDisk(dir), name)
}

/**
 * @param {string} robloxPath
 * @returns {boolean} Whether it stands directly under the root, such as 'tree/Workspace'
 */
function isService(robloxPath) {
	return robloxPath.indexOf('/') == robloxPath.lastIndexOf('/')
}

/**
 * @param {string} fileName
 * @returns {{ type: string, name: string } | undefined} Nothing for files that Lync does not map
 */
function describeFile(fileName) {
	for (const [ type, ending ] of FILE_TYPES) {
		const name = fileName.replace(ending, '')
		if (name != fileName && name != '') return { type, name }
	}
}

/**
 * @param {Object} entry
 * @returns {string | undefined} The class of the instance that a client makes of a map entry. For models only their file knows it
 */
function classNameOf({ Type, ClassName, Context }) {
	switch (Type) {
		case 'Instance':
			return ClassName
		case 'Lua':
			return Context == 'ModuleScript' || Context == 'LocalScript' ? Context : 'Script'
		case 'PlainText':
			return 'StringValue'
		case 'Localization':
			return 'LocalizationTable'
		case 'Model':
		case 'JsonModel':
			return undefined
		default: // JSON, YAML, TOML, Excel
			return 'ModuleScript'
	}
}

/**
 * @param {Object} tree
 * @param {string?} collisionGroupsFile
 * @returns {Set<string>}
 */
function filesOf(tree, collisionGroupsFile) {
	const files = new Set()
	for (const key in tree) {
		const { Type, Path, Meta, TerrainRegion } = tree[key]
		if (Type != 'Instance') files.add(Path)
		if (Meta) files.add(Meta)
		if (TerrainRegion) files.add(TerrainRegion[0])
	}
	if (collisionGroupsFile) files.add(collisionGroupsFile)
	return files
}

/**
 * Adds settings to a map entry. What is given here goes before what the entry has, except for tags, which add up.
 * @param {Object} entry
 * @param {Object?} properties
 * @param {Object?} attributes
 * @param {string[]?} tags
 */
function addSettings(entry, properties, attributes, tags) {
	if (properties) {
		entry.Properties = { ...entry.Properties, ...properties }
		// Both are names of the same switch. Clients must not get both, because they apply settings in any order
		if ('Disabled' in properties) delete entry.Properties.Enabled
		else if ('Enabled' in properties) delete entry.Properties.Disabled
	}
	if (attributes) entry.Attributes = { ...entry.Attributes, ...attributes }
	if (tags) entry.Tags = [ ...new Set([ ...entry.Tags || [], ...tags ]) ]
}

/**
 * Reads what the first lines of a script say about it.
 * @param {string} localPath
 * @param {string} lua
 * @returns {{ context: string, isDisabled: boolean, notes: string[] }} `notes` are messages for the user
 */
function readDirectives(localPath, lua) {
	let context = 'ModuleScript'
	let isDisabled = false
	const unknown = []
	const notes = []
	for (const [ text ] of lua.matchAll(/[^\n]+/g)) {
		const line = text.trim().toLowerCase()
		if (line == '' || line.startsWith('--!')) continue
		if (!line.startsWith('--@')) break
		if (line in RUN_CONTEXTS) {
			context = RUN_CONTEXTS[line]
		} else if (line == '--@disabled') {
			isDisabled = true
		} else {
			unknown.push(line)
		}
	}

	if (unknown.length > 0) {
		const effect = context == 'ModuleScript' ? '. So the file becomes a ModuleScript, which does not run by itself' : ''
		const names = [ ...Object.keys(RUN_CONTEXTS), '--@disabled' ].join(', ')
		notes.push([ fileError(localPath), yellow('Unknown directive'), unknown.map(line => green(line)).join(', ') + yellow(`; must be one of ${names}${effect}`) ].join(' '))
	}
	if (context == 'ModuleScript') {
		if (isDisabled) {
			isDisabled = false
			notes.push([ fileError(localPath), yellow('Cannot use'), green('--@disabled'), yellow('directive on ModuleScripts') ].join(' '))
		}
		const [ , side ] = localPath.match(/\.(server|client)\.luau?$/i) || []
		if (side) {
			const directive = side.toLowerCase() == 'server' ? '--@script' : '--@localscript'
			notes.push([ fileError(localPath), yellow('Unsupported file name; must add'), green(directive), yellow('directive to the beginning of the file') ].join(' '))
		}
	}
	return { context, isDisabled, notes }
}

/**
 * Makes the test for the globIgnorePaths of a project file.
 * @param {string[]} patterns
 * @param {string} folder The folder of the project file, which the patterns start from
 * @param {function(string, string): void} refuse Called with a pattern that cannot be used and the reason
 * @returns {function(string): boolean} Whether a local path is ignored
 */
function createIgnoreTest(patterns, folder, refuse) {
	const names = new Set()
	const matchers = []
	for (const pattern of patterns) {
		const glob = pattern.replace(/^(\.?\/)+/, '').replace(/\/$/, '/**')
		try {
			if (/^!(?!\()/.test(glob)) throw new Error('A pattern cannot start with "!"')
			matchers.push(picomatch(glob, { dot: true, strictBrackets: true }))
			names.add(glob.replace(/\/\*\*$/, '')) // As it is, because a name may contain brackets and the like
		} catch (err) {
			refuse(pattern, err.message)
		}
	}

	const known = new Map()
	return (localPath) => {
		if (!known.has(localPath)) {
			const innerPath = folder == '.' ? localPath.replace(/^(\.\.\/)+/, '') : localPath.startsWith(folder + '/') ? localPath.slice(folder.length + 1) : ''
			known.set(localPath, innerPath != '' && (names.has(innerPath) || matchers.some(isMatch => isMatch(innerPath))))
		}
		return known.get(localPath)
	}
}

/**
 * Maps a project from disk. The process must have changed into the project folder before, because all paths are relative to it.
 * @param {Object} options
 * @param {string} options.projectFile The name of the project file
 * @param {function({ package: string, type: string }, boolean): Promise<{ localPath: string } | { error: string } | {}>} options.resolvePackage
 * Called in every run for every package, see packages.js
 * @returns {{ readProject: function(): (Object | undefined), map: function(): Promise<Mapping | undefined>, isIgnored: function(string): boolean }}
 * `readProject` prints what is wrong with the project file, and returns it, or undefined when it cannot be used. `map` maps the project as it is on
 * disk now, or returns undefined when there is no usable project file. It must have finished before it is called again. `isIgnored` tells whether
 * the last map would have left out a file, which need not exist
 */
function createMapper({ projectFile, resolvePackage }) {
	const projectFolder = process.cwd()

	// The last run: its map, and what was made from the files, so that only files that have changed since are read
	let lastTree;
	let lastRecords = new Map()
	const folders = new WeakMap() // By map entry: the folder whose contents are inside the instance, when it is not the one that the entry names
	const authors = new WeakMap() // By map entry: all project files that say something about the instance. The entry itself names only the last one
	const unread = new Set() // Files that could not be read when Lync started, and not since then either

	// The run that is going on
	let tree;
	let problems;
	let records;
	let hashes;
	let listings;
	let usedMetas; // The meta files that belong to something
	let collisions; // By instance: the path of what it has become, and what else wanted to become it
	let openFolders; // The folders that are being mapped, each inside the one before
	let openProjects; // Likewise the project files, starting with the main one
	let lastPauseTime;

	function startRun() {
		tree = {}
		problems = []
		records = new Map()
		hashes = new Map()
		listings = new Map()
		usedMetas = new Set()
		collisions = new Map()
		openFolders = []
		openProjects = []
		lastPauseTime = performance.now()
	}

	/**
	 * @param {boolean} fatal
	 * @param {...string} message
	 */
	function report(fatal, ...message) {
		problems.push({ message: message.join(' '), fatal })
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Files
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * @param {string} localPath
	 * @returns {{ files: fs.Dirent[], names: Map<string, string>, hasMetas: boolean, error: Error? }} The contents of a folder sorted by name,
	 * their names by themselves and by their spelling, and whether there can be meta files among them
	 */
	function listFolder(localPath) {
		let listing = listings.get(localPath)
		if (!listing) {
			listing = { files: [], names: new Map() }
			try {
				listing.files = fs.readdirSync(localPath, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)
			} catch (err) {
				listing.error = err
			}
			for (const { name } of listing.files) listing.names.set(spellingOf(name), name)
			for (const { name } of listing.files) listing.names.set(name, name)
			listing.hasMetas = listing.error != undefined || listing.files.some(({ name }) => /\.meta\.\w+$/i.test(name))
			listings.set(localPath, listing)
		}
		return listing
	}

	/**
	 * @param {string} localPath
	 * @returns {boolean}
	 */
	function localPathIsIgnored(localPath) {
		return localPath.toLowerCase() == projectFile.toLowerCase() || localPath == 'sourcemap.json' || ALWAYS_IGNORED.test(localPath)
			|| openProjects.some(({ isIgnored }) => isIgnored(localPath))
	}

	/**
	 * Finds a name in a folder in any spelling.
	 * @param {string} folder
	 * @param {string} name
	 * @returns {string | undefined} The name as it is on disk
	 */
	function findName(folder, name) {
		const { names, error } = listFolder(folder)
		if (error) return fs.existsSync(joinPath(folder, name)) ? name : undefined // Some folders can only be passed through
		return names.get(name) ?? names.get(spellingOf(name))
	}

	/**
	 * @param {string} folder
	 * @param {string[]} fileNames The first one that is there counts
	 * @returns {string | undefined} The local path of the file
	 */
	function findFile(folder, fileNames) {
		for (const fileName of fileNames) {
			const name = findName(folder, fileName)
			if (name != undefined && !localPathIsIgnored(joinPath(folder, name))) return joinPath(folder, name)
		}
	}

	/**
	 * @param {string} folder
	 * @param {string} name Of the file it belongs to, without the ending, or 'init' for the folder itself
	 * @returns {string | undefined}
	 */
	function findMetaFile(folder, name) {
		if (!listFolder(folder).hasMetas) return // Most folders have none, and this is asked for every script and model again and again
		const metaLocalPath = findFile(folder, META_ENDINGS.map(ending => name + ending))
		if (metaLocalPath) usedMetas.add(metaLocalPath)
		return metaLocalPath
	}

	/**
	 * @param {string} localPath As it is written in a file of the project
	 * @param {string} folder The folder of that file
	 * @returns {string} The same place relative to the project folder, spelled like on disk
	 */
	function resolveLocalPath(localPath, folder) {
		let resolved = '.'
		for (const part of normalizeLocalPath(path.resolve(folder, localPath.replace(/\\/g, '/'))).split('/')) {
			if (part != '') resolved = joinPath(resolved, part != '..' && findName(resolved, part) || part)
		}
		return resolved
	}

	/**
	 * Remembers what was made from a file until the file changes. When it cannot be read or understood, that is a problem, and what it held before
	 * stays in use, so that a typing mistake or a locked file takes nothing out of Studio.
	 * @param {string} use Tells the uses of a file apart
	 * @param {string} localPath
	 * @param {function(string): Object} read Returns the `hash` of the file, `notes` for the user, and what else is needed, or only the reason
	 * why the file is `refused`
	 * @returns {Object | undefined} What `read` returned, with the size of the file
	 */
	function remember(use, localPath, read) {
		const key = `${use} ${localPath}`
		let record = records.get(key) || lastRecords.get(key)
		let isUnread = false
		try {
			const { mtimeMs, ctimeMs, size } = fs.statSync(localPath)
			const stamp = `${mtimeMs}:${ctimeMs}:${size}`
			if (record?.stamp != stamp) {
				const contents = read(localPath)
				if (contents.refused) {
					report(true, contents.refused + (record ? yellow('\n └── Until this is corrected, what the file said before stays in use') : ''))
				} else {
					// Some drives count time in steps of one or two seconds. There, another change within the same step would not show.
					const changeTime = Math.max(mtimeMs, ctimeMs)
					const isCertain = changeTime % 1000 != 0 || Math.abs(Date.now() - changeTime) > 2000
					record = { ...contents, localPath, size, stamp: isCertain ? stamp : undefined }
				}
			}
		} catch (err) {
			const isGone = NOTHING_THERE.includes(err.code)
			if (isGone) record = undefined
			isUnread = !isGone && (err.code != undefined || err.isInConflict) && !record
			report(true, fileError(localPath), yellow(isGone ? 'File does not exist' : err.code ? `The file cannot be read (${err.code})` : err.message))
		}
		if (!isUnread) unread.delete(localPath)
		else if (!lastTree) unread.add(localPath)
		if (!record) return
		for (const note of record.notes || []) report(false, note)
		records.set(key, record)
		hashes.set(localPath, record.hash)
		return record
	}

	/**
	 * @param {string} type One of the types of the validators
	 * @param {string} localPath
	 * @returns {Object} See `read` of `remember`; the content is in `json`
	 */
	function readValidated(type, localPath) {
		const bytes = fs.readFileSync(localPath)
		const text = textOf(bytes)
		const { result, errors } = withholdErrors(() => validate(type, localPath, text))
		if (!result) return { refused: errors.join('\n') }
		if (type == 'Meta') {
			// YAML and TOML have endless numbers. The map travels as JSON, which has none, so they become the Luau expressions for them
			for (const settings of [ result.properties, result.attributes ]) {
				for (const name in settings) {
					if (typeof settings[name] == 'number' && !Number.isFinite(settings[name])) settings[name] = [ writeNumber(settings[name]) ]
				}
			}
		}
		return { hash: sourceHash(bytes), json: result, notes: errors }
	}

	/**
	 * @param {string} type 'MainProject' or 'SubProject'
	 * @param {string} localPath
	 * @returns {Object} See `read` of `remember`
	 */
	function readProjectFile(type, localPath) {
		const contents = readValidated(type, localPath)
		if (!contents.refused) {
			contents.isIgnored = createIgnoreTest(contents.json.globIgnorePaths || [], path.posix.dirname(localPath), (pattern, reason) => {
				contents.notes.push([ fileError(localPath), yellow('Cannot use'), green(pattern), yellow(`in globIgnorePaths: ${reason}`) ].join(' '))
			})
		}
		return contents
	}

	/**
	 * @param {string} localPath
	 * @returns {Object} See `read` of `remember`
	 */
	function readCollisionGroups(localPath) {
		const contents = readValidated(null, localPath)
		if (contents.refused || isObject(contents.json) && Object.values(contents.json).every(isObject)) return contents
		return { refused: [ fileError(localPath), yellow('Must be an object with an object for each collision group') ].join(' ') }
	}

	/**
	 * @param {string} localPath
	 * @returns {Object} See `read` of `remember`
	 */
	function readScript(localPath) {
		const bytes = convertSource('Lua', localPath, fs.readFileSync(localPath))
		const script = { hash: sourceHash(bytes), ...readDirectives(localPath, bytes.toString('utf8')) }
		try {
			textOf(bytes)
		} catch (err) {
			script.notes.push([ fileError(localPath), yellow(err.message) ].join(' '))
		}
		return script
	}

	/**
	 * @param {string} localPath
	 * @returns {Object} See `read` of `remember`
	 */
	function readFile(localPath) {
		return { hash: sourceHash(fs.readFileSync(localPath)) }
	}

	/**
	 * @param {string} localPath
	 * @returns {Object} See `read` of `remember`
	 */
	function readTextFile(localPath) {
		const bytes = fs.readFileSync(localPath)
		refuseConflict(bytes)
		return { hash: sourceHash(bytes) }
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Instances
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * Takes everything inside an instance out of the map.
	 * @param {string} robloxPath
	 */
	function unmapContents(robloxPath) {
		for (const key in tree) if (key.startsWith(robloxPath + '/')) delete tree[key]
		for (const key of collisions.keys()) if (key.startsWith(robloxPath + '/')) collisions.delete(key)
	}

	/**
	 * Takes an instance out of the map, with everything inside it.
	 * @param {string} robloxPath
	 */
	function unmap(robloxPath) {
		unmapContents(robloxPath)
		delete tree[robloxPath]
		collisions.delete(robloxPath)
	}

	/**
	 * Leaves an instance and everything inside it as it was in the last run, because nobody can tell yet what has become of it.
	 * @param {string} robloxPath
	 * @param {string?} localPath The folder that would say it. Without a last run, only clients know what they have of it
	 */
	function keepFormer(robloxPath, localPath) {
		if (lastTree?.[robloxPath]) {
			unmap(robloxPath)
			for (const key in lastTree) if (key == robloxPath || key.startsWith(robloxPath + '/')) tree[key] = lastTree[key]
		} else if (localPath) {
			assignMap(robloxPath, { Type: 'Instance', ClassName: 'Folder', Path: localPath, Missing: true })
		}
	}

	/**
	 * @param {string} robloxPath
	 * @returns {boolean} Whether the entry is the one of the last run
	 */
	function isKept(robloxPath) {
		return tree[robloxPath] != undefined && tree[robloxPath] == lastTree?.[robloxPath]
	}

	/**
	 * Marks an instance as missing, see Mapping. So nobody knows what a client would have to clear away there either. An entry from the last run has
	 * the mark already if it needs it.
	 * @param {string} robloxPath
	 */
	function markMissing(robloxPath) {
		if (isKept(robloxPath)) return
		tree[robloxPath].Missing ||= true
		delete tree[robloxPath].ClearOnSync
	}

	/**
	 * @param {Object} mapDetails
	 * @returns {string | undefined} The folder whose contents are inside the instance
	 */
	function folderOf(mapDetails) {
		if (folders.has(mapDetails)) return folders.get(mapDetails)
		return mapDetails.InitParent ?? (mapDetails.Type == 'Instance' ? mapDetails.Path : undefined)
	}

	/**
	 * Puts an instance into the map. When there is one already, it goes with everything inside it. Only what is in a folder stays when a file
	 * next to the folder has the same name: that goes into what the file becomes, no matter how many such files there are.
	 * @param {string} robloxPath
	 * @param {Object} mapDetails
	 */
	function assignMap(robloxPath, mapDetails) {
		const loser = tree[robloxPath]
		tree[robloxPath] = mapDetails // A key that is there keeps its place in front of what is inside
		if (!loser) return

		const [ winnerPath, loserPath ] = [ mapDetails, loser ].map(({ InitParent, Path, ProjectJson }) => InitParent || Path || ProjectJson || projectFile)
		const folder = folderOf(loser)
		const isSame = winnerPath == loserPath // The project file can name what is there anyway, to give it settings
		const isFile = mapDetails.Type != 'Instance' && !mapDetails.InitParent
		if (isSame || isFile && folder && path.posix.dirname(folder) == path.posix.dirname(winnerPath)) {
			folders.set(mapDetails, folder)
			if (loser.Missing) markMissing(robloxPath)
		} else {
			unmapContents(robloxPath)
		}
		if (!isSame) addCollision(robloxPath, winnerPath, loser)
	}

	/**
	 * @param {string} robloxPath
	 * @param {string} winnerPath
	 * @param {Object} loser A map entry, or an instance of a project file whose $className does not count
	 */
	function addCollision(robloxPath, winnerPath, loser) {
		const { losers = [] } = collisions.get(robloxPath) || {}
		collisions.set(robloxPath, { winnerPath, losers: [ ...losers, loser ] })
	}

	/**
	 * Says what is used of the files, folders and project files that want to become the same instance. That is certain only when all are mapped.
	 */
	function reportCollisions() {
		const isIn = (folder, place) => folder != undefined && place.startsWith(folder + '/')
		// The folder whose contents are inside, which stands for a project file in it as well, and the files that make the instance what it is
		const sourcesOf = (mapDetails) => {
			const { Type, Path, Meta, ProjectJson } = mapDetails
			const folder = folderOf(mapDetails)
			return [ folder, (Type != 'Instance' || !folder) && Path, Meta, ProjectJson && !isIn(folder, ProjectJson) && ProjectJson ].filter(place => place)
		}
		for (const [ robloxPath, { winnerPath, losers } ] of collisions) {
			const winner = tree[robloxPath]
			const folder = folderOf(winner)
			const used = [ winnerPath, projectFile, ...sourcesOf(winner) ]
			const others = [ ...new Set(losers.flatMap(sourcesOf)) ].filter(place => !used.includes(place))
			// A file has inside what is in the folder next to it, together with what a project file has added there
			const isMerged = folder != undefined && folder != winnerPath && !isIn(folder, winnerPath)
			const inside = isMerged ? [ folder, ...others.filter(place => /\.project\.json$/i.test(place)) ] : []
			const unused = others.filter(place => !inside.includes(place) && !others.some(other => isIn(other, place)))

			const message = [ `${cyan(winnerPath)} ${yellow('is used')}` ]
			const names = unused.map(place => cyan(place))
			for (const { $className } of losers) if ($className) names.push(`${yellow('the $className')} ${green($className)}`)
			if (names.length > 0) message.push(`${names.join(yellow(', '))} ${yellow(names.length > 1 ? 'are not' : 'is not')}`)
			if (isMerged) {
				const what = unused.some(place => isIn(folder, place)) ? 'and what else is in' : 'and what is in'
				message.push(`${yellow(what)} ${inside.map(place => cyan(place)).join(yellow(', '))} ${yellow('goes into it')}`)
			}
			report(false, yellow(`Collision on '${robloxPath.slice('tree/'.length)}':`), message.join(yellow(', ')))
		}
	}

	/**
	 * @param {Object} mapDetails The settings of the meta file are added to it
	 * @param {string?} metaLocalPath
	 */
	function applyMeta(mapDetails, metaLocalPath) {
		const meta = metaLocalPath && remember('Meta', metaLocalPath, localPath => readValidated('Meta', localPath))
		if (unread.has(metaLocalPath)) mapDetails.Missing = metaLocalPath // Nobody knows its settings, or what it is
		if (!meta) return
		if (mapDetails.Type == 'Instance' && meta.json.className) mapDetails.ClassName = meta.json.className
		addSettings(mapDetails, meta.json.properties, meta.json.attributes, meta.json.tags)
		if ('clearOnSync' in meta.json) mapDetails.ClearOnSync = meta.json.clearOnSync
		mapDetails.Meta = metaLocalPath
	}

	/**
	 * @param {string} localPath
	 * @param {string} robloxPath
	 * @param {string?} metaLocalPath
	 * @param {string?} initParent The folder that becomes this script
	 * @returns {boolean} Whether the script is in the map
	 */
	function mapLua(localPath, robloxPath, metaLocalPath, initParent) {
		const script = remember('Lua', localPath, readScript)
		if (!script) return false
		const mapDetails = { Type: 'Lua', Context: script.context, Properties: script.context == 'ModuleScript' ? {} : { Enabled: true }, Path: localPath }
		applyMeta(mapDetails, metaLocalPath)
		if (script.isDisabled) addSettings(mapDetails, { Enabled: false })
		if (initParent) mapDetails.InitParent = initParent
		mapDetails.Size = script.size
		mapDetails.Hash = script.hash
		assignMap(robloxPath, mapDetails)
		return true
	}

	/**
	 * @param {string} localPath
	 * @param {string} robloxPath
	 */
	function mapExcel(localPath, robloxPath) {
		const definition = remember('Excel', localPath, () => readValidated('Excel', localPath))
		if (!definition) return
		const spreadsheetPath = resolveLocalPath(definition.json.spreadsheet, path.posix.dirname(localPath))
		let spreadsheet;
		if (fs.existsSync(spreadsheetPath) || obstacleTo(spreadsheetPath)) {
			spreadsheet = remember('Spreadsheet', spreadsheetPath, readFile)
		} else {
			// It was renamed or moved. The table stays as it is until the definition says where the spreadsheet is now
			report(true, fileError(localPath), yellow(`Spreadsheet '${definition.json.spreadsheet}' does not exist`))
			const key = `Spreadsheet ${spreadsheetPath}`
			spreadsheet = records.get(key) || lastRecords.get(key)
			if (spreadsheet) records.set(key, spreadsheet)
		}
		if (unread.has(spreadsheetPath)) unread.add(localPath)
		if (!spreadsheet) return
		spreadsheet.usedBy = localPath
		assignMap(robloxPath, { Type: 'Excel', Path: localPath, Meta: spreadsheetPath, Size: spreadsheet.size, Stamp: `${definition.hash} ${spreadsheet.hash}` })
	}

	/**
	 * @param {string} projectPath
	 * @returns {boolean} Whether the instances of this project file are being mapped right now
	 */
	function isOpen(projectPath) {
		return openProjects.some(({ file }) => file == projectPath)
	}

	/**
	 * @param {string} localPath
	 * @param {string} robloxPath
	 * @param {Object?} former The map entry whose place it takes. Without one, it adds to what already has its name
	 * @returns {Promise<boolean>} Whether the project file was used. It is not when it is invalid, or when it leads to its own folder and that is
	 * being mapped already
	 */
	async function mapProjectFile(localPath, robloxPath, former) {
		if (isOpen(localPath)) return false
		const project = remember('SubProject', localPath, () => readProjectFile('SubProject', localPath))
		if (!project) return false
		project.instance = robloxPath // The map itself does not always name this file
		openProjects.push({ file: localPath, isIgnored: project.isIgnored, root: robloxPath, former })
		await mapJsonRecursive(project.json.tree, robloxPath)
		openProjects.pop()
		return true
	}

	/**
	 * @param {string} localPath
	 * @param {string} robloxPath
	 * @param {{ type: string, name: string }} description From describeFile
	 */
	async function mapFile(localPath, robloxPath, { type, name }) {
		const metaLocalPath = TYPES_WITH_META.includes(type) ? findMetaFile(path.posix.dirname(localPath), name) : undefined
		switch (type) {
			case 'Lua':
				mapLua(localPath, robloxPath, metaLocalPath)
				break

			case 'Project':
				await mapProjectFile(localPath, robloxPath)
				break

			case 'Excel':
				mapExcel(localPath, robloxPath)
				break

			default: {
				const read = type == 'Model' ? readFile : type == 'JsonModel' ? () => readValidated('Model', localPath) : readTextFile
				const file = remember(type, localPath, read)
				if (!file) return
				const mapDetails = { Type: type, Path: localPath }
				applyMeta(mapDetails, metaLocalPath)
				mapDetails.Size = file.size
				mapDetails[type == 'Model' ? 'Hash' : 'Stamp'] = file.hash
				assignMap(robloxPath, mapDetails)
			}
		}
	}

	/**
	 * @param {fs.Dirent} file
	 * @param {string} localPath
	 * @returns {string | undefined} 'file', 'folder', or nothing when it is neither, or a link that cannot be followed
	 */
	function kindOf(file, localPath) {
		let target = file
		if (file.isSymbolicLink()) {
			try {
				target = fs.statSync(localPath)
				if (target.isDirectory() && leadsBack(localPath, openFolders)) {
					report(false, fileError(localPath), yellow('The link leads to a folder that contains it, so it is left out'))
					return
				}
			} catch (err) {
				report(true, fileError(localPath), yellow(`The link leads nowhere (${err.code})`))
				return
			}
		}
		return target.isDirectory() ? 'folder' : target.isFile() ? 'file' : undefined
	}

	/**
	 * Maps a folder with everything in it.
	 * @param {string} localPath
	 * @param {string} robloxPath
	 */
	async function mapDirectory(localPath, robloxPath) {
		// On a slow drive this takes long, and clients should not have to wait for all of it
		if (performance.now() - lastPauseTime > MAX_BLOCKING_TIME) {
			await new Promise(resolve => setImmediate(resolve))
			lastPauseTime = performance.now()
		}

		const { files, error } = listFolder(localPath)
		if (error) {
			report(true, fileError(localPath), yellow(`The folder cannot be read (${error.code})`))
			if (NOTHING_THERE.includes(error.code)) return
			keepFormer(robloxPath, localPath)
			return
		}

		// Projects
		const projectPath = findFile(localPath, [ 'default.project.json' ])
		if (projectPath && await mapProjectFile(projectPath, robloxPath, tree[robloxPath])) {
			if (tree[robloxPath]) folders.set(tree[robloxPath], localPath)
			return
		}
		if (unread.has(projectPath)) {
			keepFormer(robloxPath, localPath)
			return
		}

		// Init Lua, first the Lync-Style and then the Rojo-Style
		const folderName = path.basename(path.resolve(localPath))
		const initNames = [ `${folderName}.init.lua`, `${folderName}.init.luau`, 'init.lua', 'init.luau' ]
		const initPaths = initNames.map(name => findFile(localPath, [ name ])).filter(initPath => initPath)
		const [ initPath, ...unusedInitPaths ] = isService(robloxPath) ? [ undefined, ...initPaths ] : initPaths
		for (const unusedPath of unusedInitPaths) {
			if (initPath) report(false, fileError(unusedPath), yellow('Not used, because its folder already becomes the script'), cyan(initPath))
			else report(false, fileError(unusedPath), yellow('Not used, because a service cannot become a script'))
		}
		const metaLocalPath = findMetaFile(localPath, 'init')

		if (!initPath || !mapLua(initPath, robloxPath, metaLocalPath, localPath)) {
			const mapDetails = { Type: 'Instance', ClassName: 'Folder', Path: localPath }
			applyMeta(mapDetails, metaLocalPath)
			assignMap(robloxPath, mapDetails)
			if (unread.has(initPath)) markMissing(robloxPath)
		}

		const metaPaths = []
		openFolders.push(localPath)
		for (const file of files) {
			const filePath = joinPath(localPath, file.name)
			if (localPathIsIgnored(filePath) || filePath == projectPath || initPaths.includes(filePath)) continue
			const kind = kindOf(file, filePath)
			if (kind == 'folder') await mapDirectory(filePath, `${robloxPath}/${file.name}`)
			const description = kind == 'file' && describeFile(file.name)
			if (!description) continue
			if (description.type == 'Meta') {
				metaPaths.push(filePath)
				continue
			}
			const pathInside = `${robloxPath}/${description.name}`
			await mapFile(filePath, pathInside, description)
			if (!unread.has(filePath)) continue
			if (!tree[pathInside]) {
				tree[pathInside] = { Type: 'Instance', ClassName: 'Folder', Path: filePath }
				folders.set(tree[pathInside], undefined) // Its path is that of a file
			}
			markMissing(pathInside)
		}
		openFolders.pop()
		for (const metaPath of metaPaths) {
			if (!usedMetas.has(metaPath)) report(false, fileError(metaPath), yellow('Not used; a meta file needs the name of a script, a model, or a .txt or .csv file next to it'))
		}
	}

	/**
	 * Finds what the $path of an instance in a project file leads to.
	 * @param {string | { optional: string } | { package: string, type: string }} target
	 * @returns {Promise<{ localPath: string?, error: string?, isIgnored: boolean?, isLeftOut: boolean?, isUnknown: boolean? }>} `isUnknown` stands for
	 * a package that is still on its way, and for a place that cannot be read
	 */
	async function findTarget(target) {
		let localPath;
		if (target.package != undefined) {
			const result = await resolvePackage(target, lastTree == undefined) // Later on, everybody would wait for a slow server as well
			if (result.error) return { error: [ red('Failed to download package'), green(target.package) + red(':'), yellow(result.error) ].join(' ') }
			if (!result.localPath) return { isUnknown: true, isLeftOut: true }
			localPath = result.localPath
		} else {
			localPath = resolveLocalPath(target.optional ?? target, path.posix.dirname(openProjects[openProjects.length - 1].file))
		}
		if (localPathIsIgnored(localPath)) return { localPath, isIgnored: true, isLeftOut: true }
		const obstacle = obstacleTo(localPath)
		if (obstacle) return { localPath, isUnknown: true, error: [ fileError(localPath), yellow(`The path cannot be read (${obstacle})`) ].join(' ') }
		if (fs.existsSync(localPath)) return { localPath }
		if (target.optional != undefined) return { isLeftOut: true }
		return { localPath, error: [ fileError(localPath), yellow('Path does not exist') ].join(' ') }
	}

	/**
	 * @param {string} localPath
	 * @param {string} robloxPath
	 */
	async function mapTarget(localPath, robloxPath) {
		const description = describeFile(path.posix.basename(localPath))
		if (fs.statSync(localPath).isDirectory()) await mapDirectory(localPath, robloxPath)
		else if (!description || description.type == 'Meta') report(true, fileError(localPath), yellow('File is not of a mappable file type'))
		else if (description.type == 'Project') await mapProjectFile(localPath, robloxPath, tree[robloxPath])
		else await mapFile(localPath, robloxPath, description)
	}

	/**
	 * Adds what a project file says about an instance to what its $path has led to.
	 * @param {Object} target
	 * @param {string} robloxPath
	 */
	function applyDefinition(target, robloxPath) {
		if (isKept(robloxPath)) return // With all its settings
		let mapDetails = tree[robloxPath]
		if (isService(robloxPath)) {
			if (mapDetails.Type != 'Instance') {
				report(false, fileError(mapDetails.Path), yellow('Not used, because a service cannot become something else'))
				mapDetails = tree[robloxPath] = { Type: 'Instance', Path: mapDetails.Path }
			}
			mapDetails.ClassName = robloxPath.slice('tree/'.length)
		} else if (target.$className && mapDetails.Type == 'Instance' && !mapDetails.ProjectJson) { // Not for the root of a child project
			mapDetails.ClassName = target.$className
		} else if (target.$className && target.$path == undefined && mapDetails.Path) {
			addCollision(robloxPath, mapDetails.Path, { $className: target.$className }) // Not the target itself, because the names in it can be anything
		}
		const { file } = openProjects[openProjects.length - 1]
		mapDetails.ProjectJson = file
		authors.set(mapDetails, [ ...authors.get(mapDetails) || [], file ])
		addSettings(mapDetails, target.$properties, target.$attributes, target.$tags)
		if ('$clearOnSync' in target && !mapDetails.Missing) mapDetails.ClearOnSync = target.$clearOnSync

		if (target.$terrainRegion) {
			const [ regionFile, ...settings ] = target.$terrainRegion
			const regionPath = resolveLocalPath(regionFile, '.')
			const region = remember('TerrainRegion', regionPath, readFile)
			if (region) {
				mapDetails.TerrainRegion = [ regionPath, ...settings ]
				mapDetails.Stamp = region.hash
			}
		}
		if (target.$terrainMaterialColors) mapDetails.TerrainMaterialColors = target.$terrainMaterialColors
	}

	/**
	 * Maps an instance of a project file: what its $path leads to, then its own settings, then the instances inside it. So the project file goes
	 * before what is on disk: an instance with a $path takes the place of a file or folder with the same name, and one without adds to it.
	 * @param {Object} target
	 * @param {string} robloxPath
	 */
	async function mapJsonRecursive(target, robloxPath) {
		const namesInside = Object.keys(target).filter(key => !key.startsWith('$') && isObject(target[key]))

		if (target.$path) {
			const { localPath, error, isIgnored, isLeftOut, isUnknown } = await findTarget(target.$path)
			if (isIgnored) report(false, fileError(localPath), yellow('Not used, because globIgnorePaths leaves it out'))
			if (error) report(true, error)
			if (isUnknown) keepFormer(robloxPath)
			else if (!isLeftOut && isKept(robloxPath)) unmap(robloxPath) // It was kept with the folder around it, but it comes from elsewhere
			if (isLeftOut) {
				if (!isService(robloxPath) && !target.$className && namesInside.length == 0) return
			} else if (!isKept(robloxPath)) {
				const before = tree[robloxPath]
				if (!error) await mapTarget(localPath, robloxPath)
				if (tree[robloxPath] == before) {
					const isMissing = isUnknown || !localPath || !error && unread.has(localPath)
					assignMap(robloxPath, { Type: 'Instance', ClassName: 'Folder', ...localPath && { Path: localPath }, ...isMissing && { Missing: true } })
				}
			}
		} else if (isKept(robloxPath) && !tree[robloxPath].Path && authors.get(tree[robloxPath]).every(isOpen)) {
			unmap(robloxPath) // Likewise, but it comes from project files alone, and all of those can be read
		}
		const { file, root, former } = openProjects[openProjects.length - 1]
		const isRoot = robloxPath == root
		if (!tree[robloxPath] || isRoot && tree[robloxPath] == former) {
			// When nobody knows what is in the instance around it, there may be a file or folder with its name
			const isMissing = !isRoot && tree[path.posix.dirname(robloxPath)]?.Missing
			assignMap(robloxPath, { Type: 'Instance', ClassName: target.$className || 'Folder', ProjectJson: file, ...isMissing && { Missing: true } })
		}
		applyDefinition(target, robloxPath)

		for (const name of namesInside) await mapJsonRecursive(target[name], `${robloxPath}/${name}`)
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Project
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * @returns {Object | undefined} The record of the main project file
	 */
	function readMainProject() {
		return remember('MainProject', projectFile, () => readProjectFile('MainProject', projectFile))
	}

	function readProject() {
		startRun()
		const project = readMainProject()
		for (const { message } of problems) console.error(message)
		if (!project) return
		project.notes = [] // They have just been printed
		lastRecords = new Map([ ...lastRecords, ...records ])
		return project.json
	}

	async function map() {
		startRun()

		// Node remembers the working folder. After that was renamed, absolute paths would lead to where it was.
		try {
			process.chdir('.')
		} catch (err) {
			// It is on a drive that was disconnected
		}
		// A folder that was deleted and is back, or on a drive that was connected again, is another one with the same path
		if (!fs.existsSync(projectFile) && fs.existsSync(projectFolder)) process.chdir(projectFolder)
		if (!fs.existsSync(projectFile)) return

		const main = readMainProject()
		if (!main) return
		const project = main.json
		openProjects.push({ file: projectFile, isIgnored: main.isIgnored })
		for (const service in project.tree) if (isObject(project.tree[service])) await mapJsonRecursive(project.tree[service], `tree/${service}`)

		let collisionGroupsFile;
		let collisionGroups;
		if (project.collisionGroups != undefined) {
			collisionGroupsFile = resolveLocalPath(project.collisionGroups, '.')
			collisionGroups = remember('CollisionGroups', collisionGroupsFile, readCollisionGroups)?.json
		}
		reportCollisions()

		// The next version of a model takes the place of everything in the former one. So it has to wait as well while nobody knows what else belongs into it
		for (const key in tree) {
			if (!tree[key].Missing) continue
			for (let above = path.posix.dirname(key); above != 'tree'; above = path.posix.dirname(above)) {
				if (tree[above] && classNameOf(tree[above]) == undefined) markMissing(above)
			}
		}

		// What was kept from the last run needs its files, and those in a folder that cannot be read may still be there, or still use the others
		const files = filesOf(tree, collisionGroupsFile)
		for (const [ key, record ] of lastRecords) {
			const { localPath, hash, instance, usedBy = localPath } = record
			if (records.has(key) || hashes.has(localPath)) continue
			if (!files.has(localPath) && !isKept(instance) && !obstacleTo(usedBy)) continue
			records.set(key, record)
			hashes.set(localPath, hash)
		}

		lastTree = tree
		lastRecords = records
		return {
			tree,
			project,
			info: {
				Name: project.name || path.parse(process.cwd()).name,
				ExperienceId: project.experienceId,
				PlaceId: project.placeId
			},
			collisionGroups,
			collisionGroupsFile,
			files,
			hashes,
			problems
		}
	}

	function isIgnored(localPath) {
		return ALWAYS_IGNORED.test(localPath) || [ ...lastRecords.values() ].some(({ isIgnored }) => isIgnored?.(localPath))
	}

	return { readProject, map, isIgnored }
}

module.exports = { classNameOf, createMapper, joinPath, leadsBack, normalizeLocalPath, spelledAsOnDisk, spellingOf }
