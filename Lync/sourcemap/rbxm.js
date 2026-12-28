const LZ4 = require("lz4js")
const ZSTD = require('fzstd')

const { childOf } = require('./child.js')

const UTF8 = new TextDecoder('utf-8')
const ZSTD_MAGIC = Buffer.from([ 0x28, 0xb5, 0x2f, 0xfd ])

// It has both kinds of line ends in it, so that it does not survive a program that takes the file for text
const SIGNATURE = '<roblox!\x89\xff\r\n\x1a\n'

const DAMAGED = 'The file is damaged'

/** @type {Buffer} */
let buf;
/** @type {number} */
let start;

/**
 * In a damaged file a length can be any number. Without the check, the loops below would run for billions of instances.
 * @param {number} bytes
 * @returns {Buffer}
 */
function readBytes(bytes) {
	if (start + bytes > buf.length) throw new Error(DAMAGED)
	const read = buf.subarray(start, start + bytes)
	start += bytes
	return read
}

/**
 * @param {number} bytes
 * @returns {string}
 */
function readUTF8(bytes) {
	return UTF8.decode(readBytes(bytes))
}

/**
 * @returns {number}
 */
function readUInt32LE() {
	return readBytes(4).readUInt32LE()
}

/**
 * Referent arrays are stored as byte-interleaved, zigzag-transformed, delta-encoded big-endian i32s.
 * @param {number} length
 * @returns {number[]}
 */
function readReferentArray(length) {
	const arr = readBytes(length * 4)
	const output = new Array(length)
	let referent = 0
	for (let i = 0; i < length; i++) {
		const transformed = ((arr[i] << 24) | (arr[i + length] << 16) | (arr[i + length * 2] << 8) | arr[i + length * 3]) >>> 0
		referent += (transformed >>> 1) ^ -(transformed & 1)
		output[i] = referent
	}
	return output
}

/**
 * @param {Buffer} compressed
 * @param {number} length Of the result
 * @returns {Buffer}
 */
function decompress(compressed, length) {
	if (compressed.subarray(0, 4).equals(ZSTD_MAGIC)) {
		const contents = Buffer.from(ZSTD.decompress(compressed))
		if (contents.length == length) return contents
	} else if (length <= compressed.length * 255) { // LZ4 makes nothing smaller than that
		const contents = Buffer.alloc(length)
		if (LZ4.decompressBlock(compressed, contents, 0, compressed.length, 0) == length) return contents
	}
	throw new Error(DAMAGED)
}

/**
 * @param {any} target
 * @param {Map<number, any>} instances
 * @param {any} rbxm
 */
function recurse(target, instances, rbxm) {
	target.className = rbxm.className

	for (const childReferent of rbxm.children) {
		const child = instances.get(childReferent)
		recurse(childOf(target, child.name), instances, child)
	}
}

/**
 * @param {any} target
 * @param {Buffer} fileRead
 */
module.exports.fill = function(target, fileRead) {
	if (fileRead.toString('latin1', 0, SIGNATURE.length) != SIGNATURE) throw new Error('This is not a binary Roblox model, or a program such as git has treated it as text')

	/** Referent -> instance */
	const instances = new Map()
	/** Class ID -> instances in INST-chunk order, which is the order PROP chunks list their values in */
	const classInstances = new Map()

	buf = fileRead
	start = 0

	start += 32 // header
	let chunkName;
	while (chunkName != 'END\0') {
		chunkName = readUTF8(4)
		const compressedLength = readUInt32LE()
		const uncompressedLength = readUInt32LE()
		start += 4 // reserved

		const chunkData = compressedLength == 0 ? readBytes(uncompressedLength) : decompress(readBytes(compressedLength), uncompressedLength)

		const prevStart = start
		buf = chunkData
		start = 0

		if (chunkName == 'INST') {
			const classId = readUInt32LE()
			const classNameLength = readUInt32LE()
			const className = readUTF8(classNameLength)
			start += 1 // objectFormat
			const instanceCount = readUInt32LE()
			const referents = readReferentArray(instanceCount)
			const list = classInstances.get(classId) ?? []
			for (const referent of referents) {
				const instance = {
					classId: classId,
					className: className,
					name: '',
					parent: undefined,
					children: []
				}
				instances.set(referent, instance)
				list.push(instance)
			}
			if (!classInstances.has(classId)) classInstances.set(classId, list)
		} else if (chunkName == 'PROP') {
			const classId = readUInt32LE()
			const propertyNameLength = readUInt32LE()
			const propertyName = readUTF8(propertyNameLength)
			start += 1 // typeId
			if (propertyName == 'Name') {
				for (const instance of classInstances.get(classId) ?? []) {
					const stringLength = readUInt32LE()
					instance.name = readUTF8(stringLength)
				}
			}
		} else if (chunkName == 'PRNT') {
			start += 1 // version
			const instanceCount = readUInt32LE()
			const childReferents = readReferentArray(instanceCount)
			const parentReferents = readReferentArray(instanceCount)
			for (let index = 0; index < instanceCount; index++) {
				const child = instances.get(childReferents[index])
				const parent = instances.get(parentReferents[index])
				// With a second parent, an instance could be inside of itself, and recurse would never end
				if (!child || child.parent != undefined || !parent && parentReferents[index] != -1) throw new Error(DAMAGED)
				child.parent = parentReferents[index]
				parent?.children.push(childReferents[index])
			}
		}

		buf = fileRead
		start = prevStart
	}

	for (const instance of instances.values()) {
		if (instance.parent == -1) {
			recurse(target, instances, instance)
			break
		}
	}
}
