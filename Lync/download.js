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
const { http, https } = require('follow-redirects')

const MAX_SILENCE = 30 // seconds

/**
 * @param {Buffer} answer What a server sends that refuses a request
 * @returns {string | undefined} What it says about the reason, but not a whole web page
 */
function explanationIn(answer) {
	const text = answer.toString().trim()
	try {
		return JSON.parse(text).message
	} catch (err) {
		return text.startsWith('<') ? undefined : text.split('\n')[0].slice(0, 200)
	}
}

/**
 * Sends a request to a server on the internet, such as GitHub.
 * @param {string} url
 * @param {{ method: string?, headers: OutgoingHttpHeaders?, body: string? }} options
 * @returns {Promise<Buffer>} The body of the answer
 * @throws {Error} When the server refuses, or when the answer does not arrive completely, with a message for people
 */
function request(url, { method = 'GET', headers, body } = {}) {
	const newHeaders = { 'user-agent': 'node.js' }
	for (const header in headers) {
		// Callers pass `false` for an unset Authorization; sending the literal word gets the request rejected
		if (headers[header]) newHeaders[header] = headers[header]
	}
	if (body) newHeaders['content-length'] = Buffer.byteLength(body)

	return new Promise((resolve, reject) => {
		const { protocol, host, origin, pathname } = new URL(url)
		if (protocol != 'http:' && protocol != 'https:') throw new Error(`The address '${url}' does not begin with http:// or https://`)
		let timer;
		const fail = (message) => {
			clearTimeout(timer)
			reject(new Error(message))
		}
		const waitForMore = () => {
			clearTimeout(timer)
			timer = setTimeout(() => {
				req.abort()
				fail(`${host} sent nothing for ${MAX_SILENCE} seconds`)
			}, MAX_SILENCE * 1000)
		}
		const req = (protocol == 'http:' ? http : https).request(url, { method, headers: newHeaders }, (res) => {
			const parts = []
			res.on('data', (part) => {
				parts.push(part)
				waitForMore()
			})
			res.on('error', () => fail(`The connection to ${host} was closed before everything had arrived`))
			res.on('end', () => {
				const answer = Buffer.concat(parts)
				if (res.statusCode < 200 || res.statusCode > 299) {
					const explanation = explanationIn(answer)
					const reason = explanation && explanation != res.statusMessage ? ': ' + explanation : ''
					fail(`${origin}${pathname} answered ${res.statusCode} ${res.statusMessage}${reason}`)
					return
				}
				clearTimeout(timer)
				resolve(answer)
			})
		})
		req.on('error', err => fail(`The connection to ${host} failed (${err.message})`))
		req.end(body)
		waitForMore()
	})
}

module.exports = { request }
