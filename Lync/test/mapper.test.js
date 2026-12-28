// What becomes of the files in a project folder. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { sourceHash } = require('../hash.js')
const { createMapper } = require('../mapper.js')
const { withholdErrors } = require('../output.js')

const folders = []
process.on('exit', () => {
	process.chdir(os.tmpdir())
	for (const folder of folders) fs.rmSync(folder, { force: true, recursive: true })
})

/** Writes files into the current folder; objects become JSON. */
function write(files) {
	for (const [ name, contents ] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(name), { recursive: true })
		fs.writeFileSync(name, typeof contents == 'string' || Buffer.isBuffer(contents) ? contents : JSON.stringify(contents))
	}
}

/**
 * Changes into a new project folder. `instances` go into ReplicatedStorage, `more` into the project file. Returns a function that maps the
 * project, with the entries by their paths below ReplicatedStorage, all messages, and those of fatal problems.
 */
function createProject(instances, files, more) {
	folders.push(fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-')))
	process.chdir(folders[folders.length - 1])
	write({ 'default.project.json': { name: 'Test', port: 1, experienceId: 1, placeId: 1, tree: { ReplicatedStorage: instances }, ...more }, ...files })
	const resolvePackage = async ({ package: name }) => fs.existsSync(`packages/${name}`) ? { localPath: `packages/${name}` } : { error: 'offline' }
	const mapper = createMapper({ projectFile: 'default.project.json', resolvePackage })
	return async () => {
		const mapping = await mapper.map()
		const messagesOf = problems => problems.map(({ message }) => message.replace(/\x1b\[\d+m/g, '').replace(/\\/g, '/'))
		const entries = {}
		for (const key in mapping.tree) entries[key.replace(/^tree\/(ReplicatedStorage\/)?/, '')] = JSON.parse(JSON.stringify(mapping.tree[key]))
		return { mapping, entries, messages: messagesOf(mapping.problems), fatal: messagesOf(mapping.problems.filter(({ fatal }) => fatal)) }
	}
}

test('files and folders become instances', async () => {
	const map = createProject({ $path: 'src' }, {
		'src/Module.lua': 'return 1\r\n',
		'src/Server.luau': '\ufeff--!strict\n--@script:server\n',
		'src/Off.lua': '\n--@localscript \n--@disabled\n',
		'src/Kit/Kit.init.lua': 'return 2',
		'src/Kit/Part.lua': 'return 3',
		'src/Folder/Note.lua.txt': 'text',
		'src/Boat.rbxm': Buffer.from([ 1, 2 ]),
		'src/Data.json': '1',
		'src/Conf.yaml': 'a: 1',
		'src/Conf2.toml': 'a = 1',
		'src/Words.csv': 'Key,Source\n',
		'src/Tree.model.json': { className: 'Model' },
		'src/image.png': '',
		'src/._Module.lua': 'left by macOS',
		'src/.git/config.json': '1'
	})
	const { entries, messages, mapping } = await map()
	assert.deepEqual(Object.fromEntries(Object.entries(entries).map(([ key, entry ]) => [ key, entry.ClassName || entry.Context || entry.Type ])), {
		'ReplicatedStorage': 'ReplicatedStorage', 'Module': 'ModuleScript', 'Server': 'Server', 'Off': 'LocalScript', 'Kit': 'ModuleScript', 'Kit/Part': 'ModuleScript', 'Folder': 'Folder',
		'Folder/Note.lua': 'PlainText', 'Boat': 'Model', 'Data': 'JSON', 'Conf': 'YAML', 'Conf2': 'TOML', 'Words': 'Localization', 'Tree': 'JsonModel'
	})
	assert.deepEqual(entries.Module, { Type: 'Lua', Context: 'ModuleScript', Properties: {}, Path: 'src/Module.lua', Size: 10, Hash: sourceHash(Buffer.from('return 1\n')) })
	assert.deepEqual([ entries.Server.Properties, entries.Off.Properties, entries.Kit.InitParent ], [ { Enabled: true }, { Enabled: false }, 'src/Kit' ])
	assert.deepEqual(messages, [])
	assert.deepEqual([ 'src/Boat.rbxm', 'src', 'default.project.json' ].map(file => mapping.files.has(file)), [ true, false, false ])
})

test('settings: the project file goes before directives, and those before the meta file', async () => {
	const settings = { $properties: { A: 'project' }, $attributes: { X: 1 }, $tags: [ 'Project' ], $clearOnSync: true, $className: 'Model' }
	const map = createProject({
		$path: 'src',
		Script: settings,
		Folder: settings,
		Plain: { $path: 'plain', ...settings },
		Child: { $path: 'child', ...settings },
		Pack: { $path: { package: 'pack', type: 'repo' }, ...settings }
	}, {
		'src/Script.lua': '--@script\n--@disabled',
		'src/Script.meta.json': { properties: { A: 'meta', B: 'meta', Enabled: true }, attributes: { Y: 1 }, tags: [ 'Meta' ] },
		'src/Off.lua': '--@script\n--@disabled',
		'src/Off.meta.json': { properties: { Disabled: false } },
		'src/Quiet.lua': '--@script',
		'src/Quiet.meta.json': { properties: { Disabled: true } },
		'src/Folder/init.meta.yaml': 'className: Configuration\ntags: [Meta]\n',
		'src/Boat.rbxm': '',
		'src/Boat.meta.json': { properties: { Color: 1 } },
		'src/Stray.meta.json': '{}',
		'plain/A.lua': '',
		'child/default.project.json': { name: 'C', tree: { $className: 'Tool' } },
		'packages/pack/init.lua': ''
	})
	const { entries, messages } = await map()
	assert.deepEqual(entries.Script.Properties, { A: 'project', B: 'meta', Enabled: false })
	assert.deepEqual([ entries.Off.Properties, entries.Quiet.Properties ], [ { Enabled: false }, { Disabled: true } ]) // Never both names of the switch
	assert.deepEqual([ entries.Script.Attributes, entries.Script.Tags, entries.Script.ClearOnSync, entries.Script.Meta ], [ { X: 1, Y: 1 }, [ 'Meta', 'Project' ], true, 'src/Script.meta.json' ])
	assert.deepEqual([ entries.Folder.ClassName, entries.Folder.Tags, entries.Boat.Properties ], [ 'Model', [ 'Meta', 'Project' ], { Color: 1 } ])
	assert.deepEqual([ entries.Plain.ClassName, entries.Child.ClassName, entries.Pack.Type ], [ 'Model', 'Tool', 'Lua' ]) // $className only counts for plain folders
	for (const name of [ 'Plain', 'Child', 'Pack' ]) assert.deepEqual([ entries[name].Attributes, entries[name].ClearOnSync ], [ { X: 1 }, true ], name)
	assert.equal(messages.length, 2)
	assert.ok(messages.some(message => /Stray\.meta\.json/.test(message)))
	assert.ok(messages.some(message => /src\/Script\.lua.*is used.*'Model'.*is not/.test(message)))
})

test('of Enabled and Disabled, two names of one switch, only the one that counts gets through', async () => {
	const settings = { nothing: undefined, on: { Enabled: true }, off: { Enabled: false }, alsoOn: { Disabled: false }, alsoOff: { Disabled: true } }
	const [ files, instances, wanted ] = [ {}, { $path: 'src' }, {} ]
	for (const meta in settings) for (const project in settings) for (const directive of [ '', '--@disabled' ]) {
		const name = `${meta} ${project} ${directive}`
		files[`src/${name}.lua`] = '--@script\n' + directive
		if (meta != 'nothing') files[`src/${name}.meta.json`] = { properties: settings[meta] }
		if (project != 'nothing') instances[name] = { $properties: settings[project] }
		wanted[name] = settings[project] || directive && { Enabled: false } || settings[meta] || { Enabled: true }
	}
	const { entries } = await createProject({ ...instances, Model: { $path: 'Model.rbxm', $properties: { Enabled: true } } }, { ...files, 'Model.rbxm': '', 'Model.meta.json': { properties: { Disabled: true } } })()
	for (const name in wanted) assert.deepEqual(entries[name].Properties, wanted[name], name)
	assert.deepEqual(entries.Model.Properties, { Enabled: true })
})

test('an unknown directive is named with those that exist, and with what becomes of the file', async () => {
	const map = createProject({ $path: 'src' }, { 'src/A.lua': '--@script:sever\n--@of\nprint()', 'src/B.lua': '--@script\n--@of\n', 'src/C.lua': '--@script:Client\n--@disabled\n' })
	const { entries, messages } = await map()
	assert.deepEqual([ entries.A.Context, entries.B.Context, entries.C.Context, messages.length ], [ 'ModuleScript', 'Legacy', 'Client', 2 ])
	assert.match(messages[0], /src\/A\.lua[^]*'--@script:sever', '--@of'.*--@script:server,.*--@disabled.*becomes a ModuleScript/)
	assert.match(messages[1], /src\/B\.lua[^]*'--@of'.*--@disabled$/)
})

test('endless numbers in meta files get through to the clients, although JSON has none', async () => {
	const map = createProject({ $path: 'src' }, {
		'src/A.rbxm': '',
		'src/A.meta.yaml': 'properties: { MaxForce: .inf }\nattributes: { Low: -.inf, Odd: .nan, Level: 3 }\n',
		'src/B.rbxm': '',
		'src/B.meta.toml': '[properties]\nMaxForce = inf\n'
	})
	const { entries } = await map()
	assert.deepEqual([ entries.A.Properties, entries.B.Properties ], [ { MaxForce: [ 'math.huge' ] }, { MaxForce: [ 'math.huge' ] } ])
	assert.deepEqual(entries.A.Attributes, { Low: [ '-math.huge' ], Odd: [ '0/0' ], Level: 3 })
})

test('one instance from two places', async () => {
	const map = createProject({
		$path: 'src',
		Settings: { $path: 'env/Live.lua' },
		Net: { $path: 'net' },
		Local: { $path: { optional: 'gone' } },
		Model: { $path: 'Model.rbxm', Extra: { $className: 'Folder' } },
		Two: { $path: 'src/Two', $attributes: { X: 1 } },
		Conf: { $className: 'Configuration', Meta: { $path: 'net' } } // This name means something else in the map
	}, {
		'src/Settings.lua': '', 'env/Live.lua': '', 'src/Net/Old.lua': '', 'net/New.lua': '', 'src/Local.lua': '', 'Model.rbxm': '', 'src/Boat/A.lua': '', 'src/Boat.rbxm': '', 'src/Two/init.lua': '', 'src/Two/Two.init.lua': '', 'src/Conf.json': '{}'
	})
	const { entries, messages } = await map()
	assert.deepEqual([ entries.Settings.Path, entries.Local.Path, entries.Two.Path ], [ 'env/Live.lua', 'src/Local.lua', 'src/Two/Two.init.lua' ])
	assert.deepEqual(Object.keys(entries).filter(key => /^(Net|Boat|Model)/.test(key)), [ 'Boat', 'Boat/A', 'Net', 'Net/New', 'Model', 'Model/Extra' ])
	assert.deepEqual([ entries.Boat.Type, entries['Conf/Meta'].Path ], [ 'Model', 'net' ])
	assert.equal(messages.filter(message => message.includes('Collision')).length, 4)
	assert.ok(messages.some(message => /Conf.*src\/Conf\.json.*is used.*'Configuration'.*is not/.test(message)))
	assert.ok(messages.some(message => /Boat.*src\/Boat\.rbxm.*is used.*src\/Boat\].*goes into it/.test(message)))
	assert.ok(messages.some(message => /Settings.*env\/Live\.lua.*is used.*src\/Settings\.lua.*is not/.test(message)))
})

test('what is in a folder goes into a file with its name next to it, however many such files there are', async () => {
	const contents = { '.csv': 'Key,Source\n', '.json': '1', '.lua': '', '.luau': '', '.model.json': '{}', '.rbxm': '', '.rbxmx': '', '.toml': '', '.txt': '', '.yaml': '' }
	const files = {
		'src/Start/init.luau': '', 'src/Start/init.meta.json': '{}', 'src/Start/In.lua': '', 'src/Start.csv': contents['.csv'], 'src/Start.json': '1', 'src/Start.meta.json': '{}',
		'src/Kit/default.project.json': { name: 'K', tree: { $path: 'lib', Out: { $path: 'Out.lua' } } }, 'src/Kit/lib/init.lua': '', 'src/Kit/lib/In.lua': '', 'src/Kit/Out.lua': '', 'src/Kit.lua': '', 'src/Kit.txt': ''
	}
	const wanted = {
		Start: '[src/Start.json] is used, [src/Start/init.luau], [src/Start/init.meta.json], [src/Start.csv], [src/Start.meta.json] are not, and what else is in [src/Start] goes into it',
		Kit: '[src/Kit.txt] is used, [src/Kit/lib/init.lua], [src/Kit.lua] are not, and what else is in [src/Kit] goes into it'
	}
	const endings = Object.keys(contents)
	for (const [ index, first ] of endings.entries()) for (const second of endings.slice(index)) {
		const name = `${index} ${endings.indexOf(second)}`
		Object.assign(files, { [`src/${name}/In.lua`]: '', [`src/${name}${first}`]: contents[first], [`src/${name}${second}`]: contents[second] })
		wanted[name] = `[src/${name}${second}] is used, ${first == second ? '' : `[src/${name}${first}] is not, `}and what is in [src/${name}] goes into it`
	}
	const { entries, messages } = await createProject({ $path: 'src' }, files)()
	for (const name in wanted) {
		assert.ok(wanted[name].startsWith(`[${entries[name].Path}] is used`), name)
		assert.equal(entries[name + '/In'].Path, name == 'Kit' ? 'src/Kit/lib/In.lua' : `src/${name}/In.lua`)
		assert.ok(messages.includes(`Collision on 'ReplicatedStorage/${name}': ${wanted[name]}`), name)
	}
	assert.equal(entries['Kit/Out'].Path, 'src/Kit/Out.lua')
	assert.equal(messages.length, Object.keys(wanted).length)
})

test('an instance of the project file takes the place of all that has its name, and nothing of what it brings is lost', async () => {
	const map = createProject({
		$path: 'src',
		File: { $path: 'src/File.json', $attributes: { X: 1 } }, Folder: { $path: 'src/Folder' }, Other: { $path: 'other' }, Script: { $path: 'src/ScriptOther' },
		Kit: { $path: 'kit' }, Kit2: { $path: 'kit.project.json', $attributes: { X: 1 } }, Kit3: { $path: 'kit3' }, Kit4: { $path: 'kit4' }
	}, {
		...Object.fromEntries([ 'File', 'Folder', 'Other', 'Script', 'Kit', 'Kit2', 'Kit3', 'Kit4' ].flatMap(name => [ [ `src/${name}/In.lua`, '' ], [ `src/${name}.json`, '1' ], [ `src/${name}.lua`, '' ] ])),
		'other/Far.lua': '', 'src/ScriptOther/init.lua': '', 'src/ScriptOther/Far.lua': '',
		'kit/default.project.json': { name: 'K', tree: { $className: 'Tool', Far: { $path: 'Far.lua' } } }, 'kit/Far.lua': '',
		'kit.project.json': { name: 'K', tree: { Far: { $path: 'kit/Far.lua' } } },
		'kit3/default.project.json': { name: 'K', tree: { $path: { optional: 'gone' }, Far: { $path: '../kit/Far.lua' } } },
		'kit4/default.project.json': { name: 'K', tree: { $path: 'lib' } }, 'kit4/lib/init.lua': '', 'kit4/lib/Far.lua': ''
	})
	const { entries, messages } = await map()
	const inside = name => Object.keys(entries).filter(key => key.startsWith(name + '/')).map(key => key.slice(name.length + 1)).join()
	assert.deepEqual([ entries.File.Path, entries.File.Attributes, inside('File') ], [ 'src/File.json', { X: 1 }, 'In' ])
	assert.deepEqual([ entries.Folder.Type, inside('Folder') ], [ 'Instance', 'In' ])
	for (const name of [ 'Other', 'Script', 'Kit', 'Kit2', 'Kit3', 'Kit4' ]) assert.equal(inside(name), 'Far', name)
	assert.deepEqual([ entries.Kit, entries.Kit2 ], [
		{ Type: 'Instance', ClassName: 'Tool', ProjectJson: 'default.project.json' }, { Type: 'Instance', ClassName: 'Folder', ProjectJson: 'default.project.json', Attributes: { X: 1 } }
	])
	const gone = name => `[src/${name}], [src/${name}.json], [src/${name}.lua] are not`
	assert.deepEqual(messages.map(message => message.replace("Collision on 'ReplicatedStorage/", '')).sort(), [
		"File': [src/File.json] is used, [src/File.lua] is not, and what is in [src/File] goes into it", "Folder': [src/Folder] is used, [src/Folder.json], [src/Folder.lua] are not",
		`Kit': [kit/default.project.json] is used, ${gone('Kit')}`, `Kit2': [kit.project.json] is used, ${gone('Kit2')}`,
		`Kit3': [kit3/default.project.json] is used, ${gone('Kit3')}`, `Kit4': [kit4/lib] is used, ${gone('Kit4')}`, `Other': [other] is used, ${gone('Other')}`, `Script': [src/ScriptOther] is used, ${gone('Script')}`
	])
})

test('child projects', async () => {
	const map = createProject({ $path: 'src', Direct: { $path: 'src/Shop.project.json' } }, {
		'src/Kit/default.project.json': {
			name: 'Kit',
			globIgnorePaths: [ '**/*.spec.lua', 'code/tests' ],
			tree: { $path: './code/', Maybe: { $path: { optional: 'maybe' } }, Never: { $path: { optional: 'never' } }, Pack: { $path: { package: 'pack', type: 'repo' } } }
		},
		'src/Kit/code/A.lua': '', 'src/Kit/code/A.spec.lua': '', 'src/Kit/code/tests/T.lua': '', 'src/Kit/maybe/M.lua': '', 'src/B.spec.lua': '', 'packages/pack/P.lua': '',
		'src/Shop.project.json': { name: 'S', tree: { $className: 'Configuration' } },
		'src/Own/default.project.json': { name: 'O', tree: { $path: '.' } }, 'src/Own/O.lua': '',
		'src/Broken/default.project.json': '', 'src/Broken/B.lua': ''
	})
	const { entries, fatal } = await map()
	assert.deepEqual(Object.keys(entries).sort(), [ 'B.spec', 'Broken', 'Broken/B', 'Direct', 'Kit', 'Kit/A', 'Kit/Maybe', 'Kit/Maybe/M', 'Kit/Pack', 'Kit/Pack/P', 'Own', 'Own/O', 'ReplicatedStorage', 'Shop' ])
	assert.equal(fatal.length, 1)
	assert.match(fatal[0], /src\/Broken\/default\.project\.json/)
})

test('ignore patterns', async () => {
	const files = Object.fromEntries([ 'docs/a.lua', 'docs/.hidden/b.lua', 'a,b/c.lua', 'b/d.lua', 'Old (1)/e.lua', 'f.spec.lua' ].map(name => [ 'src/' + name, '' ]))
	const all = Object.keys((await createProject({ $path: 'src' }, files)()).entries)
	const docs = [ 'docs', 'docs/.hidden', 'docs/.hidden/b', 'docs/a' ]
	for (const [ globIgnorePaths, hidden, messageCount ] of [
		[ [ 'src/docs/**' ], docs, 0 ],
		[ [ './src/docs/' ], docs, 0 ],
		[ [ '/src/a,b/**' ], [ 'a,b', 'a,b/c' ], 0 ],
		[ [ 'src/Old (1)/**' ], [ 'Old (1)', 'Old (1)/e' ], 0 ],
		[ [ '!src/b', 'src/{b', '**/*.spec.lua' ], [ 'f.spec' ], 2 ]
	]) {
		const { entries, messages } = await createProject({ $path: 'src' }, files, { globIgnorePaths })()
		assert.deepEqual(all.filter(key => !(key in entries)).sort(), hidden, globIgnorePaths.join())
		assert.equal(messages.length, messageCount, globIgnorePaths.join())
	}
})

test('names in any case and paths in any spelling', async () => {
	const map = createProject({ Shared: { $path: './SRC//Shared/../Shared/' } }, {
		'src/Shared/Mod/Init.LUA': '',
		'src/Shared/Car.lua': '',
		'src/Shared/car.Meta.JSON': { tags: [ 'T' ] },
		'src/Shared/Kit/Default.Project.JSON': { name: 'K', tree: { $className: 'Tool' } }
	})
	const { entries } = await map()
	assert.deepEqual([ entries.Shared.Path, entries['Shared/Mod'].Path, entries['Shared/Car'].Meta, entries['Shared/Kit'].ClassName ], [ 'src/Shared', 'src/Shared/Mod/Init.LUA', 'src/Shared/car.Meta.JSON', 'Tool' ])
})

test('what cannot be mapped is a fatal problem that names the file', async () => {
	const files = {
		'src/A.lua': '',
		'src/A.meta.json': '{',
		'src/B.model.json': '{',
		'src/C.excel.json': { spreadsheet: 'none.xlsx', ref: 'A1', hasHeader: true, numColumnKeys: 0, lastColumnKeyUsesIndices: false },
		'src/D/default.project.json': '{}',
		'a.png': '',
		'groups.json': '{"Default":1}'
	}
	const map = createProject({ $path: 'src', Gone: { $path: 'gone' }, Pack: { $path: { package: 'none', type: 'repo' } }, Picture: { $path: 'a.png' } }, files, { collisionGroups: 'groups.json' })
	const names = [ 'gone', 'none', ...Object.keys(files).filter(name => name != 'src/A.lua') ]
	if (process.platform != 'win32') {
		fs.symlinkSync('nowhere', 'src/Link')
		names.push('src/Link')
	}
	const { fatal, entries } = await map()
	for (const name of names) assert.ok(fatal.some(message => message.includes(name)), name)
	assert.deepEqual(entries.Gone, { Type: 'Instance', ClassName: 'Folder', Path: 'gone', ProjectJson: 'default.project.json' })
})

test('links that lead back are not followed', { skip: process.platform == 'win32' }, async () => {
	const map = createProject({ $path: 'src' }, { 'src/A/a.lua': '', 'src/B/b.lua': '' })
	fs.symlinkSync('.', 'src/self')
	fs.symlinkSync('../B', 'src/A/other')
	fs.symlinkSync('../A', 'src/B/other')
	assert.deepEqual(Object.keys((await map()).entries).sort(), [ 'A', 'A/a', 'A/other', 'A/other/b', 'B', 'B/b', 'B/other', 'B/other/a', 'ReplicatedStorage' ])
})

test('files are read when they change, and a broken one keeps what it held before', async () => {
	const map = createProject({ $path: 'src' }, { 'src/A.lua': 'return 1', 'src/A.meta.json': { tags: [ 'Good' ] }, 'src/B.model.json': { className: 'Model' } })
	const { mapping } = await map()
	const read = new Set()
	const readFileSync = fs.readFileSync
	fs.readFileSync = (file, ...options) => {
		read.add(file)
		return readFileSync(file, ...options)
	}
	try {
		assert.deepEqual((await map()).mapping.tree, mapping.tree)
		assert.equal(read.size, 0)

		write({ 'src/A.meta.json': '{ "tags": [', 'src/B.model.json': '' })
		const broken = await map()
		assert.deepEqual([ broken.mapping.tree, broken.fatal.length ], [ mapping.tree, 2 ])

		write({ 'src/A.meta.json': { tags: [ 'Better' ] } })
		fs.rmSync('src/B.model.json')
		const repaired = await map()
		assert.deepEqual([ repaired.entries.A.Tags, repaired.entries.B, repaired.messages ], [ [ 'Better' ], undefined, [] ])
		assert.deepEqual([ ...read ].sort(), [ 'src/A.meta.json', 'src/B.model.json' ])
	} finally {
		fs.readFileSync = readFileSync
	}
})

test('a folder that cannot be read keeps what was in it', { skip: process.platform == 'win32' || process.getuid() == 0 }, async () => {
	const table = spreadsheet => ({ spreadsheet, ref: 'A1', hasHeader: true, numColumnKeys: 0, lastColumnKeyUsesIndices: false })
	const files = {
		'src/A.lua': 'return 1', 'src/Box/B.lua': 'return 2', 'src/Box/B.meta.json': { tags: [ 'T' ] }, 'src/Box/Deep/C.lua': 'return 3', 'src/Kit/init.lua': '', 'src/Kit/Part.lua': '', 'src/Kit.rbxm': '', 'src/Named/D.lua': '', 'other/E.lua': '', 'other/F.lua': '',
		'src/Child/default.project.json': { name: 'C', tree: { $path: 'in', Far: { $path: '../../far' } } }, 'src/Child/in/G.lua': '', 'far/H.lua': '',
		'src/Pack/default.project.json': { name: 'P', tree: { $className: 'Tool', Inner: { $className: 'Model', In: { $path: 'in' } } } }, 'src/Pack/in/I.lua': '',
		'src/Box/Table.excel.json': table('../../sheets/Book.xlsx'), 'sheets/Book.xlsx': '', 'src/Box/Unused.excel.json': table('../../sheets/Other.xlsx'), 'src/Box/Unused.lua': '', 'sheets/Other.xlsx': ''
	}
	const tree = { $path: 'src', Named: { $className: 'Model', $attributes: { X: 1 } }, Pack: { $attributes: { X: 1 }, Inner: { $attributes: { X: 1 } } }, Into: { $path: 'src/Box/Deep' }, Maybe: { $path: { optional: 'src/Box/B.lua' } }, Other: { $path: 'other' }, Own: { $attributes: { Y: 1 } } }
	const map = createProject(tree, files)
	const before = await map()
	for (const folder of [ 'src/Box', 'src/Box/Deep', 'src/Kit', 'src/Named', 'src/Child', 'src/Child/in', 'src/Pack', 'src/Pack/in', 'src' ]) for (const mode of [ 0o111, 0 ]) {
		fs.chmodSync(folder, mode)
		try {
			for (let run = 0; run < 2; run++) {
				const { mapping, messages } = await map()
				assert.deepEqual(mapping.tree, before.mapping.tree, `${folder} ${mode}`)
				if (mode == 0) assert.deepEqual(new Map([ ...mapping.hashes ].sort()), new Map([ ...before.mapping.hashes ].sort()), folder)
				assert.ok(messages.some(message => message.includes(`[${folder}]`) && message.includes('cannot be read')), messages.join())
				assert.ok(!messages.some(message => message.includes('A.lua')), messages.join()) // Not again for everything inside
			}
			if (folder == 'src' && mode == 0) { // What the project file puts there from elsewhere goes on
				fs.rmSync('other/F.lua')
				write({ 'default.project.json': { name: 'Test', port: 1, experienceId: 1, placeId: 1, tree: { ReplicatedStorage: { ...tree, Own: { $attributes: { Y: 2 } } } } } })
				const { entries, mapping } = await map()
				assert.deepEqual(Object.keys(before.entries).filter(key => !(key in entries)), [ 'Other/F' ])
				assert.deepEqual([ entries.Own.Attributes, mapping.hashes.has('other/F.lua') ], [ { Y: 2 }, false ])
			}
		} finally {
			fs.chmodSync(folder, 0o755)
		}
		const { messages } = await map()
		assert.deepEqual(messages, before.messages, folder)
	}
	fs.rmSync('src/Box', { recursive: true })
	assert.deepEqual(Object.keys((await map()).entries).filter(key => key.startsWith('Box')), [])
})

test('a folder that cannot be read from the beginning is marked, so that clients leave alone what they have of it', { skip: process.platform == 'win32' || process.getuid() == 0 }, async () => {
	const tree = {
		$path: 'src', $clearOnSync: true, Named: { $path: 'far/In', $clearOnSync: true, More: { $className: 'Tool' }, Far: { $path: 'near' } }, Kit: { $path: 'src/Kit', $attributes: { X: 1 } },
		Package: { $path: { package: 'none', type: 'repo' }, $clearOnSync: true, More: { $className: 'Tool' } }
	}
	const files = { 'src/A.lua': '', 'src/Box/B.lua': '', 'src/Box.lua': '', 'src/Kit/init.lua': '', 'src/Kit/Part.lua': '', 'src/Child/default.project.json': { name: 'C', tree: { $path: 'in' } }, 'src/Child/in/D.lua': '', 'far/In/E.lua': '', 'near/F.lua': '' }
	const all = await createProject(tree, files)()
	const more = { Type: 'Instance', ClassName: 'Tool', ProjectJson: 'default.project.json', Missing: true } // Nobody knows whether something with this name is there
	assert.deepEqual([ all.entries['Named/More'].Missing, all.entries['Package/More'] ], [ undefined, more ])
	assert.deepEqual(all.entries.Package, { Type: 'Instance', ClassName: 'Folder', Missing: true, ProjectJson: 'default.project.json' })
	for (const [ folder, name, missing ] of [
		[ 'src/Box', 'Box', { ...all.entries.Box, Missing: true } ],
		[ 'src/Kit', 'Kit', { Type: 'Instance', ClassName: 'Folder', Path: 'src/Kit', Missing: true, ProjectJson: 'default.project.json', Attributes: { X: 1 } } ],
		[ 'src/Child', 'Child', { Type: 'Instance', ClassName: 'Folder', Path: 'src/Child', Missing: true } ],
		[ 'far', 'Named', { Type: 'Instance', ClassName: 'Folder', Path: 'far/In', Missing: true, ProjectJson: 'default.project.json' } ],
		[ 'src', 'ReplicatedStorage', { Type: 'Instance', ClassName: 'ReplicatedStorage', Path: 'src', Missing: true, ProjectJson: 'default.project.json' } ]
	]) {
		const map = createProject(tree, files)
		fs.chmodSync(folder, 0)
		for (let run = 0; run < 2; run++) {
			const { entries, fatal } = await map()
			assert.deepEqual(entries[name], missing)
			const gone = Object.keys(all.entries).filter(key => !(key in entries))
			assert.ok(gone.length > 0 && gone.every(key => name == 'ReplicatedStorage' || key.startsWith(name + '/')), gone.join())
			assert.ok(fatal.some(message => message.includes(`[${folder}`) && message.includes('cannot be read')))
			assert.deepEqual([ entries['Named/More'], entries['Named/Far'].Missing ], [ name == 'Named' ? more : all.entries['Named/More'], undefined ])
		}
		fs.chmodSync(folder, 0o755)
		assert.deepEqual((await map()).entries, all.entries, folder)
	}
})

test('so is the instance of a file that cannot be read from the beginning, and nothing else', { skip: process.platform == 'win32' || process.getuid() == 0 }, async () => {
	const map = createProject({ $path: 'src', $clearOnSync: true, Named: { $path: 'far/N.lua' }, Free: { $path: 'free' } }, {
		'src/Kit/init.lua': '', 'src/Kit/init.meta.json': { clearOnSync: true }, 'src/Kit/Part.lua': '', 'src/Shop.lua': '', 'src/Shop/In.lua': '', 'src/Child/default.project.json': { name: 'C', tree: { $path: 'in' } }, 'src/Child/in/D.lua': '', 'far/N.lua': '', 'free/F.lua': '',
		'src/Late.csv': 'Key,Source\n', 'src/Late.rbxm': '', 'src/Late.txt': '',
		'src/Fleet.rbxm': '', 'src/Fleet/Main.lua': '', 'src/Fleet/Free.lua': '',
		'src/Off.lua': '', 'src/Off.meta.json': { properties: { Enabled: false } }, 'src/Set/init.meta.json': { className: 'Configuration' }, 'src/Note.txt': '', 'src/Note.meta.json': { tags: [ 'T' ] },
		'src/Data/T.excel.json': { spreadsheet: '../../sheets/Book.xlsx', ref: 'A1', hasHeader: true, numColumnKeys: 0, lastColumnKeyUsesIndices: false }, 'sheets/Book.xlsx': ''
	})
	const marked = entries => Object.keys(entries).filter(key => entries[key].Missing).sort()
	const metas = [ 'src/Off.meta.json', 'src/Set/init.meta.json', 'src/Note.meta.json' ] // Without these nobody knows the settings
	const locked = [ 'src/Kit/init.lua', 'src/Shop.lua', 'src/Fleet/Main.lua', 'src/Child/default.project.json', 'far/N.lua', 'sheets', 'src/Late.rbxm', ...metas ]
	for (const place of locked) fs.chmodSync(place, 0)
	for (let run = 0; run < 2; run++) {
		const { entries, fatal } = await map()
		assert.deepEqual(marked(entries), [ 'Child', 'Data/T', 'Fleet', 'Fleet/Main', 'Kit', 'Named', 'Note', 'Off', 'Set', 'Shop' ]) // The next version of a model takes all with it
		assert.deepEqual(Object.keys(entries).filter(key => key.includes('/')).sort(), [ 'Data/T', 'Fleet/Free', 'Fleet/Main', 'Free/F', 'Kit/Part', 'Shop/In' ])
		assert.deepEqual([ entries.ReplicatedStorage.ClearOnSync, entries.Kit.ClearOnSync, entries.Late.Path, fatal.length ], [ true, undefined, 'src/Late.txt', 10 ])
		assert.deepEqual([ entries.Fleet.Missing, entries.Off.Missing, entries.Note.Missing ], [ true, 'src/Off.meta.json', 'src/Note.meta.json' ]) // Save must not mix these settings into a model file
	}
	for (const place of locked) fs.chmodSync(place, 0o755)
	const { entries, messages, mapping } = await map()
	assert.deepEqual([ marked(entries), messages.length, entries.ReplicatedStorage.ClearOnSync, entries.Kit.ClearOnSync ], [ [], 3, true, true ])
	assert.deepEqual([ entries.Kit.InitParent, entries.Shop.Path, entries['Child/D'].Path, entries.Named.Path, entries['Data/T'].Meta ], [ 'src/Kit', 'src/Shop.lua', 'src/Child/in/D.lua', 'far/N.lua', 'sheets/Book.xlsx' ])

	// Later on, the map keeps what a file was, and of a new one no client has anything
	write({ 'src/New.lua': '' })
	for (const place of [ 'src/New.lua', 'src/Shop.lua' ]) fs.chmodSync(place, 0)
	assert.deepEqual((await map()).mapping.tree, mapping.tree)
})

test('a table stays as it is when its spreadsheet is renamed, until its definition is corrected', async () => {
	const definition = spreadsheet => ({ spreadsheet, ref: 'A1', hasHeader: true, numColumnKeys: 0, lastColumnKeyUsesIndices: false })
	const map = createProject({ $path: 'src' }, { 'src/Prices.excel.json': definition('Old.xlsx'), 'src/Old.xlsx': '1' })
	const { entries } = await map()
	fs.renameSync('src/Old.xlsx', 'src/New.xlsx')
	for (let run = 0; run < 2; run++) {
		const later = await map()
		assert.deepEqual([ later.entries, later.fatal.length ], [ entries, 1 ])
		assert.match(later.fatal[0], /Prices\.excel\.json[^]*'Old\.xlsx' does not exist/)
	}
	write({ 'src/Prices.excel.json': definition('New.xlsx') })
	const corrected = await map()
	assert.deepEqual([ corrected.entries.Prices.Meta, corrected.messages ], [ 'src/New.xlsx', [] ])
})

test('files that are not saved as UTF-8 are named', async () => {
	const latin = text => Buffer.from(text, 'latin1')
	const map = createProject({ $path: 'src' }, { 'src/A.lua': latin('-- gr\xfcn'), 'src/B.lua': '', 'src/B.meta.json': latin('{ "attributes": { "Color": "gr\xfcn" } }') })
	const { entries, messages, fatal } = await map()
	assert.deepEqual([ entries.A.Type, entries.B.Attributes ], [ 'Lua', undefined ])
	assert.deepEqual([ messages.length, fatal.length ], [ 2, 1 ])
	assert.ok(messages.every(message => /src\/(A\.lua|B\.meta\.json)[^]*UTF-8/.test(message)))
})

test('mistakes in the project file are printed when it is read, and not again', async () => {
	createProject({}, {}, { unknown: 1 })
	const mapper = createMapper({ projectFile: 'default.project.json', resolvePackage: async () => ({ error: 'offline' }) })
	const { result, errors } = withholdErrors(mapper.readProject)
	assert.deepEqual([ result.name, errors.length, (await mapper.map()).problems ], [ 'Test', 1, [] ])
	write({ 'default.project.json': '{ "name": ' })
	assert.equal((await mapper.map()).problems.length, 1)

	const other = createMapper({ projectFile: 'default.project.json', resolvePackage: async () => ({ error: 'offline' }) })
	assert.deepEqual(withholdErrors(other.readProject).result, undefined)
	assert.equal(await other.map(), undefined)
})
