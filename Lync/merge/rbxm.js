/*
	Binary models, read into a tree of objects and written again. The format: rbx-dom, docs/binary.md

	A file stores its values in columns, one for every property of a class. Here every object has its own values, each of them exactly
	as it is in the file:

	- a string: the number of the type, and then the bytes of the value (one character for each byte). Two values are the same if
	  the strings are. Shared strings are in it with their contents instead of their number.
	- a Link, if the value refers to another object of the file.
*/

const LZ4 = require('lz4js')
const ZSTD = require('fzstd')

const { compressBlock } = require('./lz4.js')

// It has both kinds of line ends in it, so that it does not survive a program that takes the file for text
const SIGNATURE = Buffer.from('<roblox!\x89\xff\r\n\x1a\n\0\0', 'latin1')
const ZSTD_MAGIC = 0xFD2FB528

const TYPE = {
	STRING: 0x01, BOOL: 0x02, INT32: 0x03, FLOAT32: 0x04, FLOAT64: 0x05, UDIM: 0x06, UDIM2: 0x07, RAY: 0x08, FACES: 0x09, AXES: 0x0A, BRICK_COLOR: 0x0B, COLOR3: 0x0C,
	VECTOR2: 0x0D, VECTOR3: 0x0E, CFRAME: 0x10, ENUM: 0x12, REFERENT: 0x13, VECTOR3_INT16: 0x14, NUMBER_SEQUENCE: 0x15, COLOR_SEQUENCE: 0x16, NUMBER_RANGE: 0x17,
	RECT: 0x18, PHYSICAL_PROPERTIES: 0x19, COLOR3_UINT8: 0x1A, INT64: 0x1B, SHARED_STRING: 0x1C, BYTECODE: 0x1D, OPTIONAL_CFRAME: 0x1E, UNIQUE_ID: 0x1F, FONT: 0x20,
	CAPABILITIES: 0x21, CONTENT: 0x22,
}

/** Bytes of a value, of which the file has all first bytes, then all second bytes and so on */
const INTERLEAVED = {
	[TYPE.BOOL]: 1, [TYPE.INT32]: 4, [TYPE.FLOAT32]: 4, [TYPE.UDIM]: 8, [TYPE.UDIM2]: 16, [TYPE.FACES]: 1, [TYPE.AXES]: 1, [TYPE.BRICK_COLOR]: 4, [TYPE.COLOR3]: 12,
	[TYPE.VECTOR2]: 8, [TYPE.VECTOR3]: 12, [TYPE.ENUM]: 4, [TYPE.RECT]: 16, [TYPE.COLOR3_UINT8]: 3, [TYPE.INT64]: 8, [TYPE.UNIQUE_ID]: 16, [TYPE.CAPABILITIES]: 8,
}

const stringLength = (data, at) => 4 + data.readUInt32LE(at)

/** Bytes of a value, of which the file has one after the other */
const SEQUENTIAL = {
	[TYPE.STRING]: stringLength,
	[TYPE.FLOAT64]: () => 8,
	[TYPE.RAY]: () => 24,
	[TYPE.VECTOR3_INT16]: () => 6,
	[TYPE.NUMBER_SEQUENCE]: (data, at) => 4 + 12 * data.readUInt32LE(at),
	[TYPE.COLOR_SEQUENCE]: (data, at) => 4 + 20 * data.readUInt32LE(at),
	[TYPE.NUMBER_RANGE]: () => 8,
	[TYPE.PHYSICAL_PROPERTIES]: (data, at) => data[at] & 1 ? (data[at] & 2 ? 25 : 21) : 1,
	[TYPE.BYTECODE]: stringLength,
	[TYPE.FONT]: (data, at) => {
		const style = at + stringLength(data, at)
		return style - at + 3 + stringLength(data, style + 3)
	},
}
const rotationLength = (data, at) => data[at] == 0 ? 37 : 1

const NO_OBJECT = String.fromCharCode(TYPE.REFERENT)
const NO_CONTENT = String.fromCharCode(TYPE.CONTENT)

/** A value that refers to an object: that of an ObjectValue, or a mesh that is in the model itself */
class Link {
	/**
	 * @param {number} type TYPE.REFERENT or TYPE.CONTENT
	 * @param {Node} target
	 */
	constructor(type, target) {
		this.type = type
		this.target = target
	}
}

/** An object of a model */
class Node {
	/**
	 * @param {string} className
	 * @param {Map<string, string | Link>} values By the name of the property as the file has it
	 */
	constructor(className, values) {
		this.className = className
		this.values = values
		/** @type {Node?} */
		this.parent = null
		/** @type {Node[]} */
		this.children = []
		/** Whether the file marks it as a service (1) or not (0), if it does that for its class at all @type {number?} */
		this.serviceMark = null
	}

