// How the map follows the disk while clients are connected. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { sourceHash } = require('../hash.js')
const { createLive } = require('../live.js')
const { createMapper } = require('../mapper.js')

const folders = []
process.on('exit', () => {
	process.chdir(os.tmpdir())
	for (const folder of folders) fs.rmSync(folder, { force: true, recursive: true })
})

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const remove = file => fs.rmSync(file, { force: true, recursive: true })

/** Writes files into the current folder; objects become JSON. */
function write(files) {
	for (const [ name, contents ] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(name), { recursive: true })
		fs.writeFileSync(name, typeof contents == 'string' ? contents : JSON.stringify(contents))
	}
}

const createTestMapper = () => createMapper({ projectFile: 'default.project.json', resolvePackage: async () => ({ error: 'offline' }) })
const createProject = (tree, more) => ({ name: 'Test', port: 1, experienceId: 1, placeId: 1, tree, ...more })
const SHARED = { ReplicatedStorage: { Shared: { $path: 'src' } } }

/** Changes into a new project folder, maps it, and returns the live map. */
async function follow(files, options) {
	folders.push(fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-')))
	process.chdir(folders[folders.length - 1])
	write({ 'default.project.json': createProject(SHARED), ...files })
	const live = createLive({ mapper: createTestMapper(), version: 'Test', projectFile: 'default.project.json', mode: 'serve', debug: false, sourcemap: false, jobCommands: {}, configPath: '', ...options })
	await live.refresh()
	return live
}

/** Collects what is printed as an error while `func` runs. */
async function errorsOf(func) {
	const errors = []
	const print = console.error
	console.error = (...message) => errors.push(message.join(' '))
	try {
		await func()
	} finally {
		console.error = print
	}
	return errors
}

test('changes', async () => {
	const live = await follow({ 'src/A.lua': 'return 1', 'src/B.lua': 'return 2', 'src/Mod/init.lua': 'return 3', 'src/Mod/Part.lua': 'return 4' })
	const changedNames = since => Object.entries(live.changesSince(since)).map(([ key, entry ]) => (entry ? '+' : '-') + key.slice('tree/ReplicatedStorage/Shared/'.length)).sort()
	assert.deepEqual([ live.revision(), live.changesSince(0) ], [ 0, {} ])

	write({ 'src/A.lua': 'return 10', 'src/C.lua': '' })
	remove('src/B.lua')
	await live.refresh()
	assert.deepEqual([ live.revision(), changedNames(0) ], [ 1, [ '+A', '+C', '-B' ] ])

	write({ 'src/Mod/init.lua': '--@script' }) // Another class, so a new instance, which needs what is inside again
	await live.refresh()
	assert.deepEqual([ live.revision(), changedNames(1) ], [ 2, [ '+Mod', '+Mod/Part' ] ])

	fs.utimesSync('src/A.lua', new Date(), new Date())
	await live.refresh()
	assert.equal(live.revision(), 2)
})

test('what is still being written is not taken over', async () => {
	const live = await follow({ 'src/A.lua': '' })
	const writing = (async () => {
		for (let index = 0; index < 6; index++) {
			write({ [`src/New${index}.lua`]: '' })
			await sleep(60)
		}
	})()
	await sleep(30)
	await live.refresh()
	await writing
	await live.refresh()
	assert.equal(live.revision(), 1)
	assert.equal(Object.keys(live.changesSince(0)).length, 6)
})

test('a file that a client got at the wrong moment is sent again, once it is what the map says', async () => {
	const live = await follow({ 'src/A.json': '1', 'src/B.json': '2' })
	live.checkSent('src/A.json', sourceHash(Buffer.from('1')))
	await live.refresh()
	assert.deepEqual([ live.revision(), live.changesSince(0) ], [ 0, {} ])

	const errors = await errorsOf(async () => {
		fs.renameSync('default.project.json', 'gone')
		live.checkSent('src/A.json', sourceHash(Buffer.from('other')))
		await live.refresh()
		assert.equal(live.revision(), 0) // Nobody knows what belongs into the map now, so asking again would lead to the same
	})
	assert.match(errors.join(), /missing/)
	fs.renameSync('gone', 'default.project.json')
	for (let run = 0; run < 2; run++) {
		await live.refresh()
		assert.deepEqual([ live.revision(), Object.keys(live.changesSince(0)) ], [ 1, [ 'tree/ReplicatedStorage/Shared/A' ] ])
	}
})

test('calls during a run share the next one', async () => {
	const live = await follow({ 'src/A.lua': '' })
	const calls = [ live.refresh() ]
	write({ 'src/B.lua': '' })
	for (let index = 0; index < 5; index++) calls.push(live.refresh())
	assert.equal(new Set(calls).size, 2)
	await calls[5]
	assert.ok('tree/ReplicatedStorage/Shared/B' in live.tree())
})

test('the pause between two runs has a limit, also when the computer sleeps in the middle of a run or its clock is set back', async () => {
	const HOURS = 8 * 60 * 60 * 1000
	const [ steadyNow, dateNow, realTimeout ] = [ performance.now.bind(performance), Date.now, setTimeout ]
	const mapper = createTestMapper()
	for (const [ slept, changed ] of [ [ HOURS, HOURS ], [ 0, -HOURS ] ]) {
		let runs = 0
		const live = await follow({ 'src/A.lua': '' }, { mapper: { map: () => { runs++; return mapper.map() } } })
		const pauses = []
		Object.defineProperty(performance, 'now', { value: () => steadyNow() + runs * slept, configurable: true })
		Date.now = () => dateNow() + runs * changed
		global.setTimeout = (func, pause) => {
			pauses.push(pause)
			return realTimeout(func, 0)
		}
		try {
			live.start()
			while (pauses.length < 4) await new Promise(resolve => realTimeout(resolve, 5))
		} finally {
			live.stop()
			delete performance.now
			Date.now = dateNow
			global.setTimeout = realTimeout
		}
		assert.ok(pauses.every(pause => pause <= 10000), pauses.join())
	}
})

test('large projects are looked at less often, above all when nothing has changed for a while', async () => {
	const realTimeout = setTimeout
	const mapper = createTestMapper()
	const print = console.log
	for (const [ work, quiet, busy ] of [ [ 5, 500, 500 ], [ 25, 750, 500 ], [ 70, 1000, 700 ], [ 300, 3000, 3000 ] ]) {
		let runs = 0
		const live = await follow({ 'src/A.lua': '' }, { mapper: { map: () => { runs++; return mapper.map() } } })
		const pauses = []
		const until = async condition => { while (!condition()) await new Promise(resolve => realTimeout(resolve, 1)) }
		Object.defineProperty(performance, 'now', { value: () => runs * work, configurable: true }) // A clock on which every run takes that long
		global.setTimeout = (func, pause) => {
			if (pause != 120) pauses.push(pause) // Between two looks at the same change
			return realTimeout(func, 0)
		}
		console.log = () => {}
		try {
			live.start()
			await until(() => pauses.length >= 3)
			assert.equal(pauses[pauses.length - 1], quiet - work)
			write({ 'src/B.lua': '' })
			await until(() => live.revision() == 1)
			const count = pauses.length
			await until(() => pauses.length >= count + 2)
			assert.equal(pauses[pauses.length - 1], busy - work)
		} finally {
			live.stop()
			delete performance.now
			global.setTimeout = realTimeout
			console.log = print
		}
	}
})

test('any sequence of changes ends with the map of a fresh start', async () => {
	const live = await follow({ 'src/A/init.lua': '', 'src/A/B.lua': '', 'src/C.lua': '', 'lib/L.lua': '' })
	const client = { ...live.tree() }
	const json = value => JSON.parse(JSON.stringify(value))
	const steps = {
		'a meta file next to a script': () => write({ 'src/C.meta.json': { attributes: { Speed: 1 } } }),
		'a folder is gone': () => fs.renameSync('src', 'elsewhere'),
		'and back': () => fs.renameSync('elsewhere', 'src'),
		'only the case changes': () => fs.renameSync('src/A', 'src/a'),
		'a script and a folder with one name': () => write({ 'src/C/init.lua': '', 'src/C/D.lua': '' }),
		'and a third file with that name': () => write({ 'src/C.txt': '' }),
		'the script goes': () => remove('src/C.lua'),
		'the other one as well': () => remove('src/C.txt'),
		'a project file that is empty at first': () => write({ 'src/a/default.project.json': '' }),
		'and then used': () => write({ 'src/a/default.project.json': { name: 'A', tree: { $path: '../../lib', Extra: { $className: 'Folder' } } } }),
		'the folder with it goes': () => remove('src/a'),
		'the main project file changes': () => write({ 'default.project.json': createProject({ ReplicatedStorage: { $path: 'lib', Shared: { $path: 'src', $clearOnSync: true } } }, { globIgnorePaths: [ '**/D.lua' ] }) }),
		'an init script in a folder it names': () => write({ 'src/init.lua': '' }),
		'a file with the name of one of its instances': () => write({ 'lib/Shared.lua': '' }),
		'which goes again': () => remove('lib/Shared.lua')
	}
	const print = console.error
	console.error = () => {}
	try {
		for (const [ name, step ] of Object.entries(steps)) {
			const revision = live.revision()
			step()
			await live.refresh()
			for (const [ key, entry ] of Object.entries(live.changesSince(revision))) {
				if (entry) client[key] = entry
				else delete client[key]
			}
			const fresh = json((await createTestMapper().map()).tree)
			assert.deepEqual(json(live.tree()), fresh, name)
			assert.deepEqual(json(client), fresh, name)
		}
	} finally {
		console.error = print
	}
})

test('everything else goes on while a package is on its way', async () => {
	const answers = { one: { localPath: 'packages/one' } }
	const resolvePackage = async ({ package: name }, waits) => {
		while (waits && !answers[name]) await sleep(5)
		return answers[name] || {}
	}
	const projectWith = more => ({ 'default.project.json': createProject({ ReplicatedStorage: { $path: 'src', ...more } }) })
	const pack = (name, more) => ({ $path: { package: name, type: 'repo' }, ...more })
	const paths = tree => Object.keys(tree).filter(key => key.startsWith('tree/ReplicatedStorage/')).map(key => key.slice('tree/ReplicatedStorage/'.length)).sort()
	const live = await follow({
		...projectWith({ Kit: pack('one', { Mine: { $path: 'mine' } }) }), 'src/A.lua': '', 'mine/M.lua': '',
		'packages/one/default.project.json': { name: 'One', tree: { $path: 'lib' } }, 'packages/one/lib/init.lua': '', 'packages/one/lib/Old.lua': '', 'packages/two/init.lua': 'return 2', 'packages/two/New.lua': ''
	}, { mapper: createMapper({ projectFile: 'default.project.json', resolvePackage }) })
	const before = paths(live.tree())
	assert.deepEqual(before, [ 'A', 'Kit', 'Kit/Mine', 'Kit/Mine/M', 'Kit/Old' ])
	const lines = []
	const print = console.log
	console.log = (...message) => lines.push(message.join(' ').replace(/\x1b\[\d+m/g, '').replace(/\\/g, '/'))

	// Another version, and a package that was not there before
	write({ ...projectWith({ Kit: pack('two', { Mine: { $path: 'mine' } }), More: pack('more') }), 'src/B.lua': '', 'mine/N.lua': '' })
	await live.refresh()
	assert.deepEqual(paths(live.changesSince(0)), [ 'B', 'Kit/Mine/N' ])
	assert.deepEqual(paths(live.tree()), [ ...before, 'B', 'Kit/Mine/N' ].sort())
	assert.deepEqual(lines.splice(0).sort(), [ 'A [mine/N.lua]', 'A [src/B.lua]', 'M [default.project.json]' ])

	const errors = await errorsOf(async () => {
		Object.assign(answers, { two: { localPath: 'packages/two' }, more: { error: 'no such package' } })
		await live.refresh()
	})
	console.log = print
	assert.deepEqual(lines.sort(), [
		'A [packages/two/New.lua]', 'A [packages/two/init.lua]',
		'Not used any more: [packages/one/default.project.json]', 'Not used any more: [packages/one/lib/Old.lua]', 'Not used any more: [packages/one/lib/init.lua]'
	])
	assert.deepEqual(paths(live.changesSince(1)), [ 'Kit', 'Kit/New', 'Kit/Old', 'More' ])
	assert.deepEqual([ live.tree()['tree/ReplicatedStorage/Kit'].InitParent, live.tree()['tree/ReplicatedStorage/More'].Missing ], [ 'packages/two', true ])
	assert.equal(errors.length, 1)
	assert.match(errors[0], /Failed to download package.*'more'.*no such package/)
})

test('a project file that cannot be used', async () => {
	const live = await follow({ 'src/A.lua': '' })
	const errors = await errorsOf(async () => {
		write({ 'default.project.json': '{ "name": ' })
		await live.refresh()
		write({ 'src/B.lua': '' })
		await live.refresh()
		assert.equal(Object.keys(live.tree()).length, 4) // Goes on with the last one that was valid
		fs.renameSync('default.project.json', 'gone')
		remove('src') // Like a drive that is not there any more
		await live.refresh()
		await live.refresh()
		assert.equal(Object.keys(live.tree()).length, 4)
	})
	assert.equal(errors.length, 2)
	assert.match(errors[0], /Malformed/)
	assert.match(errors[1], /missing/)
})

test('a project keeps its ID however its path is spelled, and two projects never share one', async () => {
	const live = await follow({ 'src/A.lua': '' })
	const folder = process.cwd()
	const idOf = (projectFile) => createLive({ mapper: createTestMapper(), projectFile, mode: 'serve' }).projectId
	const other = path.join(path.dirname(folder), path.basename(folder).toUpperCase())
	if (fs.existsSync('DEFAULT.project.JSON')) {
		assert.equal(idOf('DEFAULT.project.JSON'), live.projectId)
		assert.equal(idOf(path.join(other, 'default.project.json')), live.projectId)
	} else {
		folders.push(other)
		write({ 'DEFAULT.project.JSON': '{}', [path.join(other, 'default.project.json')]: '{}' })
		assert.equal(new Set([ 'default.project.json', 'DEFAULT.project.JSON', path.join(other, 'default.project.json') ].map(idOf)).size, 3)
	}
	assert.equal(live.projectId, crypto.createHash('sha1').update(path.join(fs.realpathSync('.'), 'default.project.json')).digest('hex').slice(0, 16))
})

test('collision groups', async () => {
	const live = await follow({ 'default.project.json': createProject(SHARED, { collisionGroups: 'groups.json' }), 'groups.json': { Cars: { Boats: false } }, 'src/A.lua': '' })
	const complete = { Cars: { Cars: true, Boats: false, Default: true }, Boats: { Cars: false, Boats: true, Default: true }, Default: { Cars: true, Boats: true, Default: true } }
	assert.deepEqual([ live.info().CollisionGroups, live.info().CollisionGroupsFile, live.collisionGroupsSince(0) ], [ complete, 'groups.json', undefined ])
	write({ 'groups.json': {} })
	await live.refresh()
	assert.deepEqual([ live.collisionGroupsSince(0), live.collisionGroupsSince(live.revision()) ], [ { Default: { Default: true } }, undefined ])
})

test('sourcemap.json', async () => {
	const print = console.log
	console.log = () => {}
	const read = () => JSON.parse(fs.readFileSync('sourcemap.json', 'utf8')).children[0].children[0]
	try {
		const live = await follow({ 'src/A.lua': '', 'src/Van.model.json': { className: 'Model', children: [ { className: 'Part' }, {} ] } }, { sourcemap: true })
		assert.deepEqual(read().children.map(({ name, className, children }) => [ name, className, children.map(child => child.name) ]), [ [ 'A', 'ModuleScript', [] ], [ 'Van', 'Model', [ 'Part', 'Folder' ] ] ])

		remove('sourcemap.json')
		write({ 'src/A.lua': 'return 1' })
		await live.refresh()
		await sleep(800)
		assert.ok(!fs.existsSync('sourcemap.json')) // Nothing in it depends on the text of a script

		write({ 'src/Van.model.json': { className: 'Model', children: [ { name: 'Door' } ] }, 'src/B.lua': '' })
		await live.refresh()
		await sleep(800)
		assert.deepEqual(read().children.map(({ name, children }) => [ name, children.map(child => child.name) ]), [ [ 'A', [] ], [ 'B', [] ], [ 'Van', [ 'Door' ] ] ])

		const parts = [ { name: 'Door', children: [ { name: 'Lock' } ] }, { name: 'Seat' } ]
		await follow({ 'src/Van.model.json': { children: parts }, 'src/Van/Door.lua': '', 'src/Van/Door/Lock.lua': '', 'src/Van/Door/Bell.lua': '', 'src/Van/Wheel.lua': '' }, { sourcemap: true })
		const outline = ({ name, filePaths, children }) => [ name, filePaths[0] || '', ...children.map(outline) ]
		assert.deepEqual(outline(read().children[0]), [
			'Van', 'src/Van.model.json', [ 'Door', 'src/Van/Door.lua', [ 'Lock', 'src/Van/Door/Lock.lua' ], [ 'Bell', 'src/Van/Door/Bell.lua' ] ], [ 'Seat', '' ], [ 'Wheel', 'src/Van/Wheel.lua' ]
		])

		await follow({ 'src/A.lua': '', 'src/A/Inside.lua': '' }, { sourcemap: true, mode: 'build' })
		assert.deepEqual(read().children.map(({ name, children }) => [ name, children.map(child => child.name) ]), [ [ 'A', [ 'Inside' ] ] ])
		await follow({ 'src/A.lua': '', 'sourcemap.json': 'of another project' }, { sourcemap: true, mode: 'build' })
		assert.equal(fs.readFileSync('sourcemap.json', 'utf8'), 'of another project')

		const lines = []
		console.log = (...message) => lines.push(message.join(' '))
		const errors = await errorsOf(() => follow({ 'src/A.lua': '', 'sourcemap.json/in-the-way': '' }, { sourcemap: true }))
		assert.equal(errors.length, 1)
		assert.match(errors[0], /Could not write.*sourcemap\.json.*E[A-Z]{3,}:/)
		assert.doesNotMatch([ ...lines, ...errors ].join(), /Generated|\n +at /)
	} finally {
		console.log = print
	}
})
