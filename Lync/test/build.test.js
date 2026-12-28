// What `lync build` makes of a project, and what it leaves behind. Run `node --test` in the Lync folder. The second half needs Lune.
const assert = require('assert/strict')
const childProcess = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const LZ4 = require('lz4js')

// Lune would print into the terminal of Lync. Here it prints into a text that the tests can read
const { spawn, spawnSync } = childProcess
let printedByLune = ''
childProcess.spawn = (file, args, options) => {
	const lune = spawn(file, args, { ...options, stdio: 'pipe' })
	for (const stream of [ lune.stdout, lune.stderr ]) stream.on('data', text => { printedByLune += text })
	return lune
}

// The settings lie next to the program, so the program is moved to a folder of its own before they are loaded
const node = process.execPath
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-'))
fs.writeFileSync(path.join(home, 'lync-config.json'), '{}')
Object.defineProperty(process, 'execPath', { value: path.join(home, 'lync') })
process.on('exit', () => {
	process.chdir(os.tmpdir()) // Windows does not remove the folder that a program is in
	fs.rmSync(home, { force: true, recursive: true })
})

const { build } = require('../build.js')
const { CONFIG } = require('../config.js')
const { createLive } = require('../live.js')
const { createMapper } = require('../mapper.js')
const { withholdErrors } = require('../output.js')
const { createServer } = require('../server.js')
const RBXM = require('../sourcemap/rbxm.js')
const { generateSourcemap } = require('../sourcemap/sourcemap.js')

const LUNE = CONFIG.Path_Lune

test('the output file', { skip: process.platform == 'win32' }, async (t) => {
	const output = path.join(home, 'out', 'Game.rbxl')
	const lune = path.join(home, 'lune')
	const read = () => fs.readFileSync(output, 'utf8')
	const job = (problems = []) => ({ port: 1, mapping: { info: { Name: 'Test' }, tree: {}, problems }, project: {}, outputArg: output })
	/** Puts a script in the place of Lune. It finds what build.js wrote for Lune in `job`. */
	const useLune = (script) => {
		fs.writeFileSync(lune, `#!/usr/bin/env node\nconst fs = require('fs'), job = JSON.parse(fs.readFileSync(process.argv[4]))\n${script}\n`, { mode: 0o755 })
		CONFIG.Path_Lune = lune
	}
	const onlyOutputIsLeft = () => assert.deepEqual(fs.readdirSync(path.dirname(output)), [ 'Game.rbxl' ])

	await t.test('is written when Lune succeeds', async () => {
		useLune(`fs.writeFileSync(job.Output, 'first')`)
		assert.equal(await build(job()), 0)
		assert.equal(read(), 'first')
		onlyOutputIsLeft()
	})

	await t.test('stays as it is when anything fails', async () => {
		for (const script of [ `fs.writeFileSync(job.Output, 'half'); process.exit(3)`, `fs.writeFileSync(job.Output, 'half'); process.kill(process.pid, 'SIGKILL')`, '' ]) {
			useLune(script)
			assert.notEqual(await build(job()), 0)
			assert.equal(read(), 'first')
			onlyOutputIsLeft()
		}
		CONFIG.Path_Lune = path.join(home, 'not-there')
		assert.equal(await build(job()), 1)
		assert.equal(read(), 'first')
	})

	await t.test('is not even begun when something could not be mapped', async () => {
		useLune(`fs.writeFileSync(${JSON.stringify(path.join(home, 'started'))}, '')`)
		assert.equal(await build(job([ { message: 'gone', fatal: true } ])), 1)
		assert.ok(!fs.existsSync(path.join(home, 'started')))
		assert.equal(read(), 'first')
	})

	await t.test('keeps its link and its mode', async () => {
		const elsewhere = path.join(home, 'elsewhere.rbxl')
		fs.renameSync(output, elsewhere)
		fs.symlinkSync(elsewhere, output)
		fs.chmodSync(elsewhere, 0o640)
		useLune(`fs.writeFileSync(job.Output, 'second')`)
		assert.equal(await build(job()), 0)
		assert.ok(fs.lstatSync(output).isSymbolicLink())
		assert.deepEqual([ fs.readFileSync(elsewhere, 'utf8'), fs.statSync(elsewhere).mode & 0o777 ], [ 'second', 0o640 ])

		fs.chmodSync(elsewhere, 0o440)
		assert.equal(await build(job()), 1)
		assert.equal(read(), 'second')
		fs.chmodSync(elsewhere, 0o640)

		useLune(`fs.writeFileSync(job.Output, 'third')`)
		fs.chmodSync(home, 0o555) // Nothing can be put next to the file
		const code = await build(job())
		fs.chmodSync(home, 0o755)
		assert.deepEqual([ code, read() ], [ 0, 'third' ])
	})

	await t.test('is complete when it is large', async () => {
		useLune(`for (let part = 0; part < 40; part++) fs.appendFileSync(job.Output, Buffer.alloc(1 << 20, part + 1))`)
		const large = path.join(home, 'large', 'Game.rbxl')
		assert.equal(await build({ ...job(), outputArg: large }), 0)
		assert.ok(fs.readFileSync(large).equals(Buffer.concat([ ...new Array(40).keys() ].map(part => Buffer.alloc(1 << 20, part + 1)))))
	})

	await t.test('cannot take the place of a folder', async () => {
		useLune(`fs.writeFileSync(${JSON.stringify(path.join(home, 'started'))}, '')`)
		fs.mkdirSync(path.join(home, 'folders', 'Game.rbxl'), { recursive: true })
		assert.equal(await build({ ...job(), outputArg: path.join(home, 'folders', 'Game.rbxl') }), 1)
		assert.deepEqual([ fs.readdirSync(path.join(home, 'folders')), fs.existsSync(path.join(home, 'started')) ], [ [ 'Game.rbxl' ], false ])
	})

	await t.test('stays as it is when Lync is stopped, and Lune stops as well', async () => {
		const pidFile = path.join(home, 'pid')
		useLune(`fs.writeFileSync(job.Output, 'half'); fs.writeFileSync('${pidFile}.new', process.pid + ' ' + process.argv[3]); fs.renameSync('${pidFile}.new', '${pidFile}'); setInterval(() => {}, 1000)`)
		const script = path.join(home, 'lync.js')
		fs.writeFileSync(script, `
			Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(process.execPath)} })
			process.on('SIGTERM', () => process.exit(143))
			require(${JSON.stringify(require.resolve('../config.js'))}).CONFIG.Path_Lune = ${JSON.stringify(lune)}
			require(${JSON.stringify(require.resolve('../build.js'))}).build(${JSON.stringify(job())})
		`)
		const lync = spawn(node, [ script ], { stdio: 'ignore' })
		for (let tries = 0; tries < 500 && !fs.existsSync(pidFile); tries++) await new Promise(resolve => setTimeout(resolve, 20))
		const [ , pid, buildScript ] = /^(\d+) (.*)$/s.exec(fs.readFileSync(pidFile, 'utf8'))
		lync.kill('SIGTERM')
		assert.equal(await new Promise(resolve => lync.on('exit', resolve)), 143)
		assert.ok(!fs.existsSync(path.dirname(buildScript)))
		assert.equal(read(), 'third')
		onlyOutputIsLeft()
		const isRunning = () => { try { return process.kill(pid, 0) } catch (err) { return err.code != 'ESRCH' } }
		for (let tries = 0; tries < 500 && isRunning(); tries++) await new Promise(resolve => setTimeout(resolve, 20))
		assert.ok(!isRunning())
	})
})

