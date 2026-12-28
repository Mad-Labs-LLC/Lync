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
const { CONFIG } = require('./config.js')
const { request } = require('./download.js')

/**
 * Asks GitHub about a repository.
 * @param {string} path Such as 'owner/repo/releases/latest'
 * @param {string?} accept What kind of answer to ask for, JSON if it is left out
 * @returns {Promise<Buffer>}
 */
async function askGitHub(path, accept = 'application/vnd.github+json') {
	const token = CONFIG.GithubAccessToken
	try {
		return await request(`https://api.github.com/repos/${path}`, {
			headers: { Accept: accept, Authorization: token && 'Bearer ' + token, ['X-GitHub-Api-Version']: '2022-11-28' }
		})
	} catch (err) {
		if (!token && /rate limit/i.test(err.message)) err.message += ' A GithubAccessToken in the settings raises the limit'
		if (/ answered 404 /.test(err.message)) { // GitHub does not tell a private repository from one that does not exist
			err.message += '. There is no such repository or release (a tag alone is not enough), or it is private and '
				+ (token ? 'the GithubAccessToken in the settings may not read it' : 'needs a GithubAccessToken in the settings')
		}
		throw err
	}
}

/**
 * Compares the numbers in two versions, such as 'v1.10.0' and 'v1.9.2'. One with an addition, such as '1.0.0-rc.2', is older than '1.0.0'.
 * @param {string} a
 * @param {string} b
 * @returns {number} Above 0 when `a` is the newer one, below 0 when it is the older one
 */
function compareVersions(a, b) {
	const [ first, second ] = [ a, b ].map((version) => {
		const [ , numbers = '', addition ] = /(\d+(?:\.\d+)*)(-.*)?/.exec(version) || []
		// Six numbers, then 0 for a version with an addition and 1 for one without, then the numbers in the addition
		const parts = numbers.split('.').map(Number)
		while (parts.length < 6) parts.push(0)
		return addition ? [ ...parts, 0, ...(addition.match(/\d+/g) || []).map(Number) ] : [ ...parts, 1 ]
	})
	for (let index = 0; index < Math.max(first.length, second.length); index++) {
		const difference = (first[index] || 0) - (second[index] || 0)
		if (difference != 0) return difference
	}
	return 0
}

module.exports = { askGitHub, compareVersions }
