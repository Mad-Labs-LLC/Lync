// How two versions of a model become one: objects, properties, questions, previews and terrain. The models are made here.
// Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const test = require('node:test')

const LZ4 = require('lz4js')

const { analyze } = require('../merge/index.js')
const { compressBlock } = require('../merge/lz4.js')
const { TYPE, NO_OBJECT, NO_CONTENT, Link, Node, textOf, textValue, readModel, writeModel, eachNode } = require('../merge/rbxm.js')
const { NOWHERE, placementOf, placementValue, combine, numbersOf, attributesOf, attributesValue, tagsOf, tagsValue } = require('../merge/values.js')

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Models
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const value = (type, ...bytes) => String.fromCharCode(type, ...bytes)
const bool = (on) => value(TYPE.BOOL, on ? 1 : 0)
const color = (red, green, blue) => value(TYPE.COLOR3_UINT8, red, green, blue)
const enumItem = (number) => value(TYPE.ENUM, 0, 0, number >> 8, number & 255)
/** Numbers as a column has them: the bytes of the position of a CFrame are the same */
const floats = (type, ...numbers) => value(type) + numbers.map(number => placementValue(TYPE.CFRAME, [ number, 0, 0, ...NOWHERE.slice(3) ]).substring(1, 5)).join('')
const at = (x, y, z, turned = 0) => {
	const [ cos, sin ] = [ Math.cos(turned * Math.PI / 180), Math.sin(turned * Math.PI / 180) ].map(Math.fround)
	return [ x, y, z, cos, 0, sin, 0, 1, 0, -sin, 0, cos ]
}
const content = (address) => address ? value(TYPE.CONTENT) + textValue(address).substring(1) : NO_CONTENT
const shared = (text) => value(TYPE.SHARED_STRING) + text

/** An object with the properties that every object has. @param {Node[]} children */
function object(className, name, values, children = []) {
	const node = new Node(className, new Map(Object.entries({ AttributesSerialize: attributesValue(new Map()), Name: textValue(name), Tags: shared(''), ...values })))
	for (const child of children) node.add(child)
	return node
}
const model = (name, children, values) => object('Model', name, { PrimaryPart: NO_OBJECT, ScaleFactor: floats(TYPE.FLOAT32, 1), WorldPivotData: value(TYPE.OPTIONAL_CFRAME, 0) + placementValue(TYPE.CFRAME, NOWHERE).substring(1), ...values }, children)
const folder = (name, children) => object('Folder', name, {}, children)
const part = (name, place, values, children) => object('Part', name, {
	Anchored: bool(true), CFrame: placementValue(TYPE.CFRAME, place), CastShadow: bool(true), Color3uint8: color(163, 162, 165), Material: enumItem(256), size: floats(TYPE.VECTOR3, 4, 1, 2),
	Transparency: floats(TYPE.FLOAT32, 0), ...values,
}, children)
const meshPart = (name, place, mesh, values, children) => object('MeshPart', name, {
	Anchored: bool(false), CFrame: placementValue(TYPE.CFRAME, place), Color3uint8: color(163, 162, 165), InitialSize: floats(TYPE.VECTOR3, 1, 1, 1), MeshContent: content(mesh),
	PhysicalConfigData: shared('hull of ' + mesh), size: floats(TYPE.VECTOR3, 2, 2, 2), TextureContent: NO_CONTENT, ...values,
}, children)
const script = (name, source) => object('Script', name, { Source: textValue(source) })
const frame = (name, children, values) => object('Frame', name, { BackgroundColor3: floats(TYPE.COLOR3, 1, 1, 1), BackgroundTransparency: floats(TYPE.FLOAT32, 0), Visible: bool(true), ZIndex: value(TYPE.INT32, 0, 0, 0, 2), ...values }, children)
const screen = (name, children, values) => object('ScreenGui', name, { Enabled: bool(true), ZIndexBehavior: enumItem(1), ...values }, children)

/** The file. All references have to be set by now. */
function file(...objects) {
	const root = new Node('', new Map())
	for (const node of objects) root.add(node)
	return writeModel({ root, meta: new Map([ [ 'ExplicitAutoJoints', 'true' ] ]) })
}

/** Finds objects by their names, from the outside to the inside: 'Shop/Door' */
function find(root, path) {
	return path.split('/').reduce((node, name) => node?.children.find(child => child.name == name), root)
}

/** The version of a file that somebody has made of it. @param {function(function(string): Node, Node): void} change */
function edit(before, change) {
	const { root, meta } = readModel(before)
	change((path) => {
		const node = find(root, path)
		assert.ok(node, path)
		return node
	}, root)
	return writeModel({ root, meta })
}
const remove = (node) => node.parent.children.splice(node.parent.children.indexOf(node), 1)
const moveTo = (node, parent) => {
	remove(node)
	parent.add(node)
}
const place = (node, to) => node.values.set('CFrame', placementValue(TYPE.CFRAME, to.map(Math.fround)))
const placeOf = (node) => placementOf(node.values.get('CFrame')).slice(0, 3).map(number => +number.toFixed(2) + 0)
const paint = (node, ...rgb) => node.values.set('Color3uint8', color(...rgb))
const rename = (node, name) => node.values.set('Name', textValue(name))
const setAttribute = (node, name, bytes) => {
	const attributes = attributesOf(node.values.get('AttributesSerialize'))
	if (bytes) attributes.set(name, bytes)
	else attributes.delete(name)
	node.values.set('AttributesSerialize', attributesValue(attributes))
}
const ON = '\x03\x01', OFF = '\x03\x00'

/** The object that somebody made of the merge. It has to be possible without a question. */
function together(base, mine, theirs) {
	const analysis = analyze({ base, mine, theirs })
	assert.equal(analysis.kind, 'model', analysis.reason)
	assert.deepEqual(analysis.clashes, [])
	return readModel(analysis.build({})).root
}

/** The questions as [ name, mine, theirs ], and what becomes of each pick. */
function questions(base, mine, theirs) {
	const analysis = analyze({ base, mine, theirs })
	assert.equal(analysis.kind, 'model', analysis.reason)
	const pick = (side) => readModel(analysis.build(Object.fromEntries(analysis.clashes.map(({ Id }) => [ Id, side ])))).root
	return { analysis, asked: analysis.clashes.map(({ Name, Mine, Theirs }) => [ Name, Mine, Theirs ]), mine: pick('mine'), theirs: pick('theirs') }
}

const outline = (node) => node.children.map(child => child.name + (child.children.length > 0 ? `(${outline(child)})` : '')).join(' ')

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Files
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('reading and writing', async (t) => {
	const everything = () => {
		const target = object('Part', 'Target', {})
		const thing = object('Thing', 'Thing', {
			AttributesSerialize: attributesValue(new Map([ [ 'Speed', '\x06' + '\0'.repeat(8) ], [ 'Name', '\x02' + textValue('é').substring(1) ] ])), Bool: bool(true), Int: value(TYPE.INT32, 1, 2, 3, 4),
			Float: floats(TYPE.FLOAT32, -1.5), Double: value(TYPE.FLOAT64, 1, 2, 3, 4, 5, 6, 7, 8), UDim: value(TYPE.UDIM, 1, 2, 3, 4, 5, 6, 7, 8), UDim2: floats(TYPE.UDIM2, 1, 2, 3, 4),
			Ray: value(TYPE.RAY) + 'r'.repeat(24), Faces: value(TYPE.FACES, 63), Axes: value(TYPE.AXES, 7), Brick: value(TYPE.BRICK_COLOR, 0, 0, 0, 194), Color: floats(TYPE.COLOR3, 0, 0.5, 1),
			Vector2: floats(TYPE.VECTOR2, 1, 2), Vector3: floats(TYPE.VECTOR3, 1, 2, 3), Upright: placementValue(TYPE.CFRAME, at(1, 2, 3, 90)), Turned: placementValue(TYPE.CFRAME, at(1, 2, 3, 30)),
			Enum: enumItem(512), Reference: new Link(TYPE.REFERENT, target), Short: value(TYPE.VECTOR3_INT16, 1, 0, 2, 0, 3, 0), Numbers: value(TYPE.NUMBER_SEQUENCE, 2, 0, 0, 0) + 'n'.repeat(24),
			Colors: value(TYPE.COLOR_SEQUENCE, 2, 0, 0, 0) + 'c'.repeat(40), Range: value(TYPE.NUMBER_RANGE) + 'x'.repeat(8), Rect: floats(TYPE.RECT, 1, 2, 3, 4), Physics: value(TYPE.PHYSICAL_PROPERTIES, 3) + 'p'.repeat(24),
			Bytes: color(1, 2, 3), Long: value(TYPE.INT64, 1, 2, 3, 4, 5, 6, 7, 8), Shared: shared('large'), Pivot: value(TYPE.OPTIONAL_CFRAME, 1) + placementValue(TYPE.CFRAME, at(4, 5, 6, 45)).substring(1),
			Id: value(TYPE.UNIQUE_ID) + 'u'.repeat(16), Font: value(TYPE.FONT) + textValue('rbxasset://fonts/x.json').substring(1) + '\x90\x01\x00' + textValue('').substring(1), Rights: value(TYPE.CAPABILITIES) + '\0'.repeat(8),
			Mesh: content('rbxassetid://1'), Embedded: new Link(TYPE.CONTENT, target), Empty: NO_CONTENT,
		}, [ target ])
		return thing
	}

	await t.test('keeps every value of every type', () => {
		const contents = file(folder('Top', [ everything(), everything() ]))
		const { root, meta } = readModel(contents)
		assert.deepEqual([ ...meta ], [ [ 'ExplicitAutoJoints', 'true' ] ])
		assert.equal(outline(root), 'Top(Thing(Target) Thing(Target))')
		const [ first, second ] = find(root, 'Top').children
		assert.equal(second.values.get('Reference').target, second.children[0])
		assert.equal(second.values.get('Embedded').target, second.children[0])
		for (const [ property, before ] of everything().values) if (!(before instanceof Link)) for (const node of [ first, second ]) assert.equal(node.values.get(property), before, property)
		assert.deepEqual(writeModel({ root, meta }), contents)
	})

	await t.test('keeps the marks of services', () => {
		const lighting = object('Lighting', 'Lighting', {})
		lighting.serviceMark = 1
		assert.equal(readModel(file(lighting)).root.children[0].serviceMark, 1)
	})

	await t.test('LZ4 blocks end as the format wants it', () => {
		for (let length = 0; length < 600; length++) {
			const data = Buffer.from(Array.from({ length }, (_, index) => length % 3 == 0 ? 7 : index % (length % 40 + 3)))
			const compressed = compressBlock(data)
			if (!compressed) continue
			const result = Buffer.alloc(length)
			assert.equal(LZ4.decompressBlock(compressed, result, 0, compressed.length, 0), length)
			assert.deepEqual(result, data)
			// The last sequence only has literals, and those are at least five bytes. No repetition starts in the last twelve bytes
			let at = 0, position = 0, lastStart = 0, literals = 0
			while (at < compressed.length) {
				const token = compressed[at++]
				const more = (start) => {
					let sum = start
					if (start == 15) do sum += compressed[at]; while (compressed[at++] == 255)
					return sum
				}
				literals = more(token >> 4)
				at += literals
				position += literals
				if (at >= compressed.length) break
				at += 2
				lastStart = position
				position += more(token & 15) + 4
			}
			assert.ok(literals >= 5 && lastStart <= length - 12, `length ${length}`)
		}
	})

	await t.test('what cannot be read is offered as a whole', () => {
		const good = file(folder('Top', []))
		const damaged = Buffer.from(good)
		damaged[40] ^= 255
		for (const other of [ Buffer.alloc(0), Buffer.from('<<<<<<< HEAD'), good.subarray(0, good.length - 40), damaged ]) {
			for (const [ mine, theirs ] of [ [ good, other ], [ other, good ] ]) {
				const analysis = analyze({ base: good, mine, theirs })
				assert.equal(analysis.kind, 'whole')
				assert.match(analysis.reason, /^Lync cannot look into this file, so you can only keep one of the two versions/)
				assert.equal(analysis.preview('mine', { clash: null, picks: {} }), null)
				assert.throws(() => analysis.build({}), /only keep one/)
			}
		}
	})
})

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// What fits together
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const shop = file(model('Shop', [
	part('Floor', at(0, 0, 0), { size: floats(TYPE.VECTOR3, 40, 1, 40) }),
	part('Door', at(10, 5, 0)),
	model('Fence', Array.from({ length: 12 }, (_, index) => part('Post', at(index * 4, 2, 20)))),
	model('Lamp', [ meshPart('Bulb', at(-10, 8, 0), 'rbxassetid://1001'), meshPart('Stand', at(-10, 4, 0), 'rbxassetid://1002'), script('Flicker', 'print(1)') ]),
	folder('Props', []),
]))

test('changes of both sides fit together', async (t) => {
	await t.test('a version that only one side has changed is taken as it is', () => {
		const changed = edit(shop, get => paint(get('Shop/Door'), 255, 0, 0))
		for (const [ mine, theirs ] of [ [ changed, shop ], [ shop, changed ], [ changed, changed ] ]) {
			const analysis = analyze({ base: shop, mine, theirs })
			assert.deepEqual(analysis.clashes, [])
			assert.equal(analysis.build({}), mine == changed ? mine : theirs)
		}
	})

	await t.test('different properties of the same object', () => {
		const result = together(shop, edit(shop, get => place(get('Shop/Door'), at(13, 5, 0))), edit(shop, get => {
			paint(get('Shop/Door'), 255, 0, 0)
			setAttribute(get('Shop/Door'), 'IsOpen', ON)
		}))
		const door = find(result, 'Shop/Door')
		assert.deepEqual([ placeOf(door), door.values.get('Color3uint8'), attributesOf(door.values.get('AttributesSerialize')).get('IsOpen') ], [ [ 13, 5, 0 ], color(255, 0, 0), ON ])
	})

	await t.test('thousands of new objects next to each other', () => {
		const result = together(shop, edit(shop, get => paint(get('Shop/Door'), 255, 0, 0)), edit(shop, get => {
			for (let index = 0; index < 12000; index++) get('Shop/Props').add(folder(`Prop ${index}`, []))
		}))
		assert.deepEqual(find(result, 'Shop/Props').children.map(({ name }) => name), Array.from({ length: 12000 }, (_, index) => `Prop ${index}`))
	})

	await t.test('attributes and tags by name', () => {
		const base = file(part('Part', at(0, 0, 0), { AttributesSerialize: attributesValue(new Map([ [ 'A', ON ], [ 'B', ON ], [ 'C', ON ] ])), Tags: shared('One\0Two') }))
		const result = together(base, edit(base, get => {
			setAttribute(get('Part'), 'A', null)
			get('Part').values.set('Tags', tagsValue(TYPE.SHARED_STRING, [ 'Two', 'Three' ]))
		}), edit(base, get => {
			setAttribute(get('Part'), 'B', OFF)
			setAttribute(get('Part'), 'D', ON)
			get('Part').values.set('Tags', tagsValue(TYPE.SHARED_STRING, [ 'One', 'Two', 'Four' ]))
		}))
		const { values } = find(result, 'Part')
		assert.deepEqual([ ...attributesOf(values.get('AttributesSerialize')) ].sort(), [ [ 'B', OFF ], [ 'C', ON ], [ 'D', ON ] ])
		assert.deepEqual(tagsOf(values.get('Tags')).sort(), [ 'Four', 'Three', 'Two' ])
	})

	await t.test('the same change on both sides', () => {
		const change = (get) => {
			paint(get('Shop/Door'), 255, 0, 0)
			remove(get('Shop/Lamp'))
			get('Shop/Props').add(part('Crate', at(1, 2, 3)))
		}
		const result = together(shop, edit(shop, get => {
			change(get)
			rename(get('Shop/Floor'), 'Ground')
		}), edit(shop, change))
		assert.equal(outline(result), 'Shop(Ground Door Fence(' + 'Post '.repeat(12).trim() + ') Props(Crate))')
	})

	await t.test('deleted on one side, untouched on the other', () => {
		const result = together(shop, edit(shop, get => remove(get('Shop/Lamp'))), edit(shop, get => remove(get('Shop/Door'))))
		assert.equal(result.children[0].children.map(({ name }) => name).join(), 'Floor,Fence,Props')
	})

	await t.test('things with the same name are told apart by their place', () => {
		const post = (get, index) => get('Shop/Fence').children[index]
		const result = together(shop, edit(shop, get => {
			paint(post(get, 5), 1, 1, 1)
			remove(post(get, 0))
		}), edit(shop, get => {
			paint(post(get, 6), 2, 2, 2)
			remove(post(get, 11))
		}))
		assert.deepEqual(find(result, 'Shop/Fence').children.map(node => [ placeOf(node)[0], node.values.get('Color3uint8').charCodeAt(1) ]),
			[ 4, 8, 12, 16, 20, 24, 28, 32, 36, 40 ].map(x => [ x, x == 20 ? 1 : x == 24 ? 2 : 163 ]))
	})

	await t.test('equal things without a place are told apart by their neighbors', () => {
		const base = file(folder('List', Array.from({ length: 5 }, () => frame('Row', []))))
		const show = (row, name) => edit(base, get => get('List').children[row].add(frame(name, [])))
		assert.equal(outline(together(base, show(1, 'Mine'), show(3, 'Theirs'))), 'List(Row Row(Mine) Row Row(Theirs) Row)')
	})

	await t.test('renamed and moved to another parent', () => {
		const result = together(shop, edit(shop, get => {
			moveTo(get('Shop/Lamp'), get('Shop/Props'))
			rename(get('Shop/Fence'), 'Hedge')
		}), edit(shop, get => {
			paint(get('Shop/Lamp/Bulb'), 255, 255, 0)
			paint(get('Shop/Fence').children[3], 0, 255, 0)
		}))
		assert.equal(find(result, 'Shop/Props/Lamp/Bulb').values.get('Color3uint8'), color(255, 255, 0))
		assert.equal(find(result, 'Shop/Hedge').children[3].values.get('Color3uint8'), color(0, 255, 0))
		assert.equal(find(result, 'Shop/Lamp'), undefined)
	})

	await t.test('a label with a new name and a new text', () => {
		const label = (name, text, layer = 1) => object('TextLabel', name, { BackgroundTransparency: floats(TYPE.FLOAT32, 0), Text: textValue(text), ZIndex: value(TYPE.INT32, 0, 0, 0, layer * 2) })
		const menu = (...labels) => file(screen('Menu', [ frame('Top', []), ...labels ]))
		const result = together(menu(label('TextLabel', 'Label')), menu(label('TextLabel', 'Label', 7)), menu(label('PriceTag', '$ 100')))
		assert.equal(outline(result), 'Menu(Top PriceTag)')
		assert.deepEqual([ 'Text', 'ZIndex' ].map(name => find(result, 'Menu/PriceTag').values.get(name)), [ textValue('$ 100'), value(TYPE.INT32, 0, 0, 0, 14) ])

		// Now the old one is in another frame, and there is a new one in its place
		const moved = edit(menu(label('Title', 'Shop')), get => {
			moveTo(get('Menu/Title'), get('Menu/Top'))
			get('Menu').add(label('Owner', 'Sam'))
		})
		const both = together(menu(label('Title', 'Shop')), menu(label('Title', 'Shop', 7)), moved)
		assert.equal(outline(both), 'Menu(Top(Title) Owner)')
		assert.deepEqual([ 'Menu/Top/Title', 'Menu/Owner' ].map(path => find(both, path).values.get('ZIndex')), [ 7, 1 ].map(layer => value(TYPE.INT32, 0, 0, 0, layer * 2)))
	})

	await t.test('what is added to a group that the other side has taken apart goes where the rest went', () => {
		const result = together(shop, edit(shop, get => {
			for (const child of [ ...get('Shop/Lamp').children ]) moveTo(child, get('Shop'))
			remove(get('Shop/Lamp'))
		}), edit(shop, get => get('Shop/Lamp').add(part('Shade', at(-10, 9, 0)))))
		assert.equal(find(result, 'Shop').children.map(({ name }) => name).join(), 'Floor,Door,Fence,Props,Bulb,Stand,Flicker,Shade')
	})

	await t.test('a Model that became a Folder', () => {
		const result = together(shop, edit(shop, get => {
			const lamp = get('Shop/Lamp')
			const other = folder('Lamp', lamp.children)
			remove(lamp)
			get('Shop').add(other)
		}), edit(shop, get => paint(get('Shop/Lamp/Bulb'), 9, 9, 9)))
		assert.deepEqual([ find(result, 'Shop/Lamp').className, find(result, 'Shop/Lamp/Bulb').values.get('Color3uint8') ], [ 'Folder', color(9, 9, 9) ])
	})

	await t.test('each side puts one of two things into the other one', () => {
		const base = file(folder('Top', [ folder('A', [ part('PartA', at(1, 0, 0)) ]), folder('B', [ part('PartB', at(5, 0, 0)) ]) ]))
		const result = together(base, edit(base, get => moveTo(get('Top/A'), get('Top/B'))), edit(base, get => moveTo(get('Top/B'), get('Top/A'))))
		assert.equal(outline(result), 'Top(B(PartB A(PartA)))')
	})

	await t.test('the order in front and behind', () => {
		const base = file(folder('List', [ frame('A', []), frame('B', []), frame('C', []) ]))
		const add = (name, index) => edit(base, get => {
			get('List').add(frame(name, []))
			get('List').children.splice(index, 0, get('List').children.pop())
		})
		assert.equal(outline(together(base, add('Mine', 0), add('Theirs', 2))), 'List(Mine A B Theirs C)')
		const reversed = edit(base, get => get('List').children.reverse())
		assert.equal(outline(together(base, add('Mine', 3), reversed)), 'List(C Mine B A)')
	})
})

