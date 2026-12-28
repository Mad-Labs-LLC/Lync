// What the clients of the server rely on: the plugin in Studio and `lync build`. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const crypto = require('crypto')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { sourceHash } = require('../hash.js')
const { createLive } = require('../live.js')
const { createMapper } = require('../mapper.js')
const { createServer } = require('../server.js')

const FILES = {
	'default.project.json': JSON.stringify({
		name: 'Test', port: 0, experienceId: 1, placeId: 2, collisionGroups: 'groups.json',
		tree: { ReplicatedStorage: { Shared: { $path: 'src' } } }
	}),
	'groups.json': '{"Default":{"Default":true}}',
	'secret.txt': 'not part of the project',
	'src/A.lua': 'return 1\n',
	'src/Windows.lua': '\ufeffreturn 1\r\n-- end\r\n',
	'src/日本 %20.json': '{"a":[1,2]}',
	'src/Broken.json': '{ oops',
	'src/Tree.model.json': '{"className":"Model"}',
	'src/Model.rbxm': Buffer.from([ 1, 13, 10, 0, 255 ]),
	'src/Text.rbxmx': '<roblox/>'
}
if (process.platform != 'win32') FILES['src/Back\\slash.lua'] = 'return "a name may contain one there"\n'

/** Changes into a project folder of its own and serves it. */
async function serveProject(files = FILES) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-'))
	for (const name in files) {
		fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
		fs.writeFileSync(path.join(folder, name), files[name])
	}
	process.chdir(folder)
	const mapper = createMapper({ projectFile: 'default.project.json', resolvePackage: async () => ({ error: 'offline' }) })
	const live = createLive({ mapper, version: 'Test', projectFile: 'default.project.json', mode: 'serve', debug: false, sourcemap: false, jobCommands: {}, configPath: '' })
	const server = createServer({ live, mode: 'serve', configPath: '' })
	const port = await server.listen(0, '127.0.0.1')
	const ask = (type, headers = {}, body, parameters = {}) => new Promise((resolve, reject) => {
		const url = '/?' + Object.entries(parameters).map(([ name, value ]) => `${name}=${encodeURIComponent(value)}`).join('&')
		const req = http.request({ port, host: '127.0.0.1', path: url, agent: false, method: body == undefined ? 'GET' : 'POST', headers: { Key: 'me', Type: type, ...headers } }, (res) => {
			const parts = []
			res.on('data', part => parts.push(part))
			res.on('end', () => {
				const bytes = Buffer.concat(parts)
				resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString(), get json() { return JSON.parse(bytes) } })
			})
		})
		req.on('error', reject)
		req.end(body)
	})
	const end = () => {
		server.close()
		process.chdir(os.tmpdir())
		fs.rmSync(folder, { force: true, recursive: true })
	}
	return { live, server, port, ask, end }
}

/** Splits a batch response into { hash, bytes }, or undefined for files that were not sent. */
function readBatch(bytes) {
	const files = []
	for (let offset = 0; offset < bytes.length;) {
		const length = bytes.readUInt32LE(offset)
		offset += 4
		if (length == 0xFFFFFFFF) {
			files.push(undefined)
			continue
		}
		const [ h1, h2 ] = [ bytes.readUInt32LE(offset), bytes.readUInt32LE(offset + 4) ].map(number => number.toString(16).padStart(8, '0'))
		files.push({ hash: `${length}:${h1}:${h2}`, bytes: bytes.subarray(offset + 8, offset + 8 + length) })
		offset += 8 + length
	}
	return files
}

