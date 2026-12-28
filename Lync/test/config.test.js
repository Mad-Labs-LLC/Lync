// Where the settings are, and when their file is written.
const assert = require('assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const NAME = 'lync-config.json'
const USER_FOLDER = { win32: 'user/Lync', darwin: 'user/Library/Application Support/Lync' }[process.platform] || 'user/lync'

/** Loads the settings as a program in <folder>/program does, for a user whose home is <folder>/user. */
function load(folder) {
	Object.assign(process.env, { HOME: path.join(folder, 'user'), APPDATA: path.join(folder, 'user'), XDG_CONFIG_HOME: path.join(folder, 'user') })
	Object.defineProperty(process, 'execPath', { value: path.join(folder, 'program', 'lync'), configurable: true })
	delete require.cache[require.resolve('../config.js')]
	return require('../config.js')
}

test('settings', async (t) => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-')))
	let count = 0
	const start = (contents, place = 'program') => {
		const folder = path.join(root, String(++count))
		const file = path.join(folder, place, NAME)
		fs.mkdirSync(path.join(folder, 'program'), { recursive: true })
		if (contents != undefined) {
			fs.mkdirSync(path.dirname(file), { recursive: true })
			fs.writeFileSync(file, contents)
		}
		return { folder, file, config: load(folder) }
	}

	await t.test('without a file they are defaults, and the file belongs to the user', () => {
		const { folder, config } = start()
		const { CONFIG, CONFIG_PATH, DEFAULTS } = config
		assert.deepEqual(CONFIG, DEFAULTS)
		assert.equal(CONFIG_PATH, path.join(folder, USER_FOLDER, NAME))
		assert.ok(!fs.existsSync(CONFIG_PATH))
		config.createConfig()
		assert.deepEqual(JSON.parse(fs.readFileSync(CONFIG_PATH)), {}) // A later version may have other defaults
		assert.deepEqual(fs.readdirSync(path.dirname(CONFIG_PATH)), [ NAME ])
	})

	await t.test('a file next to the program comes first', () => {
		const { folder, file } = start('{"Path_Lune":"beside"}')
		const other = path.join(folder, USER_FOLDER, NAME)
		fs.mkdirSync(path.dirname(other), { recursive: true })
		fs.writeFileSync(other, '{"Path_Lune":"user"}')
		const { CONFIG, CONFIG_PATH } = load(folder)
		assert.deepEqual([ CONFIG.Path_Lune, CONFIG_PATH ], [ 'beside', file ])
	})

	await t.test('storing a value changes nothing else in the file', () => {
		const { file, config } = start('\ufeff{ "Debug": true, "FromLater": [ 1 ] }')
		assert.equal(config.CONFIG.Debug, true)
		config.createConfig()
		assert.equal(fs.readFileSync(file, 'utf8'), '\ufeff{ "Debug": true, "FromLater": [ 1 ] }')
		config.setConfigValue('AutoUpdate_LatestId', 7)
		assert.equal(config.CONFIG.AutoUpdate_LatestId, 7)
		assert.deepEqual(JSON.parse(fs.readFileSync(file)), { Debug: true, FromLater: [ 1 ], AutoUpdate_LatestId: 7 })
		assert.deepEqual(fs.readdirSync(path.dirname(file)), [ NAME ])
	})

	await t.test('a typo is reported and leaves the defaults', () => {
		const { file, config } = start('{ "Debug": true, }', USER_FOLDER)
		assert.match(config.CONFIG_ERROR, /JSON/)
		assert.deepEqual(config.CONFIG, config.DEFAULTS)
		config.setConfigValue('AutoUpdate_LatestId', 7)
		assert.equal(fs.readFileSync(file, 'utf8'), '{ "Debug": true, }')
	})

	await t.test('a value of the wrong kind is reported', () => {
		for (const [ contents, mistake ] of [ [ '{ "BindHost": true }', /'BindHost' must be text/ ], [ '{ "Path_Lune": null }', /'Path_Lune'/ ], [ '{ "JobCommands": [] }', /'JobCommands' must be an object/ ], [ '[]', /object/ ], [ 'null', /object/ ] ]) {
			const { config } = start(contents)
			assert.match(config.CONFIG_ERROR, mistake)
			assert.deepEqual(config.CONFIG, config.DEFAULTS)
		}
	})

	await t.test('a file that cannot be written is no reason to stop', { skip: process.platform == 'win32' || process.getuid() == 0 }, () => {
		const { file, config } = start('{}')
		fs.chmodSync(file, 0o444)
		config.setConfigValue('AutoUpdate_LatestId', 7)
		assert.deepEqual([ config.CONFIG.AutoUpdate_LatestId, fs.readFileSync(file, 'utf8') ], [ 7, '{}' ])
	})

	fs.rmSync(root, { force: true, recursive: true })
})