test('a whole model that somebody has moved', async (t) => {
	const move = combine([ 100, 0, 50, ...NOWHERE.slice(3) ], at(0, 0, 0, 30))
	const moveModel = (node) => eachNode(node, child => {
		if (child.values.has('CFrame')) place(child, combine(move, placementOf(child.values.get('CFrame'))))
	})
	const moved = edit(shop, get => moveModel(get('Shop')))
	const expected = (x, y, z) => combine(move, [ x, y, z, ...NOWHERE.slice(3) ]).slice(0, 3).map(number => +number.toFixed(2) + 0)

	await t.test('takes along what the other side has moved and added', () => {
		const change = edit(shop, get => {
			place(get('Shop/Door'), at(12, 5, 0))
			get('Shop/Props').add(part('Crate', at(3, 1, 7)))
			paint(get('Shop/Lamp/Bulb'), 255, 0, 0)
		})
		for (const [ mine, theirs ] of [ [ moved, change ], [ change, moved ] ]) {
			const result = together(shop, mine, theirs)
			assert.deepEqual([ 'Shop/Floor', 'Shop/Door', 'Shop/Props/Crate' ].map(path => placeOf(find(result, path))), [ expected(0, 0, 0), expected(12, 5, 0), expected(3, 1, 7) ])
			assert.equal(find(result, 'Shop/Lamp/Bulb').values.get('Color3uint8'), color(255, 0, 0))
		}
	})

	await t.test('also if there is only one part in it', () => {
		const base = file(folder('Street', [ model('Sign', [ part('Board', at(0, 5, 0)) ]), part('Road', at(0, 0, 0)) ]))
		const moved = edit(base, get => place(get('Street/Sign/Board'), at(60, 5, 0)))
		const result = together(base, edit(base, get => get('Street/Sign').add(part('Lamp', at(0, 8, 0)))), moved)
		assert.deepEqual(placeOf(find(result, 'Street/Sign/Lamp')), [ 60, 8, 0 ])
		assert.deepEqual(analyze({ base, mine: base, theirs: moved }).theirs.map(({ Name, Text }) => [ Name, Text ]), [ [ 'Sign', 'moved 60 studs' ] ])
	})

	await t.test('is one change', () => {
		const { mine, mineCount } = analyze({ base: shop, mine: moved, theirs: shop })
		assert.deepEqual(mine, [ { Action: 'moved', Name: 'Shop', ClassName: 'Model', Where: '', Count: 1, Text: 'moved 113 studs and turned 30°' } ])
		assert.equal(mineCount, 1)
	})

	await t.test('a model inside of it that the other side has moved', () => {
		const result = together(shop, moved, edit(shop, get => {
			for (const node of get('Shop/Lamp').children) if (node.values.has('CFrame')) place(node, combine([ 0, 0, 9, ...NOWHERE.slice(3) ], placementOf(node.values.get('CFrame'))))
		}))
		assert.deepEqual(placeOf(find(result, 'Shop/Lamp/Stand')), expected(-10, 4, 9))
		assert.deepEqual(placeOf(find(result, 'Shop/Door')), expected(10, 5, 0))
	})

	await t.test('is not what has happened as long as something in it is still where it was', () => {
		const shift = (get, x, y, ...paths) => paths.forEach(path => place(get(path), combine([ x, y, 0, ...NOWHERE.slice(3) ], placementOf(get(path).values.get('CFrame')))))
		const base = file(folder('Town', [
			model('Lamp', [ part('Post', at(0, 5, 0)), part('Head', at(0, 10, 0)), part('Bulb', at(0, 9, 0)) ]), ...[ 200, 210, 220, 230 ].map(x => part('Tree', at(x, 5, 0))),
		]))
		const raised = edit(base, get => shift(get, 0, 2, 'Town/Lamp/Head', 'Town/Lamp/Bulb'))
		const away = edit(base, get => shift(get, 40, 0, 'Town/Lamp/Post', 'Town/Lamp/Head', 'Town/Lamp/Bulb'))
		for (const [ mine, theirs ] of [ [ raised, away ], [ away, raised ] ]) {
			assert.deepEqual(find(together(base, mine, theirs), 'Town/Lamp').children.map(placeOf), [ [ 40, 5, 0 ], [ 40, 12, 0 ], [ 40, 11, 0 ] ])
		}
		assert.deepEqual(analyze({ base, mine: raised, theirs: away }).mine.map(({ Name, Text }) => [ Name, Text ]), [ [ 'Head', 'moved 2 studs up' ], [ 'Bulb', 'moved 2 studs up' ] ])
	})

	await t.test('is not the folder that it is in', () => {
		const parts = [ 'A', 'B', 'C', 'D', 'E', 'F' ]
		const town = (...others) => file(folder('Town', [ model('House', parts.map((name, x) => part(name, at(x, 5, 0), { size: floats(TYPE.VECTOR3, 1, 1 + x, 1) }))), ...others ]))
		const moveHouse = (get) => parts.forEach((name, x) => place(get('Town/House/' + name), at(x, 5, 40)))
		const tree = (x) => part('Tree', at(x, 5, 0))
		const cases = [
			[ town(tree(50)), moveHouse ],
			// Things that are not the only ones of their kind have stayed as well
			[ town(tree(50), tree(70)), moveHouse ],
			[ town(tree(50)), get => {
				moveHouse(get)
				get('Town').add(tree(80))
			} ],
			[ town(tree(50)), get => {
				moveHouse(get)
				get('Town/Tree').values.set('size', floats(TYPE.VECTOR3, 9, 9, 9))
			} ],
			[ town(tree(50), tree(70)), get => {
				moveHouse(get)
				moveTo(get('Town/Tree'), get('Town/House'))
			} ],
			// Nothing else is there, or not any more
			[ town(), moveHouse ],
			[ town(tree(50)), get => {
				moveHouse(get)
				remove(get('Town/Tree'))
			} ],
		]
		for (const [ base, change ] of cases) {
			const result = together(base, edit(base, change), edit(base, get => get('Town').add(part('Bench', at(60, 1, 0)))))
			assert.deepEqual([ 'House/A', 'Bench' ].map(path => placeOf(find(result, 'Town/' + path))), [ [ 0, 5, 40 ], [ 60, 1, 0 ] ])
			assert.ok(find(result, 'Town').children.every(node => node.name != 'Tree' || placeOf(node)[2] == 0))
		}
	})

	await t.test('also if somebody has resized some of its parts after that', () => {
		const base = file(folder('Town', [ model('Path', [ 'A', 'B', 'C', 'D', 'E' ].map((name, x) => part(name, at(x * 10, 0, 0)))), part('Rock', at(99, 0, 0)) ]))
		const mine = edit(base, get => get('Town/Path').children.forEach((node, x) => {
			place(node, at(x < 2 ? x * 10 - 1 : x * 10, 0, 40))
			if (x < 2) node.values.set('size', floats(TYPE.VECTOR3, 6, 1, 2))
		}))
		assert.deepEqual(analyze({ base, mine, theirs: base }).mine.map(({ Name, Text }) => [ Name, Text ]), [ [ 'Path', 'moved 40 studs' ], [ 'A', 'moved 1 stud, made 2 studs longer' ], [ 'B', 'moved 1 stud, made 2 studs longer' ] ])
		assert.deepEqual(placeOf(find(together(base, mine, edit(base, get => get('Town/Path').add(part('Bench', at(5, 1, 0))))), 'Town/Path/Bench')), [ 5, 1, 40 ])
	})

	await t.test('by one step of its own grid', () => {
		const base = file(folder('Town', [ model('House', [ ...[ 0, 4, 8, 12, 16, 20 ].map(x => part('Window', at(x, 5, 0))), part('Door', at(1, 3, 0)), part('Roof', at(9, 9, 0)) ]), part('Rock', at(99, 0, 0)) ]))
		const theirs = edit(base, get => {
			paint(get('Town/House').children[2], 255, 0, 0)
			get('Town/House').add(part('Bench', at(5, 1, 3)))
		})
		const house = find(together(base, edit(base, get => get('Town/House').children.forEach(node => place(node, combine(at(4, 0, 0), placementOf(node.values.get('CFrame')))))), theirs), 'Town/House')
		assert.deepEqual([ house.children.find(node => node.values.get('Color3uint8') === color(255, 0, 0)), find(house, 'Bench') ].map(placeOf), [ [ 12, 5, 0 ], [ 9, 1, 3 ] ])
	})

	await t.test('with one part that somebody has forgotten', () => {
		const names = Array.from({ length: 30 }, (_, index) => index)
		const base = file(model('Bridge', names.map(index => part('Plank', at(index * 2, 5, 0), { size: floats(TYPE.VECTOR3, 1, 1, 1 + index % 5) }))))
		const mine = edit(base, get => get('Bridge').children.forEach((node, index) => index != 7 && place(node, at(index * 2, 5, 40))))
		const result = together(base, mine, edit(base, get => paint(get('Bridge').children[20], 255, 0, 0)))
		assert.deepEqual(find(result, 'Bridge').children.map(placeOf), names.map(index => [ index * 2, 5, index == 7 ? 0 : 40 ]))
		assert.equal(find(result, 'Bridge').children.findIndex(node => node.values.get('Color3uint8') === color(255, 0, 0)), 20)
	})

	await t.test('both have moved it', () => {
		const { asked, theirs } = questions(shop, moved, edit(shop, get => eachNode(get('Shop'), node => {
			if (node.values.has('CFrame')) place(node, combine([ 0, 25, 0, ...NOWHERE.slice(3) ], placementOf(node.values.get('CFrame'))))
		})))
		assert.deepEqual(asked, [ [ 'Shop', 'moved 113 studs and turned 30°', 'moved 25 studs up' ] ])
		assert.deepEqual(placeOf(find(theirs, 'Shop/Door')), [ 10, 30, 0 ])
	})

	await t.test('one side has scaled it', () => {
		const scaled = edit(shop, get => {
			get('Shop/Fence').values.set('ScaleFactor', floats(TYPE.FLOAT32, 2))
			for (const node of get('Shop/Fence').children) {
				node.values.set('size', floats(TYPE.VECTOR3, 8, 2, 4))
				place(node, placementOf(node.values.get('CFrame')).map((number, index) => index < 3 ? number * 2 : number))
			}
		})
		assert.deepEqual(find(together(shop, scaled, edit(shop, get => paint(get('Shop/Door'), 1, 2, 3))), 'Shop/Door').values.get('Color3uint8'), color(1, 2, 3))
		const { asked, mine, theirs } = questions(shop, scaled, edit(shop, get => get('Shop/Fence').add(part('Gate', at(50, 2, 20)))))
		assert.deepEqual(asked, [ [ 'Fence', 'made 2 times as big with the scale tool', 'added 1 part inside' ] ])
		assert.deepEqual([ mine, theirs ].map(root => [ find(root, 'Shop/Fence').children.length, placeOf(find(root, 'Shop/Fence').children[3])[0] ]), [ [ 12, 24 ], [ 13, 12 ] ])
	})
})

test('the same work on both sides', async (t) => {
	const shift = (node, x, y, z) => {
		for (const next of [ node, ...descendantsOf(node) ]) if (next.values.has('CFrame')) place(next, combine([ x, y, z, ...NOWHERE.slice(3) ], placementOf(next.values.get('CFrame'))))
	}
	const descendantsOf = (node) => {
		const nodes = []
		eachNode(node, next => nodes.push(next))
		return nodes
	}
	const sign = file(folder('Signs', [ model('Sign', [ part('Post', at(0, 5, 0)), part('Board', at(0, 10, 0)) ]), part('Ground', at(0, 0, 0)) ]))
	const partsOf = (root, path) => find(root, path).children.map(node => [ node.name, ...placeOf(node) ])

	await t.test('a model that both have moved is not moved twice', () => {
		const moved = edit(sign, get => shift(get('Signs/Sign'), -10, 0, 0))
		const others = [
			[ get => get('Signs/Sign/Board').values.set('size', floats(TYPE.VECTOR3, 9, 4, 1)), 10 ],
			[ get => shift(get('Signs/Sign/Board'), 0, 1, 0), 11 ],
			[ get => get('Signs/Sign').add(part('Lamp', at(-10, 12, 0))), 10 ],
		]
		for (const [ change, height ] of others) {
			const result = together(sign, moved, edit(moved, change))
			assert.deepEqual(partsOf(result, 'Signs/Sign').slice(0, 2), [ [ 'Post', -10, 5, 0 ], [ 'Board', -10, height, 0 ] ])
		}
		assert.deepEqual(partsOf(together(sign, moved, edit(moved, others[2][0])), 'Signs/Sign')[2], [ 'Lamp', -10, 12, 0 ])
	})

	await t.test('one side has moved a larger model than the other one, and everything is at the same place', () => {
		const base = file(folder('Town', [ model('House', [ part('Wall', at(0, 5, 0)), model('Door', [ part('Leaf', at(3, 3, 0)), part('Knob', at(4, 3, 0)) ]) ]) ]))
		const result = together(base, edit(base, get => shift(get('Town/House/Door'), 0, 0, 50)), edit(base, get => {
			shift(get('Town/House'), 0, 0, 50)
			paint(get('Town/House/Wall'), 1, 1, 1)
		}))
		assert.deepEqual(partsOf(result, 'Town/House/Door'), [ [ 'Leaf', 3, 3, 50 ], [ 'Knob', 4, 3, 50 ] ])
	})

	await t.test('both have moved most of a model, and one of them has moved something in it after that', () => {
		const base = file(folder('Town', [ model('House', [ ...[ 0, 1, 2, 3, 4, 5, 6 ].map(x => part('Wall ' + x, at(x * 9, 5, 0))), model('Door', [ part('Leaf', at(3, 3, 0)), part('Knob', at(4, 3, 0)) ]) ]) ]))
		const theirs = edit(base, get => {
			shift(get('Town/House'), 0, 0, 50)
			for (const x of [ 0, 1 ]) shift(get('Town/House/Wall ' + x), 0, 7, 0)
		})
		const result = together(base, edit(theirs, get => shift(get('Town/House/Door'), 5, 0, 0)), theirs)
		assert.deepEqual(partsOf(result, 'Town/House/Door'), [ [ 'Leaf', 8, 3, 50 ], [ 'Knob', 9, 3, 50 ] ])
		assert.deepEqual(placeOf(find(result, 'Town/House/Wall 0')), [ 0, 12, 50 ])
	})

	await t.test('both have moved it in different ways, and something else hides one of the moves', () => {
		const { asked, mine, theirs } = questions(sign, edit(sign, get => shift(get('Signs/Sign'), -10, 0, 0)), edit(sign, get => {
			shift(get('Signs/Sign'), 0, 0, 30)
			shift(get('Signs/Sign/Board'), 0, 1, 0)
		}))
		assert.deepEqual(asked, [ [ 'Sign', 'moved 10 studs', 'moved 30 studs' ] ])
		assert.deepEqual([ mine, theirs ].map(root => partsOf(root, 'Signs/Sign')), [ [ [ 'Post', -10, 5, 0 ], [ 'Board', -10, 11, 0 ] ], [ [ 'Post', 0, 5, 30 ], [ 'Board', 0, 11, 30 ] ] ])
	})

	const stalls = () => folder('Stalls', [ 100, 140 ].map(x => model('Stall ' + x, [ part('Part', at(x, 0, 0)), part('Part', at(x + 3, 2, 0)), part('Roof', at(x, 9, 0)) ])))
	const count = (root) => descendantsOf(root).length
	const add = (change = () => {}) => edit(sign, get => {
		const added = stalls()
		change(added)
		get('Signs').add(added)
	})

	await t.test('what both have added is there once', () => {
		const paintGround = (contents) => edit(contents, get => paint(get('Signs/Ground'), 1, 1, 1))
		const expected = count(readModel(add()).root)
		const reversed = add(added => [ added, ...added.children ].forEach(node => node.children.reverse()))
		assert.equal(count(together(sign, paintGround(add()), reversed)), expected)

		const lamp = (contents) => edit(contents, get => get('Signs/Sign').add(part('Lamp', at(0, 12, 0))))
		const inMoved = together(sign, lamp(sign), edit(lamp(sign), get => shift(get('Signs/Sign'), 50, 0, 0)))
		assert.deepEqual(partsOf(inMoved, 'Signs/Sign'), [ [ 'Post', 50, 5, 0 ], [ 'Board', 50, 10, 0 ], [ 'Lamp', 50, 12, 0 ] ])
	})

	await t.test('what both have added and one of them has moved since is one question', () => {
		// The bin at the same place shows that both have got it from a third one
		const addBin = (contents) => edit(contents, get => get('Signs').add(part('Bin', at(60, 1, 0))))
		const { asked, mine, theirs } = questions(sign, addBin(add()), addBin(add(added => shift(added, 0, 0, 40))))
		assert.deepEqual(asked, [ [ 'Stalls', 'added it: at 121, 3.67, 0', 'added it: at 121, 3.67, 40' ] ])
		assert.deepEqual([ mine, theirs ].map(root => partsOf(root, 'Signs/Stalls/Stall 140')[2]), [ [ 'Roof', 140, 9, 0 ], [ 'Roof', 140, 9, 40 ] ])
		assert.equal(count(theirs), count(readModel(addBin(add())).root))
	})

	await t.test('two people who put the same model of a kit into the world both keep theirs', () => {
		const result = together(sign, add(), add(added => shift(added, 0, 0, 200)))
		assert.deepEqual(find(result, 'Signs').children.filter(node => node.name == 'Stalls').map(stalls => placeOf(stalls.children[0].children[2])).sort(), [ [ 100, 9, 0 ], [ 100, 9, 200 ] ])
	})

	await t.test('what both have added and one of them has changed since', () => {
		const base = file(screen('Menu', [ frame('Top', []) ]))
		const page = (padding) => edit(base, get => get('Menu').add(frame('Shop', [ object('UIListLayout', 'UIListLayout', { Padding: floats(TYPE.FLOAT32, padding) }), frame('Row', []), frame('Row', []) ])))
		const { asked, theirs } = questions(base, page(0), page(10))
		assert.deepEqual(asked, [ [ 'UIListLayout', 'added it: Padding 0', 'added it: Padding 10' ] ])
		assert.equal(outline(theirs), 'Menu(Top Shop(UIListLayout Row Row))')
	})

	await t.test('what is alike at the same place is the same thing, also if only one side has put it elsewhere or replaced it', () => {
		const base = file(folder('Snow', [ part('Pile', at(0, 1, 0)), folder('Piles', []), part('Ground', at(0, 0, 0)) ]))
		const change = (node) => {
			node.values.set('size', floats(TYPE.VECTOR3, 9, 1, 2))
			place(node, at(2, 1, 0))
			return node
		}
		const regrouped = together(base, edit(base, get => change(get('Snow/Pile'))), edit(base, get => moveTo(change(get('Snow/Pile')), get('Snow/Piles'))))
		assert.equal(outline(regrouped), 'Snow(Piles(Pile) Ground)')

		const more = edit(base, get => get('Snow').add(part('Pile', at(500, 1, 0))))
		const replaced = together(base, more, edit(more, get => remove(get('Snow/Pile'))))
		assert.equal(outline(replaced), 'Snow(Piles Ground Pile)')
		assert.deepEqual(placeOf(find(replaced, 'Snow/Pile')), [ 500, 1, 0 ])
	})

	await t.test('two versions of a file without a common one, and one side has put something into another group and moved everything', () => {
		const town = file(folder('Town', [ folder('Yard', [ part('Bench', at(0, 2, 80)), part('Tree', at(10, 5, 80)) ]), model('Car', [
			part('Root', at(100, 1, 0)), part('Arm', at(100, 3, 3)), model('Door', [ part('Panel', at(102, 2, 0)), part('Handle', at(102.25, 2, 1)) ]),
		]) ]))
		const moved = edit(town, get => {
			shift(get('Town/Car'), 20, 0, 0)
			moveTo(get('Town/Car/Door'), get('Town/Yard'))
		})
		const { mine, theirs } = questions(null, town, moved)
		assert.deepEqual([ mine, theirs ].map(outline), [ 'Town(Yard(Bench Tree) Car(Root Arm Door(Panel Handle)))', 'Town(Yard(Bench Tree Door(Panel Handle)) Car(Root Arm))' ])
		assert.deepEqual([ partsOf(mine, 'Town/Car/Door'), partsOf(theirs, 'Town/Yard/Door') ], [ 102, 122 ].map(x => [ [ 'Panel', x, 2, 0 ], [ 'Handle', x + 0.25, 2, 1 ] ]))
		// The same, but the one who has moved it has left the door in the car, and somebody chooses row by row
		const [ inYard, inCar ] = [ edit(town, get => moveTo(get('Town/Car/Door'), get('Town/Yard'))), edit(town, get => shift(get('Town/Car'), 20, 0, 0)) ]
		const analysis = analyze({ base: null, mine: inYard, theirs: edit(inCar, get => paint(get('Town/Yard/Tree'), 1, 2, 3)) })
		const decisions = []
		const visit = (pieces) => pieces.forEach(({ Id, Name, Pieces }) => Pieces.length > 0 ? visit(Pieces) : decisions.push([ Id, Name ]))
		visit(analysis.pieces())
		assert.deepEqual(decisions.map(([ , name ]) => name).sort(), [ 'Car', 'Door', 'Tree' ])
		for (const [ car, door, path, x ] of [ [ 'theirs', 'theirs', 'Town/Car/Door', 122 ], [ 'mine', 'theirs', 'Town/Car/Door', 102 ], [ 'theirs', 'mine', 'Town/Yard/Door', 102 ] ]) {
			const picks = Object.fromEntries(decisions.map(([ id, name ]) => [ id, { Car: car, Door: door, Tree: 'mine' }[name] ]))
			assert.deepEqual(partsOf(readModel(analysis.build(picks)).root, path)[0], [ 'Panel', x, 2, 0 ])
		}
	})

	await t.test('different things with the same name stay both', () => {
		const add = (x, rgb) => edit(sign, get => get('Signs').add(model('Bench', [ part('Seat', at(x, 1, 0)), part('Back', at(x, 2, 0), { Color3uint8: color(...rgb) }) ])))
		assert.equal(outline(together(sign, add(50, [ 9, 9, 9 ]), add(-90, [ 200, 0, 0 ]))), 'Signs(Sign(Post Board) Ground Bench(Seat Back) Bench(Seat Back))')
	})
})

