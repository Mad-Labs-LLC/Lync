const path = require('path')

const { yellow, green, fileError, jsonError } = require('../output.js')

const PROJECT_KEYS = [ '$schema', 'name', 'build', 'port', 'experienceId', 'placeId', 'collisionGroups', 'globIgnorePaths', 'sourcemapEnabled', 'sources', 'jobs', 'tree' ]
const SOURCE_KEYS = [ 'name', 'url', 'type', 'headers', 'postData', 'path' ]
const JOB_KEYS = [ 'globPath', 'on', 'commandName' ]
const JOB_EVENTS = [ 'start', 'add', 'addDir', 'change', 'unlink', 'unlinkDir' ]
const INSTANCE_KEYS = [ '$className', '$path', '$properties', '$attributes', '$tags', '$clearOnSync', '$terrainRegion', '$terrainMaterialColors' ]
const PACKAGE_TYPES = [ 'repo', 'zip', 'lua', 'luau', 'rbxm', 'rbxmx' ]
const BUILD_EXTENSIONS = [ '.rbxl', '.rbxlx', '.rbxm', '.rbxmx' ]

// The services that hold instances or settings of a place. Roblox has many more, but any other name is most likely misspelled.
const SERVICES = [
	'Workspace', 'Players', 'Lighting', 'MaterialService', 'ReplicatedFirst', 'ReplicatedStorage', 'ServerScriptService', 'ServerStorage', 'StarterGui', 'StarterPack', 'StarterPlayer',
	'Teams', 'SoundService', 'Chat', 'TextChatService', 'VoiceChatService', 'LocalizationService', 'TestService', 'HttpService', 'ProximityPromptService'
]

const isString = value => typeof value == 'string'
const isNumber = value => typeof value == 'number'
const isBoolean = value => typeof value == 'boolean'
const isObject = value => typeof value == 'object' && value != null && !Array.isArray(value)
const isPort = value => Number.isInteger(value) && value >= 0 && value <= 65535
const isRegion = value => Array.isArray(value) && isString(value[0])

/**
 * @param {string} type 'MainProject' or 'SubProject'
 * @param {Object} json
 * @param {string} localPath
 * @returns {Object | undefined} `json`, or undefined after printing why it cannot be used
 */
