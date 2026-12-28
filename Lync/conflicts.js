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
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const process = require('process')

const { hasConflict } = require('./convert/index.js')
const { NOTHING_THERE, outdatedError, replaceFile, writeFailure } = require('./files.js')
const { readEntries, splitNames } = require('./git.js')
const { sourceHash } = require('./hash.js')
const { red, yellow, cyan, shortList } = require('./output.js')

const FINISH_TIMEOUT = 5 * 60 * 1000 // The hooks of a repository can take long
const MAX_OUTPUT_LINES = 10

// Git numbers the two versions of a file. In a merge, 2 is what was checked out here and 3 is what comes in. A rebase begins with the commits of the
// others and adds those of the user again, and a stash comes back on top of what was pulled. So for these two it is the other way round.
const MINE_COMES_IN = [ 'rebase', 'stash' ]
const NOBODY = 'The other version'
const NOTHING = { prefix: '', files: [], operation: null, conflictsId: '' } // Without a repository

// In the folder of git: what was saved from Studio while an operation was going on, and what Lync has put aside, see putBack
const NOTE_NAME = 'lync-saved.json'
const SET_ASIDE = 'Set aside by Lync to finish a rebase'
const PATHS_FROM_INPUT = [ '--pathspec-from-file=-', '--pathspec-file-nul' ]

/**
 * @typedef {import('./git.js').Repository} Repository
 * @typedef {import('./git.js').ConflictedFile} ConflictedFile
 * @typedef {import('./git.js').Entry} Entry
 */

/**
 * @typedef {Object} Note
 * @property {string?} start The commit at which the operation began in which `files` were saved
 * @property {number?} began When that was
 * @property {string?} branch The one on which it is going on
 * @property {string?} incoming A commit that is in this branch as soon as it is finished. A merge and a rebase have one
 * @property {string?} end The commit with which somebody else has finished it
 * @property {Object<string, { id: string, from: string? }>} files What was saved from Studio, by path, and what it was made from, if that can come back
 * into the file when somebody gives up
 * @property {string[]} aside The stashes of setAside that are not back yet
 */

/**
 * @param {number} status For the answer to the client
 * @param {string} text For people
 * @returns {Error}
 */
function refusal(status, text) {
	return Object.assign(new Error(text), { status })
}

/**
 * @param {string?} operation
 * @param {string} side 'mine' or 'theirs'
 * @returns {number} The number that git has for it
 */
function stageOf(operation, side) {
	return (side == 'mine') == MINE_COMES_IN.includes(operation) ? 3 : 2
}

/**
 * @param {string} filePath
 * @returns {string} Such as 'Bank'. When the other side has a folder in its place, git calls the file 'Bank.rbxm~HEAD'
 */
function nameOf(filePath) {
	return path.posix.basename(filePath).replace(/(\.\w+)~[^~]*$/, '$1').replace(/(\.(meta|model|project|excel))?\.\w+$/, '')
}

/**
 * @param {string} place
 * @returns {Buffer | undefined} Nothing when there is no file
 */
function readIfThere(place) {
	try {
		return fs.readFileSync(place)
	} catch (err) {
		if (!NOTHING_THERE.includes(err.code) && err.code != 'EISDIR') throw err
	}
}

/**
 * Writes a file, or removes it like git does, with the folders that are empty then.
 * @param {string} root The folder of the working tree
 * @param {string} filePath
 * @param {Buffer?} bytes
 */
function put(root, filePath, bytes) {
	const place = path.join(root, filePath)
	if (bytes) {
		fs.mkdirSync(path.dirname(place), { recursive: true })
		replaceFile(place, bytes)
		return
	}
	fs.rmSync(place, { force: true })
	try {
		for (let folder = path.dirname(place); folder != root && fs.readdirSync(folder).length == 0; folder = path.dirname(folder)) fs.rmdirSync(folder)
	} catch (err) {
		// An empty folder that has to stay does no harm
	}
}

/**
 * Shows people what git could not merge by itself, and carries out what they decide.
 * @param {Object} options
 * @param {Object} options.git From createGit
 * @param {import('./live.js').Live} options.live
 * @param {function(Object): Object} options.analyze Compares three versions of a model, see merge/index.js
 * @returns {Object} The answers to the requests of a client. All of them reject with an error that has the `status` of the answer and a message for
 * people. They wait for each other, so two clients cannot work on the same thing, and there is never more than one analysis at a time
 */