test('what somebody has put into another group and changed', async (t) => {
	const town = file(folder('Town', [ model('House', [ part('Wall', at(0, 5, 0), { size: floats(TYPE.VECTOR3, 10, 10, 1) }), part('Roof', at(0, 10, 0), { size: floats(TYPE.VECTOR3, 12, 1, 12) }), part('Door', at(2, 3, 0)) ]), part('Tree', at(30, 5, 0)) ]))
	const group = (get, path) => {
		const node = get(path)
		const added = folder(node.name + 's', [])
		get('Town').add(added)
		moveTo(node, added)
		return node
	}

	await t.test('is still the same thing', () => {
		const result = together(town, edit(town, get => paint(find(group(get, 'Town/House'), 'Door'), 1, 2, 3)), edit(town, get => {
			for (const node of get('Town/House').children) place(node, combine([ 0, 0, 40, ...NOWHERE.slice(3) ], placementOf(node.values.get('CFrame'))))
		}))
		assert.equal(outline(result), 'Town(Tree Houses(House(Wall Roof Door)))')
		assert.deepEqual(placeOf(find(result, 'Town/Houses/House/Door')), [ 2, 3, 40 ])
		assert.equal(find(result, 'Town/Houses/House/Door').values.get('Color3uint8'), color(1, 2, 3))
	})

	await t.test('a single part', () => {
		const result = together(town, edit(town, get => group(get, 'Town/Tree').values.set('size', floats(TYPE.VECTOR3, 4, 14, 2))), edit(town, get => paint(get('Town/Tree'), 1, 2, 3)))
		assert.equal(outline(result), 'Town(House(Wall Roof Door) Trees(Tree))')
		assert.deepEqual([ numbersOf(find(result, 'Town/Trees/Tree').values.get('size')), find(result, 'Town/Trees/Tree').values.get('Color3uint8') ], [ [ 4, 14, 2 ], color(1, 2, 3) ])
	})

	await t.test('is at its place in the new model, wherever the other side has moved the old one or the new one', () => {
		const base = file(folder('Town', [
			model('House', [ part('Wall', at(0, 5, 0)), part('Roof', at(0, 10, 5)), part('Lamp', at(3, 8, 0)), model('Desk', [ part('Top', at(1, 2, 0)), part('Leg', at(1, 1, 0)) ]) ]),
			model('Garden', [ part('Tree', at(100, 5, 0)), part('Pond', at(110, 0, 0)) ]),
		]))
		const shift = (node, move) => eachNode({ children: [ node ] }, next => next.values.has('CFrame') && place(next, combine(move, placementOf(next.values.get('CFrame')))))
		const regrouped = edit(base, get => {
			moveTo(get('Town/House/Lamp'), get('Town/Garden'))
			place(get('Town/Garden/Lamp'), at(105, 2, 3))
			moveTo(get('Town/House/Desk'), get('Town/Garden'))
			shift(get('Town/Garden/Desk'), at(100, 0, 0))
		})
		const places = (root) => [ 'Lamp', 'Desk/Top' ].map(path => placeOf(find(root, `Town/Garden/${path}`)))
		const moved = (name, move) => edit(base, get => shift(get(`Town/${name}`), move))
		assert.deepEqual(places(together(base, regrouped, moved('House', at(0, 0, 50)))), [ [ 105, 2, 3 ], [ 101, 2, 0 ] ])
		assert.deepEqual(places(together(base, moved('House', at(0, 0, 0, 90)), regrouped)), [ [ 105, 2, 3 ], [ 101, 2, 0 ] ])
		assert.deepEqual(places(together(base, regrouped, moved('Garden', at(0, 0, 50)))), [ [ 105, 2, 53 ], [ 101, 2, 50 ] ])
		const { asked, mine } = questions(base, regrouped, edit(moved('House', at(0, 0, 50)), get => [ 'Lamp', 'Desk' ].forEach(name => remove(get(`Town/House/${name}`)))))
		assert.deepEqual(asked, [ [ 'Lamp', 'moved 102 studs, moved into "Garden"', 'deleted it' ], [ 'Desk', 'moved into "Garden", moved 100 studs', 'deleted it' ] ])
		assert.deepEqual(places(mine), [ [ 105, 2, 3 ], [ 101, 2, 0 ] ])
		// It has only been put into another model, so it goes along with the old one
		const inGarden = edit(base, get => moveTo(get('Town/House/Lamp'), get('Town/Garden')))
		assert.deepEqual(placeOf(find(together(base, inGarden, moved('House', at(0, 0, 50))), 'Town/Garden/Lamp')), [ 3, 8, 50 ])
		// Each side has put one of the two into the other one
		const into = (name, other) => edit(base, get => {
			shift(get(`Town/${name}`), at(0, 0, 20))
			moveTo(get(`Town/${name}`), get(`Town/${other}`))
		})
		assert.deepEqual(placeOf(find(together(base, into('House', 'Garden'), into('Garden', 'House')), 'Town/Garden/House/Wall')), [ 0, 5, 40 ])
		// Or one side has turned the two around
		const turned = edit(base, get => {
			moveTo(get('Town/House/Desk'), get('Town'))
			shift(get('Town/House'), at(0, 0, 20))
			moveTo(get('Town/House'), get('Town/Desk'))
		})
		const both = together(base, turned, edit(base, get => paint(get('Town/House/Wall'), 1, 2, 3)))
		assert.deepEqual([ 'Town/Desk/Top', 'Town/Desk/House/Wall' ].map(path => placeOf(find(both, path))), [ [ 1, 2, 0 ], [ 0, 5, 20 ] ])
	})
})

test('groups', async (t) => {
	const lights = file(folder('Tunnel', [ folder('Lights', [ 0, 20, 40 ].map(x => model('Light', [ part('Bulb', at(x, 9, 0)), part('Lamp', at(x, 10, 0)) ]))), part('Road', at(0, 0, 0)) ]))
	const group = (get, path, name, ...nodes) => {
		const added = model(name, [])
		get(path).add(added)
		for (const node of nodes) moveTo(node, added)
		return added
	}
	const places = (root) => {
		const found = []
		eachNode(root, node => node.name == 'Bulb' && found.push([ node.parent.parent.name, placeOf(node)[0], ...node.values.get('Color3uint8') == color(255, 0, 0) ? [ 'red' ] : [] ].join(' ')))
		return found.sort()
	}

	await t.test('what is in a new group is still the same thing when a copy of it is in the old one', () => {
		const regroup = (name) => edit(lights, get => {
			group(get, 'Tunnel', 'New Group', get('Tunnel/Lights/Light'))
			get('Tunnel/Lights').add(model(name, [ part('Bulb', at(12, 9, 0)), part('Lamp', at(12, 10, 0)) ]))
		})
		for (const name of [ 'Light', 'Light 2' ]) {
			assert.deepEqual(places(together(lights, regroup(name), edit(lights, get => paint(get('Tunnel/Lights/Light/Bulb'), 255, 0, 0)))), [ 'Lights 12', 'Lights 20', 'Lights 40', 'New Group 0 red' ])
			const { asked, mine, theirs } = questions(lights, regroup(name), edit(lights, get => remove(get('Tunnel/Lights/Light'))))
			assert.deepEqual(asked, [ [ 'Light', 'moved into "New Group"', 'deleted it' ] ])
			assert.deepEqual([ mine, theirs ].map(places), [ [ 'Lights 12', 'Lights 20', 'Lights 40', 'New Group 0' ], [ 'Lights 12', 'Lights 20', 'Lights 40' ] ])
		}
	})

	await t.test('that somebody has taken apart are whole again when that is not wanted', () => {
		const wheel = (...contents) => file(folder('Truck', [ model('Wheel', contents), part('Body', at(0, 0, 0)) ]))
		const parts = () => [ part('Tire', at(0, 2, 0)), part('Rim', at(1, 2, 0)), part('Cap', at(2, 2, 0)) ]
		const takeApart = (get, path) => {
			const node = get(path)
			for (const child of [ ...node.children ]) moveTo(child, node.parent)
			remove(node)
		}
		for (const [ base, inner, outlineBefore ] of [ [ wheel(...parts()), [], 'Tire Rim Cap' ], [ wheel(model('Inner', parts())), [ 'Truck/Inner' ], 'Inner(Tire Rim Cap)' ] ]) {
			const apart = edit(base, get => [ 'Truck/Wheel', ...inner ].forEach(path => takeApart(get, path)))
			const all = []
			eachNode(readModel(base).root, node => node.className == 'Part' && node.name != 'Body' && all.push(node.name))
			const { asked, mine, theirs } = questions(base, edit(base, get => rename(get('Truck/Wheel'), 'Spare')), apart)
			assert.deepEqual(asked, [ [ 'Wheel', 'renamed to "Spare"', 'ungrouped it' ] ])
			assert.deepEqual([ mine, theirs ].map(outline), [ `Truck(Spare(${outlineBefore}) Body)`, 'Truck(Body Tire Rim Cap)' ])

			const scaled = questions(base, edit(base, get => {
				get('Truck/Wheel').values.set('ScaleFactor', floats(TYPE.FLOAT32, 2))
				eachNode(get('Truck/Wheel'), node => node.className == 'Part' && node.values.set('size', floats(TYPE.VECTOR3, 8, 2, 4)))
			}), apart)
			assert.deepEqual(scaled.asked.map(([ name, , theirs ]) => [ name, theirs ]), [ [ 'Wheel', 'ungrouped it' ] ])
			assert.deepEqual([ scaled.mine, scaled.theirs ].map(root => numbersOf(find(root, `Truck/${root == scaled.theirs ? '' : outlineBefore.startsWith('Inner') ? 'Wheel/Inner/' : 'Wheel/'}Tire`).values.get('size'))), [ [ 8, 2, 4 ], [ 4, 1, 2 ] ])
		}
	})

	await t.test('that both have made are one group only if they share something', () => {
		const posts = file(folder('Yard', Array.from({ length: 6 }, (_, index) => part('Post', at(index, 2, 0)))))
		const groupAt = (...indices) => edit(posts, get => group(get, 'Yard', 'Model', ...indices.map(index => get('Yard').children[index])))
		const groupsOf = (mine, theirs) => find(together(posts, mine, theirs), 'Yard').children.filter(({ name }) => name == 'Model').map(node => node.children.map(post => placeOf(post)[0]).sort().join()).sort()
		assert.deepEqual(groupsOf(groupAt(0, 1, 2), groupAt(1, 2, 3)), [ '0,1,2,3' ])
		assert.deepEqual(groupsOf(groupAt(0, 1), groupAt(3, 4)), [ '0,1', '3,4' ])
		// A new one that both have from the same commit, before each has put something else into it
		const things = file(folder('Yard', [ 'Bench', 'Bin', 'Lamp', 'Tree' ].map((name, index) => part(name, at(index * 5, 2, 0)))))
		const garage = edit(things, get => get('Yard').add(model('Garage', [ 'Wall', 'Roof' ].map((name, index) => part(name, at(50, index * 10, 0))))))
		const into = (path) => edit(garage, get => moveTo(get(path), get('Yard/Garage')))
		assert.equal(outline(together(things, into('Yard/Bench'), into('Yard/Tree'))), 'Yard(Bin Lamp Garage(Wall Roof Tree Bench))')
		// Both have grouped the same things, and then each has grouped that with something else
		const twice = (path) => edit(things, get => group(get, 'Yard', 'Model', group(get, 'Yard', 'Model', get('Yard/Bench'), get('Yard/Bin')), get(path)))
		assert.equal(outline(together(things, twice('Yard/Lamp'), twice('Yard/Tree'))), 'Yard(Model(Model(Bench Bin) Tree Lamp))')
	})

	await t.test('two of them with the same name are told apart by their place', () => {
		const base = file(folder('Town', [ part('Tree', at(0, 5, 0)), model('House', [ part('Wall', at(50, 5, 0)) ]), model('House', [ part('Wall', at(90, 5, 0)) ]) ]))
		const into = (index) => edit(base, get => moveTo(get('Town/Tree'), get('Town').children[index]))
		assert.deepEqual(questions(base, into(1), into(2)).asked, [ [ 'Tree', 'moved into "House" (at 50, 5, 0)', 'moved into "House" (at 90, 5, 0)' ] ])
	})
})

test('a row of models with one part each that has moved by one step', async (t) => {
	const seat = (number, x) => model(`Seat ${number}`, [ part('Seat', at(x, 1, 0)) ])
	const cafe = file(folder('Cafe', [ folder('Row', [ 1, 2, 3, 4, 5 ].map(number => seat(number, number * 8))), part('Floor', at(0, 0, 0)) ]))
	const painted = edit(cafe, get => paint(get('Cafe/Row/Seat 3/Seat'), 255, 0, 0))
	const redOnes = (root) => {
		const found = []
		eachNode(root, node => node.values.get('Color3uint8') === color(255, 0, 0) && found.push(`${node.parent.name} at ${placeOf(node)[0]}`))
		return found
	}
	const shift = (get, step) => {
		for (const { children: [ part ] } of get('Cafe/Row').children) place(part, at(placeOf(part)[0] + step, 1, 0))
	}
	for (const step of [ 8, -8 ]) {
		await t.test(`by ${step} studs`, () => {
			assert.deepEqual(redOnes(together(cafe, edit(cafe, get => shift(get, step)), painted)), [ `Seat 3 at ${24 + step}` ])
			const renamed = edit(cafe, get => {
				shift(get, step)
				rename(get('Cafe/Row'), 'Chairs')
			})
			assert.deepEqual(redOnes(together(cafe, renamed, painted)), [ `Seat 3 at ${24 + step}` ])
			for (const number of [ 2, 3, 4 ]) {
				const withThrone = edit(cafe, get => {
					shift(get, step)
					rename(get(`Cafe/Row/Seat ${number}`), 'Throne')
				})
				assert.deepEqual(redOnes(together(cafe, withThrone, painted)), [ `${number == 3 ? 'Throne' : 'Seat 3'} at ${24 + step}` ])
			}
		})
	}
	await t.test('and got a new one at its end', () => {
		const longer = edit(cafe, get => {
			shift(get, -8)
			get('Cafe/Row').add(seat(6, 40))
		})
		assert.deepEqual(redOnes(together(cafe, edit(cafe, get => paint(get('Cafe/Row/Seat 5/Seat'), 255, 0, 0)), longer)), [ 'Seat 5 at 32' ])
		const shorter = together(cafe, edit(cafe, get => remove(get('Cafe/Row/Seat 5'))), longer)
		assert.equal(outline(shorter), 'Cafe(Row(Seat 1(Seat) Seat 2(Seat) Seat 3(Seat) Seat 4(Seat) Seat 6(Seat)) Floor)')
	})
	await t.test('after somebody has deleted the first one', () => {
		const result = together(cafe, edit(cafe, get => {
			shift(get, -8)
			remove(get('Cafe/Row/Seat 1'))
		}), painted)
		assert.deepEqual([ outline(result), redOnes(result) ], [ 'Cafe(Row(Seat 2(Seat) Seat 3(Seat) Seat 4(Seat) Seat 5(Seat)) Floor)', [ 'Seat 3 at 16' ] ])
	})
})

