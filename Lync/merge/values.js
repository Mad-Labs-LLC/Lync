/*
	What the values of a file mean: numbers, positions, attributes and tags. The values themselves: rbxm.js
*/

const { TYPE, Link, typeOf } = require('./rbxm.js')

const VIEW = new DataView(new ArrayBuffer(8))

/**
 * @param {string} bytes
 * @param {number} at
 * @returns {number} From four bytes, the lowest first
 */
function uint32At(bytes, at) {
	return (bytes.charCodeAt(at) | bytes.charCodeAt(at + 1) << 8 | bytes.charCodeAt(at + 2) << 16 | bytes.charCodeAt(at + 3) << 24) >>> 0
}

/**
 * @param {string} bytes
 * @param {number} at
 * @returns {number} From four bytes, the highest first
 */
function wordAt(bytes, at) {
	return (bytes.charCodeAt(at) << 24 | bytes.charCodeAt(at + 1) << 16 | bytes.charCodeAt(at + 2) << 8 | bytes.charCodeAt(at + 3)) >>> 0
}

const toFloat = (word) => {
	VIEW.setUint32(0, word)
	return VIEW.getFloat32(0)
}
const fromFloat = (number) => {
	VIEW.setFloat32(0, number)
	return VIEW.getUint32(0)
}
const floatAt = (bytes, at) => toFloat(uint32At(bytes, at))
const doubleAt = (bytes, at) => {
	VIEW.setUint32(0, uint32At(bytes, at + 4))
	VIEW.setUint32(4, uint32At(bytes, at))
	return VIEW.getFloat64(0)
}

// In columns, the sign of a number is its last bit instead of the first
const columnFloatAt = (bytes, at) => {
	const word = wordAt(bytes, at)
	return toFloat((word >>> 1 | word << 31) >>> 0)
}
const columnIntAt = (bytes, at) => {
	const word = wordAt(bytes, at)
	return (word >>> 1) ^ -(word & 1)
}
const columnFloat = (number) => {
	const bits = fromFloat(number)
	const word = bits << 1 | bits >>> 31
	return String.fromCharCode(word >>> 24, (word >>> 16) & 255, (word >>> 8) & 255, word & 255)
}
/** @param {number} type FLOAT32, VECTOR3 or another one that has nothing but such numbers */
const floatsValue = (type, ...numbers) => String.fromCharCode(type) + numbers.map(columnFloat).join('')
const plainFloat = (number) => {
	const word = fromFloat(number)
	return String.fromCharCode(word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24)
}

const list = (count, func) => Array.from({ length: count }, (_, index) => func(index))

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Positions
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** Where something is and how it is turned: x, y, z, and then the nine numbers of the rotation, row by row @typedef {number[]} Placement */

/** The rotations that a file stores as a number: 6 * x axis + y axis + 1, with the axes +X +Y +Z -X -Y -Z */
const ROTATIONS = list(36, index => {
	const axis = (normal) => [ 0, 1, 2 ].map(position => position == normal % 3 ? (normal < 3 ? 1 : -1) : 0)
	const x = axis(Math.floor(index / 6)), y = axis(index % 6)
	return [ x[0], y[0], x[1] * y[2] - x[2] * y[1], x[1], y[1], x[2] * y[0] - x[0] * y[2], x[2], y[2], x[0] * y[1] - x[1] * y[0] ].map(number => number + 0)
})

/**
 * @param {string} bytes
 * @param {number} at
 * @param {function(string, number): number} positionAt
 * @param {number} rotationStart
 * @returns {Placement?}
 */
function placementAt(bytes, at, positionAt, rotationStart) {
	const position = [ positionAt(bytes, at), positionAt(bytes, at + 4), positionAt(bytes, at + 8) ]
	const id = bytes.charCodeAt(rotationStart)
	return position.concat(id == 0 ? list(9, index => floatAt(bytes, rotationStart + 1 + 4 * index)) : ROTATIONS[id - 1] ?? ROTATIONS[1])
}

