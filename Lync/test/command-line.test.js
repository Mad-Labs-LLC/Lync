// What Lync answers on the command line, and its exit codes.
const assert = require('assert/strict')
const { spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { version } = require('../package.json')

test('command line', async (t) => {
	const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-')))
	const write = (name, contents) => fs.writeFileSync(path.join(folder, name), contents)

	// Makes Node look like the packaged program in that folder
	write('start.js', `
		process.pkg = {}
		Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(path.join(folder, 'lync'))} })
		process.argv.splice(0, 2, process.execPath, 'index.js')
		require(${JSON.stringify(path.resolve(__dirname, '../index.js'))})`)
	const lync = (...args) => {
		const env = { ...process.env, HOME: folder, APPDATA: folder, XDG_CONFIG_HOME: folder }
		const { status, stdout, stderr } = spawnSync(process.execPath, [ path.join(folder, 'start.js'), ...args ], { cwd: folder, env, encoding: 'utf8' })
		return { status, output: (stdout + stderr).replace(/\x1b\[\d+m/g, '') }
	}
	const project = more => JSON.stringify({ port: 1, experienceId: 1, placeId: 1, tree: {}, ...more })

	await t.test('help and version', () => {
		for (const argument of [ undefined, 'help', '--help' ]) {
			const { status, output } = argument ? lync(argument) : lync()
			assert.equal(status, 0)
			assert.match(output, /SERVE/)
		}
		assert.deepEqual(lync('--version'), { status: 0, output: `Alpha ${version.split('.')[1]} (${version})\n` })
	})

	await t.test('only a success ends with 0', () => {
		write('good.project.json', project())
		write('failing.project.json', project({ sources: [ { name: 'X', url: 'nowhere', type: 'GET', headers: {}, path: 'x' } ] }))
		write('invalid.project.json', '{}')
		assert.equal(lync('fetch', 'good.project.json').status, 0)
		for (const [ args, message ] of [
			[ [ 'nonsense' ], /Mode must be HELP, CONFIG, SERVE, OPEN, BUILD, or FETCH/ ],
			[ [ 'build' ], /default\.project\.json.*does not exist/ ],
			[ [ 'build', 'invalid.project.json' ], /invalid\.project\.json.*is invalid/ ],
			[ [ 'fetch', 'failing.project.json' ], /Fetch error/ ]
		]) {
			const { status, output } = lync(...args)
			assert.ok(status > 0, args.join(' '))
			assert.match(output, message)
		}
	})

	await t.test('a typo in the settings is reported, and help works all the same', () => {
		const settings = path.join(folder, 'lync-config.json')
		write('lync-config.json', '{ "Debug": true, }')
		const { status, output } = lync('fetch', 'good.project.json')
		assert.equal(status, 1)
		assert.ok(output.replace(/\\/g, '/').includes(settings.replace(/\\/g, '/')))
		assert.equal(lync('help').status, 0)
	})

	fs.rmSync(folder, { force: true, recursive: true })
})