	get name() {
		const value = this.values.get('Name')
		return value ? textOf(value) : this.className
	}

	/** @param {Node} child */
	add(child) {
		child.parent = this
		this.children.push(child)
	}
}

/**
 * @typedef {Object} Model
 * @property {Node} root Not an object itself. Its children are what is at the top of the file, usually one object
 * @property {Map<string, string>} meta
 */

/**
 * @param {string} value
 * @returns {number}
 */
const typeOf = (value) => value.charCodeAt(0)

/**
 * @param {string} value Of the type STRING, or of another one that is stored as text
 * @returns {string}
 */
function textOf(value) {
	const bytes = Buffer.from(value, 'latin1')
	return bytes.toString('utf8', typeOf(value) == TYPE.STRING ? 5 : 1)
}

/**
 * @param {string} text
 * @returns {string} The value of the type STRING
 */
function textValue(text) {
	const bytes = Buffer.from(text)
	const head = Buffer.alloc(5)
	head[0] = TYPE.STRING
	head.writeUInt32LE(bytes.length, 1)
	return Buffer.concat([ head, bytes ]).toString('latin1')
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Columns
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * @param {Buffer} data
 * @param {number} start
 * @param {number} count
 * @param {number} size
 * @returns {Buffer} The values one after the other
 */
function untangle(data, start, count, size) {
	if (start + count * size > data.length) throw new Error('A column is too short')
	if (size == 1 || count == 1) return data.subarray(start, start + count * size)
	const values = Buffer.allocUnsafe(count * size)
	for (let byte = 0; byte < size; byte++) {
		for (let index = 0, from = start + byte * count, to = byte; index < count; index++, from++, to += size) values[to] = data[from]
	}
	return values
}

/**
 * @param {string[]} values
 * @param {number} from Where the part of each value begins that belongs in the column
 * @param {number} size
 * @returns {Buffer} The opposite of untangle
 */
function tangle(values, from, size) {
	const data = Buffer.allocUnsafe(values.length * size)
	for (let index = 0; index < values.length; index++) {
		for (let byte = 0; byte < size; byte++) data[byte * values.length + index] = values[index].charCodeAt(from + byte)
	}
	return data
}

/**
 * @param {Buffer} data
 * @param {number} start
 * @param {number} count
 * @returns {number[]} Each number in the file is the difference to the one before
 */
function readReferents(data, start, count) {
	const words = untangle(data, start, count, 4)
	const referents = new Array(count)
	for (let index = 0, referent = 0; index < count; index++) {
		const word = words.readUInt32BE(index * 4)
		referent = (referent + ((word >>> 1) ^ -(word & 1))) | 0
		referents[index] = referent
	}
	return referents
}

/**
 * @param {number[]} referents
 * @returns {Buffer}
 */
function writeReferents(referents) {
	const count = referents.length
	const data = Buffer.allocUnsafe(count * 4)
	for (let index = 0, previous = 0; index < count; index++) {
		const difference = (referents[index] - previous) | 0
		previous = referents[index]
		const word = (difference << 1) ^ (difference >> 31)
		for (let byte = 0; byte < 4; byte++) data[byte * count + index] = word >>> (24 - 8 * byte)
	}
	return data
}

/**
 * @param {number} type
 * @param {Buffer} data
 * @param {number} start
 * @param {number} count
 * @param {{ shared: string[], nodes: Map<number, Node> }} file
 * @returns {(string | Link)[]}
 */
function readColumn(type, data, start, count, { shared, nodes }) {
	const prefix = String.fromCharCode(type)
	const values = new Array(count)
	let at = start
	const take = (length) => {
		if (at + length > data.length) throw new Error('A column is too short')
		at += length
		return data.latin1Slice(at - length, at)
	}

	const targetOf = (referent) => {
		const target = nodes.get(referent)
		if (!target) throw new Error('A value refers to an object that is not in the file')
		return new Link(type, target)
	}

	if (type in INTERLEAVED) {
		const size = INTERLEAVED[type]
		const bytes = untangle(data, at, count, size)
		at += count * size
		for (let index = 0; index < count; index++) values[index] = prefix + bytes.latin1Slice(index * size, (index + 1) * size)
	} else if (type in SEQUENTIAL) {
		for (let index = 0; index < count; index++) values[index] = prefix + take(SEQUENTIAL[type](data, at))
	} else if (type == TYPE.CFRAME || type == TYPE.OPTIONAL_CFRAME) {
		const isOptional = type == TYPE.OPTIONAL_CFRAME
		if (isOptional && data[at++] != TYPE.CFRAME) throw new Error('An unknown kind of optional value')
		const rotations = new Array(count)
		for (let index = 0; index < count; index++) rotations[index] = take(rotationLength(data, at))
		const positions = untangle(data, at, count, 12)
		at += count * 12
		if (isOptional && data[at++] != TYPE.BOOL) throw new Error('An unknown kind of optional value')
		for (let index = 0; index < count; index++) {
			values[index] = prefix + (isOptional ? take(1) : '') + positions.latin1Slice(index * 12, (index + 1) * 12) + rotations[index]
		}
	} else if (type == TYPE.SHARED_STRING) {
		const bytes = untangle(data, at, count, 4)
		at += count * 4
		for (let index = 0; index < count; index++) {
			values[index] = shared[bytes.readUInt32BE(index * 4)]
			if (values[index] == undefined) throw new Error('A shared text is missing')
		}
	} else if (type == TYPE.REFERENT) {
		const referents = readReferents(data, at, count)
		at += count * 4
		for (let index = 0; index < count; index++) values[index] = referents[index] == -1 ? NO_OBJECT : targetOf(referents[index])
	} else if (type == TYPE.CONTENT) {
		// 0: nothing, 1: a text, 2: an object. The numbers are stored like those of INT32
		const kinds = untangle(data, at, count, 4)
		at += count * 4
		const texts = []
		for (let left = data.readUInt32LE(at), _ = at += 4; left > 0; left--) texts.push(take(stringLength(data, at)))
		const objects = readReferents(data, at + 4, data.readUInt32LE(at))
		at += 4 + objects.length * 4
		if (data.readUInt32LE(at) != 0) throw new Error('A value refers to an object outside of the file')
		at += 4
		texts.reverse()
		objects.reverse()
		for (let index = 0; index < count; index++) {
			const kind = kinds.readUInt32BE(index * 4)
			if (kind == 0) values[index] = NO_CONTENT
			else if (kind == 2 && texts.length > 0) values[index] = prefix + texts.pop()
			else if (kind == 4 && objects.length > 0) values[index] = targetOf(objects.pop())
			else throw new Error('An unknown kind of content')
		}
		if (texts.length > 0 || objects.length > 0) throw new Error('A column has too many values')
	} else {
		throw new Error(`Type ${type} is unknown`)
	}
	if (at != data.length) throw new Error('A column is longer than it should be')
	return values
}

/**
 * @param {number} type
 * @param {(string | Link)[]} values
 * @param {{ sharedIndex: (value: string) => number, referentOf: (node: Node) => number }} file
 * @returns {Buffer} The opposite of readColumn
 */
function writeColumn(type, values, { sharedIndex, referentOf }) {
	const join = (parts) => Buffer.from(parts.join(''), 'latin1')
	if (type in INTERLEAVED) return tangle(values, 1, INTERLEAVED[type])
	if (type in SEQUENTIAL) return join(values.map(value => value.substring(1)))
	if (type == TYPE.CFRAME) return Buffer.concat([ join(values.map(value => value.substring(13))), tangle(values, 1, 12) ])
	if (type == TYPE.OPTIONAL_CFRAME) {
		return Buffer.concat([ Buffer.from([ TYPE.CFRAME ]), join(values.map(value => value.substring(14))), tangle(values, 2, 12), Buffer.from([ TYPE.BOOL ]), tangle(values, 1, 1) ])
	}
	if (type == TYPE.REFERENT) return writeReferents(values.map(value => value instanceof Link ? referentOf(value.target) : -1))

	const words = (numbers) => tangle(numbers.map(number => String.fromCharCode(number >>> 24, (number >>> 16) & 255, (number >>> 8) & 255, number & 255)), 0, 4)
	const length = (number) => {
		const bytes = Buffer.alloc(4)
		bytes.writeUInt32LE(number)
		return bytes
	}
	if (type == TYPE.SHARED_STRING) return words(values.map(sharedIndex))
	if (type == TYPE.CONTENT) {
		const texts = values.filter(value => !(value instanceof Link) && value != NO_CONTENT)
		const objects = values.filter(value => value instanceof Link)
		return Buffer.concat([
			words(values.map(value => value instanceof Link ? 4 : value == NO_CONTENT ? 0 : 2)),
			length(texts.length), join(texts.map(value => value.substring(1))),
			length(objects.length), writeReferents(objects.map(value => referentOf(value.target))),
			length(0),
		])
	}
	throw new Error(`Type ${type} is unknown`)
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Files
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * @param {Buffer} file
 * @yields {{ name: string, data: Buffer }}
 */
function* chunksOf(file) {
	if (!file.subarray(0, SIGNATURE.length).equals(SIGNATURE)) throw new Error('This is not a binary model')
	let at = 32
	let name;
	while (name != 'END\0') {
		if (at + 16 > file.length) throw new Error('The file is not complete')
		name = file.toString('latin1', at, at + 4)
		const compressedLength = file.readUInt32LE(at + 4)
		const length = file.readUInt32LE(at + 8)
		at += 16
		const stored = file.subarray(at, at + (compressedLength || length))
		at += compressedLength || length
		if (at > file.length) throw new Error('The file is not complete')
		let data = stored
		if (compressedLength > 0) {
			if (stored.length >= 4 && stored.readUInt32LE(0) == ZSTD_MAGIC) {
				data = Buffer.from(ZSTD.decompress(stored))
			} else {
				if (length > stored.length * 255) throw new Error('The file is damaged') // LZ4 makes nothing smaller than that
				data = Buffer.alloc(length)
				if (LZ4.decompressBlock(stored, data, 0, stored.length, 0) != length) throw new Error('The file is damaged')
			}
			if (data.length != length) throw new Error('The file is damaged')
		}
		yield { name, data }
	}
}

/**
 * @param {string} name
 * @param {Buffer[]} parts
 * @returns {Buffer}
 */
function makeChunk(name, parts) {
	const data = Buffer.concat(parts)
	const head = Buffer.alloc(16)
	head.write(name, 'latin1')
	head.writeUInt32LE(data.length, 8)
	if (name != 'END\0') {
		const compressed = compressBlock(data)
		if (compressed) {
			head.writeUInt32LE(compressed.length, 4)
			return Buffer.concat([ head, compressed ])
		}
	}
	return Buffer.concat([ head, data ])
}

/**
 * Throws an Error for everything that it does not understand completely, because writeModel would lose it.
 * @param {Buffer} file
 * @returns {Model}
 */
function readModel(file) {
	const root = new Node('', new Map())
	const meta = new Map()
	/** @type {Map<number, Node[]>} */
	const classes = new Map()
	/** @type {Map<number, Node>} */
	const nodes = new Map()
	/** @type {string[]} */
	const shared = []
	const columns = []
	let hasParents = false

	for (const { name, data } of chunksOf(file)) {
		let at = 0
		const readLength = () => data.readUInt32LE((at += 4) - 4)
		const readText = () => {
			const length = readLength()
			if (at + length > data.length) throw new Error('A chunk is too short')
			at += length
			return data.toString('latin1', at - length, at)
		}

		if (name == 'META') {
			for (let left = readLength(); left > 0; left--) {
				const key = readText()
				meta.set(key, readText())
			}
		} else if (name == 'SSTR') {
			if (readLength() != 0) throw new Error('An unknown version of shared texts')
			for (let left = readLength(); left > 0; left--) {
				at += 16 // A hash, which Studio leaves empty
				shared.push(String.fromCharCode(TYPE.SHARED_STRING) + readText())
			}
		} else if (name == 'INST') {
			const id = readLength()
			const className = readText()
			const hasMarks = data[at++] == 1
			const count = readLength()
			const referents = readReferents(data, at, count)
			if (classes.has(id)) throw new Error('Two classes have the same number')
			classes.set(id, referents.map((referent, index) => {
				const node = new Node(className, new Map())
				if (hasMarks) node.serviceMark = data[at + count * 4 + index]
				if (nodes.has(referent)) throw new Error('Two objects have the same number')
				nodes.set(referent, node)
				return node
			}))
		} else if (name == 'PROP') {
			const id = readLength()
			columns.push({ id, property: readText(), type: data[at], start: at + 1, data })
		} else if (name == 'PRNT') {
			if (data[at++] != 0) throw new Error('An unknown version of the tree')
			const count = readLength()
			const children = readReferents(data, at, count)
			const parents = readReferents(data, at + count * 4, count)
			children.forEach((referent, index) => {
				const child = nodes.get(referent)
				const parent = parents[index] == -1 ? root : nodes.get(parents[index])
				if (!child || !parent || child.parent) throw new Error('The tree is damaged')
				parent.add(child)
			})
			hasParents = true
		} else if (name != 'END\0') {
			throw new Error(`The part ${name} is unknown`)
		}
	}

	if (!hasParents || countNodes(root) != nodes.size) throw new Error('The tree is damaged')
	for (const { id, property, type, start, data } of columns) {
		const owners = classes.get(id)
		if (!owners) throw new Error('A property belongs to no class')
		const values = readColumn(type, data, start, owners.length, { shared, nodes })
		if (owners.length > 0 && owners[0].values.has(property)) throw new Error(`The file has the property ${property} twice`)
		owners.forEach((node, index) => node.values.set(property, values[index]))
	}
	return { root, meta }
}

/**
 * Lets a function see every object below another one, parents before their children.
 * @param {Node} node
 * @param {function(Node): void} func
 */
function eachNode(node, func) {
	const stack = [ ...node.children ].reverse()
	while (stack.length > 0) {
		const next = stack.pop()
		func(next)
		for (let index = next.children.length - 1; index >= 0; index--) stack.push(next.children[index])
	}
}

/**
 * @param {Node} node
 * @returns {number}
 */
function countNodes(node) {
	let count = 0
	eachNode(node, () => count++)
	return count
}

/**
 * Writes the chunks in the same order as Studio. The objects of a class must have the same properties.
 * @param {Model} model
 * @returns {Buffer}
 */
function writeModel({ root, meta }) {
	/** @type {Map<string, Node[]>} */
	const byClass = new Map()
	/** @type {Map<Node, number>} */
	const referents = new Map()
	eachNode(root, node => {
		referents.set(node, referents.size)
		if (!byClass.has(node.className)) byClass.set(node.className, [])
		byClass.get(node.className).push(node)
	})
	const classes = [ ...byClass ].sort(([ a ], [ b ]) => a < b ? -1 : 1)

	/** @type {Map<string, number>} */
	const shared = new Map()
	const file = {
		sharedIndex: (value) => {
			if (!shared.has(value)) shared.set(value, shared.size)
			return shared.get(value)
		},
		referentOf: (node) => {
			if (!referents.has(node)) throw new Error('A value refers to an object that is not in the model')
			return referents.get(node)
		},
	}

	const uint32 = (number) => {
		const bytes = Buffer.alloc(4)
		bytes.writeUInt32LE(number)
		return bytes
	}
	const text = (value) => [ uint32(value.length), Buffer.from(value, 'latin1') ]

	const instances = []
	const properties = []
	classes.forEach(([ className, nodes ], id) => {
		const hasMarks = nodes.some(node => node.serviceMark != null)
		instances.push(makeChunk('INST', [
			uint32(id), ...text(className), Buffer.from([ hasMarks ? 1 : 0 ]), uint32(nodes.length), writeReferents(nodes.map(node => referents.get(node))),
			Buffer.from(hasMarks ? nodes.map(node => node.serviceMark ?? 0) : []),
		]))
		for (const property of [ ...nodes[0].values.keys() ].sort((a, b) => a < b ? -1 : 1)) {
			const values = nodes.map(node => node.values.get(property))
			const types = new Set(values.map(value => value instanceof Link ? value.type : value ? typeOf(value) : undefined))
			if (types.size != 1 || types.has(undefined)) throw new Error(`Not every ${className} has the same kind of ${property}`)
			const [ type ] = types
			properties.push(makeChunk('PROP', [ uint32(id), ...text(property), Buffer.from([ type ]), writeColumn(type, values, file) ]))
		}
	})

	// Children before their parents
	const children = []
	const parents = []
	const list = (node, referent) => {
		for (const child of node.children) {
			list(child, referents.get(child))
			children.push(referents.get(child))
			parents.push(referent)
		}
	}
	list(root, -1)

	const header = Buffer.alloc(32)
	SIGNATURE.copy(header)
	header.writeUInt32LE(classes.length, 16)
	header.writeUInt32LE(referents.size, 20)
	return Buffer.concat([
		header,
		...meta.size > 0 ? [ makeChunk('META', [ uint32(meta.size), ...[ ...meta ].flatMap(([ key, value ]) => [ ...text(key), ...text(value) ]) ]) ] : [],
		...shared.size > 0 ? [ makeChunk('SSTR', [ uint32(0), uint32(shared.size), ...[ ...shared.keys() ].flatMap(value => [ Buffer.alloc(16), ...text(value.substring(1)) ]) ]) ] : [],
		...instances,
		...properties,
		makeChunk('PRNT', [ Buffer.from([ 0 ]), uint32(children.length), writeReferents(children), writeReferents(parents) ]),
		makeChunk('END\0', [ Buffer.from('</roblox>') ]),
	])
}

module.exports = { TYPE, NO_OBJECT, NO_CONTENT, Link, Node, typeOf, textOf, textValue, readModel, writeModel, eachNode, countNodes }