/**
 * @param {string} value Of the type CFRAME or OPTIONAL_CFRAME
 * @returns {Placement?} Nothing for an OPTIONAL_CFRAME that has none
 */
function placementOf(value) {
	if (typeOf(value) == TYPE.CFRAME) return placementAt(value, 1, columnFloatAt, 13)
	return value.charCodeAt(1) == 1 ? placementAt(value, 2, columnFloatAt, 14) : null
}

/**
 * @param {number} type CFRAME or OPTIONAL_CFRAME
 * @param {Placement} placement
 * @returns {string}
 */
function placementValue(type, placement) {
	const rotation = placement.slice(3)
	const id = ROTATIONS.findIndex(numbers => numbers.every((number, index) => number == rotation[index]))
	return String.fromCharCode(type) + (type == TYPE.OPTIONAL_CFRAME ? '\x01' : '') + placement.slice(0, 3).map(columnFloat).join('')
		+ (id == -1 ? '\0' + rotation.map(plainFloat).join('') : String.fromCharCode(id + 1))
}

/** @type {Placement} */
const NOWHERE = [ 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1 ]

/**
 * @param {Placement} a
 * @param {Placement} b Inside of a
 * @returns {Placement}
 */
function combine(a, b) {
	return [
		a[0] + a[3] * b[0] + a[4] * b[1] + a[5] * b[2],
		a[1] + a[6] * b[0] + a[7] * b[1] + a[8] * b[2],
		a[2] + a[9] * b[0] + a[10] * b[1] + a[11] * b[2],
		a[3] * b[3] + a[4] * b[6] + a[5] * b[9], a[3] * b[4] + a[4] * b[7] + a[5] * b[10], a[3] * b[5] + a[4] * b[8] + a[5] * b[11],
		a[6] * b[3] + a[7] * b[6] + a[8] * b[9], a[6] * b[4] + a[7] * b[7] + a[8] * b[10], a[6] * b[5] + a[7] * b[8] + a[8] * b[11],
		a[9] * b[3] + a[10] * b[6] + a[11] * b[9], a[9] * b[4] + a[10] * b[7] + a[11] * b[10], a[9] * b[5] + a[10] * b[8] + a[11] * b[11],
	]
}

/**
 * @param {Placement} placement
 * @returns {Placement} Exact also for a rotation that is not quite one, as many files have them
 */
function invert([ x, y, z, a, b, c, d, e, f, g, h, i ]) {
	const determinant = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g) || 1
	const inverse = [ e * i - f * h, c * h - b * i, b * f - c * e, f * g - d * i, a * i - c * g, c * d - a * f, d * h - e * g, b * g - a * h, a * e - b * d ].map(number => number / determinant)
	return [
		-(inverse[0] * x + inverse[1] * y + inverse[2] * z),
		-(inverse[3] * x + inverse[4] * y + inverse[5] * z),
		-(inverse[6] * x + inverse[7] * y + inverse[8] * z),
		...inverse,
	]
}

/**
 * @param {Placement} a
 * @returns {number} The angle in degrees
 */