test('a row of equal things that has lost its first one and got one at its end has not moved', () => {
	const row = file(folder('Lamps', Array.from({ length: 12 }, (_, index) => part('Lamp', at(index * 10, 5, 0)))))
	const result = together(row, edit(row, get => {
		get('Lamps').add(part('Lamp', at(120, 5, 0)))
		remove(get('Lamps').children[0])
	}), edit(row, get => paint(get('Lamps').children[4], 255, 0, 0)))
	assert.deepEqual(find(result, 'Lamps').children.filter(node => node.values.get('Color3uint8') === color(255, 0, 0)).map(placeOf), [ [ 40, 5, 0 ] ])
	assert.equal(find(result, 'Lamps').children.length, 12)
})

test('what no person has changed', async (t) => {
	await t.test('rounding of a save', () => {
		const noisy = edit(shop, get => {
			place(get('Shop/Door'), [ 10.0001, 5, 0, 1, 1e-7, 0, -1e-7, 1, 0, 0, 0, 1 ])
			get('Shop/Door').values.set('size', floats(TYPE.VECTOR3, 4.000001, 1, 2))
		})
		const analysis = analyze({ base: shop, mine: noisy, theirs: edit(shop, get => place(get('Shop/Door'), at(20, 5, 0))) })
		assert.deepEqual([ analysis.mineCount, analysis.clashes ], [ 0, [] ])
	})

	await t.test('a tiny move against surfaces that flicker is no rounding', () => {
		const nudged = edit(shop, get => place(get('Shop/Door'), at(10, 5.0015, 0)))
		const painted = edit(shop, get => paint(get('Shop/Floor'), 1, 1, 1))
		for (const [ mine, theirs ] of [ [ nudged, painted ], [ painted, nudged ] ]) {
			assert.equal(placementOf(find(together(shop, mine, theirs), 'Shop/Door').values.get('CFrame'))[1], Math.fround(5.0015))
		}
		assert.deepEqual(analyze({ base: shop, mine: nudged, theirs: painted }).mine.map(({ Action, Name, Text }) => [ Action, Name, Text ]), [ [ 'moved', 'Door', 'moved a tiny bit' ] ])
		// Away from a wall that is turned
		const aside = edit(shop, get => place(get('Shop/Door'), at(10.0011, 5, 0.0011)))
		assert.equal(placementOf(find(together(shop, painted, aside), 'Shop/Door').values.get('CFrame'))[2], Math.fround(0.0011))
		// It is not worth a question
		assert.deepEqual(placeOf(find(together(shop, nudged, edit(shop, get => place(get('Shop/Door'), at(20, 5, 0)))), 'Shop/Door')), [ 20, 5, 0 ])
	})

	await t.test('physical properties as another version of Studio writes them', () => {
		const [ former, present ] = [ 0, 2 ].map(flags => file(model('Row', [ 'A', 'B' ].map(name => part(name, NOWHERE, { CustomPhysicalProperties: value(TYPE.PHYSICAL_PROPERTIES, flags) })))))
		const heavy = value(TYPE.PHYSICAL_PROPERTIES, 1) + '\0\0\x80\x3f'.repeat(5)
		const { asked } = questions(former, edit(former, get => get('Row/A').values.set('CustomPhysicalProperties', heavy)), present)
		assert.deepEqual(asked, [])
		assert.equal(analyze({ base: former, mine: former, theirs: present }).theirsCount, 0)
	})

	await t.test('properties of another version of Studio', () => {
		const newer = edit(shop, (get, root) => eachNode(root, node => node.values.has('CastShadow') && node.values.set('Glow', bool(false))))
		const analysis = analyze({ base: shop, mine: newer, theirs: edit(shop, get => get('Shop/Props').add(part('Crate', at(1, 1, 1)))) })
		assert.deepEqual([ analysis.mineCount, analysis.clashes ], [ 0, [] ])
		const { root } = readModel(analysis.build({}))
		assert.deepEqual([ 'Shop/Door', 'Shop/Props/Crate' ].map(path => find(root, path)?.values.get('Glow')), [ bool(false), bool(false) ])

		const both = together(shop, edit(newer, get => paint(get('Shop/Door'), 1, 2, 3)), edit(shop, get => get('Shop/Props').add(part('Crate', at(1, 1, 1)))))
		assert.deepEqual([ 'Shop/Door', 'Shop/Props/Crate' ].map(path => find(both, path).values.get('Glow')), [ bool(false), bool(false) ])
	})

	await t.test('files of programs that leave out what is as usual', () => {
		const half = floats(TYPE.FLOAT32, 0.5)
		const isUsual = { Transparency: floats(TYPE.FLOAT32, 0), CFrame: placementValue(TYPE.CFRAME, NOWHERE), CastShadow: bool(true), Anchored: bool(true) }
		const sparse = (contents) => edit(contents, (get, root) => {
			const parts = []
			eachNode(root, node => node.className == 'Part' && parts.push(node))
			for (const [ property, usual ] of Object.entries(isUsual)) {
				if (parts.every(node => node.values.get(property) === usual)) for (const node of parts) node.values.delete(property)
			}
		})
		const hide = (path) => (get) => get(path).values.set('Transparency', half)
		const transparencyOf = (root, path) => find(root, path).values.get('Transparency')
		const row = file(model('Row', [ 'A', 'B', 'C', 'D', 'E' ].map(name => part(name, NOWHERE))))
		const one = file(model('One', [ part('A', NOWHERE) ]))

		const both = together(sparse(row), edit(row, hide('Row/A')), edit(row, get => place(get('Row/A'), at(9, 0, 0))))
		assert.deepEqual([ transparencyOf(both, 'Row/A'), placeOf(find(both, 'Row/A')), transparencyOf(both, 'Row/B') ], [ half, [ 9, 0, 0 ], floats(TYPE.FLOAT32, 0) ])
		assert.equal(transparencyOf(together(sparse(one), edit(one, hide('One/A')), sparse(edit(one, get => place(get('One/A'), at(9, 0, 0))))), 'One/A'), half)
		assert.equal(transparencyOf(together(sparse(one), sparse(edit(one, get => place(get('One/A'), at(9, 0, 0)))), edit(one, hide('One/A'))), 'One/A'), half)

		// Nobody can know which of the two values a single part had before
		const unclear = questions(sparse(one), edit(one, get => get('One/A').values.set('CastShadow', bool(false))), edit(one, get => place(get('One/A'), at(9, 0, 0))))
		assert.deepEqual(unclear.asked, [ [ 'A', 'casts no shadow now', 'casts a shadow now' ] ])
		assert.deepEqual([ find(unclear.mine, 'One/A').values.get('CastShadow'), placeOf(find(unclear.mine, 'One/A')) ], [ bool(false), [ 9, 0, 0 ] ])

		// What one side adds does not get what the other side has made of the only part that there was
		const more = analyze({ base: sparse(one), mine: sparse(edit(one, get => get('One').add(part('B', at(5, 0, 0))))), theirs: edit(one, hide('One/A')) })
		assert.deepEqual(more.theirs.map(({ Name, Text }) => [ Name, Text ]), [ [ 'A', '50% see-through now' ] ])
		const { root } = readModel(more.build({}))
		assert.deepEqual([ 'One/A', 'One/B' ].map(path => transparencyOf(root, path)), [ half, floats(TYPE.FLOAT32, 0) ])

		// Not every text is empty as long as nobody changes it
		const grouped = (contents, name) => edit(contents, (get, root) => eachNode(root, node => node.className == 'Part' && node.values.set('CollisionGroup', textValue(name))))
		assert.equal(find(together(row, edit(row, get => paint(get('Row/A'), 1, 1, 1)), grouped(edit(row, get => place(get('Row/B'), at(9, 0, 0))), 'Default')), 'Row/A').values.get('CollisionGroup'), textValue('Default'))

		const hidden = edit(row, hide('Row/A'))
		assert.equal(transparencyOf(together(hidden, edit(hidden, get => place(get('Row/B'), at(9, 0, 0))), sparse(row)), 'Row/A'), floats(TYPE.FLOAT32, 0))
	})

	await t.test('what a newer Studio writes into every object by itself is no change', () => {
		const emitter = (values = {}) => new Node('ParticleEmitter', new Map(Object.entries({ Name: textValue('Foam'), Rate: floats(TYPE.FLOAT32, 5), ...values })))
		const [ now, before ] = [ 114817445425875, 122825750317644 ].map(id => ({ DetailContent: content(`rbxassetid://${id}`) }))
		const scene = (values, ...more) => file(model('Sea', [ part('Water', NOWHERE), emitter(values), ...more ]))
		const gone = file(model('Sea', [ part('Water', NOWHERE) ]))
		for (const [ base, mine ] of [ [ {}, now ], [ {}, before ], [ before, now ] ]) {
			const { mine: changes, clashes } = analyze({ base: scene(base), mine: scene(mine), theirs: gone })
			assert.deepEqual([ changes, clashes ], [ [], [] ])
		}
		const { mine: changes, clashes } = analyze({ base: scene(), mine: scene({ DetailContent: content('rbxassetid://555555') }), theirs: gone })
		assert.deepEqual([ changes.length, clashes.length ], [ 1, 1 ])
		assert.equal(find(together(scene(), scene(now), scene({ Rate: floats(TYPE.FLOAT32, 9) })), 'Sea/Foam').values.get('DetailContent'), now.DetailContent)
	})

	await t.test('a version that wins every question is taken as it is', () => {
		const [ mine, theirs ] = [ 'red', 'blue' ].map(name => edit(shop, get => paint(get('Shop/Door'), ...(name == 'red' ? [ 255, 0, 0 ] : [ 0, 0, 255 ]))))
		const analysis = analyze({ base: shop, mine, theirs })
		for (const [ side, bytes ] of [ [ 'mine', mine ], [ 'theirs', theirs ] ]) assert.equal(analysis.build({ [analysis.clashes[0].Id]: side }), bytes)
	})

	await t.test('properties that have got another name', () => {
		const older = (contents) => edit(contents, (get, root) => eachNode(root, node => {
			for (const [ property, former ] of [ [ 'MeshContent', 'MeshId' ], [ 'TextureContent', 'TextureID' ] ]) {
				if (!node.values.has(property)) continue
				const address = node.values.get(property)
				node.values.set(former, address === NO_CONTENT ? textValue('') : value(TYPE.STRING) + address.substring(1))
				node.values.delete(property)
			}
			node.values.set('Tags', textValue(tagsOf(node.values.get('Tags')).join('\0')))
		}))
		const result = together(older(shop), edit(shop, get => paint(get('Shop/Door'), 1, 2, 3)), older(edit(shop, get => get('Shop/Lamp/Bulb').values.set('MeshContent', content('rbxassetid://77')))))
		assert.deepEqual([ 'Bulb', 'Stand' ].map(name => find(result, 'Shop/Lamp/' + name).values.get('MeshContent')), [ content('rbxassetid://77'), content('rbxassetid://1002') ])
	})
})