const u32 = (number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(number); return bytes }
const text = value => Buffer.concat([ u32(value.length), Buffer.from(value) ])

/** A binary model file. Each chunk is a name and the parts of its contents. `pack` returns what stands in the file for these, when they are not there as they are. */
function modelFile(chunks, pack) {
	return Buffer.concat([ Buffer.from('<roblox!\x89\xff\r\n\x1a\n\0\0', 'latin1'), u32(1), u32(1), Buffer.alloc(8), ...chunks.flatMap(([ name, ...parts ]) => {
		const contents = Buffer.concat(parts)
		const packed = pack?.(contents)
		return [ Buffer.from(name), u32(packed ? packed.length : 0), u32(contents.length), u32(0), packed || contents ]
	}) ])
}

test('models in the sourcemap', async (t) => {
	// Instances have numbers. A file holds the difference to the one before, doubled, and one less for those below zero
	const referents = (...numbers) => Buffer.from([ ...new Array(numbers.length * 3).fill(0), ...numbers.map((number, index) => {
		const difference = number - (numbers[index - 1] ?? 0)
		return difference < 0 ? -2 * difference - 1 : 2 * difference
	}) ])
	const shop = (pack, children = [ 0, 1 ], parents = [ -1, 0 ]) => modelFile([
		[ 'INST', u32(0), text('Folder'), Buffer.from([ 0 ]), u32(2), referents(0, 1) ],
		[ 'PROP', u32(0), text('Name'), Buffer.from([ 1 ]), text('Shop'), text('Shelf') ],
		[ 'PRNT', Buffer.from([ 0 ]), u32(children.length), referents(...children), referents(...parents) ],
		[ 'END\0', Buffer.from('</roblox>') ]
	], pack)
	const read = (model) => {
		const root = { className: '', children: [] }
		RBXM.fill(root, model)
		return root
	}

	const packings = {
		'as they are': undefined,
		'packed with LZ4': contents => Buffer.from([ ...contents.length < 15 ? [ contents.length << 4 ] : [ 0xF0, contents.length - 15 ], ...contents ]),
		'packed with ZSTD': contents => Buffer.from([ 0x28, 0xB5, 0x2F, 0xFD, 0x20, contents.length, 1 | contents.length << 3 & 0xFF, contents.length >> 5, 0, ...contents ])
	}
	for (const name in packings) await t.test(name, () => {
		const model = shop(packings[name])
		assert.deepEqual(read(model).children.map(child => [ child.name, child.className, child.children ]), [ [ 'Shelf', 'Folder', [] ] ])

		for (let length = 0; length < model.length; length++) assert.throws(() => read(model.subarray(0, length)), `cut off after ${length} bytes`)
		for (let start = 32; start < model.length; start += 16 + (model.readUInt32LE(start + 4) || model.readUInt32LE(start + 8))) {
			for (const position of [ start + 4, start + 8 ]) for (const number of [ model.readUInt32LE(position) + 1, 0x7FFFFFFF, 0xFFFFFFFF ]) {
				const damaged = Buffer.from(model)
				damaged.writeUInt32LE(number, position)
				assert.throws(() => read(damaged), `the length at ${position} is ${number}`)
			}
		}
	})

	await t.test('treated as text', () => {
		const contents = shop().toString('latin1')
		for (const damaged of [ Buffer.from(contents.replace(/\r?\n/g, '\r\n'), 'latin1'), Buffer.from(contents.replace(/\r\n/g, '\n'), 'latin1'), Buffer.from(contents) ]) {
			assert.throws(() => read(damaged), /text/)
		}
	})

	await t.test('with impossible parents', () => {
		assert.throws(() => read(shop(undefined, [ 0, 1 ], [ -1, 5 ])), /damaged/)
		assert.throws(() => read(shop(undefined, [ 0, 5 ], [ -1, 0 ])), /damaged/)
		assert.throws(() => read(shop(undefined, [ 0, 1, 0 ], [ 1, 0, -1 ])), /damaged/) // Each is inside of the other one
	})

	await t.test('a damaged one is named, and all others are there', () => {
		process.chdir(fs.mkdtempSync(path.join(home, 'project-')))
		fs.writeFileSync('Damaged.rbxm', shop().subarray(0, 100))
		fs.writeFileSync('Shop.rbxm', shop())
		const tree = { 'tree/ReplicatedStorage': { Type: 'Instance', ClassName: 'ReplicatedStorage' } }
		for (const name of [ 'Damaged', 'Shop' ]) tree[`tree/ReplicatedStorage/${name}`] = { Type: 'Model', Path: `${name}.rbxm`, Hash: name }
		const { result, errors } = withholdErrors(() => generateSourcemap('default.project.json', { tree, project: {}, info: { Name: 'Test' } }))
		assert.deepEqual([ result, errors.length ], [ true, 1 ])
		const [ storage ] = JSON.parse(fs.readFileSync('sourcemap.json', 'utf8')).children
		process.chdir(home)
		assert.match(errors[0], /Damaged\.rbxm[^]*The file is damaged/)
		assert.deepEqual(storage.children.map(({ name, children }) => [ name, children.length ]), [ [ 'Damaged', 0 ], [ 'Shop', 1 ] ])
	})
})

