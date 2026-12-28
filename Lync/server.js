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
const http = require('http')
const net = require('net')
const process = require('process')

const { convertSource, readSource, refuseConflict } = require('./convert/index.js')
const { obstacleTo, outdatedError, replaceFile, writeFailure } = require('./files.js')
const { hashWords, sourceHash } = require('./hash.js')
const { joinPath, spellingOf } = require('./mapper.js')
const { red, yellow, fileError } = require('./output.js')

const LOOPBACK_ADDRESSES = [ '127.0.0.1', '::1' ]
const MAX_BATCH_FILES = 256
const FILE_NOT_SENT = 0xFFFFFFFF
const MAX_NAME_BYTES = 200 // A file system takes 255, with the ending, and with what replaceFile adds for a moment

// For plugins from before Alpha 32. Some would build the whole place anew when they resume, over work that is not on disk yet. They show their
// user only the status line of an answer, so this text travels there as well.
const OLD_PLUGIN = 'Lync was updated. Save your work to files, then close and reopen Studio'

// What clients get to know about the files that git could not merge. See conflictAnswers for the requests, and State in git.js for what every look at
// the server says. "Mine" is what the user has done, in every operation.

/**
 * @typedef {Object} Conflicts
 * @property {string} Id The same as `ConflictsId` in git.js
 * @property {string?} Operation Likewise
 * @property {string} TheirName Who is on the other side: 'Max', 'Max and Sam', '3 people', 'The online version', or 'The other version'
 * @property {string?} TheirBranch
 * @property {ConflictedFile[]} Files Those in conflict, and until the operation is over those that were
 * @property {boolean} CanFinish Nothing is open any more, and somebody has to conclude the operation. Never after a stash
 */

/**
 * @typedef {Object} ConflictedFile
 * @property {string} Path From the root of the repository. It stands for the file in the other requests
 * @property {string?} File The same file as the map knows it. Nothing when it is outside of the project
 * @property {string} Name For people
 * @property {'model' | 'binary' | 'text'} Kind Of a 'binary' one, people can only choose a whole version. A 'text' has to be resolved outside of Studio
 * @property {boolean} HasBase Whether there was a common version. Without one, nobody has deleted anything: only one side has a file with this name
 * @property {boolean} HasMyCommits Whether the other version also has what was decided for commits of the user. In a rebase, that is so after the first one
 * @property {boolean} IsResolved
 * @property {'mine' | 'theirs' | 'combined' | 'other' | null} Resolution What a resolved file has become
 * @property {ConflictSide} Mine
 * @property {ConflictSide} Theirs
 */

/**
 * @typedef {Object} ConflictSide
 * @property {boolean} Exists Whether this side has the file
 * @property {string} Name Who has changed it last: 'You', somebody else, or the version when nobody knows that
 * @property {number?} SecondsAgo
 * @property {string?} Message Of the commit
 */

/**
 * @typedef {Object} Conflict What is in one file. For the lists, see Change and Clash in merge/index.js
 * @property {string} Path
 * @property {string} Token Stands for exactly these versions. A decision about others is refused
 * @property {'model' | 'terrain' | 'whole'} Kind 'whole': only one of the two versions can be taken
 * @property {string?} Reason Why, as a sentence for people
 * @property {Object[]} Mine What this side has done, the most important first
 * @property {Object[]} Theirs
 * @property {number} MineCount So many objects are concerned, also those that are not in the list
 * @property {number} TheirsCount
 * @property {Object[]} Clashes What both have changed in different ways
 * @property {'3d' | 'gui' | 'none'} Shows How to look at it
 * @property {boolean} IsMineKept Whether a commit keeps my version, so that dropping it here is not for good
 * @property {boolean} IsTheirsKept The same for the other one, which can have changes that were saved from Studio since
 */

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} text
 */
function answerText(res, status, text) {
	res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
	res.end(text)
}

/**
 * @param {http.ServerResponse} res
 * @param {any} value
 */
function answerJson(res, value) {
	res.writeHead(200, { 'Content-Type': 'application/json' })
	res.end(JSON.stringify(value))
}

