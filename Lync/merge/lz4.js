/*
	Compresses a block with LZ4. The library lz4js cannot do it here: it repeats bytes up to the very end of a block, but the format
	wants the last 5 bytes as they are and no repetition that starts in the last 12. Other programs refuse such a block as damaged.
*/

const MIN_MATCH = 4
const LAST_BYTES = 5
const LAST_START = 12
const MAX_DISTANCE = 0xFFFF

/**
 * @param {Buffer} data
 * @returns {Buffer?} Nothing if it would not get smaller
 */
function compressBlock(data) {
	const out = Buffer.allocUnsafe(data.length)
	const lastPosition = new Int32Array(1 << 15).fill(-1) // By a hash of four bytes
	let to = 0
	let from = 0 // Everything before it is in the output

	const putLength = (length) => {
		for (length -= 15; length >= 255; length -= 255) out[to++] = 255
		out[to++] = length
	}
	/** Copies the bytes up to a position, and repeats what is some distance before it. Returns whether there is room for it. */
	const putSequence = (until, distance, length) => {
		const literals = until - from
		if (to + literals + literals / 255 + length / 255 + 8 > out.length) return false
		out[to++] = Math.min(literals, 15) << 4 | (distance ? Math.min(length - MIN_MATCH, 15) : 0)
		if (literals >= 15) putLength(literals)
		to += data.copy(out, to, from, until)
		if (distance) {
			out[to++] = distance
			out[to++] = distance >>> 8
			if (length - MIN_MATCH >= 15) putLength(length - MIN_MATCH)
		}
		from = until + length
		return true
	}

	let misses = 0
	for (let at = 0; at <= data.length - LAST_START;) {
		const word = data[at] | data[at + 1] << 8 | data[at + 2] << 16 | data[at + 3] << 24
		const hash = Math.imul(word, 0x9E3779B1) >>> 17
		const before = lastPosition[hash]
		lastPosition[hash] = at
		if (before < 0 || at - before > MAX_DISTANCE || (data[before] | data[before + 1] << 8 | data[before + 2] << 16 | data[before + 3] << 24) != word) {
			at += 1 + (misses++ >> 6) // Larger steps through what cannot be compressed
			continue
		}
		misses = 0
		let length = MIN_MATCH
		while (at + length < data.length - LAST_BYTES && data[at + length] == data[before + length]) length++
		if (!putSequence(at, at - before, length)) return null
		at += length
	}
	return putSequence(data.length, 0, 0) ? out.subarray(0, to) : null
}

module.exports = { compressBlock }
