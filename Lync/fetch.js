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
const fs = require('fs')
const path = require('path')

const { request } = require('./download.js')
const { replaceFile } = require('./files.js')
const { red, yellow, green, cyan } = require('./output.js')

/**
 * @param {{ url: string, type: string, headers: Object, postData: (string | Object)?, path: string }} source
 */
async function fetchSource({ url, type, headers, postData, path: localPath }) {
	const isJson = typeof postData == 'object'
	const contents = await request(url, {
		method: type,
		headers: isJson ? { 'Content-Type': 'application/json', ...headers } : headers,
		body: isJson ? JSON.stringify(postData) : postData
	})
	// Servers that want a login send their login page as if it was the file
	if (/^\s*<(!doctype html|html)/i.test(contents.toString('utf8', 0, 1000)) && !/\.html?$/i.test(localPath)) {
		throw new Error('The server sent a web page instead of the file. Maybe the file is not shared with everybody')
	}
	fs.mkdirSync(path.dirname(localPath), { recursive: true })
	replaceFile(localPath, contents)
}

/**
 * Downloads the sources listed in the project file.
 * @param {Object} project
 * @returns {Promise<boolean>} Whether all of them were saved
 */
async function fetchSources(project) {
	const sources = project.sources || []
	if (sources.length == 0) console.log('Nothing to download')
	let areSaved = true
	for (const source of sources) {
		console.log('Fetching source', green(source.name), '. . .')
		try {
			await fetchSource(source)
			console.log(green(source.name), 'saved to', cyan(source.path))
		} catch (err) {
			areSaved = false
			console.error(red('Fetch error:'), yellow(err.message))
		}
	}
	return areSaved
}

module.exports = { fetchSources }
