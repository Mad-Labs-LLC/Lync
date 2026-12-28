// What Lync says about mistakes in a project file. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const test = require('node:test')

const { withholdErrors } = require('../output.js')
const validator = require('../validator/validator.js')

const TREE = { ReplicatedStorage: { Shared: { $path: 'src' } } }
const project = (tree, more) => ({ port: 34873, experienceId: 1, placeId: 1, tree, ...more })

/** Whether the file can be used, and what is printed about it. */
function validate(type, json) {
	const { result, errors } = withholdErrors(() => validator.validate(type, 'test.project.json', typeof json == 'string' ? json : JSON.stringify(json)))
	return { isUsable: result != undefined, message: errors.join('\n').replace(/\x1b\[\d+m/g, '') }
}

test('project files without mistakes', () => {
	const all = {
		name: 'All', build: 'Game.rbxl', collisionGroups: 'groups.json', globIgnorePaths: [ 'docs/**' ], sourcemapEnabled: { RBXM: true, RBXMX: false },
		sources: [ { name: 'Data', url: 'https://example.com', type: 'POST', headers: {}, postData: { a: 1 }, path: 'data.json' } ],
		jobs: [ { globPath: '**/*.blend', on: [ 'start', 'add', 'addDir', 'change', 'unlink', 'unlinkDir' ], commandName: 'export' } ]
	}
	const tree = {
		$className: 'DataModel',
		Workspace: { $clearOnSync: true, $properties: { Gravity: 50 }, Terrain: { $terrainRegion: [ 'Land.rbxm', [ 'Vector3int16.new(0, 0, 0)' ], true ], $terrainMaterialColors: { Grass: [ 'Color3.new(0, 1, 0)' ] } } },
		ReplicatedStorage: { A: { $path: { optional: 'a' }, $tags: [ 'T' ] }, B: { $path: { package: 'owner/repository@v1', type: 'repo' }, $attributes: { X: 1 } }, C: { $className: 'Model' } }
	}
	assert.deepEqual(validate('MainProject', project(tree, all)), { isUsable: true, message: '' })
	assert.deepEqual(validate('SubProject', { name: 'Child', tree: { $path: 'src', $properties: { A: 1 } } }), { isUsable: true, message: '' })
})

test('mistakes are named with their place', () => {
	for (const [ json, place, isUsable = false ] of [
		[ '{ "tree": ', /Malformed/ ],
		[ '[]', /Must be an object/ ],
		[ project(undefined), /Missing key 'tree'/ ],
		[ project({ ReplicatedStorage: { Shared: 'src' } }), /'tree\\ReplicatedStorage\\Shared'/, true ],
		[ project({ ReplicatedStorage: { '//': 'a comment' }, Lighting: null }), /'tree\\ReplicatedStorage\\\/\/'[^]*'tree\\Lighting'/, true ],
		[ project({ ReplicatedStorage: { Later: { $path: '' } } }), /'tree\\ReplicatedStorage\\Later\\\$path'/, true ],
		[ project({ ReplicatedStorage: { Shared: { $Path: 'src' } } }), /'tree\\ReplicatedStorage\\Shared\\\$Path'/ ],
		[ project({ $path: 'src', ...TREE }), /'tree\\\$path'/ ],
		[ project({ ReplicatedStorage: { 'A/B': {} } }), /slash/ ],
		[ project({ Workspace: { A: { $properties: { Size: [ 1, 2, 3 ] } } } }), /'tree\\Workspace\\A\\\$properties\\Size'[^]*list with one Luau expression.*\[ "Vector3\.new\(1, 2, 3\)" \]/ ],
		[ project({ ReplicatedStorage: { A: { $path: { package: 'a/b' } } } }), /'tree\\ReplicatedStorage\\A\\\$path\\type'/ ],
		[ project(TREE, { port: 70000 }), /'port'/ ],
		[ project(TREE, { sourcemapEnabled: { RBXM: 'yes' } }), /'sourcemapEnabled\\RBXM'/ ],
		[ project(TREE, { sources: [ { name: 'a', url: 'b', type: 'GET', headers: {}, path: 'c', postData: '' } ] }), /'sources\\0\\postData'.*\n.*GET/ ],
		[ project({ ...TREE, ReplicatedStorag: {} }), /'tree\\ReplicatedStorag'/, true ],
		[ project(TREE, { globIgnorePath: [] }), /'globIgnorePath'/, true ],
		[ project(TREE, { jobs: [ { globPath: '*', on: [ 'changed' ], commandName: 'a' } ] }), /'jobs\\0\\on\\0'/, true ]
	]) {
		const result = validate('MainProject', json)
		assert.match(result.message, place)
		assert.equal(result.isUsable, isUsable, result.message)
	}
})

test('the key of Rojo that protects unknown instances is mentioned once, because Lync protects them anyway', () => {
	const tree = { $path: 'src', $ignoreUnknownInstances: true, A: { $className: 'Folder', $ignoreUnknownInstances: false } }
	const services = { $className: 'DataModel', $ignoreUnknownInstances: true, ReplicatedStorage: tree }
	for (const [ type, json ] of [ [ 'MainProject', project(services) ], [ 'SubProject', { name: 'Child', tree } ] ]) {
		const { isUsable, message } = validate(type, json)
		assert.ok(isUsable)
		assert.match(message, /^\[test\.project\.json\]\n └── '\$ignoreUnknownInstances' has no effect.* unless '\$clearOnSync' is true$/)
	}
	const { isUsable, message } = validate('Meta', { ignoreUnknownInstances: true, className: 'Actor' })
	assert.ok(isUsable)
	assert.match(message, /'ignoreUnknownInstances' has no effect.* unless 'clearOnSync' is true$/)
})

test('JSON models', () => {
	assert.deepEqual(validate('Model', { className: 'Model', children: [ { name: 'A' }, { className: 'Part', properties: { Size: [ 'Vector3.one' ] } } ] }), { isUsable: true, message: '' })
	assert.match(validate('Model', { children: [ { properties: { Size: [ 1, 2, 3 ] } } ] }).message, /'children\\0\\Size'[^]*list with one Luau expression/)
	for (const children of [ [ 'Part' ], [ {}, null ], [ [] ], [ { children: [ 1 ] } ] ]) {
		const { isUsable, message } = validate('Model', { children })
		assert.ok(!isUsable)
		assert.match(message, /'children\\[01](\\children\\0)?'[^]*Must be an object/)
	}
})

test('child projects made for other tools can be used', () => {
	const { isUsable, message } = validate('SubProject', { name: 'Child', servePort: 1, tree: { $path: 'src', $id: 'x', Note: 'text' } })
	assert.ok(isUsable)
	assert.match(message, /\$id/)
	assert.equal(validate('SubProject', { name: 'Child' }).isUsable, false)
})