test('references', async (t) => {
	const base = (() => {
		const [ a, b ] = [ part('A', at(0, 0, 0)), part('B', at(4, 0, 0)) ]
		const weld = object('WeldConstraint', 'Weld', { CFrame0: placementValue(TYPE.CFRAME, at(4, 0, 0)), Part0Internal: new Link(TYPE.REFERENT, a), Part1Internal: new Link(TYPE.REFERENT, b), State: value(TYPE.INT32, 0, 0, 0, 6) })
		return file(model('Car', [ a, b, weld ], { PrimaryPart: new Link(TYPE.REFERENT, a) }))
	})()

	await t.test('follow their objects, and are empty without them', () => {
		const result = together(base, edit(base, get => remove(get('Car/B')) && get('Car/Weld').values.set('Part1Internal', NO_OBJECT)), edit(base, get => rename(get('Car/A'), 'Body')))
		assert.equal(find(result, 'Car').values.get('PrimaryPart').target, find(result, 'Car/Body'))
		const { values } = find(result, 'Car/Weld')
		assert.deepEqual([ values.get('Part0Internal').target.name, values.get('Part1Internal') ], [ 'Body', NO_OBJECT ])
	})

	await t.test('a weld keeps its parts where each side has put them', () => {
		const shift = (path, to, offset) => edit(base, get => {
			place(get(path), to)
			get('Car/Weld').values.set('CFrame0', placementValue(TYPE.CFRAME, offset))
		})
		const result = together(base, shift('Car/A', at(-2, 0, 0), at(6, 0, 0)), shift('Car/B', at(4, 3, 0), at(4, 3, 0)))
		assert.deepEqual(placementOf(find(result, 'Car/Weld').values.get('CFrame0')).slice(0, 3), [ 6, 3, 0 ])
	})

	await t.test('a weld that does not say where its parts are', () => {
		const bare = edit(base, get => get('Car/Weld').values.delete('CFrame0'))
		const result = together(bare, edit(bare, get => place(get('Car/A'), at(-2, 0, 0))), edit(bare, get => place(get('Car/B'), at(4, 3, 0))))
		assert.deepEqual([ 'Car/A', 'Car/B' ].map(path => placeOf(find(result, path))), [ [ -2, 0, 0 ], [ 4, 3, 0 ] ])
	})
})

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Questions
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('questions', async (t) => {
	await t.test('the same property in different ways', () => {
		const { analysis, asked, mine, theirs } = questions(shop, edit(shop, get => {
			paint(get('Shop/Door'), 200, 20, 20)
			place(get('Shop/Door'), at(10, 8, 0))
		}), edit(shop, get => {
			paint(get('Shop/Door'), 20, 40, 200)
			get('Shop/Door').values.set('Transparency', floats(TYPE.FLOAT32, 0.5))
		}))
		assert.deepEqual(asked, [ [ 'Door', 'red now', 'blue now' ] ])
		assert.deepEqual(analysis.clashes, [ { Id: 'c1', Name: 'Door', ClassName: 'Part', Where: 'Shop', Mine: 'red now', Theirs: 'blue now', Shows: '3d' } ])
		for (const [ root, rgb ] of [ [ mine, [ 200, 20, 20 ] ], [ theirs, [ 20, 40, 200 ] ] ]) {
			const door = find(root, 'Shop/Door')
			assert.deepEqual([ door.values.get('Color3uint8'), placeOf(door), numbersOf(door.values.get('Transparency')) ], [ color(...rgb), [ 10, 8, 0 ], [ 0.5 ] ])
		}
		assert.throws(() => analysis.build({}), /^Error: Choose a version of Door first$/)
	})

	await t.test('similar changes get details', () => {
		const label = (text) => file(screen('Menu', [ object('TextLabel', 'Label', { BackgroundTransparency: floats(TYPE.FLOAT32, 0), Text: textValue(text) }) ]))
		assert.deepEqual(questions(label('Hello'), label('Good evening'), label('Good  evening')).asked, [ [ 'Label', 'says "Good evening" now', 'says "Good  evening" now' ] ])
		const { asked } = questions(shop, edit(shop, get => paint(get('Shop/Door'), 200, 20, 20)), edit(shop, get => paint(get('Shop/Door'), 220, 20, 20)))
		assert.deepEqual(asked, [ [ 'Door', 'red (200, 20, 20) now', 'red (220, 20, 20) now' ] ])
	})

	await t.test('deleted and changed', () => {
		const { asked, mine, theirs } = questions(shop, edit(shop, get => remove(get('Shop/Lamp'))), edit(shop, get => {
			paint(get('Shop/Lamp/Bulb'), 255, 255, 0)
			get('Shop/Lamp').add(part('Shade', at(-10, 9, 0)))
			paint(get('Shop/Door'), 0, 0, 0)
		}))
		assert.deepEqual(asked, [ [ 'Lamp', 'deleted it', 'added 1 part inside, yellow now (1 part)' ] ])
		assert.equal(find(mine, 'Shop/Lamp'), undefined)
		assert.equal(outline(find(theirs, 'Shop/Lamp')), 'Bulb Stand Flicker Shade')
		assert.deepEqual([ mine, theirs ].map(root => find(root, 'Shop/Door').values.get('Color3uint8')), [ color(0, 0, 0), color(0, 0, 0) ])
	})

	await t.test('something that the other side has moved to where a copy of it is now', () => {
		const tree = (x) => model('Tree', [ part('Trunk', at(x, 5, 0)), part('Leaves', at(x, 10, 0)) ])
		const base = file(folder('Wood', [ tree(0), tree(20), part('Ground', at(0, 0, 0)) ]))
		const { asked, mine, theirs } = questions(base, edit(base, get => {
			get('Wood').add(tree(60))
			paint(get('Wood/Tree/Leaves'), 255, 0, 0)
		}), edit(base, get => get('Wood/Tree').children.forEach(node => place(node, combine(at(60, 0, 0), placementOf(node.values.get('CFrame')))))))
		assert.deepEqual(asked, [ [ 'Tree', 'red now (1 part)', 'moved it' ] ])
		assert.deepEqual([ mine, theirs ].map(root => find(root, 'Wood').children.filter(node => node.name == 'Tree').map(node => placeOf(node.children[0])[0]).sort((a, b) => a - b)), [ [ 0, 20, 60 ], [ 20, 60 ] ])
	})

	await t.test('a thing that somebody has replaced is not there twice', () => {
		const { asked, mine, theirs } = questions(shop, edit(shop, get => {
			remove(get('Shop/Door'))
			get('Shop').add(meshPart('Door', at(10, 5, 0), 'rbxassetid://5'))
		}), edit(shop, get => paint(get('Shop/Door'), 255, 0, 0)))
		assert.deepEqual(asked, [ [ 'Door', 'put a new one in its place', 'red now' ] ])
		assert.deepEqual([ mine, theirs ].map(root => find(root, 'Shop').children.filter(({ name }) => name == 'Door').map(({ className }) => className)), [ [ 'MeshPart' ], [ 'Part' ] ])
	})

	await t.test('the mesh of a part and its size are one question', () => {
		const { asked, mine } = questions(shop, edit(shop, get => get('Shop/Lamp/Bulb').values.set('MeshContent', content('rbxassetid://555555'))), edit(shop, get => get('Shop/Lamp/Bulb').values.set('size', floats(TYPE.VECTOR3, 2, 5, 2))))
		assert.deepEqual(asked, [ [ 'Bulb', 'new mesh', 'made 3 studs taller' ] ])
		assert.deepEqual(numbersOf(find(mine, 'Shop/Lamp/Bulb').values.get('size')), [ 2, 2, 2 ])
	})

	await t.test('many of them in one model are one question', () => {
		const each = (func) => edit(shop, get => get('Shop/Fence').children.forEach(func))
		const { analysis, asked } = questions(shop, each(node => paint(node, 200, 20, 20)), each((node, index) => paint(node, 20, 40 + index, 200)))
		assert.deepEqual(asked, [ [ 'Fence', 'red now (12 parts)', 'blue now (12 parts)' ] ])
		assert.equal(analysis.clashes[0].Where, 'Shop')
	})

	await t.test('never more than twelve', () => {
		const base = file(folder('Street', Array.from({ length: 60 }, (_, index) => folder('House ' + index, [ part('Wall', at(index * 9, 0, 0)) ]))))
		const repaint = (...rgb) => edit(base, get => {
			for (let index = 0; index < 40; index++) paint(get(`Street/House ${index}/Wall`), ...rgb, index)
		})
		const { asked } = questions(base, repaint(200, 20), repaint(20, 200))
		assert.deepEqual(asked, [ [ 'Street', 'red now (40 parts)', 'green now (40 parts)' ] ])
	})

	await t.test('another kind of object that cannot have what the other side has changed', () => {
		const { asked, mine, theirs } = questions(shop, edit(shop, get => {
			const lamp = get('Shop/Lamp')
			const other = folder('Lamp', lamp.children)
			remove(lamp)
			get('Shop').add(other)
		}), edit(shop, get => {
			get('Shop/Lamp').values.set('PrimaryPart', new Link(TYPE.REFERENT, get('Shop/Lamp/Stand')))
			paint(get('Shop/Lamp/Bulb'), 9, 9, 9)
		}))
		assert.deepEqual(asked, [ [ 'Lamp', 'made into a Folder', 'new main part (PrimaryPart)' ] ])
		assert.deepEqual([ mine, theirs ].map(root => find(root, 'Shop/Lamp').className), [ 'Folder', 'Model' ])
		assert.equal(find(theirs, 'Shop/Lamp').values.get('PrimaryPart').target, find(theirs, 'Shop/Lamp/Stand'))
		for (const root of [ mine, theirs ]) assert.equal(find(root, 'Shop/Lamp/Bulb').values.get('Color3uint8'), color(9, 9, 9))
	})

	const version = (number) => value(TYPE.INT64, 0, 0, 0, 0, 0, 0, 0, 2 * number)
	const packageLink = (number) => object('PackageLink', 'PackageLink', { PackageContentSerialize: content('rbxassetid://5'), VersionIdSerialize: version(number) })
	const bench = (...more) => model('Bench', [ part('Seat', at(0, 1, 0)), part('Back', at(0, 2, 1)), ...more ])

	await t.test('two updates of the same package are not mixed', () => {
		const base = file(folder('Map', [ bench(packageLink(1)), part('Rock', at(9, 0, 0)) ]))
		const update = (number, change) => edit(base, get => {
			get('Map/Bench/PackageLink').values.set('VersionIdSerialize', version(number))
			change(get)
		})
		const longer = update(2, get => get('Map/Bench/Seat').values.set('size', floats(TYPE.VECTOR3, 8, 1, 2)))
		const newer = update(3, get => {
			paint(get('Map/Bench/Back'), 200, 0, 0)
			paint(get('Map/Rock'), 0, 0, 0)
		})
		const { asked, mine, theirs } = questions(base, longer, newer)
		assert.deepEqual(asked, [ [ 'Bench', 'version 2 of the package now, made 4 studs longer (1 part)', 'version 3 of the package now, red now (1 part)' ] ])
		const look = (root) => [ numbersOf(find(root, 'Map/Bench/Seat').values.get('size'))[0], find(root, 'Map/Bench/Back').values.get('Color3uint8'), find(root, 'Map/Rock').values.get('Color3uint8') ]
		assert.deepEqual([ mine, theirs ].map(look), [ [ 8, color(163, 162, 165), color(0, 0, 0) ], [ 4, color(200, 0, 0), color(0, 0, 0) ] ])
		// With the same update on both sides, everything else fits together
		together(base, longer, edit(longer, get => paint(get('Map/Bench/Back'), 200, 0, 0)))
	})

	await t.test('nor two versions of a package that both have added', () => {
		const add = (number, name) => edit(file(folder('Map', [ part('Rock', at(9, 0, 0)) ])), get => get('Map').add(bench(packageLink(number), part(name, at(0, 5, 0)))))
		const base = edit(add(4, 'Sign'), get => remove(get('Map/Bench')))
		for (const common of [ base, null ]) {
			const { asked, mine, theirs } = questions(common, add(4, 'Sign'), add(5, 'Bin'))
			assert.deepEqual(asked, [ [ 'Bench', 'added it, added 1 part inside, version 4 of the package', 'added it, added 1 part inside, version 5 of the package' ] ])
			assert.deepEqual([ mine, theirs ].map(root => outline(find(root, 'Map/Bench'))), [ 'Seat Back PackageLink Sign', 'Seat Back PackageLink Bin' ])
		}

		// Both have made a package of something that was there
		const plain = file(folder('Map', [ bench() ]))
		const { asked, theirs } = questions(plain, ...[ 1, 2 ].map(number => edit(plain, get => get('Map/Bench').add(packageLink(number)))))
		assert.deepEqual(asked, [ [ 'Bench', 'version 1 of the package', 'version 2 of the package' ] ])
		assert.equal(outline(find(theirs, 'Map/Bench')), 'Seat Back PackageLink')
	})

	await t.test('say first what everybody sees', () => {
		// The scale is only a note here. Studio also changes it when somebody puts other parts into a model
		const { asked } = questions(shop, edit(shop, get => paint(get('Shop/Fence').children[7], 200, 0, 0)), edit(shop, get => {
			get('Shop/Fence').values.set('ScaleFactor', floats(TYPE.FLOAT32, 25))
			setAttribute(get('Shop/Fence'), 'Height', ON)
			const posts = [ ...get('Shop/Fence').children ]
			posts.slice(0, 9).forEach(post => post.values.set('CastShadow', bool(false)))
			posts.slice(0, 5).forEach(post => paint(post, 90, 60, 30))
			posts.slice(10).forEach(remove)
			get('Shop/Fence').add(meshPart('Gate', at(50, 2, 20), 'rbxassetid://1003'))
		}))
		assert.deepEqual(asked, [ [ 'Fence', 'red now (1 part)', 'deleted 2 parts, added 1 part inside, casts no shadow now (9 parts) and more' ] ])
	})

	await t.test('give an example that tells the sides apart', () => {
		const moveAll = (x) => edit(shop, get => get('Shop/Fence').children.forEach((post, index) => place(post, at(index % 2 == 0 ? x : x + 5, 2, index * 4))))
		assert.deepEqual(questions(shop, moveAll(10), moveAll(-10)).asked, [ [ 'Fence', 'moved 12 parts (such as "Post": moved 1 stud)', 'moved 12 parts (such as "Post": moved 26.3 studs)' ] ])
	})

	await t.test('tell objects with the same name apart by where they are', () => {
		const pipe = (z) => edit(shop, get => get('Shop/Door').add(object('Attachment', 'Pipe', { CFrame: placementValue(TYPE.CFRAME, at(0, 0, z)) })))
		assert.deepEqual(questions(shop, pipe(2), pipe(-2)).asked, [ [ 'Pipe', 'added it: at 0, 0, 2', 'added it: at 0, 0, -2' ] ])
		const main = (index) => edit(shop, get => get('Shop/Fence').values.set('PrimaryPart', new Link(TYPE.REFERENT, get('Shop/Fence').children[index])))
		assert.deepEqual(questions(shop, main(0), main(2)).asked, [ [ 'Fence', 'new main part (PrimaryPart) (Post at 0, 2, 20)', 'new main part (PrimaryPart) (Post at 8, 2, 20)' ] ])
		const menu = file(screen('Menu', [ frame('Hint', []), frame('Top', [ frame('Side', []) ]), frame('Bottom', [ frame('Side', []) ]) ]))
		const into = (name) => edit(menu, get => moveTo(get('Menu/Hint'), get(`Menu/${name}/Side`)))
		assert.deepEqual(questions(menu, into('Top'), into('Bottom')).asked, [ [ 'Hint', 'moved into "Side" in "Top"', 'moved into "Side" in "Bottom"' ] ])
	})

	await t.test('are the same from the other side', () => {
		const [ a, b ] = [ edit(shop, get => {
			remove(get('Shop/Lamp'))
			paint(get('Shop/Door'), 1, 1, 1)
		}), edit(shop, get => {
			paint(get('Shop/Lamp/Bulb'), 255, 0, 0)
			paint(get('Shop/Door'), 255, 255, 255)
		}) ]
		assert.deepEqual(questions(shop, a, b).asked.map(([ name, mine, theirs ]) => [ name, theirs, mine ]), questions(shop, b, a).asked)
	})

	await t.test('without a common version', () => {
		const mine = edit(shop, get => {
			paint(get('Shop/Door'), 255, 0, 0)
			get('Shop/Props').add(part('Mine', at(1, 0, 0)))
		})
		const { asked, theirs } = questions(null, mine, edit(shop, get => get('Shop/Props').add(part('Theirs', at(2, 0, 0)))))
		assert.deepEqual(asked, [ [ 'Door', 'added it: red (255, 0, 0)', 'added it: gray (163, 162, 165)' ] ])
		assert.equal(outline(find(theirs, 'Shop/Props')), 'Mine Theirs')
		const analysis = analyze({ base: null, mine, theirs: file(folder('Another', [ part('Thing', at(0, 0, 0)) ])) })
		assert.deepEqual([ analysis.kind, analysis.reason ], [ 'whole', 'Both sides have added a file with this name, and the two have little in common. You can only keep one of them here.' ])
	})
})