/**
 * @param {http.IncomingMessage} req
 * @returns {Promise<Buffer>}
 * @throws {Error} When the client goes away before it has sent everything
 */
async function readBody(req) {
	const received = []
	for await (const chunk of req) received.push(chunk)
	return Buffer.concat(received)
}

/**
 * What a request says about a file is percent-encoded in its URL. Headers would not do: Studio refuses some characters there, % among them.
 * @param {http.IncomingMessage} req
 * @returns {URLSearchParams}
 */
function parametersOf(req) {
	return new URLSearchParams(req.url.split('?')[1])
}

/**
 * @param {string} localPath
 * @returns {boolean}
 */
function isScript(localPath) {
	return /\.luau?$/i.test(localPath)
}

/**
 * @param {string} localPath A script, a model, or the collision groups
 * @returns {string} The hash a client knows the file by
 */
function hashOf(localPath) {
	return sourceHash(isScript(localPath) ? convertSource('Lua', localPath) : fs.readFileSync(localPath))
}

/**
 * Text keeps the byte order mark of the file and the kind of line endings most of its lines have, because Studio only sends plain text.
 * @param {Buffer} contents
 * @param {string} localPath
 * @returns {Buffer}
 */
function inTheFormOf(contents, localPath) {
	const before = fs.readFileSync(localPath, { encoding: 'latin1' })
	const lines = before.split('\n')
	let text = contents.toString('latin1')
	if (lines.filter(line => line.endsWith('\r')).length * 2 >= lines.length) text = text.replace(/\r?\n/g, '\r\n')
	const mark = /^\xEF\xBB\xBF/
	if (mark.test(before) && !mark.test(text)) text = '\xEF\xBB\xBF' + text
	return Buffer.from(text, 'latin1')
}

/**
 * @param {string} name Of an object in Studio, where every text is a name
 * @returns {string | undefined} Why a file cannot have this name on every computer, or why Lync would take it for something else
 */