function createConflicts({ git, live, analyze = require('./merge/index.js').analyze }) {
	let step; // The operation and the commit it is at. What follows belongs to it
	const choices = new Map() // By path: how a client has resolved a file, and the ID of what it became
	const reopened = new Map() // By path: the IDs of what Studio can still have after somebody has opened the file again: what was decided, and what they have made of it
	const analyses = new Map() // By path: the `analysis` for a `token`
	let background; // What investigate has found out about the files in `key`

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// What there is
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * @returns {Promise<Repository>} As it is right now, because people also use other programs for git
	 */
	async function look() {
		await git.refresh()
		return git.repository() || NOTHING
	}

	/**
	 * @param {Repository} repository
	 * @param {ConflictedFile} file
	 * @returns {{ base: Entry?, mine: Entry?, theirs: Entry? }}
	 */
	function sidesOf({ operation }, { stages }) {
		return { base: stages[1], mine: stages[stageOf(operation, 'mine')], theirs: stages[stageOf(operation, 'theirs')] }
	}

	/**
	 * @param {string?} range
	 * @param {string[]} paths
	 * @returns {Promise<Map<string, { author: string, email: string, time: number, message: string }>>} The last commit in the range for each path
	 */
	async function lastCommits(range, paths) {
		const commits = new Map()
		if (!range) return commits
		const command = [ '--literal-pathspecs', 'log', '--stdin', '-z', '--name-only', '--no-renames', '--no-show-signature', '--format=%x01%aN%x00%aE%x00%at%x00%s', range ]
		const { output } = await git.run(command, { input: [ '--', ...paths, '' ].join('\n') })
		for (const text of output.toString().split('\x01').slice(1)) {
			const [ author, email, time, message, ...names ] = text.split('\0')
			for (const name of names) {
				const filePath = name.replace(/^\n/, '')
				if (!commits.has(filePath)) commits.set(filePath, { author, email, time: Number(time) * 1000, message })
			}
		}
		return commits
	}

	/**
	 * @param {ConflictedFile[]} files
	 * @returns {Promise<Map<string, string>>} By path: 'model', 'binary', or 'text' for what somebody has to sort out who knows how
	 */
	async function kindsOf(files) {
		const kinds = new Map()
		for (const { path: filePath, stages } of files) {
			// A symbolic link or another repository. Lync would write into what a link leads to
			const isNoFile = [ stages[2], stages[3] ].some(entry => entry && !entry.mode.startsWith('100'))
			if (isNoFile) kinds.set(filePath, 'text')
			else if (/\.rbxm(~[^/]*)?$/i.test(filePath)) kinds.set(filePath, 'model')
		}
		const others = files.filter(({ path: filePath }) => !kinds.has(filePath))
		if (others.length == 0) return kinds

		const { output } = await git.run([ 'check-attr', '-z', '--stdin', 'merge', 'filter' ], { input: others.map(file => file.path + '\0').join('') })
		const attributes = output.toString().split('\0')
		for (let index = 0; index + 2 < attributes.length; index += 3) {
			const [ filePath, , value ] = attributes.slice(index, index + 3)
			if ([ 'unset', 'binary', 'lfs' ].includes(value)) kinds.set(filePath, 'binary')
		}
		for (const { path: filePath, stages } of others) {
			if (kinds.has(filePath)) continue
			const sides = [ stages[2], stages[3] ].filter(entry => entry)
			let isText = sides.length == 2 // When one side has deleted the file, nobody finds two versions in it
			for (const { id } of sides) {
				const { output } = await git.run([ 'cat-file', 'blob', id ])
				if (output.subarray(0, 8000).includes(0)) isText = false // This is how git tells
			}
			kinds.set(filePath, isText ? 'text' : 'binary')
		}
		return kinds
	}

	/**
	 * Finds out who has made the versions, and what kinds of files they are.
	 * @param {Repository} repository
	 * @returns {Promise<{ kinds: Map<string, string>, mine: Function, theirs: Function, theirName: string, theirBranch: string?,
	 * committed: Map<string, string>, theirCommitted: Map<string, string>, before: Map<string, Object> }>} `mine` and `theirs` return for a path the
	 * `name`, `time` and `message` of the last change on that side. `committed` has the ID of every file in the user's own commit, by path, and
	 * `theirCommitted` those in the other one. `before` has the files that commits of the user are about which come before this one in a rebase
	 */
	async function investigate({ operation, gitFolder, branch, files }) {
		const paths = files.map(file => file.path)
		const key = JSON.stringify([ step, files.map(({ path: filePath, stages }) => [ filePath, stages ]) ]) // The step alone is the same when a merge is given up and begun again
		if (background?.key == key) return background

		const read = name => readIfThere(path.join(gitFolder, name))?.toString().trim()
		const readRebase = name => read(`rebase-merge/${name}`) || read(`rebase-apply/${name}`)
		const onto = operation == 'rebase' ? readRebase('onto') : undefined
		const [ , squashed ] = read('SQUASH_MSG')?.match(/^commit (\w+)$/m) || [] // A list of the commits, the newest first
		const incoming = read('MERGE_HEAD') ? 'MERGE_HEAD' : squashed
		const [ myRange, theirRange ] = {
			merge: incoming ? [ `${incoming}..HEAD`, `HEAD..${incoming}` ] : [],
			rebase: [ 'REBASE_HEAD^!', onto && `${readRebase('orig-head')}..${onto}` ],
			'cherry-pick': [ 'CHERRY_PICK_HEAD..HEAD', 'CHERRY_PICK_HEAD^!' ],
			revert: [ 'REVERT_HEAD..HEAD' ],
			stash: [ undefined, 'HEAD' ] // The stash would say where to begin, but GitHub Desktop removes it as soon as it is back
		}[operation] || []
		const theirCommit = { merge: incoming, rebase: 'HEAD', 'cherry-pick': 'CHERRY_PICK_HEAD', revert: 'REVERT_HEAD^', stash: 'HEAD' }[operation]
		const readTree = async (commit) => {
			const lines = splitNames(commit && await git.ask('ls-tree', '-r', '-z', commit))
			return new Map(lines.map(line => line.match(/^\w+ \w+ (\w+)\t([^]*)$/)).map(([ , id, filePath ]) => [ filePath, id ]))
		}
		const [ kinds, myCommits, theirCommits, settings = '', branches = '', committed, theirCommitted, before ] = await Promise.all([
			kindsOf(files),
			lastCommits(myRange, paths),
			lastCommits(theirRange, paths),
			git.ask('config', '-z', '--get-regexp', '^user\\.(name|email)$'),
			onto ? git.ask('for-each-ref', `--points-at=${onto}`, '--format=%(if)%(symref)%(then)%(else)%(refname:short)%(end)', 'refs/remotes', 'refs/heads') : undefined,
			readTree(operation == 'rebase' ? 'REBASE_HEAD' : operation != 'stash' ? 'HEAD' : undefined),
			readTree(theirCommit),
			lastCommits(onto && `${onto}..REBASE_HEAD^`, paths)
		])

		let theirBranch = branches.split('\n').find(name => name != '')
		if (operation == 'merge') [ , theirBranch ] = read('MERGE_MSG')?.match(/^Merge (?:remote-tracking )?branch '([^']+)'/) || []

		const me = splitNames(settings.toLowerCase()).map(setting => setting.slice(setting.indexOf('\n') + 1))
		const isMine = ({ author, email }) => me.includes(author.toLowerCase()) || me.includes(email.toLowerCase())
		// When both versions are by the user, the name says where the other one comes from
		const myOtherVersion = operation == 'stash' ? 'Your last commit'
			: operation == 'cherry-pick' ? 'Your other commit'
			: theirBranch == branch || theirBranch?.endsWith(`/${branch}`) ? 'The online version'
			: 'Your other branch'
		const nobody = operation == 'revert' ? 'The earlier version' : NOBODY
		const authors = [ ...new Set(paths.map(filePath => theirCommits.get(filePath)).filter(commit => commit && !isMine(commit)).map(({ author }) => author)) ]
		const theirName = authors.length > 2 ? `${authors.length} people`
			: authors.length > 0 ? authors.join(' and ')
			: theirCommits.size > 0 ? myOtherVersion : nobody

		background = {
			key,
			kinds,
			theirName,
			theirBranch,
			committed,
			theirCommitted,
			before,
			mine(filePath) {
				const commit = myCommits.get(filePath)
				return { ...commit, name: commit && !isMine(commit) ? commit.author : 'You' }
			},
			theirs(filePath) {
				const commit = theirCommits.get(filePath)
				return { ...commit, name: !commit ? nobody : isMine(commit) ? myOtherVersion : commit.author }
			}
		}
		return background
	}

	/**
	 * @param {Repository} repository
	 * @param {ConflictedFile} file
	 * @returns {string?} What a resolved file has become
	 */
	function resolutionOf(repository, file) {
		if (!file.isResolved) return null
		const id = file.result?.id
		const choice = choices.get(file.path)
		if (choice && choice.id == id) return choice.name
		const { mine, theirs } = sidesOf(repository, file)
		return id == mine?.id ? 'mine' : id == theirs?.id ? 'theirs' : 'other'
	}

	/**
	 * @returns {Promise<Object>} See `Conflicts` in server.js
	 */
	async function list() {
		const repository = await look()
		const { files, operation, prefix, conflictsId } = repository
		const { kinds, theirName, theirBranch, ...people } = operation ? await investigate(repository) : { theirName: NOBODY }
		const describeSide = (entry, { name, time, message }) => (
			{ Exists: Boolean(entry), Name: name, SecondsAgo: time ? Math.max(0, Math.round((Date.now() - time) / 1000)) : null, Message: message ?? null }
		)
		return {
			Id: conflictsId,
			Operation: operation,
			TheirName: theirName,
			TheirBranch: theirBranch ?? null,
			Files: files.map((file) => {
				const { mine, theirs } = sidesOf(repository, file)
				const localPath = path.posix.relative(prefix, file.path)
				// On a Mac, git can have another way to store an accent than the name on disk
				const knownPath = live.fileOf(localPath) ?? live.fileOf(localPath.normalize('NFD'))
				return {
					Path: file.path,
					File: knownPath ?? (localPath.startsWith('../') ? null : localPath),
					Name: nameOf(file.path),
					Kind: kinds.get(file.path),
					HasBase: Boolean(file.stages[1]),
					HasMyCommits: people.before.has(file.path),
					IsResolved: file.isResolved,
					Resolution: resolutionOf(repository, file),
					Mine: describeSide(mine, people.mine(file.path)),
					Theirs: describeSide(theirs, people.theirs(file.path))
				}
			}),
			CanFinish: operation != null && operation != 'stash' && files.every(({ isResolved }) => isResolved)
		}
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// One file
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * @param {string} filePath
	 * @param {boolean} isResolved Whether it has to be a resolved file or one in conflict
	 * @returns {Promise<{ repository: Repository, file: ConflictedFile, about: Object }>}
	 */
	async function find(filePath, isResolved) {
		const repository = await look()
		const file = repository.files.find(file => file.path == filePath && file.isResolved == isResolved)
		if (!file) throw refusal(404, isResolved ? 'This conflict is over, so it cannot be opened again' : 'This file is not in conflict any more')
		const about = await investigate(repository)
		if (about.kinds.get(filePath) == 'text') throw refusal(415, `${path.posix.basename(filePath)} is a text file. Somebody who writes code has to resolve it in an editor`)
		return { repository, file, about }
	}

	/**
	 * @param {string} filePath
	 * @param {Buffer} bytes
	 * @returns {Promise<string>} The ID that git has for such a file, which is in the repository from now on
	 */
	async function store(filePath, bytes) {
		const { code, output, errors } = await git.run([ 'hash-object', '-w', '--stdin', `--path=${filePath}` ], { input: bytes })
		if (code != 0) throw refusal(500, `Git cannot store ${nameOf(filePath)} (${errors.trim()})`)
		return output.toString().trim()
	}

	/**
	 * @param {string} filePath
	 * @param {Entry & { bytes: Buffer? }} entry
	 * @returns {Promise<Buffer>}
	 */
	async function contentsOf(filePath, { id, bytes }) {
		if (bytes) return bytes
		const { code, output, errors } = await git.run([ 'cat-file', '--filters', `--path=${filePath}`, id ])
		if (code != 0) throw refusal(500, `Git cannot read a version of ${nameOf(filePath)} (${errors.trim()})`)
		return output
	}

	/**
	 * Like sidesOf, but when somebody has saved the file since the conflict began, that counts instead of the version it was made from.
	 * @param {Repository} repository
	 * @param {ConflictedFile} file
	 * @returns {Promise<Object>} The sides, also as the `stages` of git, the `token` that stands for exactly these, what the file holds `now`, and
	 * whether somebody has `saved` that without telling Lync
	 */
	async function currentSidesOf(repository, file) {
		const { stages, path: filePath } = file
		const bytes = readIfThere(path.join(repository.root, filePath))
		const id = bytes && await store(filePath, bytes)
		const isSaved = id && id != stages[2]?.id && id != stages[3]?.id && !hasConflict(bytes)
		const current = isSaved ? { ...stages, [stages[2] ? 2 : 3]: { mode: (stages[2] || stages[3]).mode, id, bytes } } : stages // Git leaves 2 there, if it exists
		const sides = sidesOf(repository, { stages: current })
		const ids = [ sides.base, sides.mine, sides.theirs ].map(entry => entry?.id)
		return { ...sides, stages: current, now: bytes, saved: isSaved, token: crypto.createHash('sha1').update(ids.join()).digest('hex').slice(0, 16) }
	}

	/**
	 * @param {string} filePath
	 * @param {Object} sides From currentSidesOf
	 * @param {Object} about From investigate
	 * @returns {Promise<Object>} See merge/index.js
	 */
	async function analysisOf(filePath, { base, mine, theirs, token }, about) {
		if (analyses.get(filePath)?.token == token) return analyses.get(filePath).analysis
		analyses.delete(filePath) // With a very large model, there is no room for both
		const isModel = about.kinds.get(filePath) == 'model'
		const [ former, present, incoming ] = await Promise.all([ base, mine, theirs ].map(entry => isModel && entry ? contentsOf(filePath, entry) : null))
		let analysis;
		if (present && incoming) {
			analysis = analyze({ base: former, mine: present, theirs: incoming })
		} else {
			const folder = filePath.replace(/\.rbxm$/, '')
			const isFolderNow = folder != filePath && await git.ask('--literal-pathspecs', 'ls-files', '--', folder)
			const reason = mine && theirs ? 'Files of this kind cannot be combined'
				: !base ? 'Only one side has a file with this name. It can have got another name on the other side'
				: isFolderNow ? 'There is a folder with this name now, with a file for each part, and Lync takes these. A file next to it has no effect. So choose "Delete it", and make the change once more in the new files'
				: null
			analysis = { kind: 'whole', reason, mine: [], theirs: [], mineCount: 0, theirsCount: 0, clashes: [], shows: 'none', pieces: () => [], preview: () => null }
			const only = present || incoming
			if (only) {
				// People see what the version that is left looks like, with what is new in it
				const { shows, preview } = analyze({ base: former || only, mine: only, theirs: former || only })
				Object.assign(analysis, { shows, preview: side => side == (mine ? 'mine' : 'theirs') ? preview('mine', { clash: null, picks: {} }) : null })
			}
		}
		analyses.set(filePath, { token, analysis })
		return analysis
	}

	/**
	 * @param {Object} about From investigate
	 * @param {Entry} mine
	 * @returns {boolean} Whether it is still what the user has committed, and not something that was saved since the conflict began
	 */
	function isCommitted({ committed }, mine) {
		return [ ...committed.values() ].includes(mine.id)
	}

	/**
	 * @param {string} filePath
	 * @returns {Promise<Object>} See `Conflict` in server.js
	 */
	async function describe(filePath) {
		const { repository, file, about } = await find(filePath, false)
		const sides = await currentSidesOf(repository, file)
		const { kind, reason, mine, theirs, mineCount, theirsCount, clashes, shows } = await analysisOf(filePath, sides, about)
		return {
			Path: filePath, Token: sides.token, Kind: kind, Reason: reason, Mine: mine, Theirs: theirs, MineCount: mineCount, TheirsCount: theirsCount,
			Clashes: clashes, Shows: shows,
			IsMineKept: !sides.mine || !MINE_COMES_IN.includes(repository.operation) && isCommitted(about, sides.mine), // A rebase writes the commits anew
			IsTheirsKept: !sides.theirs || about.theirCommitted.size == 0 || isCommitted({ committed: about.theirCommitted }, sides.theirs) // Nobody knows the commit of a patch
		}
	}

	/**
	 * @param {string} filePath
	 * @param {string} token Of the versions that the client has
	 * @returns {Promise<Object>} See `ConflictPieces` in server.js
	 */
	async function pieces(filePath, token) {
		const { repository, file, about } = await find(filePath, false)
		const sides = await currentSidesOf(repository, file)
		if (sides.token != token) throw refusal(409, 'The file has changed since you have opened it here. Look at it again')
		const analysis = await analysisOf(filePath, sides, about)
		return { Token: token, Pieces: analysis.pieces() }
	}

	/**
	 * @param {string} filePath
	 * @param {string} side 'base', 'mine', 'theirs', or 'combined'
	 * @param {string?} clash Or a piece
	 * @param {Object<string, string>} picks
	 * @returns {Promise<Buffer?>} A model file, or nothing when there is nothing to show
	 */
	async function preview(filePath, side, clash, picks) {
		if (![ 'base', 'mine', 'theirs', 'combined' ].includes(side)) throw refusal(400, `There is no side '${side}'`)
		const { repository, file, about } = await find(filePath, false)
		const analysis = await analysisOf(filePath, await currentSidesOf(repository, file), about)
		return analysis.preview(side, { clash, picks })
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Decisions
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * Changes the index of git in one step.
	 * @param {{ path: string, stage: number?, mode: string?, id: string? }[]} entries One without an ID takes the path out
	 */
	async function stage(entries) {
		const nothing = '0'.repeat(entries.find(({ id }) => id)?.id.length || 40)
		const input = entries.map(({ path: filePath, stage = 0, mode = '0', id = nothing }) => `${mode} ${id} ${stage}\t${filePath}\0`).join('')
		const { code, errors } = await git.change([ 'update-index', '-z', '--index-info' ], { input })
		if (code != 0) throw refusal(500, `Git cannot note the decision (${errors.trim()})`)
		await git.change([ 'update-index', '-q', '--refresh' ]) // Until git has looked at the new files itself, `git merge --abort` takes them for changes that it would lose
	}

	/**
	 * Changes files and the index, or nothing at all.
	 * @param {string} root
	 * @param {[string, Buffer?][]} writes What to put into which file. Without contents it is removed
	 * @param {Object[]} entries See `stage`
	 * @param {string?} folder One that has to make way for a file
	 */
	async function apply(root, writes, entries, folder) {
		const undo = []
		const aside = folder && path.join(root, `${folder}.lync-aside-${process.pid}`)
		try {
			if (folder) {
				fs.renameSync(path.join(root, folder), aside)
				undo.unshift(() => fs.renameSync(aside, path.join(root, folder)))
			}
			for (const [ filePath, bytes ] of writes) {
				const before = readIfThere(path.join(root, filePath))
				put(root, filePath, bytes)
				undo.unshift(() => put(root, filePath, before))
			}
			await stage(entries)
		} catch (err) {
			for (const func of undo) func()
			throw refusal(500, `${writeFailure(err)}. Nothing was changed`)
		}
		if (folder) fs.rmSync(aside, { force: true, recursive: true })
	}

	/**
	 * @param {string} filePath
	 * @param {Object<number, Entry>} stages The versions of a file in conflict
	 * @returns {Object[]} See `stage`
	 */
	function entriesOf(filePath, stages) {
		return Object.entries(stages).map(([ stage, { mode, id } ]) => ({ path: filePath, stage, mode, id }))
	}

	/**
	 * Somebody has worked on with what was decided about a model, and then wants to decide anew. So what is new in it goes on top of both versions.
	 * Otherwise their own version would be gone, as far as it was not taken, and what they have done to something of the others would be undone.
	 * @param {string} filePath
	 * @param {Entry?} version Of one side
	 * @param {string?} decided The ID of what they have worked on with
	 * @param {Buffer} contents What it is by now
	 * @returns {Promise<Buffer?>} Nothing if that is not possible
	 */
	async function putOn(filePath, version, decided, contents) {
		if (!version || !decided) return null
		if (version.id == decided) return contents
		const [ base, theirs ] = await Promise.all([ { id: decided }, version ].map(entry => contentsOf(filePath, entry)))
		const { kind, clashes, build } = analyze({ base, mine: contents, theirs })
		return kind == 'whole' ? null : build(Object.fromEntries(clashes.map(({ Id }) => [ Id, 'mine' ])))
	}

	/**
	 * @param {string} operation
	 * @param {Object<number, Entry>} stages The versions of a file in conflict
	 * @param {string} side 'mine' or 'theirs'
	 * @param {string} id
	 * @returns {Object<number, Entry>} The same with a new version in the place of this one
	 */
	function replaceSide(operation, stages, side, id) {
		return { ...stages, [stageOf(operation, side)]: { mode: (stages[2] || stages[3]).mode, id } }
	}

	/**
	 * Saves what somebody has in Studio over a model in conflict. The file holds only one of the versions, in a rebase that of the others, and what is
	 * in Studio may have been made from another one. So it goes into the index as well, in the place of the version that it continues. The file gets more
	 * than the `contents` if they continue a decision that somebody has taken back, see putOn.
	 * @param {string} localPath As the map knows it
	 * @param {Buffer} contents
	 * @param {string?} baseHash Of the version that Studio had before
	 * @param {boolean} isForced Whether it may also replace something that is nowhere else
	 * @returns {Promise<boolean>} Whether it was saved. Not when there is no conflict about the file, so that it can be saved like any other
	 * @throws {Error} See outdatedError
	 */
	async function save(localPath, contents, baseHash, isForced) {
		const repository = await look()
		const { root, gitFolder, prefix, startedAt, files } = repository
		const wantedPath = path.posix.join(prefix, localPath).normalize()
		const file = files.find(file => file.path.normalize() == wantedPath && !file.isResolved)
		if (!file) return false

		const { path: filePath } = file
		const about = await investigate(repository)
		if (about.kinds.get(filePath) != 'model') return false
		let { stages, mine, theirs } = await currentSidesOf(repository, file)
		const isMadeFrom = async entry => entry?.id != undefined && sourceHash(await contentsOf(filePath, entry)) == baseHash
		const isMine = await isMadeFrom(mine)
		const isTheirs = !isMine && await isMadeFrom(theirs)
		let from = isMine ? mine.id : isTheirs ? theirs.id : undefined
		if (!from && mine && isCommitted(about, mine)) {
			// Studio can still have what was in the file before: the last of several commits, while this is about an earlier one, or a change that git has
			// put aside for the moment
			const aside = [ 'rebase-merge/autostash', 'rebase-apply/autostash', 'MERGE_AUTOSTASH' ].map(name => readIfThere(path.join(gitFolder, name))?.toString().trim())
			const ids = await Promise.all([ startedAt, ...aside ].map(commit => commit && idIn(commit, filePath)))
			for (const id of ids) if (!from && await isMadeFrom({ id })) from = id
		}
		const formers = reopened.get(filePath) ?? []
		for (const former of from ? [] : formers) {
			if (!await isMadeFrom({ id: former })) continue
			const [ onMine, onTheirs ] = await Promise.all([ mine, theirs ].map(version => putOn(filePath, version, former, contents)))
			if (!onMine) break
			formers.push(await store(filePath, contents))
			if (onTheirs) stages = replaceSide(repository.operation, stages, 'theirs', await store(filePath, onTheirs))
			;[ contents, from ] = [ onMine, mine.id ]
			break
		}
		if (!from && mine && !isForced) throw outdatedError()

		const id = await store(filePath, contents)
		await apply(root, [ [ filePath, contents ] ], entriesOf(filePath, replaceSide(repository.operation, stages, isTheirs ? 'theirs' : 'mine', id)))

		// When the others have given the file another name, it has the old one again after giving up
		const { files: saved } = readNote(repository)
		const inIndex = readEntries(await git.ask('ls-files', '-s', '-z'))
		const versions = [ ...Object.entries(saved).map(([ name, { id } ]) => [ name, id ]), ...about.committed ]
		const formerNames = new Set(versions.filter(([ name, id ]) => id == mine?.id && !inIndex.has(name)).map(([ name ]) => name))
		const [ name ] = about.committed.has(filePath) || formerNames.size != 1 ? [ filePath ] : formerNames
		note(repository, name, { id, from: from && saved[name]?.id == from ? saved[name].from : from })
		return true
	}

	/**
	 * To be called after any other file was saved from Studio.
	 * @param {string} localPath As the map knows it
	 */
	async function noteSaved(localPath) {
		const repository = await look()
		const { root, prefix, startedAt, files } = repository
		const filePath = path.posix.join(prefix, localPath)
		if (!startedAt || filePath.startsWith('../')) return
		// What was decided has the changes of the user in it, unless they were dropped
		const file = files.find(file => file.path == filePath)
		const from = file && resolutionOf(repository, file) != 'theirs' ? readNote(repository).files[filePath]?.from : undefined
		note(repository, filePath, { id: await store(filePath, fs.readFileSync(path.join(root, filePath))), from })
	}

	/**
	 * @param {Repository} repository
	 * @returns {Note}
	 */
	function readNote({ gitFolder }) {
		const nothing = { files: {}, aside: [] }
		try {
			return { ...nothing, ...JSON.parse(fs.readFileSync(path.join(gitFolder, NOTE_NAME))) }
		} catch (err) {
			return nothing
		}
	}

	/**
	 * @param {Repository} repository
	 * @param {Note} note
	 */
	function writeNote({ gitFolder }, note) {
		const place = path.join(gitFolder, NOTE_NAME)
		if (Object.keys(note.files).length > 0 || note.aside.length > 0) replaceFile(place, JSON.stringify(note))
		else fs.rmSync(place, { force: true })
	}

	/**
	 * @param {Repository} repository
	 * @returns {Object} What a Note says about the operation that is going on
	 */
	function beginningOf({ startedAt, began, branch, gitFolder }) {
		const [ incoming ] = [ 'MERGE_HEAD', 'rebase-merge/onto', 'rebase-apply/onto' ].flatMap(name => readIfThere(path.join(gitFolder, name))?.toString().match(/^\w+/) ?? [])
		return { start: startedAt, began, branch, incoming }
	}

	/**
	 * @param {Repository} repository
	 * @param {string} filePath
	 * @param {{ id: string, from: string? }} saved See `files` of Note
	 */
	function note(repository, filePath, saved) {
		if (!repository.startedAt) return
		const { files, aside, ...rest } = readNote(repository)
		const isSame = rest.start == repository.startedAt // Also when it was given up and begun again, until putBack has seen that
		writeNote(repository, { ...isSame ? rest : beginningOf(repository), files: { ...isSame && files, [filePath]: saved }, aside })
	}

	/**
	 * @param {Note} note
	 * @returns {Promise<boolean>} Whether its branch is certainly without what came in, so nobody can have finished the operation
	 */
	async function isAbandoned({ branch, incoming, end }) {
		if (!branch || !incoming || end) return false
		return (await git.run([ 'merge-base', '--is-ancestor', incoming, `refs/heads/${branch}` ])).code == 1
	}

	/**
	 * Whoever gives up a merge wants to be back where it began. Git takes that literally, and replaces what was saved from Studio meanwhile without a
	 * word. So this writes it into the file again.
	 * @param {Repository} repository
	 * @param {Note} note
	 * @param {string} filePath One of its files
	 * @returns {Promise<boolean>} Whether that was necessary
	 * @throws {Error} When there is something else now, because that can be more important
	 */
	async function restoreSave({ root, operation, files }, { start, files: saved }, filePath) {
		const { id, from } = saved[filePath]
		const bytes = readIfThere(path.join(root, filePath))
		const now = bytes && await store(filePath, bytes)
		if (now == id) return false
		const former = await idIn(start, filePath)
		const isReplaced = version => version == former || from != undefined && version == from
		const contents = await contentsOf(filePath, { id })

		const file = files.find(file => file.path == filePath && !file.isResolved)
		if (file) {
			// Somebody has begun again before Lync has noticed anything
			const { stages, mine, theirs } = await currentSidesOf({ root, operation }, file)
			const isTheirs = from != undefined && from == theirs?.id
			if (!isTheirs && !isReplaced(mine?.id)) throw new Error('This conflict is about another version')
			await apply(root, [ [ filePath, contents ] ], entriesOf(filePath, replaceSide(operation, stages, isTheirs ? 'theirs' : 'mine', id)))
		} else {
			if (!isReplaced(now)) throw new Error('Somebody has already done something else with the file')
			put(root, filePath, contents)
		}
		return true
	}

	/**
	 * Lets everything come back that git or Lync have taken out of the files for some time, as soon as that is possible.
	 */
	async function putBack() {
		const repository = await look()
		const { commit, startedAt, began } = repository
		const saved = readNote(repository)
		const back = []
		const left = []
		if (saved.began != undefined && saved.began != began) {
			const isBack = (startedAt || commit) == saved.start
			const isGivenUp = isBack || await isAbandoned(saved) // Then somebody has gone on to another commit before Lync has looked
			for (const [ filePath, { id } ] of isGivenUp ? Object.entries(saved.files) : []) {
				if (saved.end && await idIn(saved.end, filePath) != id) continue // Somebody has decided against it
				try {
					if (await restoreSave(repository, saved, filePath)) back.push(filePath)
				} catch (err) {
					left.push(filePath)
				}
			}
			// GitHub Desktop gives up "Squash and merge" by making the commit and throwing it away at once. So after the end this can still be needed
			const isJustFinished = !isGivenUp && !startedAt && (saved.end || commit) == commit
			// What is back can be lost once more when somebody gives up what is going on now
			const files = Object.fromEntries(Object.entries(saved.files).filter(([ filePath ]) => isBack || !left.includes(filePath)))
			writeNote(repository, isGivenUp && startedAt ? { files, aside: saved.aside, ...beginningOf(repository) }
				: isJustFinished ? { ...saved, end: commit }
				: { files: {}, aside: saved.aside })
		}
		if (back.length > 0) console.log(yellow('The merge was given up. What was saved from Studio meanwhile is back, but in no commit:'), cyan(shortList(back)))
		if (left.length > 0) {
			const tree = await treeOf(repository, left.map(filePath => [ filePath, saved.files[filePath].id ]))
			console.error(yellow('The merge was given up, and there is something else now in files that were saved from Studio meanwhile:'), cyan(shortList(left)))
			console.error(yellow('If you want to replace that by what was saved, enter this in a terminal:'), `git checkout ${tree} -- :/`)
		}

		const aside = await bringBack()
		if (aside.back.length > 0) console.log(yellow('What Lync had put aside to finish a rebase is back:'), cyan(shortList(aside.back)))
		if (aside.stuck.length > 0) console.error(yellow(adviceFor(aside)))
		if (back.length > 0 || aside.back.length > 0) await live.refresh()
	}

	/**
	 * @param {string} version A commit
	 * @param {string} filePath
	 * @returns {Promise<string | undefined>} The ID of the file in it
	 */
	function idIn(version, filePath) {
		return git.ask('rev-parse', '-q', '--verify', `${version}:${filePath}`)
	}

	/**
	 * @param {Repository} repository
	 * @param {[string, string][]} files Paths and IDs
	 * @returns {Promise<string>} The ID of a folder that has only these, so people can get all of them with one command
	 */
	async function treeOf({ gitFolder }, files) {
		const environment = { GIT_INDEX_FILE: path.join(gitFolder, `lync-index-${process.pid}`) }
		const input = files.map(([ filePath, id ]) => `100644 ${id}\t${filePath}\0`).join('')
		await git.run([ 'update-index', '-z', '--add', '--index-info' ], { environment, input })
		const { output } = await git.run([ 'write-tree' ], { environment })
		fs.rmSync(environment.GIT_INDEX_FILE, { force: true })
		return output.toString().trim()
	}

	/**
	 * When one side has a file where the other has a folder, git gives the file another name.
	 * @param {string} root
	 * @param {string} filePath Such as 'Bank.rbxm~HEAD'
	 * @returns {string | undefined} The folder that has its name, if this is such a file
	 */
	function folderInPlaceOf(root, filePath) {
		const folder = filePath.replace(/~[^~/]*$/, '')
		if (folder != filePath && fs.statSync(path.join(root, folder), { throwIfNoEntry: false })?.isDirectory()) return folder
	}

	/**
	 * On most computers, two names that only differ in upper and lower case are the same file. When somebody has changed only that in a name, git can take
	 * the file for two, of which one is in conflict.
	 * @param {string} filePath The one in conflict
	 * @returns {Promise<(Entry & { path: string }) | undefined>} The other one
	 */
	async function twinOf(filePath) {
		if (await git.ask('config', '--type=bool', 'core.ignorecase') != 'true') return
		const others = readEntries(await git.ask('ls-files', '-s', '-z', '--', `:(icase,literal)${filePath}`))
		for (const [ other, stages ] of others) if (other != filePath && stages[0]) return { path: other, ...stages[0] }
	}

	/**
	 * @param {string} filePath
	 * @param {string} token What the client has decided about
	 * @param {string} name 'mine', 'theirs', or 'combined'
	 * @param {Object<string, string>} picks
	 * @returns {Promise<Object>} See `ResolveConflict` in server.js
	 */
	async function resolve(filePath, token, name, picks) {
		if (![ 'mine', 'theirs', 'combined' ].includes(name)) throw refusal(400, `There is no choice '${name}'`)
		const { repository, file, about } = await find(filePath, false)
		const { root, leftovers } = repository
		const sides = await currentSidesOf(repository, file)
		const outdated = refusal(409, 'The file has changed since you have opened it here, so nothing was done. Look at it again')
		if (sides.token != token) throw outdated

		const { mode } = sides.mine || sides.theirs
		let chosen = sides[name]
		if (name == 'combined') {
			const analysis = await analysisOf(filePath, sides, about)
			if (analysis.kind == 'whole') throw refusal(400, `${analysis.reason || 'One of the two sides has deleted this file'}. Choose one of the two versions`)
			let bytes;
			try {
				bytes = analysis.build(picks)
			} catch (err) {
				throw refusal(400, err.message)
			}
			chosen = { mode, bytes, id: await store(filePath, bytes) }
		}
		const bytes = chosen && await contentsOf(filePath, chosen)
		const entries = [ filePath, ...leftovers ].map(path => ({ path }))
		const folder = bytes && folderInPlaceOf(root, filePath)
		if (folder) {
			const inside = [ '--literal-pathspecs', 'ls-files', '-z' ]
			if (await git.ask(...inside, '--modified', '--others', '--', folder)) throw refusal(409, `Files in the folder ${folder} were changed or added, so it was not replaced. Move them somewhere else first`)
			entries.push(...splitNames(await git.ask(...inside, '--', folder)).map(path => ({ path })))
		}
		const twin = await twinOf(filePath)
		const place = folder || twin?.path || filePath
		if (bytes) entries.push({ path: place, mode: chosen.mode, id: chosen.id })
		const now = readIfThere(path.join(root, filePath))
		if (now ? !sides.now?.equals(now) : sides.now) throw outdated // Somebody has saved it this very moment
		const writes = [ [ filePath, place == filePath ? bytes : undefined ] ]
		if (place != filePath) writes.push([ place, bytes || (sides.saved ? sides.now : await contentsOf(place, twin)) ])
		await apply(root, writes, entries, folder)

		choices.set(filePath, { name, id: place == filePath ? chosen?.id : undefined, saved: sides.saved && sides.now, place })
		analyses.delete(filePath)
		await live.refresh()
		return { Conflicts: await list() }
	}

	/**
	 * @param {string} filePath A resolved one
	 * @returns {Promise<Object>} See `ReopenConflict` in server.js
	 */
	async function reopen(filePath) {
		const { repository, file, about } = await find(filePath, true)
		const { stages, result } = file
		const { saved, place = filePath } = choices.get(filePath) || {}
		if (place != filePath) throw refusal(409, `This has also changed ${place}, and that cannot be taken back here`)
		const bytes = readIfThere(path.join(repository.root, filePath))
		const id = bytes && await store(filePath, bytes)
		const writes = []
		let [ newId, stagesNow ] = [ id, stages ]
		if (id == result?.id) {
			writes.push([ filePath, saved || await contentsOf(filePath, stages[2] || stages[3]) ])
		} else if (id) {
			// What somebody has saved after the decision stays, and takes the place of the version that it continues
			if (saved) stagesNow = { ...stages, [stages[2] ? 2 : 3]: { mode: (stages[2] || stages[3]).mode, id: await store(filePath, saved) } }
			const isTheirs = resolutionOf(repository, file) == 'theirs'
			const { mine, theirs } = sidesOf(repository, { stages: stagesNow })
			const canCombine = !isTheirs && about.kinds.get(filePath) == 'model'
			const [ onMine, onTheirs ] = canCombine ? await Promise.all([ mine, theirs ].map(version => putOn(filePath, version, result?.id, bytes))) : []
			if (onMine) {
				newId = await store(filePath, onMine)
				if (newId != id) writes.push([ filePath, onMine ])
				if (onTheirs) stagesNow = replaceSide(repository.operation, stagesNow, 'theirs', await store(filePath, onTheirs))
			}
			stagesNow = replaceSide(repository.operation, stagesNow, isTheirs ? 'theirs' : 'mine', newId)
		}
		await apply(repository.root, writes, [ { path: filePath }, ...entriesOf(filePath, stagesNow) ])
		const noted = readNote(repository).files[filePath]
		if (newId != id && noted?.id == id) note(repository, filePath, { ...noted, id: newId })
		if (result) reopened.set(filePath, [ ...reopened.get(filePath) ?? [], result.id, id ].filter(Boolean))
		choices.delete(filePath)
		await live.refresh()
		return { Conflicts: await list() }
	}

	/**
	 * @param {...string} versions Two of them, or one to compare the files with. Without any, that is the index
	 * @returns {Promise<Set<string>>} The files that are not the same. The state of submodules does not matter, to git neither
	 */
	async function changedFiles(...versions) {
		return new Set(splitNames(await git.ask('diff', '-z', '--name-only', '--no-renames', '--ignore-submodules', ...versions)))
	}

	/**
	 * @returns {Promise<string | undefined>} The ID of the newest stash
	 */
	function newestStash() {
		return git.ask('rev-parse', '-q', '--verify', 'refs/stash')
	}

	/**
	 * @returns {Promise<string[]>} The IDs of all stashes, the newest first
	 */
	async function listStashes() {
		return (await git.ask('stash', 'list', '--format=%H') || '').split('\n')
	}

	/**
	 * @param {string} id
	 */
	async function dropStash(id) {
		const place = (await listStashes()).indexOf(id)
		if (place >= 0) await git.change([ 'stash', 'drop', '--quiet', `stash@{${place}}` ])
	}

	/**
	 * Git does not go on with a rebase while files have changes that are in no commit, and some versions of it even throw these away. So they wait in a
	 * stash until bringBack.
	 * @param {string[]} paths
	 */
	async function setAside(paths) {
		const formerStash = await newestStash()
		const push = [ '--literal-pathspecs', 'stash', 'push', '--quiet', '--keep-index', '--message', SET_ASIDE, ...PATHS_FROM_INPUT ]
		const { code, errors } = await git.change(push, { input: paths.join('\0') })
		let stash = await newestStash()
		if (stash != formerStash) {
			// A stash of git also has everything from the index, compared with the commit before: here what was decided, and the rest of this commit.
			// Coming back, that would undo what the next commits have changed again. So this makes one that is compared with the index
			const [ whole, index ] = [ stash, `${stash}^2` ]
			const commit = (tree, ...parents) => git.ask('commit-tree', ...parents.flatMap(parent => [ '-p', parent ]), '-m', SET_ASIDE, `${tree}^{tree}`)
			const own = await commit(whole, index, await commit(index, index))
			if (own && (await git.change([ 'stash', 'store', '--quiet', '--message', SET_ASIDE, own ])).code == 0) {
				await dropStash(whole)
				stash = own
			}
			const repository = await look()
			const { aside, ...rest } = readNote(repository)
			writeNote(repository, { ...rest, aside: [ ...aside, stash ] })
		}
		if (code != 0 || stash == formerStash) {
			await bringBack()
			throw refusal(409, `Git cannot go on while there are changes in other files that are in no commit: ${shortList(paths)}. Lync could not put them aside (${errors.trim()})`)
		}
	}

	/**
	 * Brings back what setAside has put into stashes. As long as git works on one of the next commits, that can be about the same files, so a stash can
	 * have to wait, and then it does so as a whole.
	 * @returns {Promise<{ back: string[], waiting: string[], stuck: string[], stashes: string[] }>} Paths. There are other changes in those that are
	 * `stuck`, so people have to bring them back themselves, from the `stashes` with these IDs
	 */
	async function bringBack() {
		const result = { back: [], waiting: [], stuck: [], stashes: [] }
		const { aside } = readNote(await look())
		if (aside.length == 0) return result
		const there = await listStashes()
		const stillAside = []
		for (const stash of aside.filter(id => there.includes(id))) {
			const { operation, startedAt } = await look()
			const isOver = !operation && !startedAt
			const index = `${stash}^2` // As it was then
			const paths = [ ...await changedFiles(index, stash) ]
			const [ missing, inUse ] = await Promise.all([ stash, index ].map(async (version) => {
				const changed = await changedFiles(version)
				return paths.filter(filePath => changed.has(filePath))
			}))
			const free = missing.filter(filePath => !inUse.includes(filePath))
			let left = missing
			if (isOver && free.length < missing.length) {
				// Git can put both together, or it is one more conflict to decide
				const { code } = await git.change([ 'stash', 'apply', '--quiet', stash ])
				if (code == 0 || (await look()).operation) left = []
			}
			if (free.length > 0 && left.length > 0 && (isOver || free.length == missing.length)) {
				const restore = [ '--literal-pathspecs', 'restore', `--source=${stash}`, '--worktree', ...PATHS_FROM_INPUT ]
				const { code } = await git.change(restore, { input: free.join('\0') })
				if (code == 0) left = missing.filter(filePath => !free.includes(filePath))
			}
			if (left.length > 0 && !isOver) {
				result.waiting.push(...left)
				stillAside.push(stash)
				continue
			}
			result.back.push(...missing.filter(filePath => !left.includes(filePath)))
			if (left.length > 0) {
				result.stuck.push(...left)
				result.stashes.push(stash)
			} else {
				await dropStash(stash)
			}
		}
		const repository = await look()
		writeNote(repository, { ...readNote(repository), aside: stillAside })
		return result
	}

	/**
	 * @param {{ stuck: string[], stashes: string[] }} aside See bringBack
	 * @returns {string} For people
	 */
	function adviceFor({ stuck, stashes }) {
		const commands = stashes.map(id => `"git stash apply ${id}"`).join(' and ')
		return `Changes in ${shortList(stuck)} that were in no commit could not be brought back, because there are other changes in the same ${
			stuck.length == 1 ? 'file' : 'files'} now. They are not lost: when those are committed, ${commands} in a terminal brings them back`
	}

	/**
	 * Concludes the operation when every file is resolved.
	 * @returns {Promise<Object>} See `FinishConflicts` in server.js
	 */
	async function finish() {
		let before = await look()
		const { operation, files, leftovers, root, gitFolder, target } = before
		const openFiles = files.filter(({ isResolved }) => !isResolved)
		if (!operation || operation == 'stash') throw refusal(409, 'There is nothing to finish any more')
		if (openFiles.length > 0) throw refusal(409, `${openFiles.length == 1 ? 'One file is' : `${openFiles.length} files are`} still in conflict`)
		if (await git.ask('var', 'GIT_COMMITTER_IDENT') == undefined) {
			throw refusal(409, 'Git does not know your name yet. Enter it with your e-mail address in the settings of GitHub Desktop, under Git, and try again')
		}

		if (leftovers.length > 0) await stage(leftovers.map(path => ({ path })))
		// What somebody has saved to these files after the decision belongs to it as well
		const { kinds } = await investigate(before)
		const changed = await changedFiles()
		for (const { path: filePath, stages } of files) {
			const bytes = changed.has(filePath) && kinds.get(filePath) != 'text' && readIfThere(path.join(root, filePath))
			if (!bytes) continue
			await stage([ { path: filePath, mode: (stages[2] || stages[3]).mode, id: await store(filePath, bytes) } ])
			changed.delete(filePath)
		}
		if (operation == 'rebase' && changed.size > 0) {
			// What the next commits are about can only come back at the end. Nothing else has to wait for that
			const next = new Set(splitNames(await git.ask('log', '-z', '--format=', '--name-only', '--no-renames', `REBASE_HEAD..${before.startedAt}`)))
			for (const isNext of [ true, false ]) {
				const paths = [ ...changed ].filter(filePath => next.has(filePath) == isNext)
				if (paths.length > 0) await setAside(paths)
			}
		}
		before = await look()
		const formerStash = await newestStash()

		// When nothing of a commit is left after the decisions, there is nothing to commit
		const has = name => fs.existsSync(path.join(gitFolder, name))
		const isEmpty = (await git.run([ 'diff-index', '--cached', '--quiet', 'HEAD' ])).code == 0
		const canSkip = operation != 'rebase' || has('rebase-apply')
		const command = has('rebase-apply/applying') ? [ 'am', isEmpty ? '--skip' : '--continue' ]
			: operation != 'merge' ? [ operation, isEmpty && canSkip ? '--skip' : '--continue' ]
			: isEmpty && !has('MERGE_HEAD') ? [ 'reset', '--quiet' ] // Only makes git forget the message for the commit
			: [ 'commit', '--no-edit', '--cleanup=strip' ]
		const { code, output = '', errors } = await git.change(command, { environment: {}, timeout: FINISH_TIMEOUT }).catch(err => ({ errors: err.message }))
		const stash = await newestStash()
		const isStuck = stash != formerStash && !(await look()).operation // Git itself has put something aside for the pull, and cannot bring that back
		const aside = await bringBack().catch(() => ({ waiting: [ ...changed ], stuck: [], stashes: [] }))
		if (isStuck) {
			aside.stuck.push(...await changedFiles(`${stash}^1`, stash))
			aside.stashes.push(stash)
		}
		const after = await look()
		await live.refresh()
		const inStash = [
			aside.waiting.length > 0 && `Your newest changes in ${shortList(aside.waiting)} are put aside until everything is finished, and come back by themselves`,
			aside.stuck.length > 0 && adviceFor(aside)
		].filter(text => text)
		const isNextConflict = after.conflictsId != before.conflictsId && after.files.some(({ isResolved }) => !isResolved)
		if (code != 0 && !isNextConflict) {
			const lines = `${output}\n${errors}`.split(/[\r\n]+/).filter(line => line.trim() != '' && !line.startsWith('hint:'))
			throw refusal(409, [ 'Git did not finish. It says:', ...lines.slice(-MAX_OUTPUT_LINES), ...inStash ].join('\n'))
		}
		if (!after.startedAt) writeNote(after, { files: {}, aside: readNote(after).aside }) // Nobody has given up
		choices.clear()
		reopened.clear()
		const message = after.operation == 'stash' ? 'That is done. Your changes that were in no commit are in conflict as well, so there is more to decide'
			: isNextConflict ? 'That is done. The next one of your commits is in conflict as well, so there is more to decide'
			: `The merge is finished${target ? '. Push now, so that the others get it' : ''}`
		return { Conflicts: await list(), Message: [ message, ...inStash ].join('. ') }
	}

	let working = Promise.resolve()
	const inTurn = func => (...args) => {
		const result = working.then(() => func(...args))
		working = result.catch(() => {})
		return result
	}
	git.follow((repository = NOTHING) => {
		const now = `${repository.operation} ${repository.commit} ${repository.began}`
		if (now != step) {
			step = now
			choices.clear()
			reopened.clear()
			analyses.clear()
		}
		const { began = repository.began, aside } = readNote(repository)
		if (began != repository.began || aside.length > 0) inTurn(putBack)().catch(err => console.error(red('Git error:'), err))
	})
	return {
		list: inTurn(list), describe: inTurn(describe), pieces: inTurn(pieces), preview: inTurn(preview), save: inTurn(save), noteSaved: inTurn(noteSaved),
		resolve: inTurn(resolve), reopen: inTurn(reopen), finish: inTurn(finish)
	}
}

module.exports = { createConflicts }