test('the list of changes', async (t) => {
	const list = (base, change) => analyze({ base, mine: edit(base, change), theirs: base }).mine.map(({ Action, Name, Where, Count, Text }) => [ Action, Name + (Count > 1 ? ` x${Count}` : ''), Where, Text ])

	await t.test('says what an artist would say', () => {
		const text = (property, bytes) => list(shop, get => get('Shop/Door').values.set(property, bytes))[0]
		assert.deepEqual(text('Material', enumItem(512)), [ 'changed', 'Door', 'Shop', 'material {Part.Material:512} now' ])
		assert.equal(text('Transparency', floats(TYPE.FLOAT32, 0.25))[3], '25% see-through now')
		assert.equal(text('Transparency', floats(TYPE.FLOAT32, 1))[3], 'invisible now')
		assert.equal(text('CastShadow', bool(false))[3], 'casts no shadow now')
		assert.equal(text('Anchored', bool(false))[3], 'not anchored any more')
		assert.equal(text('size', floats(TYPE.VECTOR3, 6, 1, 2))[3], 'made 2 studs longer')
		assert.equal(text('size', floats(TYPE.VECTOR3, 4, 1, 3))[3], 'made 1 stud wider')
		assert.equal(text('size', floats(TYPE.VECTOR3, 2, 0.5, 1))[3], 'made 50% smaller')
		assert.equal(text('size', floats(TYPE.VECTOR3, 5, 2, 2))[3], 'resized to 5 × 2 × 2 studs')
		assert.deepEqual(text('CFrame', placementValue(TYPE.CFRAME, at(10, 4, 0))), [ 'moved', 'Door', 'Shop', 'moved 1 stud down' ])
		assert.equal(text('CFrame', placementValue(TYPE.CFRAME, at(13, 5, 4, 45)))[3], 'moved 5 studs and turned 45°')
		assert.deepEqual(text('Name', textValue('Gate')), [ 'renamed', 'Door', 'Shop', 'renamed to "Gate"' ])
		assert.equal(text('Tags', shared('Open'))[3], 'tag "Open" added')
		assert.equal(list(shop, get => setAttribute(get('Shop/Door'), 'Keys', '\x06\0\0\0\0\0\0\x14\x40'))[0][3], 'attribute Keys: 5 now')
		const coins = file(folder('Player', [ object('IntValue', 'Coins', { Value: value(TYPE.INT64, 0, 0, 0, 0, 0, 0, 0, 10) }) ]))
		assert.equal(list(coins, get => get('Player/Coins').values.set('Value', value(TYPE.INT64, 0, 0, 0, 0, 0, 0, 0, 7)))[0][3], 'value -4 now')
		assert.equal(list(shop, get => get('Shop/Lamp/Flicker').values.set('Source', textValue('print(2)')))[0][3], 'changed the script')
		assert.deepEqual(list(shop, get => moveTo(get('Shop/Lamp'), get('Shop/Props'))), [ [ 'moved', 'Lamp', 'Shop', 'moved into "Props"' ] ])
	})

	await t.test('does not call something a move or a new size that is none', () => {
		const base = file(folder('Things', [ object('Tool', 'Sword', { Grip: placementValue(TYPE.CFRAME, NOWHERE) }, [ meshPart('Handle', at(0, 0, 0), 'rbxassetid://7', { PivotOffset: placementValue(TYPE.CFRAME, NOWHERE) }) ]), model('Gate', [ part('Left', at(-20, 5, 0)), part('Right', at(20, 5, 0)) ]) ]))
		const text = (path, change) => list(base, get => change(get(path)))[0].slice(0, 4).filter((_, index) => index != 2)
		assert.deepEqual(text('Things/Sword/Handle', node => node.values.set('PivotOffset', placementValue(TYPE.CFRAME, at(0, 3, 0)))), [ 'changed', 'Handle', 'moved the pivot' ])
		assert.deepEqual(text('Things/Sword', node => node.values.set('Grip', placementValue(TYPE.CFRAME, at(0, 3, 0)))), [ 'changed', 'Sword', 'held in another way' ])
		assert.deepEqual(text('Things/Gate', node => node.values.set('ScaleFactor', floats(TYPE.FLOAT32, 25))), [ 'changed', 'Gate', 'changed the scale that Studio notes for the model' ])
		assert.deepEqual(text('Things/Gate', node => node.children.forEach(child => place(child, combine(at(0, 0, 0, 90), placementOf(child.values.get('CFrame')))))), [ 'moved', 'Gate', 'turned 90°' ])
	})

	await t.test('does not call a part another one that looks alike when half of a model is somewhere else', () => {
		const base = file(folder('Things', [ model('Rack', Array.from({ length: 12 }, (_, index) => part('Box', at(index * 2, 5, 0), { size: floats(TYPE.VECTOR3, 1, 1 + index / 10, 1) }))), part('Rock', at(99, 0, 0)) ]))
		assert.deepEqual(list(base, get => get('Things/Rack').children.slice(0, 8).forEach((box, index) => place(box, at(index * 2 + 11, 5, 1)))), [ [ 'moved', 'Box x8', 'Things / Rack', 'moved 11 studs' ] ])
	})

	await t.test('is short, and the most important things come first', () => {
		assert.deepEqual(list(shop, get => {
			remove(get('Shop/Lamp'))
			for (const post of get('Shop/Fence').children) paint(post, 90, 60, 30)
			for (const [ index, node ] of [ 'A', 'B', 'C', 'D', 'E', 'F', 'G' ].entries()) get('Shop/Props').add(part(node, at(index, 0, 0)))
			for (const child of [ get('Shop/Door'), get('Shop/Floor') ]) child.values.set('CastShadow', bool(false))
		}), [
			[ 'changed', 'Props', 'Shop', 'added 7 objects: A, B, C and more' ],
			[ 'changed', 'Post x12', 'Shop / Fence', 'brown now' ],
			[ 'deleted', 'Lamp', 'Shop', 'with 3 objects inside' ],
			[ 'changed', 'Floor', 'Shop', 'casts no shadow now' ],
			[ 'changed', 'Door', 'Shop', 'casts no shadow now' ],
		])
	})
})

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Previews
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('previews', async (t) => {
	/** Everything in a preview as 'path mark' */
	const look = (contents) => {
		if (!contents) return null
		const { root } = readModel(contents)
		assert.equal(root.children.length, 1)
		const found = []
		const visit = (node, path) => {
			const mark = attributesOf(node.values.get('AttributesSerialize')).get('LyncMark')
			found.push(path + (mark ? ' ' + textOf('\x01' + mark.substring(1)) : ''))
			for (const child of node.children) visit(child, `${path}/${child.name}`)
		}
		visit(root.children[0], root.children[0].name)
		return { root, found }
	}

	await t.test('a clash and what is around it, without what cannot be seen', () => {
		const base = edit(shop, get => {
			get('Shop/Props').add(part('Far', at(900, 0, 0)))
			get('Shop/Lamp/Bulb').values.set('Anchored', bool(false))
		})
		const analysis = analyze({ base, mine: edit(base, get => remove(get('Shop/Lamp'))), theirs: edit(base, get => paint(get('Shop/Lamp/Bulb'), 255, 0, 0)) })
		assert.deepEqual([ analysis.shows, analysis.clashes[0].Shows ], [ '3d', '3d' ])
		const { root, found } = look(analysis.preview('theirs', { clash: 'c1', picks: {} }))
		assert.deepEqual(found.filter(path => !path.includes('Post')), [ 'Shop', 'Shop/Floor', 'Shop/Door', 'Shop/Fence', 'Shop/Lamp focus', 'Shop/Lamp/Bulb changed', 'Shop/Lamp/Stand' ])
		assert.deepEqual([ find(root, 'Shop/Lamp/Bulb').values.get('Anchored'), find(root, 'Shop/Lamp/Bulb').values.has('PhysicalConfigData') ], [ bool(true), false ])

		// Where it was
		assert.ok(look(analysis.preview('mine', { clash: 'c1', picks: {} })).found.includes('Shop/Floor'))
		assert.ok(!look(analysis.preview('mine', { clash: 'c1', picks: {} })).found.join().includes('Lamp'))
		assert.ok(look(analysis.preview('combined', { clash: 'c1', picks: { c1: 'theirs' } })).found.includes('Shop/Lamp focus'))
		assert.ok(!look(analysis.preview('combined', { clash: 'c1', picks: { c1: 'mine' } })).found.join().includes('Lamp'))
	})

	await t.test('what was added and changed', () => {
		const analysis = analyze({ base: shop, mine: edit(shop, get => get('Shop/Props').add(part('Crate', at(1, 1, 1)))), theirs: edit(shop, get => paint(get('Shop/Door'), 0, 0, 0)) })
		const marked = (side) => look(analysis.preview(side, { clash: null, picks: {} })).found.filter(path => path.includes(' '))
		assert.deepEqual([ 'base', 'mine', 'theirs', 'combined' ].map(marked), [ [ 'Shop/Door changed' ], [ 'Shop/Props/Crate added' ], [ 'Shop/Door changed' ], [ 'Shop/Door changed', 'Shop/Props/Crate added' ] ])
	})

	await t.test('is not larger than 1,500 objects', () => {
		const base = file(folder('Field', [ part('Middle', at(0, 0, 0)), ...Array.from({ length: 4000 }, (_, index) => part('Stone', at(index % 60, 0, Math.floor(index / 60)))) ]))
		const analysis = analyze({ base, mine: edit(base, get => paint(get('Field/Middle'), 1, 1, 1)), theirs: edit(base, get => paint(get('Field/Middle'), 255, 0, 0)) })
		const { found } = look(analysis.preview('mine', { clash: 'c1', picks: {} }))
		assert.ok(found.includes('Field/Middle focus') && found.length > 1400 && found.length <= 1510, String(found.length))
	})

	await t.test('a GUI, with the hidden page that it is about', () => {
		const base = file(screen('Menu', [ frame('Start', []), frame('Settings', [ frame('Row', []), script('Code', 'x') ], { Visible: bool(false) }) ], { Enabled: bool(false) }))
		const show = (number) => edit(base, get => get('Menu/Settings/Row').values.set('ZIndex', value(TYPE.INT32, 0, 0, 0, number * 2)))
		const analysis = analyze({ base, mine: show(3), theirs: show(4) })
		assert.deepEqual([ analysis.shows, analysis.clashes[0].Shows, analysis.clashes[0].Mine ], [ 'gui', 'gui', 'layer (ZIndex) 3 now' ])
		const { root, found } = look(analysis.preview('mine', { clash: 'c1', picks: {} }))
		assert.deepEqual(found, [ 'Menu', 'Menu/Start', 'Menu/Settings', 'Menu/Settings/Row focus' ])
		assert.deepEqual([ find(root, 'Menu').values.get('Enabled'), find(root, 'Menu/Settings').values.get('Visible') ], [ bool(true), bool(true) ])
	})

	await t.test('nothing to see', () => {
		const base = file(folder('Data', [ script('Code', 'a') ]))
		const analysis = analyze({ base, mine: edit(base, get => get('Data/Code').values.set('Source', textValue('b'))), theirs: edit(base, get => get('Data/Code').values.set('Source', textValue('c'))) })
		assert.deepEqual([ analysis.shows, analysis.clashes[0].Shows, analysis.preview('mine', { clash: 'c1', picks: {} }) ], [ 'none', 'none', null ])
	})
})

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Pieces
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('choosing what to keep, piece by piece', async (t) => {
	/** The rows as they can be read: "Name x 2 (where) | mine | theirs | default", with two spaces for each row around it */
	const read = (pieces, indent = '') => pieces.flatMap(({ Name, Count, Where, Mine, Theirs, Default, CanBoth, Pieces }) => [
		`${indent}${Name}${Count > 1 ? ' x ' + Count : ''}${Where && ` (${Where})`} | ${Mine ?? '-'} | ${Theirs ?? '-'} | ${CanBoth ? 'both' : Default ?? '?'}`, ...read(Pieces, indent + '  '),
	])
	const all = (pieces) => pieces.flatMap(piece => [ piece, ...all(piece.Pieces) ])
	const leavesOf = (pieces) => all(pieces).filter(({ Pieces }) => Pieces.length == 0)
	/** What two people have done to a model, and what becomes of picks by the names of the rows. 'Door/Color' is the row in the other one */
	const choose = (base, mine, theirs) => {
		const analysis = analyze({ base, mine, theirs })
		assert.equal(analysis.kind, 'model', analysis.reason)
		const pieces = analysis.pieces()
		const idOf = (path) => {
			const found = path.split('/').reduce((row, name) => all(row.Pieces).find(({ Name }) => Name == name) ?? assert.fail(`${path}:\n${read(pieces).join('\n')}`), { Pieces: pieces })
			return found.Id
		}
		const picksOf = (names) => Object.fromEntries(Object.entries(names).map(([ name, pick ]) => [ /^c\d$/.test(name) ? name : idOf(name), pick ]))
		return { analysis, pieces, rows: read(pieces), idOf, take: (names) => readModel(analysis.build(picksOf(names))).root, picksOf }
	}
	const colorOf = (root, path) => [ ...find(root, path).values.get('Color3uint8').substring(1) ].map(byte => byte.charCodeAt(0)).join()
	const RED = [ 200, 20, 20 ], BLUE = [ 20, 40, 200 ], GRAY = '163,162,165'

	await t.test('what only one side has done can be left out', () => {
		const { analysis, pieces, rows, take } = choose(shop, edit(shop, get => {
			paint(get('Shop/Door'), ...RED)
			get('Shop/Props').add(model('Crate', [ part('Box', at(1, 1, 1)) ]))
		}), edit(shop, get => {
			remove(get('Shop/Lamp'))
			place(get('Shop/Floor'), at(0, -1, 0))
		}))
		assert.deepEqual(rows, [
			'Shop | added 1 object inside, red now (1 part) | moved 1 part, deleted 1 object | ?',
			'  Floor | - | moved 1 stud down | theirs',
			'  Door | red now | - | mine',
			'  Lamp | - | deleted it | theirs',
			'  Crate (Props) | added it | - | mine',
		])
		const { Key, ...door } = pieces[0].Pieces[1]
		assert.deepEqual([ door, typeof Key, pieces[0].Key ], [ { Id: 'p3', Name: 'Door', ClassName: 'Part', Where: '', Count: 1, Mine: 'red now', Theirs: null, Default: 'mine', CanBoth: false, Clash: null, Pieces: [] }, 'string', null ])
		const look = (root) => [ outline(find(root, 'Shop')), colorOf(root, 'Shop/Door'), placeOf(find(root, 'Shop/Floor'))[1] ]
		const posts = 'Floor Door Fence(' + Array(12).fill('Post').join(' ') + ')'
		assert.deepEqual(look(take({})), [ `${posts} Props(Crate(Box))`, RED.join(), -1 ])
		assert.deepEqual(look(take({ Crate: 'theirs', Floor: 'mine' })), [ `${posts} Props`, RED.join(), 0 ])
		assert.deepEqual(look(take({ Lamp: 'mine', Door: 'theirs' })), [ `${posts} Lamp(Bulb Stand Flicker) Props(Crate(Box))`, GRAY, -1 ])
		assert.deepEqual(analysis.pieces(), analyze({ base: shop, mine: analysis.build({ p3: 'mine', p2: 'mine', p4: 'mine', p5: 'mine' }), theirs: analysis.build({ p2: 'theirs', p3: 'theirs', p4: 'theirs', p5: 'theirs' }) }).pieces())
	})

	await t.test('the key of a decision is another one only if somebody has changed what it is about', () => {
		const fenceColor = (get, rgb) => get('Shop/Fence').children.slice(0, 3).forEach((post, index) => paint(post, ...rgb, index))
		const mine = edit(shop, get => {
			paint(get('Shop/Lamp/Bulb'), ...RED)
			place(get('Shop/Door'), at(11, 5, 0))
			get('Shop/Lamp/Flicker').values.set('Source', textValue('print(2)'))
			get('Shop/Props').add(model('Sign', [ part('Board', at(1, 1, 1)), part('Post', at(1, 0, 1)) ]))
			get('Shop/Lamp').values.set('PrimaryPart', new Link(TYPE.REFERENT, get('Shop/Lamp/Stand')))
			fenceColor(get, [ 200, 20 ])
		})
		const theirs = edit(shop, get => fenceColor(get, [ 20, 200 ]))
		const keysOf = (file) => leavesOf(choose(shop, file, theirs).pieces).map(({ Name, Key }) => [ Name, Key ])
		const before = keysOf(mine)
		assert.deepEqual(before.map(([ name ]) => name), [ 'Door', 'Post', 'Main part', 'Bulb', 'Flicker', 'Sign' ])
		assert.equal(new Set(before.map(([ , key ]) => key)).size, 6)
		const changedBy = (change) => {
			const now = new Set(keysOf(edit(mine, change)).map(([ , key ]) => key))
			return before.filter(([ , key ]) => !now.has(key)).map(([ name ]) => name)
		}
		// The same words about another content
		assert.deepEqual(changedBy(get => paint(get('Shop/Lamp/Bulb'), 210, 30, 30)), [ 'Bulb' ])
		assert.deepEqual(changedBy(get => place(get('Shop/Door'), at(10, 5, 1))), [ 'Door' ])
		assert.deepEqual(changedBy(get => get('Shop/Lamp/Flicker').values.set('Source', textValue('print(3)'))), [ 'Flicker' ])
		assert.deepEqual(changedBy(get => get('Shop/Props/Sign/Board').values.set('size', floats(TYPE.VECTOR3, 9, 9, 9))), [ 'Sign' ])
		assert.deepEqual(changedBy(get => paint(get('Shop/Fence').children[1], 220, 20, 1)), [ 'Post' ])
		// Something else has changed, also about the same objects or what they are in
		assert.deepEqual(changedBy(get => {
			paint(get('Shop/Floor'), ...BLUE)
			paint(get('Shop/Door'), ...BLUE)
			rename(get('Shop/Lamp/Bulb'), 'Light')
			get('Shop/Fence').children.slice(3).forEach((post, index) => paint(post, 200, 20, 100 + index))
			for (const name of [ 'Bulb', 'Stand' ]) {
				const part = get(`Shop/Lamp/${name == 'Bulb' ? 'Light' : name}`)
				place(part, combine(at(0.1, 0, 3, 30), placementOf(part.values.get('CFrame'))))
			}
		}), [])

		// A newer Studio has saved it: with more properties, and with other names and types of some values
		assert.deepEqual(changedBy((get, root) => eachNode(root, node => node.className == 'Part' && node.values.set('Massless', bool(false)))), [])
		const inOldForm = (file) => edit(file, (get, root) => eachNode(root, node => {
			const mesh = node.values.get('MeshContent')
			if (!mesh || !node.values.delete('MeshContent')) return
			node.values.set('MeshId', value(TYPE.STRING) + mesh.substring(1))
			node.values.set('Tags', textValue(''))
		}))
		const more = edit(mine, get => {
			get('Shop/Lamp/Stand').values.set('MeshContent', content('rbxassetid://555555'))
			get('Shop/Props').add(meshPart('Vase', at(2, 2, 2), 'rbxassetid://777777'))
		})
		const [ older, newer ] = [ inOldForm(more), more ].map(file => leavesOf(choose(inOldForm(shop), file, inOldForm(theirs)).pieces).map(({ Name, Key }) => [ Name, Key ]))
		assert.deepEqual([ 'Vase', 'Stand' ].map(wanted => older.some(([ name ]) => name == wanted)), [ true, true ])
		assert.deepEqual(newer, older)
	})

	await t.test('all of one side is the file of that side', () => {
		const [ mine, theirs ] = [ edit(shop, get => {
			paint(get('Shop/Door'), ...RED)
			remove(get('Shop/Lamp'))
		}), edit(shop, get => {
			paint(get('Shop/Door'), ...BLUE)
			paint(get('Shop/Lamp/Bulb'), ...BLUE)
			get('Shop/Props').add(part('Crate', at(1, 1, 1)))
		}) ]
		const { analysis, pieces } = choose(shop, mine, theirs)
		for (const [ side, contents ] of [ [ 'mine', mine ], [ 'theirs', theirs ] ]) {
			assert.equal(analysis.build(Object.fromEntries(leavesOf(pieces).map(({ Id }) => [ Id, side ]))), contents)
		}
	})

	await t.test('the pick of a piece counts more than the one of its question', () => {
		const base = edit(shop, get => get('Shop/Fence').children.forEach((post, index) => rename(post, `Post ${index}`)))
		const paintAll = (rgb) => edit(base, get => get('Shop/Fence').children.slice(0, 4).forEach((post, index) => paint(post, ...rgb, index)))
		const { analysis, pieces, rows, take } = choose(base, paintAll([ 200, 20 ]), paintAll([ 20, 200 ]))
		assert.deepEqual(rows, [ 'Fence (Shop) | red now (4 parts) | green now (4 parts) | ?', ...[ 0, 1, 2, 3 ].map(index => `  Post ${index} | red now | green now | ?`) ])
		assert.deepEqual(analysis.clashes.map(({ Id, Mine }) => [ Id, Mine ]), [ [ 'c1', 'red now (4 parts)' ] ])
		assert.deepEqual([ pieces[0].Clash, ...pieces[0].Pieces.map(({ Clash }) => Clash) ], Array(5).fill('c1'))
		const root = take({ c1: 'mine', 'Post 2': 'theirs' })
		assert.deepEqual([ 0, 1, 2, 3 ].map(index => colorOf(root, `Shop/Fence/Post ${index}`)), [ '200,20,0', '200,20,1', '20,200,2', '200,20,3' ])

		// Everything that both have changed needs an answer
		assert.throws(() => analysis.build({}), /^Error: Choose a version of Fence first$/)
		assert.throws(() => take({ 'Post 2': 'theirs' }), /^Error: Choose a version of Post 0, Post 1 and Post 3 first$/)
		assert.throws(() => take({ 'Post 2': 'both', c1: 'neither' }), /^Error: Choose a version of Fence first$/)
	})

	await t.test('several changes of one object, each by itself', () => {
		const { rows, take } = choose(shop, edit(shop, get => {
			paint(get('Shop/Door'), ...RED)
			setAttribute(get('Shop/Door'), 'IsOpen', ON)
			setAttribute(get('Shop/Door'), 'Price', '\x04\x05\0\0\0')
		}), edit(shop, get => {
			paint(get('Shop/Door'), ...BLUE)
			place(get('Shop/Door'), at(10, 5, 9))
			get('Shop/Door').values.set('Tags', shared('Door\0Loud'))
		}))
		assert.deepEqual(rows, [
			'Door (Shop) | red now and more | moved 9 studs, blue now and more | ?',
			'  Place | - | moved 9 studs | theirs',
			'  Color | red now | blue now | ?',
			'  Other settings | attribute IsOpen: on now, attribute Price: 5 now | - | mine',
			'  Other settings | - | tag "Door" added, tag "Loud" added | theirs',
		])
		const door = find(take({ Color: 'theirs', Place: 'mine', 'Other settings': 'theirs' }), 'Shop/Door')
		assert.deepEqual([ door.values.get('Color3uint8'), placeOf(door), attributesOf(door.values.get('AttributesSerialize')).size, tagsOf(door.values.get('Tags')) ], [ color(...BLUE), [ 10, 5, 0 ], 0, [ 'Door', 'Loud' ] ])
	})

	await t.test('the same about objects with the same name is one row', () => {
		const { pieces, rows, take } = choose(shop, edit(shop, get => {
			get('Shop/Fence').children.forEach((post, index) => index < 8 && paint(post, ...RED))
			for (let index = 0; index < 3; index++) get('Shop/Props').add(model('Crate', [ part('Box', at(index * 5, 1, 1)) ]))
		}), edit(shop, get => paint(get('Shop/Door'), ...BLUE)))
		assert.deepEqual(rows, [ 'Shop | added 3 objects inside, red now (8 parts) | blue now (1 part) | ?', '  Door | - | blue now | theirs', '  Post x 8 (Fence) | red now | - | mine', '  Crate x 3 (Props) | added it | - | mine' ])
		assert.equal(pieces[0].Pieces[1].Count, 8)
		const root = take({ Post: 'theirs' })
		assert.ok(find(root, 'Shop/Fence').children.every(post => post.values.get('Color3uint8') == color(163, 162, 165)))
		assert.equal(find(root, 'Shop/Props').children.length, 3)
	})

	await t.test('many rows next to each other are arranged', () => {
		const base = file(folder('Street', Array.from({ length: 30 }, (_, index) => part(index < 20 ? `House ${index}` : 'Stone', at(index * 9, 0, 0)))))
		const { rows, take } = choose(base, edit(base, get => get('Street').children.slice(0, 18).forEach(remove)), edit(base, get => {
			get('Street').children.slice(20).forEach((stone, index) => place(stone, at(0, 0, index * 7)))
		}))
		assert.deepEqual(rows.filter(row => !/^    /.test(row)), [
			'Street | deleted 18 parts | moved 10 parts | ?', '  House 0, House 1 and 16 more | deleted 18 parts | - | mine', '  Stone x 10 | - | moved 10 parts | theirs',
		])
		assert.equal(rows[2], '    House 0 | deleted it | - | mine')
		assert.deepEqual(find(take({ 'House 3': 'theirs' }), 'Street').children.map(({ name }) => name).slice(0, 3), [ 'House 3', 'House 18', 'House 19' ])
	})

	await t.test('a model that somebody has deleted, and what the other side has done in it', () => {
		const { rows, take, analysis } = choose(shop, edit(shop, get => remove(get('Shop/Lamp'))), edit(shop, get => {
			paint(get('Shop/Lamp/Bulb'), ...BLUE)
			get('Shop/Lamp').add(model('Shade', [ part('Cloth', at(-10, 9, 0)) ]))
		}))
		assert.deepEqual(rows, [
			'Lamp (Shop) | deleted it | added 1 object inside, blue now (1 part) | ?', '  Bulb | deleted it | blue now | ?', '  Shade | deleted "Lamp" with everything in it | added it | ?', '  The rest of Lamp | deleted it | - | ?',
		])
		const shapeOf = (names) => outline(find(take(names), 'Shop')).replace(/^.*\) ?/, '')
		assert.equal(outline(find(take({ c1: 'theirs' }), 'Shop/Lamp')), 'Bulb Stand Flicker Shade(Cloth)')
		assert.equal(outline(find(take({ c1: 'theirs', Bulb: 'mine' }), 'Shop/Lamp')), 'Stand Flicker Shade(Cloth)')
		assert.equal(find(take({ c1: 'mine' }), 'Shop/Lamp'), undefined)
		// Without the model around it, it lies in the nearest one that is there
		assert.equal(shapeOf({ c1: 'mine', Bulb: 'theirs' }), 'Props Bulb')
		assert.equal(colorOf(take({ c1: 'mine', Bulb: 'theirs' }), 'Shop/Bulb'), BLUE.join())
		assert.equal(shapeOf({ c1: 'mine', Shade: 'theirs' }), 'Props Shade(Cloth)'.replace(/^.*\) ?/, ''))
		assert.throws(() => take({ Bulb: 'theirs' }), /^Error: Choose a version of Shade and Lamp first$/)
		assert.equal(analysis.clashes.length, 1)
	})

	await t.test('what somebody has put into a part that the other one has deleted', () => {
		const { rows, take } = choose(shop, edit(shop, get => {
			get('Shop/Lamp/Bulb').add(object('PointLight', 'Light', { Brightness: floats(TYPE.FLOAT32, 3) }))
			paint(get('Shop/Lamp/Stand'), ...RED)
		}), edit(shop, get => remove(get('Shop/Lamp'))))
		assert.deepEqual(rows, [
			'Lamp (Shop) | added 1 object inside, red now (1 part) | deleted it | ?', '  Bulb | added 1 object inside | deleted it | ?', '  Stand | red now | deleted it | ?', '  The rest of Lamp | - | deleted it | ?',
		])
		assert.equal(outline(find(take({ c1: 'theirs', Bulb: 'mine' }), 'Shop/Bulb')), 'Light')
		assert.equal(outline(find(take({ c1: 'mine', Bulb: 'theirs' }), 'Shop/Lamp')), 'Stand Flicker')

		// Also in a part that is not in a model that was deleted, and deeper inside of it
		const base = edit(shop, get => get('Shop/Door').add(object('SurfaceGui', 'Sign', {}, [ frame('Panel', []) ])))
		const door = choose(base, edit(base, get => remove(get('Shop/Door'))), edit(base, get => get('Shop/Door/Sign/Panel').add(frame('Price', []))))
		assert.deepEqual(door.rows, [ 'Door (Shop) | deleted it | added 1 object inside | ?' ])
	})

	await t.test('what refers to something that comes back refers to it again', () => {
		const weld = (a, b) => object('WeldConstraint', 'WeldConstraint', { Enabled: bool(true), Part0Internal: new Link(TYPE.REFERENT, a), Part1Internal: new Link(TYPE.REFERENT, b) })
		const base = edit(shop, get => {
			get('Shop/Lamp').values.set('PrimaryPart', new Link(TYPE.REFERENT, get('Shop/Lamp/Stand')))
			get('Shop/Lamp/Bulb').add(weld(get('Shop/Lamp/Bulb'), get('Shop/Lamp/Stand')))
		})
		const { rows, take } = choose(base, edit(base, get => {
			remove(get('Shop/Lamp/Stand'))
			get('Shop/Lamp').values.set('PrimaryPart', NO_OBJECT)
			get('Shop/Lamp/Bulb/WeldConstraint').values.set('Part1Internal', NO_OBJECT)
			get('Shop/Lamp/Bulb/WeldConstraint').values.set('Enabled', bool(false))
			rename(get('Shop/Lamp'), 'Lantern')
		}), edit(base, get => rename(get('Shop/Lamp'), 'Light')))
		assert.deepEqual(rows.map(row => row.trim()), [
			'Lamp (Shop) | renamed to "Lantern", deleted 1 part, switched off (1 object) | renamed to "Light" | ?', 'Name | renamed to "Lantern" | renamed to "Light" | ?', 'WeldConstraint (Bulb) | switched off | - | mine', 'Stand | deleted it | - | mine',
		])
		const targets = (names) => {
			const lamp = find(take(names), 'Shop').children.find(({ children }) => children.some(({ name }) => name == 'Bulb'))
			return [ lamp.name, ...[ lamp.values.get('PrimaryPart'), find(lamp, 'Bulb/WeldConstraint').values.get('Part1Internal') ].map(value => value.target?.name) ]
		}
		assert.deepEqual(targets({ Name: 'mine' }), [ 'Lantern', undefined, undefined ])
		assert.deepEqual(targets({ Name: 'theirs', Stand: 'theirs' }), [ 'Light', 'Stand', 'Stand' ])
		// Nor does it matter whether somebody has clicked on what is taken already
		assert.deepEqual(targets({ Name: 'mine', Stand: 'theirs' }), [ 'Lantern', 'Stand', 'Stand' ])
		assert.deepEqual(targets({ Name: 'mine', Stand: 'theirs', WeldConstraint: 'mine' }), [ 'Lantern', 'Stand', 'Stand' ])
	})

	await t.test('what stays without its model stays at the same place in the world', () => {
		const away = combine(at(100, 0, 50), at(0, 0, 0, 90).map(Math.fround))
		const { rows, take } = choose(shop, edit(shop, get => remove(get('Shop/Lamp'))), edit(shop, get => {
			for (const name of [ 'Bulb', 'Stand' ]) place(get(`Shop/Lamp/${name}`), combine(away, placementOf(get(`Shop/Lamp/${name}`).values.get('CFrame'))))
			paint(get('Shop/Lamp/Bulb'), ...BLUE)
		}))
		assert.deepEqual(rows, [ 'Lamp (Shop) | deleted it | moved 125 studs and turned 90°, blue now (1 part) | ?', '  Bulb | deleted it | blue now | ?', '  The rest of Lamp | deleted it | moved 125 studs and turned 90° | ?' ])
		assert.deepEqual(placeOf(find(take({ Bulb: 'theirs', 'The rest of Lamp': 'mine' }), 'Shop/Bulb')), [ 100, 8, 60 ])
	})

	await t.test('a group that somebody has taken apart', () => {
		const { rows, take } = choose(shop, edit(shop, get => {
			for (const node of [ ...get('Shop/Lamp').children ]) moveTo(node, get('Shop'))
			remove(get('Shop/Lamp'))
		}), edit(shop, get => {
			rename(get('Shop/Lamp'), 'Lantern')
			paint(get('Shop/Lantern/Bulb'), ...BLUE)
		}))
		assert.deepEqual(rows, [ 'Lamp (Shop) | ungrouped it | renamed to "Lantern", blue now (1 part) | ?', '  Bulb | - | blue now | theirs', '  The rest of Lamp | ungrouped it | renamed to "Lantern" | ?' ])
		assert.match(outline(find(take({ 'The rest of Lamp': 'mine' }), 'Shop')), /\) Bulb Stand Flicker Props$|\) Props Bulb Stand Flicker$/)
		const kept = take({ 'The rest of Lamp': 'theirs', Bulb: 'mine' })
		assert.equal(outline(find(kept, 'Shop/Lantern')), 'Bulb Stand Flicker')
		assert.equal(colorOf(kept, 'Shop/Lantern/Bulb'), GRAY)
	})

	await t.test('what is in a group that was only taken apart stays next to its other contents', () => {
		const { rows, take } = choose(shop, edit(shop, get => {
			for (const post of [ ...get('Shop/Fence').children ]) moveTo(post, get('Shop'))
			remove(get('Shop/Fence'))
		}), edit(shop, get => {
			get('Shop/Fence').children.forEach((post, index) => place(post, at(index * 4 + 100, index == 5 ? 9 : 2, 20)))
			get('Shop/Fence').add(part('Vase', at(100, 3, 20)))
		}))
		assert.deepEqual(rows.slice(1), [ '  Post | - | moved 7 studs up | theirs', '  Vase | - | added it | theirs', '  The rest of Fence | ungrouped it | moved 100 studs | ?' ])
		const look = (names) => {
			const things = find(take({ 'The rest of Fence': 'mine', ...names }), 'Shop').children.filter(({ name }) => /Post|Vase/.test(name)).map(placeOf)
			return [ Math.max(...things.map(([ x ]) => x)), ...things.filter(([ , y ]) => y != 2) ]
		}
		for (const names of [ {}, { Vase: 'theirs' }, { Post: 'theirs' } ]) assert.deepEqual(look(names), [ 44, [ 20, 9, 20 ], [ 0, 3, 20 ] ])
		assert.deepEqual(look({ Vase: 'mine' }), [ 44, [ 20, 9, 20 ] ])
	})

	await t.test('a new group comes with what was put into it', () => {
		const { rows, take } = choose(shop, edit(shop, get => {
			const group = model('Entrance', [])
			get('Shop').add(group)
			for (const name of [ 'Door', 'Floor' ]) moveTo(get(`Shop/${name}`), group)
		}), edit(shop, get => paint(get('Shop/Door'), ...BLUE)))
		assert.deepEqual(rows, [ 'Shop | added 1 object inside | blue now (1 part) | ?', '  Door | - | blue now | theirs', '  Entrance | added it and put 2 objects into it | - | mine' ])
		const root = take({ Entrance: 'theirs' })
		assert.deepEqual([ find(root, 'Shop/Entrance'), colorOf(root, 'Shop/Door') ], [ undefined, BLUE.join() ])
		assert.equal(outline(find(take({ Door: 'mine' }), 'Shop/Entrance')).split(' ').sort().join(), 'Door,Floor')
	})

	await t.test('something that was replaced is there only once, unless both have put a new one there', () => {
		const replace = (path, ...added) => edit(shop, get => {
			remove(get(path))
			get('Shop').add(...added)
		})
		const signs = (root, name) => find(root, 'Shop').children.filter(child => child.name == name).map(({ className, children }) => className + children.length)
		const one = choose(shop, replace('Shop/Door', meshPart('Door', at(10, 5, 0), 'rbxassetid://5')), edit(shop, get => paint(get('Shop/Floor'), ...BLUE)))
		assert.equal(one.rows[2], '  Door | put a new one in its place | - | mine')
		assert.deepEqual([ {}, { Door: 'theirs' } ].map(names => signs(one.take(names), 'Door')), [ [ 'MeshPart0' ], [ 'Part0' ] ])

		const [ mine, theirs ] = [ meshPart('Lamp', at(-10, 6, 0), 'rbxassetid://77'), folder('Lamp', [ script('A', 'a'), script('B', 'b'), part('Tube', at(-9, 6, 0)) ]) ].map(lamp => replace('Shop/Lamp', lamp))
		const both = choose(shop, mine, theirs)
		assert.deepEqual(both.rows, [ 'Lamp (Shop) | put a new one in its place | put a new one in its place | both' ])
		assert.deepEqual([ 'mine', 'theirs', 'both' ].map(pick => signs(both.take({ Lamp: pick }), 'Lamp').sort()), [ [ 'MeshPart0' ], [ 'Folder3' ], [ 'Folder3', 'MeshPart0' ] ])
		assert.equal(signs(both.take({ c1: 'both' }), 'Lamp').length, 2)
		assert.deepEqual([ both.analysis.build({ Id: 'x', c1: 'mine' }), both.analysis.build(both.picksOf({ Lamp: 'theirs' })) ], [ mine, theirs ])
	})

	await t.test('the same new object in two different places', () => {
		const gui = (inside, outside) => file(screen('Gui', [ frame('Top', [ frame('Title', []), ...inside ]), ...outside ]))
		const close = () => frame('Close', [ frame('Icon', []), frame('Edge', []) ])
		const { rows, take } = choose(null, gui([ close() ], []), gui([], [ close() ]))
		assert.deepEqual(rows, [ 'Close (Gui / Top) | in "Top" | in "Gui" | mine' ])
		assert.deepEqual([ {}, { Close: 'mine' }, { Close: 'theirs' } ].map(names => outline(take(names))), [ 'Gui(Top(Title Close(Icon Edge)))', 'Gui(Top(Title Close(Icon Edge)))', 'Gui(Top(Title) Close(Icon Edge))' ])
	})

	await t.test('what does not work without something else is one piece with it', () => {
		// A new part with its texture, its weld, and a weld elsewhere that was made for it
		const weld = (a, b) => object('WeldConstraint', 'WeldConstraint', { Part0Internal: new Link(TYPE.REFERENT, a), Part1Internal: new Link(TYPE.REFERENT, b), State: value(TYPE.INT32, 0, 0, 0, 0) })
		const handle = choose(shop, edit(shop, get => {
			const made = part('Handle', at(11, 5, 0), {}, [ object('Decal', 'Decal', { TextureContent: content('rbxassetid://9') }) ])
			get('Shop').add(made)
			get('Shop/Props').add(weld(get('Shop/Door'), made))
		}), shop)
		assert.deepEqual(handle.rows, [ 'Handle (Shop) | added it | - | mine' ])

		// The kind of object, and what only the old kind has
		const kind = choose(shop, edit(shop, get => {
			const other = folder('Lamp', get('Shop/Lamp').children)
			remove(get('Shop/Lamp'))
			get('Shop').add(other)
		}), edit(shop, get => get('Shop/Lamp').values.set('PrimaryPart', new Link(TYPE.REFERENT, get('Shop/Lamp/Stand')))))
		assert.deepEqual(kind.rows, [ 'Lamp (Shop) | made into a Folder | new main part (PrimaryPart) | ?' ])

		// A part and its mesh, its size and its place
		const mesh = choose(shop, edit(shop, get => {
			get('Shop/Lamp/Bulb').values.set('MeshContent', content('rbxassetid://555555'))
			get('Shop/Lamp/Bulb').values.set('size', floats(TYPE.VECTOR3, 2, 5, 2))
			place(get('Shop/Lamp/Bulb'), at(-10, 9.5, 0))
			paint(get('Shop/Lamp/Bulb'), ...RED)
		}), shop)
		assert.deepEqual(mesh.rows, [ 'Bulb (Shop / Lamp) | moved 1.5 studs up, new mesh, red now | - | mine', '  Place and mesh | moved 1.5 studs up, new mesh | - | mine', '  Color | red now | - | mine' ])
	})

	await t.test('the places and sizes in a model that somebody has scaled are one piece', () => {
		const { rows, take } = choose(shop, edit(shop, get => {
			get('Shop/Lamp').values.set('ScaleFactor', floats(TYPE.FLOAT32, 2))
			for (const [ name, y ] of [ [ 'Bulb', 16 ], [ 'Stand', 8 ] ]) {
				place(get(`Shop/Lamp/${name}`), at(-10, y, 0))
				get(`Shop/Lamp/${name}`).values.set('size', floats(TYPE.VECTOR3, 4, 4, 4))
			}
		}), edit(shop, get => {
			place(get('Shop/Lamp/Stand'), at(-10, 4, 3))
			paint(get('Shop/Lamp/Bulb'), ...BLUE)
		}))
		assert.deepEqual(rows, [ 'Lamp (Shop) | made 2 times as big with the scale tool | moved 1 part, blue now (1 part) | ?', '  Scale | made 2 times as big with the scale tool | moved 1 part | ?', '  Bulb | - | blue now | theirs' ])
		const look = (names) => [ 'Bulb', 'Stand' ].map(name => find(take(names), `Shop/Lamp/${name}`)).map(node => [ ...placeOf(node).slice(1), numbersOf(node.values.get('size'))[0], node.values.get('Color3uint8') == color(...BLUE) ])
		assert.deepEqual(look({ Scale: 'mine' }), [ [ 16, 0, 4, true ], [ 8, 0, 4, false ] ])
		assert.deepEqual(look({ Scale: 'theirs', Bulb: 'mine' }), [ [ 8, 0, 2, false ], [ 4, 3, 2, false ] ])

		// What has only got larger with everything else is a part of the rest that nobody has touched
		const grown = choose(shop, edit(shop, get => {
			for (const model of [ get('Shop'), get('Shop/Lamp'), get('Shop/Fence') ]) model.values.set('ScaleFactor', floats(TYPE.FLOAT32, 2))
			eachNode(get('Shop'), node => {
				if (!node.values.has('size')) return
				place(node, placementOf(node.values.get('CFrame')).map((number, index) => index < 3 ? number * 2 : number))
				node.values.set('size', floats(TYPE.VECTOR3, ...numbersOf(node.values.get('size')).map(number => number * 2)))
			})
			paint(get('Shop/Lamp/Stand'), ...RED)
		}), edit(shop, get => remove(get('Shop/Lamp'))))
		assert.deepEqual(grown.rows.slice(2), [
			'  Lamp | made 2 times as big with the scale tool, red now (1 part) | deleted it | ?', '    Stand | red now | deleted it | ?', '    The rest of Lamp | made 2 times as big with the scale tool | deleted it | ?',
		])
	})

	await t.test('a question does not answer itself, also if each side has done something else', () => {
		const add = (name) => (get) => get('Shop/Lamp').add(part(name, at(-10, 9, 0)))
		const note = (get) => get('Shop/Lamp').values.set('ScaleFactor', floats(TYPE.FLOAT32, 2))
		const { analysis, rows, take } = choose(shop, edit(shop, get => {
			note(get)
			add('Shade')(get)
		}), edit(shop, add('Cable')))
		assert.deepEqual(analysis.clashes.map(({ Name }) => Name), [ 'Lamp' ])
		assert.deepEqual(rows, [ 'Lamp (Shop) | added 1 part inside (such as "Shade": added it) | added 1 part inside (such as "Cable": added it) | ?', '  Shade | added it | - | ?', '  Cable | - | added it | ?' ])
		assert.throws(() => analysis.build({}), /^Error: Choose a version of Lamp first$/)
		assert.match(outline(find(take({ c1: 'mine', Cable: 'theirs' }), 'Shop/Lamp')), /Shade/)
	})

	await t.test('two versions of a package are one piece', () => {
		const version = (number) => value(TYPE.INT64, 0, 0, 0, 0, 0, 0, 0, 2 * number)
		const link = object('PackageLink', 'PackageLink', { PackageContentSerialize: content('rbxassetid://5'), VersionIdSerialize: version(1) })
		const base = file(folder('Map', [ model('Bench', [ part('Seat', at(0, 1, 0)), part('Back', at(0, 2, 1)), link ]) ]))
		const update = (number, change) => edit(base, get => {
			get('Map/Bench/PackageLink').values.set('VersionIdSerialize', version(number))
			change(get)
		})
		const newer = update(3, get => {
			paint(get('Map/Bench/Back'), ...RED)
			get('Map/Bench').add(part('Arm', at(2, 1, 0)))
		})
		const both = choose(base, update(2, get => remove(get('Map/Bench/Seat'))), newer)
		assert.deepEqual(both.rows, [ 'Bench (Map) | deleted 1 part, version 2 of the package now | added 1 part inside, version 3 of the package now, red now (1 part) | ?' ])
		// If only one side has updated it, what the other one has done in it is a row of its own
		const one = choose(base, edit(base, get => paint(get('Map/Bench/Seat'), ...BLUE)), newer)
		assert.deepEqual(one.rows, [ 'Bench (Map) | blue now (1 part) | added 1 part inside, version 3 of the package now, red now (1 part) | ?', '  Package | - | added 1 part inside, version 3 of the package now, red now (1 part) | theirs', '  Seat | blue now | - | mine' ])
		assert.deepEqual([ outline(find(one.take({ Package: 'mine' }), 'Map/Bench')), colorOf(one.take({ Package: 'mine' }), 'Map/Bench/Seat') ], [ 'Seat Back PackageLink', BLUE.join() ])
	})

	await t.test('a model with very many rows stays one piece', () => {
		const base = file(folder('World', [ folder('Field', Array.from({ length: 4000 }, (_, index) => part(`Stone ${index}`, at(index % 60 * 5, 0, Math.floor(index / 60) * 5)))), part('House', at(0, 9, 0)) ]))
		const { pieces, rows, take } = choose(base, edit(base, get => get('World/Field').children.forEach((stone, index) => index < 2500 && paint(stone, index % 250, index % 200, 9))), edit(base, get => {
			get('World/Field').children.forEach((stone, index) => index >= 2500 && place(stone, at(index, 50, index % 7)))
			paint(get('World/House'), ...RED)
		}))
		assert.ok(rows.length < 10, rows.length)
		const text = 'changed the color of 2500 parts'
		assert.deepEqual(rows.slice(0, 4), [ `World | ${text} | moved 1500 parts, red now (1 part) | ?`, `  Field | ${text} | moved 1500 parts | ?`, `    2500 objects | ${text} | - | mine`, '    1500 objects | - | moved 1500 parts | theirs' ])
		const root = take({ '1500 objects': 'mine' })
		assert.deepEqual([ placeOf(find(root, 'World/Field/Stone 3000')), colorOf(root, 'World/Field/Stone 7') ], [ [ 0, 0, 250 ], '7,7,9' ])
		assert.equal(pieces.length, 1)
	})

	await t.test('previews of a piece', () => {
		const { analysis, idOf, picksOf } = choose(shop, edit(shop, get => remove(get('Shop/Lamp'))), edit(shop, get => {
			paint(get('Shop/Lamp/Bulb'), ...BLUE)
			paint(get('Shop/Door'), ...BLUE)
		}))
		const marks = (side, path, names = {}) => {
			const found = []
			eachNode(readModel(analysis.preview(side, { clash: idOf(path), picks: picksOf(names) })).root, node => {
				const mark = attributesOf(node.values.get('AttributesSerialize')).get('LyncMark')
				if (mark) found.push(`${node.name} ${textOf('\x01' + mark.substring(1))}`)
			})
			return found.join()
		}
		assert.equal(marks('theirs', 'Door'), 'Door focus,Bulb changed')
		assert.equal(marks('theirs', 'Lamp/Bulb'), 'Door changed,Bulb focus')
		assert.equal(marks('theirs', 'Lamp'), 'Door changed,Lamp focus,Bulb changed')
		assert.equal(marks('base', 'Lamp/Bulb'), 'Door changed,Lamp deleted,Bulb focus,Stand deleted')
		// The picks of pieces are in the picture of the result
		assert.equal(marks('combined', 'Lamp/Bulb', { Bulb: 'theirs' }), 'Door changed,Bulb focus')
		assert.equal(marks('combined', 'Lamp/Bulb', { c1: 'theirs', Bulb: 'mine' }), 'Door changed,Lamp deleted,Stand deleted'.replace(/ deleted/g, ' changed').split(',').slice(0, 1).join())

		// Nobody can see a light, so the part that it is in is marked
		const lit = choose(shop, edit(shop, get => get('Shop/Door').add(object('PointLight', 'Glow', {}))), edit(shop, get => paint(get('Shop/Floor'), ...BLUE)))
		const marksOf = (side, path) => {
			const found = []
			eachNode(readModel(lit.analysis.preview(side, { clash: lit.idOf(path) })).root, node => {
				if (textOf('\x01' + (attributesOf(node.values.get('AttributesSerialize')).get('LyncMark') ?? '\x02').substring(1)) == 'focus') found.push(node.name)
			})
			return found.join()
		}
		assert.deepEqual([ marksOf('mine', 'Glow'), marksOf('theirs', 'Glow') ], [ 'Door', '' ])
	})

	await t.test('nothing to choose', () => {
		assert.deepEqual(analyze({ base: shop, mine: shop, theirs: shop }).pieces(), [])
		assert.deepEqual(analyze({ base: null, mine: Buffer.from('no model'), theirs: shop }).pieces(), [])
	})
})

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Terrain
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('terrain', async (t) => {
	const WATER = 1, GRASS = 2, SAND = 6
	/** A region with one chunk for each entry: [ x, y, z ] and the materials of its first cells, the rest is air */
	const region = (chunks) => {
		const parts = [ Buffer.from([ 1, 5 ]) ]
		let before = [ 0, 0, 0 ]
		for (const [ position, materials ] of chunks) {
			const head = Buffer.alloc(12)
			position.forEach((number, axis) => {
				for (let byte = 0; byte < 4; byte++) head[byte * 3 + axis] = (number - before[axis]) >> (24 - 8 * byte)
			})
			before = position
			const runs = []
			for (let cell = 0; cell < 32768;) {
				let length = 1
				while (length < 256 && cell + length < 32768 && (materials[cell + length] ?? 0) == (materials[cell] ?? 0)) length++
				runs.push(...length == 1 ? [ materials[cell] ?? 0 ] : [ 0x80 | (materials[cell] ?? 0), length - 1 ])
				cell += length
			}
			parts.push(head, Buffer.from(runs))
		}
		const grid = Buffer.concat(parts).toString('latin1')
		const length = Buffer.alloc(4)
		length.writeUInt32LE(grid.length)
		return file(object('TerrainRegion', 'TerrainRegion', { ExtentsMax: value(TYPE.VECTOR3_INT16, 0, 1, 0, 1, 0, 1), ExtentsMin: value(TYPE.VECTOR3_INT16, 0, 0, 0, 0, 0, 0), SmoothGrid: value(TYPE.STRING) + length.toString('latin1') + grid }))
	}
	const cells = (...changes) => Array.from({ length: 300 }, (_, index) => changes.find(([ cell ]) => cell == index)?.[1] ?? GRASS)
	const base = region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells() ], [ [ 0, 0, 3 ], cells() ] ])

	await t.test('different places, also in the same chunk', () => {
		const mine = region([ [ [ -1, 0, 0 ], cells([ 1, SAND ]) ], [ [ 0, 0, 0 ], cells([ 7, SAND ]) ], [ [ 0, 0, 3 ], cells() ], [ [ 5, 0, 0 ], cells() ] ])
		const theirs = region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells([ 9, 0 ]) ] ])
		const analysis = analyze({ base, mine, theirs })
		assert.deepEqual([ analysis.kind, analysis.clashes, analysis.mineCount, analysis.theirsCount, analysis.shows ], [ 'terrain', [], 3, 2, 'none' ])
		assert.deepEqual(analysis.build({}), region([ [ [ -1, 0, 0 ], cells([ 1, SAND ]) ], [ [ 0, 0, 0 ], cells([ 7, SAND ], [ 9, 0 ]) ], [ [ 5, 0, 0 ], cells() ] ]))
		assert.deepEqual(analysis.theirs, [
			{ Action: 'changed', Name: 'Terrain', ClassName: 'TerrainRegion', Where: 'the area around 64, 64, 64', Count: 1, Text: 'took ground away (128 × 128 studs)' },
			{ Action: 'changed', Name: 'Terrain', ClassName: 'TerrainRegion', Where: 'the area around 64, 64, 448', Count: 1, Text: 'took ground away (128 × 128 studs)' },
		])
	})

	await t.test('the same place', () => {
		const [ mine, theirs ] = [ SAND, 0 ].map(material => region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells([ 7, material ], [ material == 0 ? 20 : 30, SAND ]) ], [ [ 0, 0, 3 ], cells() ] ]))
		const analysis = analyze({ base, mine, theirs })
		assert.deepEqual(analysis.clashes, [ { Id: 'c1', Name: 'Terrain', ClassName: 'TerrainRegion', Where: 'the area around 30, 2, 2', Mine: 'painted the ground (4 × 4 studs)', Theirs: 'took ground away (4 × 4 studs)', Shows: '3d' } ])
		for (const [ side, material ] of [ [ 'mine', SAND ], [ 'theirs', 0 ] ]) {
			assert.deepEqual(analysis.build({ c1: side }), region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells([ 7, material ], [ 20, SAND ], [ 30, SAND ]) ], [ [ 0, 0, 3 ], cells() ] ]))
		}
		assert.throws(() => analysis.build({}), /^Error: Choose a version of the terrain first$/)
	})

	await t.test('both have done the same kinds of things', () => {
		const [ mine, theirs ] = [ [ [ 7, 0 ], [ 8, SAND ], [ 9, SAND ] ], [ [ 7, SAND ], [ 8, 0 ], [ 9, 0 ] ] ].map(changes => region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells(...changes) ], [ [ 0, 0, 3 ], cells() ] ]))
		const [ { Mine, Theirs } ] = analyze({ base, mine, theirs }).clashes
		assert.deepEqual([ Mine, Theirs ], [ 'painted the ground, took ground away (12 × 4 studs), the higher one', 'took ground away, painted the ground (12 × 4 studs), the lower one' ])

		const [ sand, snow ] = [ SAND, 10 ].map(material => region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells([ 7, material ]) ], [ [ 0, 0, 3 ], cells() ] ]))
		const [ painted ] = analyze({ base, mine: sand, theirs: snow }).clashes
		assert.deepEqual([ painted.Mine, painted.Theirs ], [ 'painted the ground (4 × 4 studs), mostly sand', 'painted the ground (4 × 4 studs), mostly snow' ])
	})

	await t.test('its name and attributes', () => {
		const changed = region([ [ [ -1, 0, 0 ], cells([ 1, SAND ]) ], [ [ 0, 0, 0 ], cells() ], [ [ 0, 0, 3 ], cells() ] ])
		const named = (contents, name) => edit(contents, get => {
			setAttribute(get('TerrainRegion'), 'IsOld', ON)
			rename(get('TerrainRegion'), name)
		})
		for (const [ mine, theirs ] of [ [ named(base, 'Hills'), changed ], [ changed, named(base, 'Hills') ] ]) {
			const analysis = analyze({ base, mine, theirs })
			assert.deepEqual([ analysis.kind, analysis.clashes, analysis.mineCount, analysis.theirsCount ], [ 'terrain', [], 1, 1 ])
			assert.deepEqual(analysis.build({}), named(changed, 'Hills'))
		}
		const analysis = analyze({ base, mine: named(base, 'Hills'), theirs: named(changed, 'Valley') })
		assert.deepEqual(analysis.clashes, [ { Id: 'c1', Name: 'TerrainRegion', ClassName: 'TerrainRegion', Where: '', Mine: 'renamed to "Hills"', Theirs: 'renamed to "Valley"', Shows: 'none' } ])
		assert.deepEqual(analysis.build({ c1: 'mine' }), named(changed, 'Hills'))
		assert.equal(analysis.preview('mine', { clash: 'c1', picks: {} }), null)
	})

	await t.test('a picture made of blocks', () => {
		const [ mine, theirs ] = [ SAND, 0 ].map(material => region([ [ [ -1, 0, 0 ], cells() ], [ [ 0, 0, 0 ], cells([ 7, material ], [ 9, WATER ]) ], [ [ 0, 0, 3 ], cells() ] ]))
		const analysis = analyze({ base, mine, theirs })
		const look = (side, picks) => {
			const [ top ] = readModel(analysis.preview(side, { clash: 'c1', picks })).root.children
			return Object.fromEntries(top.children.map(group => {
				const marks = [ group, ...group.children ].filter(node => attributesOf(node.values.get('AttributesSerialize')).has('LyncMark'))
				return [ group.name, { marks: marks.map(({ name }) => name), blocks: group.children.map(node => [ node.name, ...placeOf(node), numbersOf(node.values.get('size'))[1], node.values.get('Color3uint8') ]) } ]
			}))
		}
		// Four cells around the one that it is about, and as deep. The rows with z < 0 are empty
		const sand = [ 'Ground', 30, -6, 2, 20, color(143, 126, 95) ]
		const { Changed, Around } = look('mine', {})
		assert.deepEqual(Changed, { marks: [ 'Changed' ], blocks: [ sand ] })
		assert.deepEqual([ Around.marks, Around.blocks.length, Around.blocks.filter(([ name ]) => name == 'Water') ], [ [], 44, [ [ 'Water', 38, -6, 2, 20, color(30, 110, 170) ] ] ])
		assert.deepEqual([ look('base', {}).Changed.blocks[0][5], look('theirs', {}).Changed, look('combined', { c1: 'mine' }).Changed.blocks, look('combined', { c1: 'theirs' }).Changed ], [ color(106, 127, 63), undefined, [ sand ], undefined ])
		assert.equal(analysis.preview('mine', { clash: null, picks: {} }), null)
	})

	await t.test('every area is a piece, also one that only one side has changed', () => {
		const change = (first, second, third) => region([ [ [ -1, 0, 0 ], cells(...first) ], [ [ 0, 0, 0 ], cells(...second) ], [ [ 0, 0, 3 ], cells(...third) ] ])
		// The first two areas touch each other. In the second one, both have painted one cell, and each of them another one
		const mine = change([ [ 1, SAND ] ], [ [ 7, SAND ], [ 8, SAND ] ], [])
		const theirs = change([], [ [ 7, 0 ], [ 9, 0 ] ], [ [ 3, 0 ] ])
		const analysis = analyze({ base, mine, theirs })
		const [ { Key, ...top } ] = analysis.pieces()
		const piece = { Name: 'Terrain', ClassName: 'TerrainRegion', Count: 1, CanBoth: false, Pieces: [] }
		assert.equal(Key, null)
		assert.deepEqual({ ...top, Pieces: null }, { ...piece, Id: 'a0', Where: '', Mine: 'changed 2 places', Theirs: 'changed 3 places', Default: null, Clash: null, Pieces: null })
		assert.deepEqual(top.Pieces.map(({ Key, ...area }) => area), [
			{ ...piece, Id: 'a1', Where: 'the area around 30, 2, 2', Mine: 'painted the ground (4 × 4 studs)', Theirs: 'took ground away (4 × 4 studs)', Default: null, Clash: 'c1' },
			{ ...piece, Id: 'a2', Where: 'the area around 0, 64, 64', Mine: 'painted the ground (256 × 128 studs)', Theirs: null, Default: 'mine', Clash: null },
			{ ...piece, Id: 'a3', Where: 'the area around 64, 64, 64', Mine: null, Theirs: 'took ground away (128 × 128 studs)', Default: 'theirs', Clash: null },
			{ ...piece, Id: 'a4', Where: 'the area around 64, 64, 448', Mine: null, Theirs: 'took ground away (128 × 128 studs)', Default: 'theirs', Clash: null },
		])
		assert.deepEqual(analysis.build({ a1: 'mine', a3: 'mine' }), change([ [ 1, SAND ] ], [ [ 7, SAND ], [ 8, SAND ] ], [ [ 3, 0 ] ]))
		assert.deepEqual(analysis.build({ a1: 'theirs', a2: 'theirs', a4: 'mine' }), change([], [ [ 7, 0 ], [ 9, 0 ] ], []))
		assert.deepEqual(analysis.build({ a1: 'theirs', c1: 'mine' }), change([ [ 1, SAND ] ], [ [ 7, 0 ], [ 8, SAND ], [ 9, 0 ] ], [ [ 3, 0 ] ]))
		for (const [ side, contents ] of [ [ 'mine', mine ], [ 'theirs', theirs ] ]) assert.equal(analysis.build(Object.fromEntries(top.Pieces.map(({ Id }) => [ Id, side ]))), contents)
		assert.throws(() => analysis.build({ a2: 'mine' }), /^Error: Choose a version of the terrain first$/)

		const colorIn = (side, picks) => {
			const changed = readModel(analysis.preview(side, { clash: 'a4', picks })).root.children[0].children.find(({ name }) => name == 'Changed')
			return changed?.children[0].values.get('Color3uint8')
		}
		assert.deepEqual([ colorIn('mine', {}), colorIn('theirs', {}), colorIn('combined', {}), colorIn('combined', { a4: 'mine' }) ], [ color(106, 127, 63), undefined, undefined, color(106, 127, 63) ])
		assert.equal(analysis.preview('mine', { clash: 'a0', picks: {} }), null)

		const keysWith = (file) => analyze({ base, mine: file, theirs }).pieces()[0].Pieces.map(({ Key }) => Key)
		const now = keysWith(change([ [ 1, SAND ], [ 2, SAND ] ], [ [ 7, SAND ], [ 8, SAND ] ], []))
		assert.deepEqual(top.Pieces.map(({ Key }) => now.includes(Key)), [ true, false, true, true ])
	})

	await t.test('its name and the ground, one by one', () => {
		const painted = region([ [ [ -1, 0, 0 ], cells([ 1, SAND ]) ], [ [ 0, 0, 0 ], cells() ], [ [ 0, 0, 3 ], cells() ] ])
		const mine = edit(painted, get => rename(get('TerrainRegion'), 'Hills'))
		const analysis = analyze({ base, mine, theirs: base })
		const [ { Pieces } ] = analysis.pieces()
		assert.deepEqual(Pieces.map(({ Id, Mine, Default }) => [ Id, Mine, Default ]), [ [ 'a1', 'painted the ground (128 × 128 studs)', 'mine' ], [ 'p1', 'renamed to "Hills"', 'mine' ] ])
		assert.deepEqual(analysis.build({ p1: 'theirs' }), painted)
		assert.deepEqual(analysis.build({ a1: 'theirs' }), edit(base, get => rename(get('TerrainRegion'), 'Hills')))
	})

	await t.test('the picture of a large area has no more than 1,200 blocks', () => {
		const wide = (material) => region(Array.from({ length: 9 }, (_, index) => [ [ index % 3, 0, Math.floor(index / 3) ], Array(1024).fill(material) ]))
		const analysis = analyze({ base: wide(GRASS), mine: wide(SAND), theirs: wide(0) })
		const [ top ] = readModel(analysis.preview('mine', { clash: 'c1', picks: {} })).root.children
		assert.ok(top.children[0].children.length > 500 && top.children[0].children.length <= 1200, String(top.children[0].children.length))
	})
})

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Everything Together
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

