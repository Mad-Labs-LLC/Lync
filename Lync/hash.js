/*
	Lync Server
	https://github.com/Iron-Stag-Games/Lync
	Copyright (C) 2025  Iron Stag Games

	This library is free software; you can redistribute it and/or
	modify it under the terms of the GNU Lesser General Public
	License as published by the Free Software Foundation; either
	version 2.1 of the License, or (at your option) any later version.

	This library is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
	Lesser General Public License for more details.

	You should have received a copy of the GNU Lesser General Public
	License along with this library; if not, write to the Free Software
	Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301
	USA
*/

/**
 * Mixes contents into two 32-bit numbers, over little-endian words and then the bytes left at the end. Matches sourceHash in Plugin.luau.
 * @param {Buffer} bytes
 * @returns {[number, number]}
 */
function hashWords(bytes) {
	let h1 = 0x811C9DC5, h2 = 0x9E3779B1
	const words = bytes.length >>> 2
	for (let index = 0; index < words; index++) {
		const word = bytes.readUInt32LE(index * 4)
		h1 = Math.imul(h1 ^ word, 0x01000193) >>> 0
		h2 = Math.imul(((h2 << 5) | (h2 >>> 27)) ^ word, 0x85EBCA6B) >>> 0
	}
	for (let index = words * 4; index < bytes.length; index++) {
		const byte = bytes[index]
		h1 = Math.imul(h1 ^ byte, 0x01000193) >>> 0
		h2 = Math.imul(((h2 << 5) | (h2 >>> 27)) ^ byte, 0x85EBCA6B) >>> 0
	}
	return [ h1, h2 ]
}

/**
 * The hash that scripts and models carry in the map: the length and both numbers. A client that already holds the same contents
 * does not have to ask for them.
 * @param {Buffer} bytes
 * @returns {string}
 */
function sourceHash(bytes) {
	const [ h1, h2 ] = hashWords(bytes)
	return `${bytes.length}:${h1.toString(16).padStart(8, '0')}:${h2.toString(16).padStart(8, '0')}`
}

module.exports = { hashWords, sourceHash }