/**
 * Builds a project the way index.js does.
 * @param {string} output The name of the file to build
 * @param {Object} tree
 * @param {Object} files
 * @returns {Promise<{ code: number, bytes: Buffer?, errors: string[] }>} `errors` are the lines about mistakes, without the colors
 */
async function buildProject(output, tree, files = {}) {
	const folder = fs.mkdtempSync(path.join(home, 'project-'))
	files = { 'default.project.json': { name: 'Test', port: 0, experienceId: 1, placeId: 2, tree }, ...files }
	for (const name in files) {
		fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
		fs.writeFileSync(path.join(folder, name), typeof files[name] == 'string' || Buffer.isBuffer(files[name]) ? files[name] : JSON.stringify(files[name]))
	}
	process.chdir(folder)
	const mapper = createMapper({ projectFile: 'default.project.json', resolvePackage: async () => ({ error: 'offline' }) })
	const live = createLive({ mapper, version: 'Test', projectFile: 'default.project.json', mode: 'build', debug: false, sourcemap: false, jobCommands: {}, configPath: '' })
	const server = createServer({ live, mode: 'build', configPath: '' })
	const mapping = await live.refresh()
	const port = await server.listen(0, '127.0.0.1')
	server.setReady()
	CONFIG.Path_Lune = LUNE
	printedByLune = ''
	const code = await build({ port, mapping, project: mapping.project, outputArg: path.join(folder, output) })
	const errors = [ ...printedByLune.replace(/\x1b\[\d+m/g, '').matchAll(/^Build error: (.*)$/gm) ].map(([ , message ]) => message)
	server.close()
	process.chdir(home)
	const file = path.join(folder, output)
	return { code, bytes: fs.existsSync(file) ? fs.readFileSync(file) : undefined, errors }
}

/** The properties of the object with a name in an XML place, as text */
function xmlProperties(bytes, name) {
	return bytes.toString().split('<Properties>').map(text => text.split('</Properties>')[0]).find(text => text.includes(`<string name="Name">${name}</string>`)).replace(/\s*\n\s*/g, '')
}

/** A model file with one Frame. Written by hand, because Lune cannot set everything that Studio writes. Each property is a name, a type, and a value. */
function frameModel(...properties) {
	return modelFile([
		[ 'INST', u32(0), text('Frame'), Buffer.from([ 0 ]), u32(1), u32(0) ],
		[ 'PROP', u32(0), text('Name'), Buffer.from([ 1 ]), text('Frame') ],
		...properties.map(([ name, type, value ]) => [ 'PROP', u32(0), text(name), Buffer.from([ type ]), value ]),
		[ 'PRNT', Buffer.from([ 0 ]), u32(1), u32(0), Buffer.from([ 0, 0, 0, 1 ]) ],
		[ 'END\0', Buffer.from('</roblox>') ]
	])
}

/** A NumberSequence with keypoints at these times */
const sequence = (...times) => `NumberSequence.new({ ${times.map(time => `NumberSequenceKeypoint.new(${time}, 1)`)} })`
/** So many times at equal distances from 0 to 1 */
const evenTimes = count => [ ...new Array(count).keys() ].map(index => index / (count - 1))

/** The bytes of a property for all instances of a class that a binary place holds */
function column(bytes, name) {
	for (let start = 32; start < bytes.length;) {
		const [ compressed, length ] = [ bytes.readUInt32LE(start + 4), bytes.readUInt32LE(start + 8) ]
		const data = Buffer.alloc(length)
		if (compressed == 0) bytes.copy(data, 0, start + 16)
		else LZ4.decompressBlock(bytes.subarray(start + 16, start + 16 + compressed), data, 0, compressed, 0)
		const end = 8 + data.readUInt32LE(4)
		if (bytes.toString('latin1', start, start + 4) == 'PROP' && data.toString('latin1', 8, end) == name) return data.subarray(end + 1)
		start += 16 + (compressed || length)
	}
}

test('what the file holds', { skip: spawnSync(LUNE, [ '--version' ]).status != 0 && 'Lune is not installed' }, async (t) => {
	await t.test('properties and attributes', async () => {
		const { code, bytes } = await buildProject('Out.rbxlx', {
			Workspace: {
				Brick: { $className: 'Part', $properties: { Position: [ 'Vector3.new(1, 2, 3)' ], Orientation: [ 'Vector3.new(0, 90, 0)' ], Material: 'Neon' } },
				Ids: { $className: 'Folder', $attributes: { Owner: 7212834455, Level: 3, Size: [ 'Vector3.one' ] } }
			},
			StarterGui: { Hud: {
				$className: 'ScreenGui',
				Title: { $className: 'TextLabel', $properties: { Font: [ 'Enum.Font.GothamBold' ] } },
				Fade: { $className: 'UIGradient', $properties: { Color: [ 'ColorSequence.new({ ColorSequenceKeypoint.new(0, Color3.new(1, 0, 0)), ColorSequenceKeypoint.new(1, Color3.new(0, 0, 1)) })' ] } }
			} },
			ServerScriptService: { $path: 'src' }
		}, { 'src/Off.luau': '--@script:server\n--@disabled\nprint("runs only when switched on")', 'src/Ünicode 100%.txt': 'text' })
		assert.equal(code, 0)

		const [ , ...frame ] = xmlProperties(bytes, 'Brick').match(/name="CFrame"><X>(.*?)<\/X><Y>(.*?)<\/Y><Z>(.*?)<\/Z><R00>(.*?)<\/R00><R01>.*?<\/R01><R02>(.*?)<\/R02>/)
		assert.deepEqual(frame.map(number => Math.round(Number(number) * 1000) / 1000 + 0), [ 1, 2, 3, 0, 1 ])
		assert.match(xmlProperties(bytes, 'Brick'), /<token name="Material">288</)
		assert.match(xmlProperties(bytes, 'Title'), /name="FontFace">.*GothamSSm.*<Weight>700</)
		assert.match(xmlProperties(bytes, 'Fade'), /name="Color">0 1 0 0 0 1 0 0 1 0/)
		assert.match(xmlProperties(bytes, 'Off'), /<bool name="Disabled">true</)
		assert.match(xmlProperties(bytes, 'Ünicode 100%'), /name="Value">text</)

		const attributes = Buffer.from(xmlProperties(bytes, 'Ids').match(/name="AttributesSerialize"><!\[CDATA\[(.*?)\]\]>/)[1], 'base64')
		const owner = Buffer.from('Owner\x06........', 'latin1')
		owner.writeDoubleLE(7212834455, 6)
		assert.equal(attributes.readUInt32LE(0), 3)
		assert.ok(attributes.includes(owner) && attributes.includes('Level') && attributes.includes('Size'))
	})

	await t.test('values that Lune computes in another way than Studio', async () => {
		const { code, bytes } = await buildProject('Out.rbxlx', { Workspace: {
			Camera: { $properties: { CFrame: [ 'CFrame.lookAt(Vector3.new(0, 50, 50), Vector3.zero)' ] } },
			Down: { $className: 'Part', $properties: { CFrame: [ 'CFrame.new(Vector3.new(0, 5, 0), Vector3.new(0, 0, 0))' ] } },
			Force: { $className: 'BodyVelocity', $properties: { MaxForce: [ 'Vector3.new(math.huge, 0, 0)' ] } },
			Fade: { $className: 'UIGradient', $properties: { Transparency: [ 'NumberSequence.new{ NumberSequenceKeypoint.new(0, 0), NumberSequenceKeypoint.new(1, 1) }' ] } },
			Steps: { $className: 'ParticleEmitter', $properties: { Transparency: [ sequence(0, 0.5, 0.5, 1) ], Size: [ sequence(...evenTimes(20)) ], Lifetime: [ 'NumberRange.new(5)' ] } },
			Sign: { $className: 'TextLabel', $properties: { FontFace: [ 'Font.fromId(12187365364)' ], LayoutOrder: 2.7 } },
			Third: { $className: 'IntValue', $properties: { Value: [ '200 / 3' ] } },
			Debt: { $className: 'IntValue', $properties: { Value: -2.5 } },
			Nobody: { $className: 'ObjectValue', $properties: { Value: [ 'nil' ] } },
			Unmapped: { $className: 'ObjectValue', $properties: { Value: [ 'game.ServerStorage' ] } }
		} })
		assert.equal(code, 0)
		const rotationOf = name => [ ...xmlProperties(bytes, name).match(/name="CFrame">(.*?)<\/CoordinateFrame>/)[1].matchAll(/<R\d\d>(.*?)<\/R/g) ].map(([ , number ]) => Math.round(Number(number) * 1000) / 1000 + 0)
		assert.deepEqual(rotationOf('Camera'), [ 1, 0, 0, 0, 0.707, 0.707, 0, -0.707, 0.707 ])
		assert.deepEqual(rotationOf('Down'), [ 0, 1, 0, 0, 0, 1, 1, 0, 0 ])
		assert.ok(Number(xmlProperties(bytes, 'Force').match(/name="MaxForce"><X>(.*?)<\/X>/)[1]) > 1e38)
		assert.match(xmlProperties(bytes, 'Fade'), /name="Transparency">0 0 0 1 1 0/)
		assert.match(xmlProperties(bytes, 'Steps'), /name="Lifetime">5 5 .*name="Transparency">0 1 0 0\.5 1 0 0\.5 1 0 1 1 0/)
		assert.match(xmlProperties(bytes, 'Sign'), /name="FontFace">.*rbxassetid:\/\/12187365364.*name="LayoutOrder">3</)
		assert.match(xmlProperties(bytes, 'Third'), /name="Value">67</)
		assert.match(xmlProperties(bytes, 'Debt'), /name="Value">-3</)
		assert.match(xmlProperties(bytes, 'Nobody'), /<Ref name="Value">null</)
		const [ , storage ] = bytes.toString().match(/<Item class="ServerStorage" referent="(\w+)"/)
		assert.ok(xmlProperties(bytes, 'Unmapped').includes(`<Ref name="Value">${storage}<`))
	})

	await t.test('older models get the default of a newer property', async () => {
		const { code, bytes } = await buildProject('Out.rbxl', { StarterGui: { $path: 'src' } }, { 'src/New.rbxm': frameModel([ 'Sink', 0x12, Buffer.from([ 0, 0, 0, 2 ]) ]), 'src/Old.rbxm': frameModel(), 'src/Json.model.json': { className: 'Frame' } })
		assert.equal(code, 0)
		assert.deepEqual([ ...column(bytes, 'Sink').subarray(9) ].sort(), [ 0, 0, 2 ])
		assert.deepEqual([ ...column(bytes, 'Sink').subarray(0, 9) ], [ 0, 0, 0, 0, 0, 0, 0, 0, 0 ])
	})

	await t.test('a property under its old and its new name', async () => {
		const { bytes } = await buildProject('Out.rbxl', {
			SoundService: { A: { $className: 'Sound', $properties: { MaxDistance: 50 } }, B: { $className: 'Sound', $properties: { RollOffMaxDistance: 60 } } },
			ReplicatedStorage: {
				C: { $className: 'Decal', $properties: { Texture: 'rbxassetid://1' } },
				D: { $className: 'Decal', $properties: { ColorMap: 'rbxassetid://2' } },
				E: { $className: 'Decal', $properties: { ColorMapContent: [ 'Content.fromUri("rbxassetid://3")' ] } }
			}
		})
		// The numbers 50 (42480000) and 60 (42700000), each turned by one bit, because the file puts the sign last
		assert.deepEqual([ ...column(bytes, 'xmlRead_MaxDistance_3') ].sort(), [ 0x84, 0x90, 0, 0, 0x84, 0xE0, 0, 0 ].sort())
		assert.deepEqual(column(bytes, 'TextureContent').toString('latin1').match(/rbxassetid:\/\/\d/g).sort(), [ 1, 2, 3 ].map(id => `rbxassetid://${id}`))
	})

	await t.test('models from before and after Roblox renamed a link, and a setting for one of them', async () => {
		// Studio opens no file with both names. A link of today is a kind for each object, the links, and two empty lists of objects
		const link = id => [ 0x22, Buffer.concat([ Buffer.from([ 0, 0, 0, 2 ]), u32(1), text(`rbxassetid://${id}`), u32(0), u32(0) ]) ]
		const model = (className, name, [ type, value ]) => modelFile([
			[ 'INST', u32(0), text(className), Buffer.from([ 0 ]), u32(1), Buffer.alloc(4) ],
			[ 'PROP', u32(0), text(name), Buffer.from([ type ]), value ],
			[ 'PRNT', Buffer.from([ 0 ]), u32(1), Buffer.alloc(4), Buffer.from([ 0, 0, 0, 1 ]) ],
			[ 'END\0', Buffer.from('</roblox>') ]
		])
		const { code, bytes } = await buildProject('Out.rbxl', { ReplicatedStorage: { $path: 'src' } }, {
			'src/Old.rbxm': model('Pants', 'PantsTemplate', [ 0x01, text('rbxassetid://1') ]),
			'src/New.rbxm': model('Pants', 'PantsTemplateContent', link(2)),
			'src/Set.rbxm': model('Pants', 'PantsTemplateContent', link(3)),
			'src/Set.meta.json': { properties: { PantsTemplate: 'rbxassetid://4' } },
			'src/Bare.rbxm': model('Pants', 'PantsTemplateContent', link(9)),
			'src/Bare.meta.json': { properties: { PantsTemplate: '' } },
			'src/OldBody.rbxm': model('CharacterMesh', 'OverlayTextureId', [ 0x1B, Buffer.from([ 0, 0, 0, 0, 0, 0, 0, 10 ]) ]), // 5, twice as large
			'src/NewBody.rbxm': model('CharacterMesh', 'OverlayTextureContent', link(6)),
			'src/SetBody.rbxm': model('CharacterMesh', 'OverlayTextureContent', link(7)),
			'src/SetBody.meta.json': { properties: { OverlayTextureId: 8 } }
		})
		assert.equal(code, 0)
		const linksOf = name => column(bytes, name)?.toString('latin1').match(/rbxassetid:\/\/\d/g).map(uri => uri.at(-1)).sort().join(' ')
		assert.deepEqual([ 'PantsTemplate', 'PantsTemplateContent', 'OverlayTextureId', 'OverlayTextureContent' ].map(linksOf), [ undefined, '1 2 4', undefined, '5 6 8' ])
	})

	await t.test('a model that cannot be read, with files of its own', async () => {
		const { code, bytes, errors } = await buildProject('Out.rbxl', { ReplicatedStorage: { $path: 'src' } }, { 'src/Ship.rbxm': '<<<<<<< a merge conflict', 'src/Ship/Captain.luau': 'return 1', 'src/Ship/Deck/Cook.luau': 'return 2' })
		assert.deepEqual([ code, bytes, errors.length ], [ 1, undefined, 1 ]) // only the reason, and not that the files have no place now
		assert.match(errors[0], /Ship\.rbxm/)
	})

	await t.test('the lighting is that of the project', async () => {
		// Without these two Studio takes the place for an old one, and changes the lighting when it opens it
		const MARK = 'RBX_LightingTechnologyUnifiedMigration\x03\x01'
		const lightingOf = async (Lighting) => {
			const { code, bytes } = await buildProject('Out.rbxl', { Lighting })
			return [ code, column(bytes, 'Technology')?.at(-1), column(bytes, 'AttributesSerialize')?.includes(MARK) ?? false ]
		}
		assert.deepEqual(await lightingOf({ $properties: { LightingStyle: [ 'Enum.LightingStyle.Realistic' ] }, $attributes: { Night: false } }), [ 0, 5, true ])
		assert.deepEqual(await lightingOf({ $properties: { Brightness: 2 } }), [ 0, 5, true ])
		assert.deepEqual(await lightingOf({ $properties: { Technology: [ 'Enum.Technology.Voxel' ] } }), [ 0, 1, false ]) // it is an old one
	})

	await t.test('settings for the objects of a model file', async () => {
		// The files keep the sound, the color and the corners under other names than the settings
		const item = (className, properties, children = '') => `<Item class="${className}"><Properties><string name="Name">${className}</string>${properties}</Properties>${children}</Item>`
		const corners = [ 'TopLeft', 'TopRight', 'BottomLeft', 'BottomRight' ].map((corner, index) => `<UDim name="${corner}Radius"><S>0</S><O>${index}</O></UDim>`).join('')
		const files = {
			'src/Sound.rbxmx': `<roblox version="4">${item('Sound', '<Content name="AudioContent"><uri>rbxassetid://1</uri></Content><float name="Volume">2</float>')}</roblox>`,
			'src/Sound.meta.json': { properties: { SoundId: 'rbxassetid://2', Volume: 0.5 } }, // 0.5 is the default
			'Boat.rbxmx': `<roblox version="4">${item('Model', '', item('Part', '<Color3uint8 name="Color3uint8">65280</Color3uint8>') + item('UICorner', corners))}</roblox>`
		}
		const tree = { ReplicatedStorage: { $path: 'src' }, Workspace: { Boat: {
			$path: 'Boat.rbxmx',
			Part: { $className: 'Part', $properties: { BrickColor: [ 'BrickColor.new("Bright red")' ] } },
			UICorner: { $className: 'UICorner', $properties: { CornerRadius: [ 'UDim.new(0, 2)' ] } }
		} } }

		const place = await buildProject('Out.rbxl', tree, files)
		assert.match(column(place.bytes, 'AudioContent').toString(), /^[^]*rbxassetid:\/\/2[^]*$/)
		assert.deepEqual([ ...column(place.bytes, 'Color3uint8') ], [ 196, 40, 28 ])

		const { bytes } = await buildProject('Out.rbxlx', tree, files)
		const valuesOf = name => [ ...xmlProperties(bytes, name).matchAll(/<\w+ name="(?!Name)(\w+)">(.*?)<\/(?:Content|float|UDim|Color3uint8)>/g) ].map(([ , property, value ]) => `${property} ${value.replace(/<.*?>/g, ' ').trim()}`)
		assert.deepEqual(valuesOf('Sound'), [ 'AudioContent rbxassetid://2', 'Volume 0.5' ])
		assert.deepEqual(valuesOf('Part'), [ `Color3uint8 ${196 << 16 | 40 << 8 | 28}` ])
		assert.deepEqual(valuesOf('UICorner'), [ 'BottomLeft', 'BottomRight', 'TopLeft', 'TopRight' ].map(corner => `${corner}Radius 0  2`))
	})

	await t.test('what goes into one of several objects with the same name, and an object that refers to itself', async () => {
		const item = (className, name, contents = '') => `<Item class="${className}" referent="${name}"><Properties><string name="Name">${name}</string></Properties>${contents}</Item>`
		const seat = item('Model', 'Seat', item('Part', 'Belt'))
		const button = `<Item class="TextButton" referent="RBX1"><Properties><string name="Name">Close</string><Ref name="NextSelectionLeft">RBX1</Ref></Properties></Item>`
		const { bytes } = await buildProject('Out.rbxlx', {
			ReplicatedStorage: { Car: { $path: 'Car.rbxmx', Seat: { $path: 'Racing.rbxmx', Belt: { Buckle: { $className: 'Folder' } } } } },
			StarterGui: { Close: { $path: 'Close.rbxmx', $properties: { Text: 'X' } } }
		}, { 'Car.rbxmx': `<roblox version="4">${item('Model', 'Car', seat + seat)}</roblox>`, 'Racing.rbxmx': `<roblox version="4">${item('Model', 'Racing', item('Part', 'Belt') + item('Part', 'Cushion'))}</roblox>`,
			'Close.rbxmx': `<roblox version="4">${button}</roblox>` })
		const place = bytes.toString('utf8')
		const names = place.replace(/<(\/?)Item\b[^>]*>|<string name="Name">([^<]*)<\/string>|[^<]+|</g, (_, end, name) => name ?? (end == undefined ? '' : end ? ')' : '('))
		assert.match(names, /\(Car\(Seat\(Belt\)\)\(Seat\(Cushion\)\(Belt\(Buckle\)\)\)\)/)
		assert.match(place, /<Item class="TextButton" referent="(\w+)">(?:(?!<\/Item>)[^])*<Ref name="NextSelectionLeft">\1<\/Ref>/)
	})

	await t.test('attributes for a model whose own ones Lune cannot change', async () => {
		const withAttribute = (name, type, value) => frameModel([ 'AttributesSerialize', 0x01, text(Buffer.concat([ u32(1), text(name), Buffer.from([ type ]), value ])) ])
		const files = { 'Imported.rbxm': withAttribute('RBX_ReimportId', 0x02, text('a7df')), 'Newer.rbxm': withAttribute('Link', 0x30, u32(7)) }
		const { code, bytes } = await buildProject('Out.rbxlx', { StarterGui: { Imported: { $path: 'Imported.rbxm', $attributes: { Price: 500, Size: [ 'Vector3.one' ] } }, Newer: { $path: 'Newer.rbxm' } } }, files)
		assert.equal(code, 0)
		const [ imported, newer ] = [ 'Imported', 'Newer' ].map(name => Buffer.from(xmlProperties(bytes, name).match(/name="AttributesSerialize">(?:<!\[CDATA\[)?([\w+/=]*)/)[1], 'base64').toString('latin1'))
		assert.deepEqual([ 'RBX_ReimportId', 'a7df', 'Price', 'Size' ].filter(part => !imported.includes(part)), [])
		assert.ok(newer.includes('Link'))

		const { errors } = await buildProject('Out.rbxlx', { StarterGui: { Imported: { $path: 'Imported.rbxm', $attributes: { Owner: 7212834455, Reach: [ 'Vector3.new(math.huge, 1, 1)' ] } }, Newer: { $path: 'Newer.rbxm', $attributes: { Price: 1 } } } }, files)
		assert.deepEqual(errors.map(message => message.match(/"(\w+)" of StarterGui\.(\w+)/).slice(1)).sort(), [ [ 'Owner', 'Imported' ], [ 'Price', 'Newer' ], [ 'Reach', 'Imported' ] ])
	})

	await t.test('two collision groups do not collide as soon as the file says so once', async () => {
		const project = { name: 'Test', port: 0, experienceId: 1, placeId: 2, collisionGroups: 'groups.json', tree: { Workspace: {} } }
		const groups = { Players: { Doors: true, NPC: false }, Doors: { Players: false }, NPC: { Players: true } }
		const { bytes } = await buildProject('Out.rbxlx', undefined, { 'default.project.json': project, 'groups.json': groups })
		const data = Buffer.from(xmlProperties(bytes, 'Workspace').match(/name="CollisionGroupData"><!\[CDATA\[(.*?)\]\]>/)[1], 'base64')
		const built = []
		for (let at = 2; at < data.length; at += 7 + data[at + 6]) built.push({ id: data[at], mask: data.readUInt32LE(at + 2), name: data.toString('utf8', at + 7, at + 7 + data[at + 6]) })
		const apart = built.flatMap(a => built.filter(b => !(a.mask >>> b.id & 1)).map(b => `${a.name} ${b.name}`))
		assert.deepEqual([ built.length, apart.sort() ], [ 4, [ 'Doors Players', 'NPC Players', 'Players Doors', 'Players NPC' ] ])
	})

	await t.test('more collision groups than Roblox allows', async () => {
		const project = { name: 'Test', port: 0, experienceId: 1, placeId: 2, collisionGroups: 'groups.json', tree: { Workspace: {} } }
		const groups = Object.fromEntries([ ...new Array(32).keys() ].map(index => [ `Group ${index}`, {} ]))
		const { code, errors } = await buildProject('Out.rbxl', undefined, { 'default.project.json': project, 'groups.json': groups })
		assert.deepEqual([ code, errors ], [ 1, [ 'groups.json: Roblox allows at most 32 collision groups, and Default is one of them' ] ])
	})

	await t.test('a mistake fails the build', async () => {
		const mistakes = [
			[ 'Part', 'Material', 'Neonn' ],
			[ 'Part', 'BrickColor', [ 'BrickColor.new("Bright rod")' ] ],
			...[ 'Vectr3.new(1, 2, 3)', 'Vector3.new(1, 2', 'Vector3.new(1, 2, 3).X', 'Instance.new("Part")', 'workspace:GetChildren()', 'print(1)', 'Vector3.new(1, 2, 3,)' ].map(value => [ 'Part', 'Size', [ value ] ]),
			...[ [], [ 0 ], [ 0.1, 1 ], [ 0, 0.9 ], [ 0, 0.8, 0.5, 1 ], evenTimes(21) ].map(times => [ 'ParticleEmitter', 'Size', [ sequence(...times) ] ]),
			[ 'ParticleEmitter', 'Color', [ 'ColorSequence.new({ ColorSequenceKeypoint.new(0, Color3.new()), ColorSequenceKeypoint.new(0.9, Color3.new()) })' ] ],
			[ 'ParticleEmitter', 'Lifetime', [ 'NumberRange.new(5, 1)' ] ]
		]
		const objects = Object.fromEntries(mistakes.map(([ $className, property, value ], index) => [ `It${index}`, { $className, $properties: { [property]: value } } ]))
		const { code, bytes, errors } = await buildProject('Out.rbxl', { Lighting: { $properties: { Brightnes: 3 } }, Workspace: { $attributes: { Size: [ 1, 2, 3 ] }, ...objects } })
		assert.deepEqual([ code, bytes ], [ 1, undefined ])
		assert.deepEqual(errors.map(message => message.match(/^Set \w+ "(\w+)" of ([\w.]+)/).slice(1).join(' of ')).sort(),
			[ 'Brightnes of Lighting', 'Size of Workspace', ...mistakes.map(([ , property ], index) => `${property} of Workspace.It${index}`) ].sort())
	})

	await t.test('objects that nobody can create, unless Studio makes them itself', async () => {
		const { code, bytes } = await buildProject('Out.rbxlx', {
			Workspace: { Terrain: {} },
			StarterPlayer: { StarterPlayerScripts: {}, StarterCharacterScripts: {} },
			TextChatService: { ChatWindowConfiguration: {} },
			CoreGuiConfiguration: { PlayerListConfiguration: { $className: 'PlayerListConfiguration' } }
		})
		assert.equal(code, 0)
		for (const name of [ 'Terrain', 'StarterPlayerScripts', 'StarterCharacterScripts', 'ChatWindowConfiguration', 'PlayerListConfiguration' ]) assert.ok(bytes.includes(`<Item class="${name}"`), name)

		const { errors } = await buildProject('Out.rbxl', { ReplicatedStorage: { $path: 'src', Lamp: { $className: 'Light' }, Twice: { $className: 'Players' } } }, {
			'src/Mood.rbxmx': '<roblox version="4"><Item class="Lighting"><Properties><string name="Name">Lighting</string></Properties></Item></roblox>',
			'src/Tree.model.json': { children: [ { name: 'Base', className: 'BasePart' } ] }
		})
		assert.equal(errors.length, 4)
		assert.match(errors.join('\n'), /Lamp .*"Light"[^]*Mood\.rbxmx.*service Lighting[^]*"Base".*Tree\.model\.json.*"BasePart"[^]*Twice .*"Players"/)
	})

	await t.test('of something that cannot be made, only the reason is printed, and nothing about what is inside', async () => {
		const { errors } = await buildProject('Out.rbxl', { ReplicatedStorage: {
			Shop: { $className: 'Foldr', Items: { $className: 'Folder', Hats: { $className: 'Folder' } }, Code: { $path: 'src' } },
			Boat: { $path: 'Boat.rbxm', Seats: { $className: 'Folder' } }
		} }, { 'src/A.luau': 'return 1', 'Boat.rbxm': 'damaged' })
		assert.equal(errors.length, 2)
		assert.match(errors.join('\n'), /Boat\.rbxm[^]*Shop[^]*Foldr/)
	})

	await t.test('a file that cannot be used fails the build, an empty one does not', async () => {
		const tree = { ReplicatedStorage: { $path: 'src' } }
		assert.equal((await buildProject('Out.rbxl', tree, { 'src/Empty.luau': '', 'src/Empty.txt': '' })).code, 0)
		const { code, errors } = await buildProject('Out.rbxl', tree, { 'src/Broken.json': '{', 'src/Latin.luau': Buffer.from('-- gr\xfcn', 'latin1') })
		assert.deepEqual([ code, errors.map(message => message.split(':')[0]) ], [ 1, [ 'src/Broken.json', 'src/Latin.luau' ] ])
	})

	await t.test('text that XML cannot hold', async () => {
		const files = { 'src/Ansi.luau': 'print("\x1b[31mred")' }
		assert.equal((await buildProject('Out.rbxlx', { ReplicatedStorage: { $path: 'src' } }, files)).code, 1)
		assert.equal((await buildProject('Out.rbxl', { ReplicatedStorage: { $path: 'src' } }, files)).code, 0)
	})
})