function angleOf(a) {
	// The sine is exact for small angles, and the cosine for large ones
	return Math.atan2(Math.hypot(a[10] - a[8], a[5] - a[9], a[6] - a[4]), a[3] + a[7] + a[11] - 1) * 180 / Math.PI
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Numbers
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const NUMBERS = {
	[TYPE.INT32]: (value) => [ columnIntAt(value, 1) ],
	[TYPE.INT64]: (value) => {
		const number = wordAt(value, 1) * 2 ** 32 + wordAt(value, 5)
		return [ number % 2 == 0 ? number / 2 : -(number + 1) / 2 ]
	},
	[TYPE.ENUM]: (value) => [ wordAt(value, 1) ],
	[TYPE.BOOL]: (value) => [ value.charCodeAt(1) ],
	[TYPE.FLOAT32]: (value) => [ columnFloatAt(value, 1) ],
	[TYPE.FLOAT64]: (value) => [ doubleAt(value, 1) ],
	[TYPE.UDIM]: (value) => [ columnFloatAt(value, 1), columnIntAt(value, 5) ],
	[TYPE.UDIM2]: (value) => [ columnFloatAt(value, 1), columnFloatAt(value, 5), columnIntAt(value, 9), columnIntAt(value, 13) ],
	[TYPE.RAY]: (value) => list(6, index => floatAt(value, 1 + 4 * index)),
	[TYPE.COLOR3]: (value) => list(3, index => columnFloatAt(value, 1 + 4 * index)),
	[TYPE.COLOR3_UINT8]: (value) => list(3, index => value.charCodeAt(1 + index) / 255),
	[TYPE.VECTOR2]: (value) => list(2, index => columnFloatAt(value, 1 + 4 * index)),
	[TYPE.VECTOR3]: (value) => list(3, index => columnFloatAt(value, 1 + 4 * index)),
	[TYPE.RECT]: (value) => list(4, index => columnFloatAt(value, 1 + 4 * index)),
	[TYPE.NUMBER_RANGE]: (value) => list(2, index => floatAt(value, 1 + 4 * index)),
	[TYPE.NUMBER_SEQUENCE]: (value) => list(3 * uint32At(value, 1), index => floatAt(value, 5 + 4 * index)),
	[TYPE.COLOR_SEQUENCE]: (value) => list(5 * uint32At(value, 1), index => floatAt(value, 5 + 4 * index)),
	// Older versions of Studio do not know the sixth number, which is 1 then. They also write "none" in another way than newer ones
	[TYPE.PHYSICAL_PROPERTIES]: (value) => value.length == 2 ? [ 0 ] : list(6, index => 2 + 4 * index < value.length ? floatAt(value, 2 + 4 * index) : 1),
	[TYPE.CFRAME]: placementOf,
	[TYPE.OPTIONAL_CFRAME]: placementOf,
}

/**
 * @param {string} value
 * @returns {number[]?} Nothing if it has none
 */
function numbersOf(value) {
	return NUMBERS[typeOf(value)]?.(value)
}

// What Studio changes by itself when it reads and writes a value, and what a computation leaves behind
const POSITION_NOISE = 0.002
const ROTATION_NOISE = 0.0002
const NUMBER_NOISE = 0.00002
const HAS_NOISE = new Set([ TYPE.FLOAT32, TYPE.FLOAT64, TYPE.UDIM, TYPE.UDIM2, TYPE.COLOR3, TYPE.VECTOR2, TYPE.VECTOR3, TYPE.RECT, TYPE.NUMBER_SEQUENCE, TYPE.COLOR_SEQUENCE, TYPE.NUMBER_RANGE, TYPE.PHYSICAL_PROPERTIES, TYPE.CFRAME, TYPE.OPTIONAL_CFRAME ])

/**
 * @param {Placement} a
 * @param {Placement} b
 * @returns {boolean}
 */
function isSamePlacement(a, b) {
	for (let index = 0; index < 3; index++) if (Math.abs(a[index] - b[index]) > POSITION_NOISE + 1e-6 * Math.abs(a[index])) return false
	for (let index = 3; index < 12; index++) if (Math.abs(a[index] - b[index]) > ROTATION_NOISE) return false
	return true
}

/**
 * @param {Placement} a
 * @param {Placement} b The same one for isSamePlacement
 * @returns {boolean} Whether somebody has moved it by that little, as people do it with surfaces that flicker. What Studio does by itself is shorter
 * than that, or changes the rotation as well
 */
function isNudge(a, b) {
	return a.every((number, index) => index < 3 || number === b[index]) && [ 0, 1, 2 ].some(axis => Math.abs(a[axis] - b[axis]) > 0.0005 + 2.5e-7 * Math.abs(a[axis]))
}

/**
 * @param {string | Link} a
 * @param {string | Link} b
 * @returns {boolean} Whether nobody can have made the difference between the two on purpose
 */
function isSameValue(a, b) {
	if (a === b) return true
	if (a instanceof Link || b instanceof Link || typeOf(a) != typeOf(b) || !HAS_NOISE.has(typeOf(a))) return false
	const numbers = numbersOf(a)
	const others = numbers && numbersOf(b)
	if (!numbers || !others || numbers.length != others.length || numbers.length == 0) return false
	if (typeOf(a) == TYPE.CFRAME || typeOf(a) == TYPE.OPTIONAL_CFRAME) return isSamePlacement(numbers, others)
	return numbers.every((number, index) => Math.abs(number - others[index]) <= NUMBER_NOISE * Math.max(1, Math.abs(number)) || number === others[index])
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Attributes and Tags
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const textLength = (bytes, at) => 4 + uint32At(bytes, at)

/** Bytes of an attribute by the number of its type: rbx-dom, docs/attributes.md */
const ATTRIBUTE_LENGTHS = {
	0x02: textLength, 0x03: () => 1, 0x04: () => 4, 0x05: () => 4, 0x06: () => 8, 0x09: () => 8, 0x0A: () => 16, 0x0E: () => 4, 0x0F: () => 12, 0x10: () => 8, 0x11: () => 12,
	0x14: (bytes, at) => bytes.charCodeAt(at + 12) == 0 ? 49 : 13,
	0x15: (bytes, at) => textLength(bytes, at) + 4,
	0x17: (bytes, at) => 4 + 12 * uint32At(bytes, at),
	0x19: (bytes, at) => 4 + 20 * uint32At(bytes, at),
	0x1B: () => 8, 0x1C: () => 16,
	0x21: (bytes, at) => 3 + textLength(bytes, at + 3) + textLength(bytes, at + 3 + textLength(bytes, at + 3)),
}

/**
 * @param {string?} value Of AttributesSerialize
 * @returns {Map<string, string>?} The bytes of every attribute by name, both as in the file. Nothing if there is an unknown type
 */
function attributesOf(value) {
	const attributes = new Map()
	if (!value || value.length == 5) return attributes
	let at = 9
	for (let left = uint32At(value, 5); left > 0; left--) {
		const name = value.substring(at + 4, at += textLength(value, at))
		const length = ATTRIBUTE_LENGTHS[value.charCodeAt(at)]?.(value, at + 1)
		if (length == undefined) return
		attributes.set(name, value.substring(at, at += 1 + length))
	}
	return at == value.length ? attributes : undefined
}

const length32 = (length) => String.fromCharCode(length & 255, (length >>> 8) & 255, (length >>> 16) & 255, length >>> 24)

/**
 * @param {Map<string, string>} attributes
 * @returns {string} The value of AttributesSerialize
 */
function attributesValue(attributes) {
	const bytes = attributes.size == 0 ? '' : length32(attributes.size) + [ ...attributes ].map(([ name, value ]) => length32(name.length) + name + value).join('')
	return String.fromCharCode(TYPE.STRING) + length32(bytes.length) + bytes
}

/**
 * @param {string?} value Of Tags, which is a text or a shared text
 * @returns {string[]}
 */
function tagsOf(value) {
	return value ? value.substring(typeOf(value) == TYPE.STRING ? 5 : 1).split('\0').filter(tag => tag != '') : []
}

/**
 * @param {number} type
 * @param {string[]} tags
 * @returns {string} The value of Tags
 */
function tagsValue(type, tags) {
	const bytes = tags.join('\0')
	return String.fromCharCode(type) + (type == TYPE.STRING ? length32(bytes.length) : '') + bytes
}

module.exports = { attributesOf, attributesValue, tagsOf, tagsValue, floatsValue, uint32At, floatAt, doubleAt, NOWHERE, placementAt, placementOf, placementValue, combine, invert, angleOf, numbersOf, isSamePlacement, isNudge, isSameValue }
