const process = require('process')

const drop = '\n └──'
const drop2 = '\n └─┬'
const drop3 = '\n   └──'

/**
 * @param {string} localPath
 * @returns {string} With the slashes of this system
 */
function nativePath(localPath) {
	return process.platform == 'win32' ? localPath.replace(/\//g, '\\') : localPath.replace(/\\/g, '/')
}

/**
 * @param {string} s
 * @returns {string}
 */
module.exports.red = function red(s) {
	return '\x1b[31m' + s + '\x1b[0m'
}

/**
 * @param {string} s
 * @returns {string}
 */
module.exports.yellow = function(s) {
	return '\x1b[33m' + s + '\x1b[0m'
}

/**
 * @param {string} s
 * @param {boolean?} hideQuotes
 * @returns {string}
 */
module.exports.green = function(s, hideQuotes) {
	return hideQuotes && ('\x1b[32m' + s + '\x1b[0m') || ('\x1b[32m\'' + s + '\'\x1b[0m')
}

/**
 * @param {string} s
 * @param {boolean?} hideBrackets
 * @returns {string}
 */
module.exports.cyan = function(s, hideBrackets) {
	return '\x1b[36m' + (hideBrackets ? nativePath(s) : `[${nativePath(s)}]`) + '\x1b[0m'
}

/**
 * @param {Object} from
 * @param {Object} to An object somewhere inside `from`, or `from` itself
 * @returns {string[] | undefined} The keys that lead to it
 */
function findKeys(from, to) {
	if (from == to) return []
	for (const key in from) {
		const keys = typeof from[key] == 'object' && findKeys(from[key], to)
		if (keys) return [ key, ...keys ]
	}
}

/**
 * @param {Object} from
 * @param {Object} to
 * @param {string?} key
 * @returns {string} Where in a JSON file something is, such as 'tree\Workspace\$path'
 */
function keyPath(from, to, key) {
	const keys = findKeys(from, to) || []
	if (key != undefined) keys.push(key)
	return keys.join('\\')
}

/**
 * @param {string} s
 * @returns {string}
 */
module.exports.fileError = function(s) {
	return module.exports.red(`[${nativePath(s)}]`) + module.exports.yellow(drop)
}

/**
 * @param {string} s
 * @param {Object} from
 * @param {Object} to
 * @param {string?} key
 * @returns {string}
 */
module.exports.jsonError = function(s, from, to, key) {
	return module.exports.red(`[${nativePath(s)}]`) + module.exports.yellow(drop2) + ' ' + module.exports.green(keyPath(from, to, key)) + module.exports.yellow(drop3)
}

/**
 * @param {any[]} items
 * @returns {string} The first ten of them
 */
module.exports.shortList = function(items) {
	return items.slice(0, 10).join(', ') + (items.length > 10 ? ', . . .' : '')
}

/**
 * Runs a function that prints errors, and keeps them back for the caller to print when it is time.
 * @param {function(): any} func Must not be asynchronous
 * @returns {{ result: any, errors: string[] }}
 */
module.exports.withholdErrors = function(func) {
	const errors = []
	const print = console.error
	console.error = (...message) => errors.push(message.join(' '))
	try {
		return { result: func(), errors }
	} finally {
		console.error = print
	}
}