test('whatever two people do, and whatever is picked, the result is a sound model', () => {
	let seed = 1
	const random = (limit) => {
		seed = Math.imul(seed ^ seed >>> 15, 2246822519) + 3266489917 >>> 0
		return seed % limit
	}
	const nodesOf = (root) => {
		const nodes = []
		eachNode(root, node => nodes.push(node))
		return nodes
	}
	const base = edit(shop, get => get('Shop/Lamp').values.set('PrimaryPart', new Link(TYPE.REFERENT, get('Shop/Lamp/Stand'))))
	const deeds = [
		(node) => node.values.has('Color3uint8') && paint(node, random(256), random(256), random(256)),
		(node) => node.values.has('CFrame') && place(node, at(random(50), random(10), random(50), random(360))),
		(node) => rename(node, 'Name ' + random(5)),
		(node) => node.parent.parent && remove(node),
		(node, nodes) => {
			const target = nodes[random(nodes.length)]
			for (let next = target; next; next = next.parent) if (next == node) return
			if (node.parent.parent) moveTo(node, target)
		},
		(node) => node.add(part('New ' + random(3), at(random(50), random(10), random(50)))),
		(node) => setAttribute(node, 'Value ' + random(3), random(2) ? ON : OFF),
		(node) => {
			const way = at(random(50), random(10), random(50))
			eachNode({ children: [ node ] }, part => part.values.has('CFrame') && place(part, combine(way, placementOf(part.values.get('CFrame')))))
		},
		(node) => {
			if (!node.parent.parent) return
			for (const child of [ ...node.children ]) moveTo(child, node.parent)
			remove(node)
		},
	]
	for (let round = 0; round < 300; round++) {
		const [ mine, theirs ] = [ 0, 1 ].map(() => edit(base, (get, root) => {
			for (let left = random(12); left > 0; left--) {
				const nodes = nodesOf(root)
				// Both are at work in the same corner most of the time
				const lamp = nodes.filter(node => node.name == 'Lamp' || node.parent.name == 'Lamp')
				const near = lamp.length > 0 && random(3) > 0 ? lamp : nodes
				deeds[random(deeds.length)](near[random(near.length)], nodes)
			}
			// Studio does not keep a reference to something that is gone
			const nodes = nodesOf(root)
			for (const { values } of nodes) for (const [ name, value ] of values) if (value instanceof Link && !nodes.includes(value.target)) values.set(name, NO_OBJECT)
		}))
		const analysis = analyze({ base, mine, theirs })
		assert.equal(analysis.kind, 'model')
		assert.ok(analysis.clashes.length <= 12 && analysis.clashes.every(({ Mine, Theirs }) => Mine && Theirs && Mine != Theirs), `round ${round}: ${JSON.stringify(analysis.clashes)}`)
		for (let attempt = 0; attempt < 3; attempt++) {
			const picks = Object.fromEntries(analysis.clashes.map(({ Id }) => [ Id, random(2) ? 'mine' : 'theirs' ]))
			// Reading checks that every object is there once and every reference has a target
			assert.equal(readModel(analysis.build(picks)).root.children.length, 1)
			assert.deepEqual(analysis.build(picks), analysis.build(picks))
			for (const side of [ 'base', 'mine', 'theirs', 'combined' ]) {
				const preview = analysis.preview(side, { clash: analysis.clashes[0]?.Id ?? null, picks })
				if (preview) assert.equal(readModel(preview).root.children.length, 1)
			}
		}

		const leavesOf = (pieces) => pieces.flatMap(piece => piece.Pieces.length > 0 ? leavesOf(piece.Pieces) : piece)
		const leaves = leavesOf(analysis.pieces())
		const nothingWrong = ({ Mine, Theirs, Default, Clash }) => (Mine || Theirs) && Mine != Theirs && (Default || analysis.clashes.some(({ Id }) => Id == Clash))
		assert.ok(leaves.every(nothingWrong), `round ${round}: ${JSON.stringify(leaves.filter(piece => !nothingWrong(piece)))}`)
		assert.ok(analysis.clashes.every(({ Id }) => leaves.some(({ Clash, Default }) => Clash == Id && !Default)))
		for (let attempt = 0; attempt < 3; attempt++) {
			const picks = Object.fromEntries(leaves.map(({ Id, CanBoth }) => [ Id, CanBoth && random(3) == 0 ? 'both' : random(2) ? 'mine' : 'theirs' ]))
			assert.equal(readModel(analysis.build(picks)).root.children.length, 1)
			for (const side of [ 'mine', 'combined' ]) {
				const preview = leaves.length > 0 && analysis.preview(side, { clash: leaves[random(leaves.length)].Id, picks })
				if (preview) assert.equal(readModel(preview).root.children.length, 1)
			}
		}
		// A click on what is taken already changes nothing, neither for all rows nor for one of them
		for (let attempt = 0; attempt < 3; attempt++) {
			const picks = Object.fromEntries(analysis.clashes.map(({ Id }) => [ Id, random(2) ? 'mine' : 'theirs' ]))
			for (const { Id } of leaves) if (random(3) == 0) picks[Id] = random(2) ? 'mine' : 'theirs'
			const taken = leaves.map(({ Id, Clash, Default }) => [ Id, picks[Id] ?? picks[Clash] ?? Default ])
			const [ result, ...others ] = [ [], taken, taken.filter(() => random(4) == 0) ].map(clicked => analysis.build({ ...picks, ...Object.fromEntries(clicked) }))
			for (const other of others) assert.ok(other.equals(result), `round ${round}: ${JSON.stringify([ picks, taken ])}`)
		}
		if (leaves.length > 0) for (const [ side, contents ] of [ [ 'mine', mine ], [ 'theirs', theirs ] ]) assert.deepEqual(analysis.build(Object.fromEntries(leaves.map(({ Id }) => [ Id, side ]))), contents)
	}
})
