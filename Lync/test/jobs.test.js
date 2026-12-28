// The commands of a project that wait for its files. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { createJobs } = require('../jobs.js')

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-'))
process.chdir(folder)
process.on('exit', () => {
	process.chdir(os.tmpdir())
	fs.rmSync(folder, { force: true, recursive: true })
})

/** Waits until the commands have done something, at most ten seconds, and then a moment for them to end and for what should not happen. */
async function until(condition) {
	for (const end = Date.now() + 10000; !condition() && Date.now() < end;) await sleep(20)
	await sleep(400)
}

/** For `until`: the commands have written that many lines. */
const hasLines = count => () => count == 0 || fs.existsSync('log') && fs.readFileSync('log', 'utf8').split('\n').length > count

/** Lines of the file that the commands write to, which is emptied. */
function readLog() {
	const lines = fs.existsSync('log') ? fs.readFileSync('log', 'utf8').trim().split('\n') : []
	fs.rmSync('log', { force: true })
	return lines
}

test('jobs', { skip: process.platform == 'win32' }, async (t) => {
	const errors = []
	const print = { log: console.log, error: console.error }
	console.log = () => {}
	console.error = (...message) => errors.push(message.join(' ').replace(/\x1b\[\d+m/g, ''))
	fs.mkdirSync('art/deep', { recursive: true })
	fs.writeFileSync('art/deep/Ship.blend', '1')
	fs.writeFileSync('art/Notes.txt', '1')

	await t.test('run on the events they wait for', async () => {
		const jobs = createJobs({ commands: { start: 'echo start >> log', note: 'echo note >> log', tree: 'echo tree >> log' }, configPath: 'lync-config.json' })
		const list = [
			{ globPath: '/**/*.blend', on: [ 'add', 'change', 'unlink' ], commandName: 'note' },
			{ globPath: './art/*', on: [ 'addDir', 'unlinkDir' ], commandName: 'tree' },
			{ globPath: 'art/**', on: [ 'start' ], commandName: 'start' },
			{ globPath: 'nothing/**', on: [ 'start' ], commandName: 'start' },
			{ globPath: '/', on: [ 'start' ], commandName: 'start' }
		]
		const check = async (change, commands) => {
			change()
			jobs.check(list)
			await until(hasLines(commands.length))
			assert.deepEqual(readLog().sort(), commands)
		}
		await check(() => {}, [ 'start' ])
		await check(() => {}, [])
		await check(() => fs.writeFileSync('art/deep/Ship.blend', '22'), [ 'note' ])
		await check(() => fs.writeFileSync('art/Notes.txt', '22'), [])
		await check(() => fs.mkdirSync('art/more'), [ 'tree' ])
		await check(() => fs.writeFileSync('Boat.blend', '1'), [ 'note' ])
		await check(() => fs.rmSync('art/deep', { recursive: true }), [ 'note', 'tree' ])
	})

	await t.test('run once at a time, and once more for what happens meanwhile', async () => {
		const jobs = createJobs({ commands: { slow: 'echo begin >> log; sleep 0.5; echo end >> log' }, configPath: '' })
		const list = [ { globPath: '*.txt', on: [ 'add' ], commandName: 'slow' } ]
		jobs.check(list)
		for (let index = 0; index < 5; index++) {
			fs.writeFileSync(`${index}.txt`, '')
			jobs.check(list)
		}
		await until(hasLines(4))
		assert.deepEqual(readLog(), [ 'begin', 'end', 'begin', 'end' ])
	})

	await t.test('say when they fail', async () => {
		errors.length = 0
		const jobs = createJobs({ commands: { bad: 'echo "cannot open Ship"; exit 3' }, configPath: 'lync-config.json' })
		jobs.check([ { globPath: 'art/**', on: [ 'start' ], commandName: 'bad' }, { globPath: 'art/**', on: [ 'start' ], commandName: 'unknown' } ])
		await until(() => errors.length == 2)
		assert.equal(errors.length, 2)
		assert.match(errors[0], /lync-config\.json.*\n.*Missing job command 'unknown'/)
		assert.match(errors[1], /'bad' failed \(exit code 3\)\n +cannot open Ship/)
	})

	await t.test('end with Lync, and do not see the mark of the packaged program', async () => {
		process.env.PKG_EXECPATH = '/path/to/lync'
		const jobs = createJobs({ commands: { endless: 'echo "[$PKG_EXECPATH] $$" >> log; sleep 60; echo end >> log' }, configPath: '' })
		jobs.check([ { globPath: 'art/**', on: [ 'start' ], commandName: 'endless' } ])
		let pid;
		const isRunning = () => {
			try {
				return process.kill(pid, 0)
			} catch (err) {
				return false
			}
		}
		try {
			await until(hasLines(1))
			const [ , mark, number ] = readLog()[0].match(/^\[(.*)\] (\d+)$/)
			pid = Number(number)
			assert.deepEqual([ mark, isRunning() ], [ '', true ])
		} finally {
			jobs.stop() // Otherwise this test would wait for the command as well
		}
		await until(() => !isRunning())
		assert.equal(isRunning(), false)
	})

	Object.assign(console, print)
})