module.exports.validate = function(type, json, localPath) {
	let failed = false
	let hasRojoKey = false

	/**
	 * @param {Object} object Where the problem is
	 * @param {string?} key
	 * @param {...string} message
	 */
	function complain(object, key, ...message) {
		console.error(object == json && key == undefined ? fileError(localPath) : jsonError(localPath, json, object, key), ...message)
	}

	/**
	 * Like complain, for what makes the file unusable.
	 */
	function refuse(object, key, ...message) {
		complain(object, key, ...message)
		failed = true
	}

	/**
	 * @param {Object} object
	 * @param {string} key
	 * @param {function(any): boolean} isValid
	 * @param {string} expected
	 */
	function check(object, key, isValid, expected) {
		if (key in object && !isValid(object[key])) refuse(object, key, yellow(expected))
	}

	/**
	 * Like check, for a key that must be there.
	 */
	function need(object, key, isValid, expected) {
		if (key in object) check(object, key, isValid, expected)
		else refuse(object, undefined, yellow('Missing key'), green(key))
	}

	/**
	 * @param {Object} object
	 * @param {string[]} keys
	 */
	function checkUnexpectedKeys(object, keys) {
		for (const key in object) if (!keys.includes(key)) complain(object, key, yellow('Unexpected key'))
	}

	/**
	 * @param {string} key An array of objects
	 * @param {string[]} itemKeys
	 * @param {function(Object): void} checkItem
	 */
	function checkList(key, itemKeys, checkItem) {
		check(json, key, Array.isArray, 'Must be an array')
		if (!Array.isArray(json[key])) return
		for (const index in json[key]) {
			check(json[key], index, isObject, 'Must be an object')
			if (!isObject(json[key][index])) continue
			checkItem(json[key][index])
			checkUnexpectedKeys(json[key][index], itemKeys)
		}
	}

	/**
	 * @param {Object} instance
	 */
	function checkPath(instance) {
		const target = instance.$path
		if (target === '') {
			complain(instance, '$path', yellow('Is empty, so it leads nowhere'))
		} else if (!isObject(target)) {
			check(instance, '$path', isString, 'Must be a string or an object')
		} else if ('optional' in target && 'package' in target) {
			refuse(instance, '$path', yellow('Cannot have both keys'), green('$path\\optional'), yellow('and'), green('$path\\package'))
		} else if ('optional' in target) {
			check(target, 'optional', isString, 'Must be a string')
		} else if ('package' in target) {
			check(target, 'package', isString, 'Must be a string')
			if (!PACKAGE_TYPES.includes(target.type)) refuse(target, 'type', yellow('Must be repo, zip, lua, luau, rbxm, or rbxmx'))
		} else {
			refuse(instance, '$path', yellow('Missing key'), green('$path\\optional'), yellow('or'), green('$path\\package'))
		}
	}

	/**
	 * @param {Object} instance An instance of the tree. Everything inside it is checked as well
	 */
	function scan(instance) {
		// Child projects often come from somebody else and may be made for other tools, so not everything unknown in them is a mistake
		const complainOrRefuse = type == 'MainProject' ? refuse : complain

		check(instance, '$className', isString, 'Must be a string')
		check(instance, '$properties', isObject, 'Must be an object')
		check(instance, '$attributes', isObject, 'Must be an object')
		check(instance, '$tags', Array.isArray, 'Must be an array')
		check(instance, '$clearOnSync', isBoolean, 'Must be a boolean')
		check(instance, '$terrainRegion', isRegion, 'Must be an array that starts with the path of a file')
		check(instance, '$terrainMaterialColors', isObject, 'Must be an object')
		if ('$path' in instance) checkPath(instance)
		for (const property in instance.$properties) {
			const value = instance.$properties[property]
			if (Array.isArray(value) && value.length > 1) refuse(instance.$properties, property, yellow('Write this value as a list with one Luau expression, such as [ "Vector3.new(1, 2, 3)" ]'))
		}

		for (const key in instance) {
			if (key == '$ignoreUnknownInstances') {
				hasRojoKey = true
			} else if (key.startsWith('$')) {
				if (!INSTANCE_KEYS.includes(key)) complainOrRefuse(instance, key, yellow(`Unexpected key; must be one of ${INSTANCE_KEYS.join(', ')}`))
			} else if (!isObject(instance[key])) {
				complain(instance, key, yellow('Is not an object, so it is left out'))
			} else if (key.includes('/')) {
				refuse(instance, key, yellow('A name cannot contain a slash'))
			} else {
				scan(instance[key])
			}
		}
	}

	need(json, 'tree', isObject, 'Must be an object')
	if (isObject(json.tree)) scan(json.tree)
	if (hasRojoKey) complain(json, undefined, green('$ignoreUnknownInstances'), yellow('has no effect. Lync leaves alone what is not in the project, unless'), green('$clearOnSync'), yellow('is true'))

	check(json, 'globIgnorePaths', Array.isArray, 'Must be an array')
	if (Array.isArray(json.globIgnorePaths)) for (const index in json.globIgnorePaths) check(json.globIgnorePaths, index, isString, 'Must be a string')

	if (type == 'MainProject') {
		checkUnexpectedKeys(json, PROJECT_KEYS)
		check(json, 'name', isString, 'Must be a string')
		need(json, 'port', isPort, 'Must be a whole number up to 65535')
		need(json, 'experienceId', isNumber, 'Must be a number')
		need(json, 'placeId', isNumber, 'Must be a number')
		check(json, 'collisionGroups', isString, 'Must be a string')
		check(json, 'build', isString, 'Must be a string')
		if (isString(json.build) && !BUILD_EXTENSIONS.includes(path.extname(json.build).toLowerCase())) refuse(json, 'build', yellow('Must point to an RBXL, RBXLX, RBXM, or RBXMX file'))

		for (const key in json.tree) {
			if (key == '$className' || key == '$ignoreUnknownInstances') continue
			if (key.startsWith('$')) refuse(json.tree, key, yellow('Must be inside a service, not directly in'), green('tree'))
			else if (!SERVICES.includes(key)) complain(json.tree, key, yellow('Lync does not know this service; check its spelling'))
		}

		check(json, 'sourcemapEnabled', isObject, 'Must be an object')
		if (isObject(json.sourcemapEnabled)) {
			check(json.sourcemapEnabled, 'RBXM', isBoolean, 'Must be a boolean')
			check(json.sourcemapEnabled, 'RBXMX', isBoolean, 'Must be a boolean')
			checkUnexpectedKeys(json.sourcemapEnabled, [ 'RBXM', 'RBXMX' ])
		}

		checkList('sources', SOURCE_KEYS, (source) => {
			need(source, 'name', isString, 'Must be a string')
			need(source, 'url', isString, 'Must be a string')
			need(source, 'type', value => value == 'GET' || value == 'POST', 'Must be GET or POST')
			need(source, 'headers', isObject, 'Must be an object')
			check(source, 'postData', value => isString(value) || isObject(value), 'Must be a string or an object')
			if ('postData' in source && source.type == 'GET') refuse(source, 'postData', yellow('Cannot use key with GET type'))
			need(source, 'path', isString, 'Must be a string')
		})

		checkList('jobs', JOB_KEYS, (job) => {
			need(job, 'globPath', isString, 'Must be a string')
			need(job, 'on', Array.isArray, 'Must be an array')
			need(job, 'commandName', isString, 'Must be a string')
			if (!Array.isArray(job.on)) return
			for (const index in job.on) {
				check(job.on, index, isString, 'Must be a string')
				if (isString(job.on[index]) && !JOB_EVENTS.includes(job.on[index])) complain(job.on, index, yellow(`Unexpected event; must be one of ${JOB_EVENTS.join(', ')}`))
			}
		})
	}

	if (!failed) return json
}