function flawOfName(name) {
	if (name.trim() == '') return 'The object has no name'
	if (/[<>:"/\\|?*]/.test(name)) return 'A file name cannot have any of these characters: < > : " / \\ | ? *'
	if (/[\x00-\x1F\x7F\uFFFD]/.test(name)) return 'The name has a line break or another character that a file name cannot have'
	if (name.trim() != name || name.endsWith('.')) return 'The name of a file cannot begin or end with a space, or end with a dot'
	if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return 'Windows keeps this name for itself'
	if (/(^|\.)init$|\.(meta|project|model|excel)$/i.test(name)) return 'Files with such a name have a special meaning for Lync'
	if (Buffer.byteLength(name) > MAX_NAME_BYTES) return 'The name is too long for a file'
}

/**
 * Whether another program already takes the connections for a port. Binding does not always tell: macOS and Windows let one program
 * listen on every address and another one on a single address of the same port, which then gets all the clients of the first.
 * @param {number} port
 * @param {string} address
 * @returns {Promise<boolean>}
 */
function isPortTaken(port, address) {
	return new Promise((resolve) => {
		const socket = net.connect({ port, host: address })
		const finish = (taken) => {
			socket.destroy()
			resolve(taken)
		}
		socket.setTimeout(500, () => finish(false))
		socket.on('connect', () => finish(true))
		socket.on('error', () => finish(false))
	})
}

/**
 * Creates the server that Studio and Lune talk to.
 * @param {Object} options
 * @param {import('./live.js').Live} options.live
 * @param {Object?} options.git From createGit. Not for a build
 * @param {Object?} options.conflicts From createConflicts. Likewise
 * @param {string} options.mode 'serve', 'open', or 'build'
 * @param {string} options.configPath The settings file, to name it in messages
 * @returns {{ listen: function(number, string?): Promise<number>, setReady: function(): void, close: function(): void }} `listen` takes the
 * port; until `setReady` is called, after the project was mapped, every request is answered with 503
 */
function createServer({ live, git, conflicts, mode, configPath }) {
	const servers = []
	const refusedKeys = new Set()
	const lastFailures = new Map() // By file, because clients ask again for a file that they did not get
	let securityKey;
	let ready = false

	/**
	 * Reads a file for a client, and prints once why that is not possible.
	 * @param {string} dataType
	 * @param {string} localPath
	 * @returns {Buffer}
	 * @throws {Error} With a message for people
	 */
	function contentsOf(dataType, localPath) {
		try {
			const bytes = readSource(localPath)
			const contents = convertSource(dataType, localPath, bytes)
			live.checkSent(localPath, sourceHash(dataType == 'Lua' ? contents : bytes))
			lastFailures.delete(localPath)
			return contents
		} catch (err) {
			const report = err.report || [ fileError(localPath), yellow(err.message) ].join(' ')
			if (lastFailures.get(localPath) != report && !err.isInConflict) console.error(report) // The map has said that already
			lastFailures.set(localPath, report)
			throw err
		}
	}

	/**
	 * Sends many files in one response, so a client spends one request instead of one per file. Per file, in the order asked: its length
	 * and both numbers of its hash (4 bytes each, little-endian), then the contents. FILE_NOT_SENT in place of the length stands for a file
	 * that could not be sent, and nothing follows it.
	 * @param {http.IncomingMessage} req The body is a JSON list of [path, data type]
	 * @param {http.ServerResponse} res
	 */
	async function sendBatch(req, res) {
		let files;
		try {
			files = JSON.parse((await readBody(req)).toString('utf8'))
		} catch (err) {}
		if (!Array.isArray(files) || files.length > MAX_BATCH_FILES || !files.every(file => Array.isArray(file) && typeof file[0] == 'string')) {
			answerText(res, 400, `Expected a list of at most ${MAX_BATCH_FILES} files, each with its path and data type`)
			return
		}

		const parts = []
		for (const [ filePath, dataType ] of files) {
			const localPath = live.fileOf(filePath)
			let contents;
			try {
				if (localPath) contents = contentsOf(dataType, localPath)
			} catch (err) {}
			const numbers = contents ? [ contents.length, ...hashWords(contents) ] : [ FILE_NOT_SENT ]
			const head = Buffer.alloc(numbers.length * 4)
			numbers.forEach((number, index) => head.writeUInt32LE(number, index * 4))
			parts.push(head)
			if (contents) parts.push(contents)
		}
		res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': parts.reduce((length, part) => length + part.length, 0) })
		for (const part of parts) res.write(part)
		res.end()
	}

	/**
	 * Makes a file for an object that a client has and no file, and answers with the hash of the file. The URL has the parameters Folder (as the
	 * map knows it), Name (that of the object), Extension ('rbxm' or 'luau'), and Project.
	 * @param {http.IncomingMessage} req
	 * @param {http.ServerResponse} res
	 */
	async function create(req, res) {
		const contents = await readBody(req)
		const { Folder = '', Name = '', Extension, Project } = Object.fromEntries(parametersOf(req))
		if (Project != live.projectId) {
			answerText(res, 409, `This Lync server now serves another project ('${live.info().Name}'), so nothing was saved`)
			return
		}
		if (Extension != 'rbxm' && Extension != 'luau') {
			answerText(res, 415, 'Lync can only make .rbxm and .luau files')
			return
		}
		const flaw = flawOfName(Name)
		if (flaw) {
			answerText(res, 422, `${flaw}, so nothing was saved. Rename the object first`)
			return
		}

		await live.refresh() // What else has the name can have come just now
		const tree = live.tree()
		const places = Object.keys(tree).filter(key => tree[key].Type == 'Instance' && tree[key].Path == Folder && !tree[key].Missing)
		if (places.length == 0 || !fs.statSync(Folder, { throwIfNoEntry: false })?.isDirectory()) {
			answerText(res, 404, 'The folder of the project into which the file belongs is not there any more, or Lync cannot read it, so nothing was saved')
			return
		}
		if (Folder.startsWith('.lync-packages/')) {
			answerText(res, 409, 'This folder belongs to a package, and the next version of that replaces it, so nothing was saved. Move the object to another folder first')
			return
		}
		const localPath = joinPath(Folder, `${Name}.${Extension}`)
		const spellings = places.map(place => spellingOf(`${place}/${Name}`))
		if (Object.keys(tree).some(key => spellings.includes(spellingOf(key))) || fs.lstatSync(localPath, { throwIfNoEntry: false })) {
			answerText(res, 409, `The project already has something called '${Name}' in this place, so nothing was saved. Rename the object first`)
			return
		}
		if (live.isIgnored(localPath)) {
			answerText(res, 409, `The project leaves out files like '${localPath}' (globIgnorePaths), so nothing was saved. Rename the object first, or move it to another folder`)
			return
		}

		try {
			replaceFile(localPath, contents)
			await conflicts?.noteSaved(localPath).catch(err => console.error(red('Git error:'), err)) // As in `save`
			const Hash = hashOf(localPath)
			await live.refresh()
			answerJson(res, { Hash })
		} catch (err) {
			console.error(fileError(localPath), yellow(err.message))
			answerText(res, 500, writeFailure(err))
		}
	}

	/**
	 * Writes what a client saved to its file and answers with the new hash of that file. The URL has the parameters Path, Project (the ID of
	 * the project the client knows), BaseHash (the hash the client last knew) and Force (1 to overwrite whatever is there).
	 * @param {http.IncomingMessage} req
	 * @param {http.ServerResponse} res
	 */
	async function save(req, res) {
		let contents = await readBody(req)

		// Plugins from before Alpha 32 send only the path, as a header. They take any answer for a success, so what they send has to be written.
		const parameters = parametersOf(req)
		const project = parameters.get('Project')
		const baseHash = parameters.get('BaseHash')
		if (project && project != live.projectId) {
			answerText(res, 409, `This Lync server now serves another project ('${live.info().Name}'), so nothing was saved`)
			return
		}
		const wantedPath = parameters.get('Path') || req.headers.path || ''
		const obstacle = obstacleTo(wantedPath)
		if (obstacle) { // This comes first, because the map may not know what is in a folder that cannot be read
			answerText(res, 500, `The file cannot be reached at the moment (${obstacle}), so nothing was saved. What you have in Studio stays there`)
			return
		}
		const localPath = live.fileOf(wantedPath)
		if (!localPath) {
			answerText(res, 404, 'The project has no such file, or Lync cannot read it, so nothing was saved. The terminal in which Lync runs says which files it cannot read')
			return
		}
		if (/\.rbxmx$/i.test(localPath)) {
			answerText(res, 415, 'Lync cannot write .rbxmx files. Save the model as an .rbxm file from Studio and use that in its place')
			return
		}
		if (!isScript(localPath) && !/\.(rbxm|json)$/i.test(localPath)) {
			answerText(res, 415, 'Lync can only write scripts, .rbxm models, and the collision groups')
			return
		}

		try {
			const isModel = /\.rbxm$/i.test(localPath)
			const isForced = !baseHash || parameters.get('Force') == '1'
			if (!(isModel && await conflicts?.save(localPath, contents, baseHash, isForced))) {
				const exists = fs.existsSync(localPath)
				if (!isForced) {
					if (!exists) {
						answerText(res, 409, 'The file is no longer on disk, so nothing was saved. What you have in Studio stays there')
						return
					}
					if (hashOf(localPath) != baseHash) throw outdatedError()
				}
				if (exists && !isModel) {
					refuseConflict(fs.readFileSync(localPath)) // Otherwise the version of the others would be gone
					contents = inTheFormOf(contents, localPath)
				}
				replaceFile(localPath, contents)
				await conflicts?.noteSaved(localPath).catch(err => console.error(red('Git error:'), err)) // The file is saved nevertheless
			}
			// Of what was sent, because the file can have more in it after a decision was taken back. Then the client gets that like any other change
			const Hash = isModel ? sourceHash(contents) : hashOf(localPath)
			await live.refresh()
			answerJson(res, { Hash })
		} catch (err) {
			if (err.isOutdated) {
				res.setHeader('X-Lync-Conflict', '1')
				answerText(res, err.status, err.message)
				return
			}
			console.error(fileError(localPath), yellow(err.message))
			answerText(res, 500, writeFailure(err))
		}
	}

	/**
	 * The requests about conflicts, by their type. The first parameter comes from the URL, the second one is the body. `ResolveConflict`, with the
	 * `Choice` 'mine', 'theirs', or 'combined', `ReopenConflict` and `FinishConflicts` answer with the new `Conflicts`, the last one also with a
	 * `Message` for people. `ConflictPieces` answers with everything that somebody can choose one by one: the `Token` again, and `Pieces`, see
	 * merge/pieces.js. `ConflictPreview` answers with a small model file, or with nothing (204). In it, the attribute LyncMark of an object is 'focus'
	 * for what was asked about, which is a clash or a piece, or 'added', 'changed', or 'deleted'. `Picks` are in the body, because there can be thousands
	 * of them: for the ID of a clash or of a piece 'mine', 'theirs', or 'both', see merge/index.js.
	 */
	const conflictAnswers = conflicts && {
		Conflicts: () => conflicts.list(),
		Conflict: ({ Path }) => conflicts.describe(Path),
		ConflictPieces: ({ Path, Token }) => conflicts.pieces(Path, Token),
		ConflictPreview: ({ Path, Side, Clash }, { Picks }) => conflicts.preview(Path, Side, Clash || null, Picks || {}),
		ResolveConflict: ({ Path, Token }, { Choice, Picks }) => conflicts.resolve(Path, Token, Choice, Picks || {}),
		ReopenConflict: ({ Path }) => conflicts.reopen(Path),
		FinishConflicts: () => conflicts.finish()
	}

	/**
	 * @param {http.IncomingMessage} req Its body, if there is one, is a JSON object
	 * @param {http.ServerResponse} res
	 */
	async function answerAboutConflicts(req, res) {
		let body = {}
		try {
			const text = (await readBody(req)).toString('utf8')
			if (text != '') body = Object(JSON.parse(text))
		} catch (err) {
			answerText(res, 400, 'Expected a JSON object')
			return
		}
		try {
			const result = await conflictAnswers[req.headers.type](Object.fromEntries(parametersOf(req)), body)
			if (result == null) {
				res.writeHead(204)
				res.end()
			} else if (Buffer.isBuffer(result)) {
				res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
				res.end(result)
			} else {
				answerJson(res, result)
			}
		} catch (err) {
			if (!err.status) throw err
			answerText(res, err.status, err.message)
		}
	}

	/**
	 * @param {http.IncomingMessage} req
	 * @param {http.ServerResponse} res
	 */
	async function answer(req, res) {
		res.setHeader('Cache-Control', 'no-store')
		// Lune opens a connection for each request of a build. The side that closes it first keeps it for a while, and only on Lune's side does that
		// use up a local port, of which a computer has just enough for a few builds at a time
		if (mode == 'build') res.setHeader('Connection', 'close')
		if (!ready) {
			answerText(res, 503, 'Lync is still reading the project. Try again in a moment')
			return
		}
		if (req.headers.type == 'ProjectInfo') {
			const { Version, Name, ExperienceId, PlaceId, SessionId, ProjectId } = live.info()
			answerJson(res, { Version, Name, ExperienceId, PlaceId, SessionId, ProjectId })
			return
		}

		// The first client decides whose server this is
		const key = req.headers.key
		if (!key) {
			answerText(res, 403, 'Only the Lync plugin in Roblox Studio can use this address')
			return
		}
		if (securityKey == undefined) {
			securityKey = key
			if (mode != 'build') console.log(`Client connected: ${yellow(req.socket.remoteAddress)}`)
		} else if (key != securityKey) {
			if (!refusedKeys.has(key)) {
				refusedKeys.add(key)
				console.error(yellow('Refused a Studio that is signed in to another Roblox account than the first one'))
			}
			answerText(res, 403, 'Another Studio, signed in to another Roblox account, already uses this Lync server. Restart Lync to use it from here')
			return
		}

		switch (req.headers.type) {
			case 'Map':
				await live.refresh()
				answerJson(res, { info: { ...live.info(), Git: git?.state() ?? null }, tree: live.tree() })
				break

			case 'ModifiedSince': {
				const since = Number(req.headers.revision)
				if (req.headers.session != live.sessionId || !Number.isSafeInteger(since) || since < 0 || since > live.revision()) {
					answerText(res, 409, 'The Lync server was restarted. A fresh map is required')
					break
				}
				answerJson(res, {
					Revision: live.revision(),
					Changes: live.changesSince(since),
					CollisionGroupsFile: live.info().CollisionGroupsFile,
					CollisionGroups: live.collisionGroupsSince(since),
					Git: git?.state() ?? null
				})
				break
			}

			case 'Resume':
			case 'Modified':
			case 'Source':
				res.statusMessage = OLD_PLUGIN
				answerText(res, 409, OLD_PLUGIN)
				break

			case 'SourceBatch':
				await sendBatch(req, res)
				break

			case 'NewFile':
				await create(req, res)
				break

			case 'ReverseSync':
				await save(req, res)
				break

			case 'Conflicts':
			case 'Conflict':
			case 'ConflictPieces':
			case 'ConflictPreview':
			case 'ResolveConflict':
			case 'ReopenConflict':
			case 'FinishConflicts':
				await answerAboutConflicts(req, res)
				break

			default:
				answerText(res, 400, 'Missing / invalid type header')
		}
	}

	/**
	 * @param {number} port
	 * @param {string?} address
	 * @returns {Promise<number>} The port, which the system chooses for 0
	 */
	function listenOn(port, address) {
		return new Promise((resolve, reject) => {
			const server = http.createServer((req, res) => {
				answer(req, res).catch((err) => {
					if (res.destroyed) return // The client went away
					console.error(red('Server error:'), err)
					if (res.headersSent) res.destroy()
					else answerText(res, 500, String(err))
				})
			})
			server.once('error', reject)
			server.listen(port, address, () => {
				server.off('error', reject)
				server.on('error', (err) => {
					console.error(red('Terminated: Server error:'), err)
					process.exit(1)
				})
				servers.push(server)
				resolve(server.address().port)
			})
		})
	}

	/**
	 * Takes the port.
	 * @param {number} port 0 for any free one
	 * @param {string?} bindHost Empty or 'localhost' for this computer only, '*' or '0.0.0.0' for every address, or one address
	 * @returns {Promise<number>} The port
	 * @throws {Error} When that is not possible, with a message for people
	 */
	async function listen(port, bindHost) {
		const portTaken = new Error(`Port ${port} is already in use. Stop the program that uses it, which may be another Lync, or change the port in the project file`)
		const isEverywhere = bindHost == '*' || bindHost == '0.0.0.0'
		const isLocal = !bindHost || bindHost.toLowerCase() == 'localhost'
		for (const address of isLocal || isEverywhere ? LOOPBACK_ADDRESSES : [ bindHost ]) {
			if (port != 0 && await isPortTaken(port, address)) throw portTaken
		}
		for (const address of isLocal ? LOOPBACK_ADDRESSES : isEverywhere ? [ undefined ] : [ bindHost ]) {
			try {
				port = await listenOn(port, address)
			} catch (err) {
				if (address == '::1' && servers.length > 0 && (err.code == 'EADDRNOTAVAIL' || err.code == 'EAFNOSUPPORT')) continue // No IPv6 here
				close()
				if (err.code == 'EADDRINUSE') throw portTaken
				if (err.code == 'EACCES') throw new Error(`Lync may not use port ${port} on this computer. Set another port in the project file`)
				if ([ 'EADDRNOTAVAIL', 'ENOTFOUND', 'EAI_AGAIN' ].includes(err.code)) {
					throw new Error(`This computer does not have the address '${address}'. Correct BindHost in '${configPath}', or leave it empty when only this computer has to reach Lync`)
				}
				throw err
			}
		}
		return port
	}

	function setReady() {
		ready = true
	}

	function close() {
		for (const server of servers) {
			server.close()
			server.closeAllConnections()
		}
	}

	return { listen, setReady, close }
}

module.exports = { createServer }