test('protocol', async (t) => {
	const { live, server, port, ask, end } = await serveProject()
	const save = (file, contents, parameters) => ask('ReverseSync', {}, contents, { Path: file, Project: live.projectId, ...parameters })
	const read = file => fs.readFileSync(file, 'utf8')

	await t.test('answers 503 until the map is there', async () => {
		assert.equal((await ask('ProjectInfo')).status, 503)
		assert.equal((await ask('Map')).status, 503)
		await live.refresh()
		server.setReady()
		assert.equal((await ask('ProjectInfo')).status, 200)
	})

	await t.test('ProjectInfo needs no key', async () => {
		const info = (await ask('ProjectInfo', { Key: 'nobody' })).json
		assert.deepEqual(info, { Version: 'Test', Name: 'Test', ExperienceId: 1, PlaceId: 2, SessionId: live.sessionId, ProjectId: live.projectId })
		const projectFile = path.join(fs.realpathSync('.'), 'default.project.json')
		assert.equal(live.projectId, crypto.createHash('sha1').update(projectFile).digest('hex').slice(0, 16))
	})

	await t.test('Map', async () => {
		const { info, tree } = (await ask('Map')).json
		assert.deepEqual(info, {
			Version: 'Test', Name: 'Test', SessionId: live.sessionId, ProjectId: live.projectId, Revision: 0, ExperienceId: 1, PlaceId: 2, Debug: false,
			CollisionGroupsFile: 'groups.json', CollisionGroups: { Default: { Default: true } }, Git: null
		})
		assert.equal(tree['tree/ReplicatedStorage/Shared/A'].Hash, sourceHash(Buffer.from('return 1\n')))
		assert.equal(tree['tree/ReplicatedStorage/Shared/Windows'].Hash, sourceHash(Buffer.from('return 1\n-- end\n')))
		assert.equal(tree['tree/ReplicatedStorage/Shared/Model'].Hash, sourceHash(FILES['src/Model.rbxm']))
		assert.ok(tree['tree/ReplicatedStorage/Shared/日本 %20'].Stamp)
	})

	await t.test('only the first key is served, and another one does not end the server', async () => {
		for (const Key of [ 'other', '' ]) {
			const answer = await ask('Map', { Key })
			assert.equal(answer.status, 403)
			assert.ok(answer.text)
		}
		assert.equal((await ask('Map')).status, 200)
	})

	await t.test('SourceBatch', async () => {
		const names = [ 'src/A.lua', 'src/Windows.lua', 'src/Model.rbxm', 'src/日本 %20.json', 'src/Broken.json', 'secret.txt', '../x.lua', 'src', '' ]
		const get = async files => readBatch((await ask('SourceBatch', {}, JSON.stringify(files.map(name => [ name, { '.lua': 'Lua', '.rbxm': 'Model' }[path.extname(name)] || 'JSON' ])))).bytes)
		const [ a, windows, model, data, ...others ] = await get(names)
		assert.equal(a.bytes.toString(), 'return 1\n')
		assert.equal(windows.bytes.toString(), 'return 1\n-- end\n')
		assert.deepEqual(model.bytes, FILES['src/Model.rbxm'])
		assert.match(data.bytes.toString(), /^return \{/)
		for (const file of [ a, windows, model, data ]) assert.equal(file.hash, sourceHash(file.bytes))
		assert.deepEqual(others, new Array(5).fill(undefined))
		if (process.platform != 'win32') assert.equal((await get([ 'src/Back\\slash.lua' ]))[0].bytes.toString(), FILES['src/Back\\slash.lua'])
		for (const body of [ 'nonsense', '{}', '["src/A.lua"]', JSON.stringify(new Array(257).fill([ 'src/A.lua', 'Lua' ])) ]) assert.equal((await ask('SourceBatch', {}, body)).status, 400)
	})

	await t.test('a JSON model with a mistake is not sent, and nobody is told to ask for it again', async () => {
		const [ session, revision ] = [ live.sessionId, String(live.revision()) ]
		const tree = JSON.stringify(live.tree())
		for (const text of [ '{ "className": ', '{ "properties": { "Size": [ "1", "2" ] } }' ]) {
			fs.writeFileSync('src/Tree.model.json', text)
			for (let attempt = 0; attempt < 2; attempt++) {
				assert.deepEqual(readBatch((await ask('SourceBatch', {}, '[["src/Tree.model.json","JsonModel"]]')).bytes), [ undefined ])
				await live.refresh()
			}
			assert.deepEqual((await ask('ModifiedSince', { Session: session, Revision: revision })).json.Changes, {})
			assert.equal(JSON.stringify(live.tree()), tree)
		}
		fs.writeFileSync('src/Tree.model.json', FILES['src/Tree.model.json'])
		await live.refresh()
		assert.equal(readBatch((await ask('SourceBatch', {}, '[["src/Tree.model.json","JsonModel"]]')).bytes)[0].bytes.toString(), FILES['src/Tree.model.json'])
	})

	await t.test('plugins from before Alpha 32 are told to restart Studio', async () => {
		for (const type of [ 'Resume', 'Modified', 'Source' ]) {
			const answer = await ask(type)
			assert.equal(answer.status, 409)
			assert.match(answer.text, /close and reopen Studio/)
		}
	})

	await t.test('ModifiedSince belongs to a session', async () => {
		assert.deepEqual((await ask('ModifiedSince', { Session: live.sessionId, Revision: '0' })).json, { Revision: 0, Changes: {}, CollisionGroupsFile: 'groups.json', Git: null })
		for (const headers of [ { Session: 'earlier', Revision: '0' }, { Session: live.sessionId, Revision: '1' }, { Session: live.sessionId } ]) assert.equal((await ask('ModifiedSince', headers)).status, 409)
	})

	await t.test('ReverseSync writes the file and answers with its hash', async () => {
		const first = await save('src/A.lua', 'return 2\n', { BaseHash: sourceHash(Buffer.from('return 1\n')) })
		assert.deepEqual([ first.status, first.json, read('src/A.lua') ], [ 200, { Hash: sourceHash(Buffer.from('return 2\n')) }, 'return 2\n' ])
		const second = await save('src/A.lua', 'return 3\n', { BaseHash: first.json.Hash })
		assert.deepEqual([ second.status, read('src/A.lua') ], [ 200, 'return 3\n' ])

		const windows = await save('src/Windows.lua', 'return 2\n-- end\n', { BaseHash: sourceHash(Buffer.from('return 1\n-- end\n')) })
		assert.deepEqual([ windows.json.Hash, read('src/Windows.lua') ], [ sourceHash(Buffer.from('return 2\n-- end\n')), '\ufeffreturn 2\r\n-- end\r\n' ])

		const bytes = Buffer.from([ 0, 13, 10, 10, 200 ])
		assert.equal((await save('src/Model.rbxm', bytes)).json.Hash, sourceHash(bytes))
		assert.deepEqual(fs.readFileSync('src/Model.rbxm'), bytes)
	})

	await t.test('ReverseSync refuses what it must not write', async () => {
		fs.writeFileSync('src/A.lua', 'return "changed on disk"\n')
		const stale = { BaseHash: sourceHash(Buffer.from('return 3\n')) }
		const conflict = await save('src/A.lua', 'return 4\n', stale)
		assert.deepEqual([ conflict.status, conflict.headers['x-lync-conflict'], read('src/A.lua') ], [ 409, '1', 'return "changed on disk"\n' ])
		assert.equal((await save('src/A.lua', 'return 4\n', { ...stale, Force: '1' })).status, 200)
		assert.equal(read('src/A.lua'), 'return 4\n')

		const other = await save('src/A.lua', 'return 5\n', { Project: '0123456789abcdef' })
		assert.deepEqual([ other.status, other.headers['x-lync-conflict'], read('src/A.lua') ], [ 409, undefined, 'return 4\n' ])
		assert.equal((await save('secret.txt', 'x')).status, 404)
		assert.equal((await save('src/New.lua', 'x')).status, 404)
		assert.equal((await save('src/Text.rbxmx', 'x')).status, 415)
		assert.deepEqual([ read('secret.txt'), read('src/Text.rbxmx') ], [ FILES['secret.txt'], FILES['src/Text.rbxmx'] ])
	})

	await t.test('ReverseSync writes what a plugin from before Alpha 32 sends', async () => {
		assert.equal((await ask('ReverseSync', { Path: 'src/A.lua' }, 'return "older"\n')).status, 200)
		assert.equal(read('src/A.lua'), 'return "older"\n')
	})

	await t.test('ReverseSync leaves the kind of file alone', { skip: process.platform == 'win32' }, async () => {
		fs.renameSync('src/A.lua', 'elsewhere.lua')
		fs.symlinkSync('../elsewhere.lua', 'src/A.lua')
		fs.chmodSync('elsewhere.lua', 0o640)
		assert.equal((await save('src/A.lua', 'return 6\n')).status, 200)
		assert.ok(fs.lstatSync('src/A.lua').isSymbolicLink())
		assert.deepEqual([ read('elsewhere.lua'), fs.statSync('elsewhere.lua').mode & 0o777 ], [ 'return 6\n', 0o640 ])

		fs.chmodSync('elsewhere.lua', 0o440)
		assert.equal((await save('src/A.lua', 'return 7\n')).status, 500)
		assert.equal(read('elsewhere.lua'), 'return 6\n')
		assert.deepEqual(fs.readdirSync('src').filter(name => name.includes('lync')), [])
	})

	await t.test('ReverseSync does not call a file deleted that cannot be reached', { skip: process.platform == 'win32' || process.getuid() == 0 }, async () => {
		const parameters = { BaseHash: sourceHash(Buffer.from('return 2\n-- end\n')) }
		fs.chmodSync('src', 0)
		const answers = [ await save('src/Windows.lua', 'return 8\n', parameters), await save('src/Windows.lua', 'return 8\n', { Force: '1' }), await save('src/Unknown.lua', 'return 8\n') ]
		fs.chmodSync('src', 0o755)
		for (const { status, text } of answers) {
			assert.equal(status, 500)
			assert.match(text, /cannot be reached.*nothing was saved/)
		}
		assert.equal((await save('src/Windows.lua', 'return 2\n-- end\n', parameters)).status, 200)
	})

	await t.test('a Save that is cut off changes nothing', async () => {
		const socket = net.connect(port, '127.0.0.1')
		await new Promise(resolve => socket.on('connect', resolve))
		socket.write('POST /?Path=src%2FWindows.lua HTTP/1.1\r\nHost: x\r\nKey: me\r\nType: ReverseSync\r\nContent-Length: 1000\r\n\r\nhalf')
		await new Promise(resolve => setTimeout(resolve, 100))
		socket.destroy()
		await new Promise(resolve => setTimeout(resolve, 100))
		assert.equal(read('src/Windows.lua'), '\ufeffreturn 2\r\n-- end\r\n')
		assert.equal((await ask('Map')).status, 200)
	})

	end()
})

test('NewFile', async (t) => {
	const { live, server, ask, end } = await serveProject({
		'default.project.json': JSON.stringify({
			name: 'Test', port: 1, experienceId: 1, placeId: 2, globIgnorePaths: [ '**/*.draft.rbxm' ],
			tree: { Workspace: { $path: 'map', Spawn: { $className: 'Folder' } }, ReplicatedStorage: { Package: { $path: '.lync-packages/acme/v1' }, Again: { $path: 'map/Props' }, Script: { $path: 'one' } } }
		}),
		'map/Tower.rbxm': 'tower',
		'map/Data.json': '{}',
		'map/Props/Bench.rbxm': 'bench',
		'map/notes.md': 'not a file for Lync',
		'one/init.luau': 'return 1',
		'elsewhere/A.rbxm': 'a',
		'.lync-packages/acme/v1/A.luau': 'return 1'
	})
	await live.refresh()
	server.setReady()
	const create = (Folder, Name, Extension, contents = 'new', parameters) => ask('NewFile', {}, contents, { Folder, Name, Extension, Project: live.projectId, ...parameters })
	const read = file => fs.readFileSync(file, 'utf8')
	const everything = () => fs.readdirSync('.', { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? fs.readdirSync(entry.name).map(name => `${entry.name}/${name}`) : entry.name)

	await t.test('makes the file, and the next look at the changes has it', async () => {
		const revision = String(live.revision())
		const model = await create('map', 'Boat', 'rbxm', Buffer.from([ 0, 13, 10, 200 ]))
		assert.deepEqual([ model.status, model.json ], [ 200, { Hash: sourceHash(Buffer.from([ 0, 13, 10, 200 ])) } ])
		assert.deepEqual(fs.readFileSync('map/Boat.rbxm'), Buffer.from([ 0, 13, 10, 200 ]))
		const script = await create('map/Props', 'Main', 'luau', '--@script:server\nprint(1)')
		assert.deepEqual([ script.status, read('map/Props/Main.luau') ], [ 200, '--@script:server\nprint(1)' ])
		const { Changes } = (await ask('ModifiedSince', { Session: live.sessionId, Revision: revision })).json
		assert.deepEqual(Object.keys(Changes).sort(), [ 'tree/ReplicatedStorage/Again/Main', 'tree/Workspace/Boat', 'tree/Workspace/Props/Main' ])
		assert.deepEqual([ Changes['tree/Workspace/Boat'].Path, Changes['tree/Workspace/Boat'].Hash ], [ 'map/Boat.rbxm', model.json.Hash ])
		assert.deepEqual([ Changes['tree/Workspace/Props/Main'].Context, Changes['tree/Workspace/Props/Main'].Hash ], [ 'Server', script.json.Hash ])
	})

	await t.test('every name that a file can have', async () => {
		for (const name of [ 'Model', 'Boat.v2', '50% & more + 1 = ü', '日本', '.hidden', 'console', 'x'.repeat(200) ]) {
			assert.equal((await create('map', name, 'rbxm')).status, 200, name)
			assert.equal(live.tree()[`tree/Workspace/${name}`].Path, `map/${name}.rbxm`)
		}
	})

	await t.test('never over something that is there', async () => {
		const before = everything()
		for (const [ name, extension ] of [ [ 'Tower', 'rbxm' ], [ 'tOWER', 'rbxm' ], [ 'Tower', 'luau' ], [ 'Data', 'rbxm' ], [ 'props', 'rbxm' ], [ 'Spawn', 'rbxm' ] ]) {
			const { status, text } = await create('map', name, extension)
			assert.equal(status, 409, name)
			assert.match(text, /already has something called.*Rename/)
		}
		fs.writeFileSync('map/Fresh.rbxm', 'made just now')
		assert.equal((await create('map', 'Fresh', 'rbxm')).status, 409)
		assert.deepEqual([ read('map/Tower.rbxm'), read('map/Fresh.rbxm') ], [ 'tower', 'made just now' ])
		fs.rmSync('map/Fresh.rbxm')
		assert.deepEqual(everything(), before)
	})

	await t.test('two at the same moment: one gets the file', async () => {
		const answers = await Promise.all([ create('map', 'Twice', 'rbxm', 'first'), create('map', 'Twice', 'rbxm', 'second') ])
		assert.deepEqual(answers.map(({ status }) => status).sort(), [ 200, 409 ])
		assert.equal(read('map/Twice.rbxm'), answers[0].status == 200 ? 'first' : 'second')
	})

	await t.test('refuses names that no file can have everywhere, or that mean something else', async () => {
		const before = everything()
		for (const name of [ '', ' ', 'a/b', '..\\b', '../b', 'a:b', 'a?', 'a*', '"a"', '<a>', 'a|b', 'a\nb', 'a\0', '\uFFFD', 'a.', ' a', 'a ', 'con', 'NUL', 'com1.x', 'init', 'Init', 'map.init', 'a.meta', 'a.project', 'default.project', 'a.model', 'a.excel', 'ä'.repeat(101) ]) {
			const { status, text } = await create('map', name, 'rbxm')
			assert.equal(status, 422, JSON.stringify(name))
			assert.match(text, /nothing was saved. Rename the object first$/)
		}
		const ignored = await create('map', 'Boat.draft', 'rbxm')
		assert.deepEqual([ ignored.status, /globIgnorePaths/.test(ignored.text) ], [ 409, true ])
		assert.equal((await create('map', '._Boat', 'rbxm')).status, 409)
		assert.deepEqual(everything(), before)
	})

	await t.test('only in folders of the project', async () => {
		const before = everything()
		for (const folder of [ '', '.', '..', 'elsewhere', 'map/', 'map/../map', 'map/Tower.rbxm', 'one', 'nowhere', fs.realpathSync('map') ]) assert.equal((await create(folder, 'A', 'rbxm')).status, 404, folder)
		const inPackage = await create('.lync-packages/acme/v1', 'B', 'luau')
		assert.deepEqual([ inPackage.status, /package/.test(inPackage.text) ], [ 409, true ])
		assert.equal((await create('map', 'A', 'rbxmx')).status, 415)
		assert.equal((await create('map', 'A', 'rbxm', 'x', { Project: '0123456789abcdef' })).status, 409)
		fs.rmSync('map/Props', { recursive: true })
		assert.equal((await create('map/Props', 'A', 'rbxm')).status, 404)
		assert.deepEqual(everything(), before.filter(name => name != 'map/Props'))
	})

	await t.test('says so when the folder is write-protected', { skip: process.platform == 'win32' || process.getuid() == 0 }, async () => {
		fs.chmodSync('map', 0o555)
		const { status, text } = await create('map', 'Locked', 'rbxm')
		fs.chmodSync('map', 0o755)
		assert.deepEqual([ status, text ], [ 500, 'The file is write-protected' ])
		assert.deepEqual(fs.readdirSync('map').filter(name => name.includes('Locked')), [])
	})

	end()
})

test('listening', async (t) => {
	const reaches = (port, host) => new Promise((resolve) => {
		const socket = net.connect({ port, host })
		socket.on('connect', () => { socket.destroy(); resolve(true) }).on('error', () => resolve(false))
	})
	const hasIPv6 = Object.values(os.networkInterfaces()).flat().some(({ address }) => address == '::1')
	const network = Object.values(os.networkInterfaces()).flat().find(({ family, internal }) => !internal && (family == 'IPv4' || family == 4))
	const listen = async (port, bindHost, mode = 'serve') => {
		const server = createServer({ live: {}, mode, configPath: 'lync-config.json' })
		return { port: await server.listen(port, bindHost), close: server.close }
	}

	await t.test('both loopback addresses by default, and nothing else', async () => {
		for (const bindHost of [ '', undefined, 'localhost' ]) {
			const { port, close } = await listen(0, bindHost)
			assert.ok(await reaches(port, '127.0.0.1'))
			assert.equal(await reaches(port, '::1'), hasIPv6)
			if (network) assert.equal(await reaches(port, network.address), false)
			close()
		}
	})

	await t.test('every address or a single one', async () => {
		for (const bindHost of [ '*', '0.0.0.0' ]) {
			const { port, close } = await listen(0, bindHost)
			assert.ok(await reaches(port, '127.0.0.1'))
			if (network) assert.ok(await reaches(port, network.address))
			close()
		}
		const { port, close } = await listen(0, '127.0.0.1')
		assert.equal(await reaches(port, '::1'), false)
		close()
	})

	await t.test('only in a build the server is the one that closes a connection', async () => {
		for (const [ mode, connection ] of [ [ 'serve', 'keep-alive' ], [ 'build', 'close' ] ]) {
			const { port, close } = await listen(0, '127.0.0.1', mode)
			const socket = net.connect(port, '127.0.0.1')
			socket.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n')
			const answer = await new Promise(resolve => socket.once('data', resolve))
			assert.match(answer.toString(), new RegExp(`^Connection: ${connection}\r$`, 'm'))
			socket.destroy()
			close()
		}
	})

	await t.test('says what to change when that is not possible', async () => {
		for (const bindHost of [ '192.0.2.10', 'no such host' ]) await assert.rejects(listen(0, bindHost), new RegExp(`'${bindHost}'.*BindHost.*lync-config\\.json`))
		if (process.platform != 'win32' && process.getuid() != 0) await assert.rejects(listen(1, '127.0.0.1'), /port 1\b.*another port in the project file/)
	})

	await t.test('refuses a port that is in use, however it is used', async () => {
		for (const first of [ undefined, '*', '127.0.0.1', '::1' ]) {
			if (first == '::1' && !hasIPv6) continue
			const { port, close } = await listen(0, first)
			for (const second of [ undefined, '*' ]) await assert.rejects(listen(port, second), new RegExp(`${port} is already in use`))
			assert.ok(await reaches(port, first == '::1' ? '::1' : '127.0.0.1')) // The first one goes on
			close()
			;(await listen(port, undefined)).close() // Nothing was left behind
		}
	})
})
