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
const { spawn, spawnSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')

const { red, yellow } = require('./output.js')

const SECOND = 1000
const MINUTE = 60 * SECOND
const LOOK_INTERVAL = SECOND
const CLIENT_TIME = 10 * SECOND // A client that has not asked for so long is gone
const QUESTION_TIMEOUT = MINUTE
const REMOTE_TIMEOUT = 30 * SECOND
const DOWNLOAD_TIMEOUT = 15 * MINUTE
const MAX_PAUSE = 5 * MINUTE
const MAX_SIGN_IN_PAUSE = 10 * MINUTE
const LOCK_TIME = 5 * SECOND

// Nothing that Lync starts may wait for somebody: no question in the terminal, no window, no editor. An empty GIT_ASKPASS turns off the windows of
// other programs, such as the one that the terminal of VS Code sets.
const NEVER_ASK = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never', GIT_EDITOR: ':' }
// Answers in English, and no lock that another git would run into
const QUESTION = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }

const SIGN_IN_FAILURE = /Authentication failed|could not read (Username|Password)|unable to get password|Permission denied|Host key verification failed|Repository not found|repository '.*' not found|error: 40[13]|access denied|not authorized/i

// What git changes in its own folder of a working tree, and in the one that all working trees share
const WATCHED = [ 'HEAD', 'index', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'SQUASH_MSG', 'MERGE_MSG', 'rebase-merge', 'rebase-apply', 'reftable/tables.list' ]
const WATCHED_SHARED = [ 'packed-refs', 'config', 'reftable/tables.list' ]

/**
 * @typedef {Object} Result
 * @property {number?} code Nothing when the program could not start, or was stopped because it took too long
 * @property {Buffer} output
 * @property {string} errors What it printed as errors
 */

/**
 * @typedef {Object} Entry A file as git knows it
 * @property {string} mode
 * @property {string} id
 */

/**
 * @typedef {Object} ConflictedFile
 * @property {string} path From the root of the repository
 * @property {Object<number, Entry>} stages What git could not merge: 1 is the common version, for 2 and 3 see conflicts.js. Any of them can be missing
 * @property {boolean} isResolved
 * @property {Entry?} result What a resolved file has become. Nothing when it was deleted
 */

/**
 * @typedef {Object} Repository What the last look has found
 * @property {string} root The folder of the working tree
 * @property {string} prefix The project folder relative to it, with forward slashes. Empty when both are the same
 * @property {string} gitFolder The folder that git has for this working tree
 * @property {string?} branch
 * @property {string} commit Empty in an empty repository
 * @property {string?} operation 'merge', 'rebase', 'cherry-pick', 'revert', or 'stash'. Nothing as long as no file is in conflict and none was, because
 * then git goes on by itself, or somebody has stopped it on purpose
 * @property {string?} startedAt The commit that giving up leads back to. Nothing when nothing is going on that git could give up
 * @property {number?} began When that was. Tells it from another one that begins at the same commit
 * @property {ConflictedFile[]} files Those in conflict, and until the operation is over those that were
 * @property {string[]} leftovers Paths that both sides gave up. Git calls them a conflict as well, but there is nothing to choose
 * @property {string} conflictsId Changes with everything above. Empty without an operation
 * @property {string?} target The `remote`, the `remoteRef` on it that the branch follows, and the `url` of the remote
 * @property {string?} trackingCommit What the last fetch or push of the user has found there
 * @property {string?} newest The newest commit that is known there
 * @property {string?} newestHere The last one of these that was also downloaded
 * @property {number?} checked The time at which the remote has answered
 * @property {number?} behind How many commits are not in the branch yet. Nothing when `newest` was not downloaded
 */

/**
 * @typedef {Object} State What clients get with the map and with every look at the server
 * @property {string?} Branch Nothing when none is checked out
 * @property {string} Commit Its first digits. Empty in an empty repository
 * @property {string?} Upstream Such as 'origin/dev'. Nothing when the branch is not on the remote
 * @property {number?} Behind How many commits there are to pull. Nothing when that is not known
 * @property {boolean} HasNews Whether there is something to pull, also when nobody knows how much
 * @property {number?} CheckedSecondsAgo When the remote has answered
 * @property {boolean} AsksRemote Whether Lync asks the remote by itself
 * @property {string?} Problem Why the remote cannot be asked, as a sentence for people
 * @property {string?} Operation See Repository
 * @property {number} Conflicts Files that are still in conflict
 * @property {string} ConflictsId Changes with every answer about the conflicts, see Conflicts in server.js. Empty without any
 */

/**
 * Runs a program to its end.
 * @param {string} file
 * @param {string[]} args
 * @param {{ cwd: string?, environment: Object?, input: (string | Buffer)?, timeout: number?, signal: AbortSignal? }} options
 * @returns {Promise<Result>} Never rejects
 */
function execute(file, args, { cwd, environment, input, timeout = QUESTION_TIMEOUT, signal } = {}) {
	return new Promise((resolve) => {
		const isWindows = process.platform == 'win32'
		const env = { ...process.env, ...NEVER_ASK, ...environment }
		delete env.PKG_EXECPATH // The packaged program marks every program it starts, see jobs.js
		// A group of its own can be stopped with everything it has started, and it has no terminal in which something could ask
		const child = spawn(file, args, { cwd, env, detached: !isWindows, windowsHide: true })
		const kill = () => {
			try {
				if (isWindows) spawnSync('taskkill', [ '/pid', child.pid, '/T', '/F' ], { stdio: 'ignore', windowsHide: true })
				else process.kill(-child.pid)
			} catch (err) {
				// It has just ended by itself
			}
		}
		const timer = setTimeout(kill, timeout)
		signal?.addEventListener('abort', kill)

		const parts = []
		let errors = ''
		let exitCode = null
		child.stdout?.on('data', part => parts.push(part))
		child.stderr?.setEncoding('utf8').on('data', (text) => {
			errors += text
		})
		child.stdin?.on('error', () => {}) // It has ended without reading everything
		child.stdin?.end(input)

		const finish = () => {
			clearTimeout(timer)
			signal?.removeEventListener('abort', kill)
			child.stdout?.destroy()
			child.stderr?.destroy()
			resolve({ code: exitCode, output: Buffer.concat(parts), errors })
		}
		child.on('error', finish)
		child.on('close', finish)
		child.on('exit', (code) => {
			exitCode = code
			setTimeout(finish, SECOND).unref() // Programs that it has left behind, for example by a hook, can keep 'close' waiting forever
		})
	})
}

/**
 * GitHub Desktop has a git of its own. Many who use it have no other one.
 * @returns {{ file: string, environment: Object }[]}
 */
function gitsOfGithubDesktop() {
	if (process.platform == 'darwin') {
		return [ '/Applications', path.join(os.homedir(), 'Applications') ].map((applications) => {
			const folder = path.join(applications, 'GitHub Desktop.app/Contents/Resources/app/git')
			const environment = { GIT_EXEC_PATH: path.join(folder, 'libexec/git-core'), GIT_CONFIG_SYSTEM: path.join(folder, 'etc/gitconfig') }
			return { file: path.join(folder, 'bin/git'), environment }
		})
	}
	if (process.platform != 'win32' || !process.env.LOCALAPPDATA) return []
	const versions = path.join(process.env.LOCALAPPDATA, 'GitHubDesktop')
	const names = fs.existsSync(versions) ? fs.readdirSync(versions).filter(name => name.startsWith('app-')) : []
	return names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((name) => {
		const folder = path.join(versions, name, 'resources/app/git')
		const system = path.join(folder, [ 'mingw64', 'clangarm64', 'mingw32' ].find(name => fs.existsSync(path.join(folder, name))) || 'mingw64')
		const programs = [ path.join(system, 'bin'), path.join(system, 'usr/bin'), process.env.PATH ].join(path.delimiter)
		return { file: path.join(folder, 'cmd/git.exe'), environment: { GIT_EXEC_PATH: path.join(system, 'libexec/git-core'), PATH: programs } }
	})
}

/**
 * @returns {Promise<{ file: string, environment: Object } | undefined>} The git program of this computer, and what it needs to know
 */
async function findProgram() {
	const folders = (process.env.PATH || '').split(path.delimiter).filter(folder => path.isAbsolute(folder))
	const onPath = folders.map(folder => ({ file: path.join(folder, process.platform == 'win32' ? 'git.exe' : 'git'), environment: {} }))
	for (const candidate of [ ...onPath, ...gitsOfGithubDesktop() ]) {
		if (!fs.existsSync(candidate.file)) continue
		if (process.platform == 'darwin' && candidate.file == '/usr/bin/git') {
			// Without Apple's developer tools, this one only opens a window that offers to install them
			const { code, output } = await execute('/usr/bin/xcode-select', [ '-p' ])
			if (code != 0 || !fs.existsSync(output.toString().trim())) continue
		}
		const { code } = await execute(candidate.file, [ '--version' ], candidate)
		if (code == 0) return candidate
	}
}

/**
 * @param {string} folder
 * @returns {string | undefined} The folder or the closest one around it that git keeps something in. In a linked working tree that is a file
 */
function findRoot(folder) {
	while (!fs.existsSync(path.join(folder, '.git'))) {
		if (path.dirname(folder) == folder) return
		folder = path.dirname(folder)
	}
	return folder
}

/**
 * @param {string} file
 * @returns {string} Changes when somebody writes the file, or puts another one in its place
 */
function stampOf(file) {
	try {
		const { mtimeMs, ctimeMs, size, ino } = fs.statSync(file)
		return `${mtimeMs}:${ctimeMs}:${size}:${ino}`
	} catch (err) {
		return ''
	}
}

/**
 * @param {string?} text From `git ls-files` with -u, -s or --resolve-undo, and -z
 * @returns {Map<string, Object<number, Entry>>} By path, then by stage
 */
function readEntries(text = '') {
	const files = new Map()
	for (const line of text.split('\0')) {
		const [ , mode, id, stage, filePath ] = line.match(/^(\d+) (\w+) (\d)\t([^]*)$/) || []
		if (filePath) files.set(filePath, { ...files.get(filePath), [stage]: { mode, id } })
	}
	return files
}

/**
 * @param {string?} text From a git command with -z
 * @returns {string[]}
 */
function splitNames(text = '') {
	return text.split('\0').filter(name => name != '')
}

/**
 * @param {string} url Of a remote
 * @returns {string} What people call the place it leads to
 */
function placeOf(url) {
	const [ , host ] = url.match(/^\w+:\/\/(?:[^@/]*@)?([^:/]+)/) || url.match(/^(?:[^@/]+@)?([^:/]{2,}):(?!\/\/)/) || []
	return host == undefined ? 'The place it comes from' : /(^|\.)github\.com$/i.test(host) ? 'GitHub' : host
}

/**
 * Follows the git repository that a project is in: which branch is checked out, whether there is something to pull, and what is in conflict.
 * It never changes anything that somebody who uses git at the same time could notice.
 * @param {Object} options
 * @param {string} options.folder The project folder. The repository can begin further up, and there can be none
 * @param {number} options.checkSeconds How often to ask the remote while a client is there. 0 for never
 * @param {string?} options.token For github.com, for the case that git cannot sign in there by itself
 */
function createGit({ folder, checkSeconds, token }) {
	let program; // From findProgram, as soon as there is a repository
	let found; // The Repository, with what `state` needs besides
	let watched = [] // The files that tell whether something has changed
	let lastSignature;
	let mustLook = true // Also when none of them has changed
	let looking = Promise.resolve()
	let lastComplaint;
	let onLook = () => {}
	let timer;

	let lastAnswer; // Of the remote, until `look` takes it over
	let lastAsked = -Infinity
	let nextCheck = 0
	let checking; // The AbortController of the check that is going on
	let failures = 0
	let problem = null
	let lastAddresses;
	let usesToken = false

	/**
	 * Runs git in the repository.
	 * @param {string[]} args
	 * @param {Object?} options See `execute`
	 * @returns {Promise<Result>}
	 */
	async function run(args, { environment = QUESTION, ...options } = {}) {
		const { file, environment: ownEnvironment } = await program
		return execute(file, args, { cwd: findRoot(folder), ...options, environment: { ...ownEnvironment, ...environment } })
	}

	/**
	 * @param {...string} args
	 * @returns {Promise<string | undefined>} What git prints, or nothing when it fails, which is how it says no
	 */
	async function ask(...args) {
		const { code, output } = await run(args)
		if (code == 0) return output.toString().replace(/\n$/, '')
	}

	/**
	 * Runs a git command that changes the repository. When another program is just doing that as well, it waits a little.
	 * @param {string[]} args
	 * @param {Object?} options See `execute`
	 * @returns {Promise<Result>}
	 * @throws {Error} With a message for people, and a `status` for the client, when the other program does not end
	 */
	async function change(args, options) {
		const giveUpTime = performance.now() + LOCK_TIME
		for (;;) {
			const result = await run(args, options)
			const [ , lock ] = result.code != 0 && result.errors.match(/'(.*index\.lock)'/) || []
			if (!lock) return result
			if (performance.now() > giveUpTime) {
				const message = `Another program is working with git in this folder. Try again when it is done. If there is none, delete the file '${lock}'`
				throw Object.assign(new Error(message), { status: 409 })
			}
			await new Promise(resolve => setTimeout(resolve, 250))
		}
	}

	/**
	 * @param {string} text
	 */
	function complain(text) {
		if (text != lastComplaint) console.error(yellow(text))
		lastComplaint = text
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// This computer
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * @param {string} root
	 * @returns {Promise<Repository | undefined>}
	 */
	async function look(root) {
		program ||= findProgram()
		if (!await program) {
			complain('Lync did not find git, so Studio does not show the branch. Install git or GitHub Desktop, then restart Lync')
			return
		}
		const [ folders, headRef, commit = '', unmergedText ] = await Promise.all([
			run([ 'rev-parse', '--absolute-git-dir', '--git-common-dir' ]),
			ask('symbolic-ref', '-q', 'HEAD'),
			ask('rev-parse', '-q', '--verify', 'HEAD'),
			ask('ls-files', '-u', '-z')
		])
		if (folders.code != 0) {
			complain(`Git does not work here, so Studio does not show the branch: ${folders.errors.trim()}`)
			return
		}
		const [ gitFolder, sharedFolder ] = folders.output.toString().split('\n').map(place => path.resolve(root, place))
		const has = name => fs.existsSync(path.join(gitFolder, name))
		const read = name => has(name) ? fs.readFileSync(path.join(gitFolder, name), 'utf8').trim() : undefined

		// What is going on. `git merge --squash` ("Squash and merge" in GitHub Desktop) and `git am` have their own ways to say so, but like in a merge,
		// what comes in is added to what is here
		const rebaseFolder = [ 'rebase-merge', 'rebase-apply' ].find(has)
		let operation = has('rebase-apply/applying') ? 'merge' : rebaseFolder ? 'rebase'
			: has('MERGE_HEAD') ? 'merge' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : has('SQUASH_MSG') ? 'merge' : null
		const beginning = rebaseFolder ? `${rebaseFolder}/orig-head`
			: operation && [ 'sequencer/head', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'SQUASH_MSG' ].find(has) // Git writes these only once
		const startedAt = rebaseFolder || beginning == 'sequencer/head' ? read(beginning) : operation ? commit : undefined
		const began = beginning && fs.statSync(path.join(gitFolder, beginning), { throwIfNoEntry: false })?.mtimeMs

		// Files in conflict
		const unmerged = readEntries(unmergedText)
		const files = []
		const leftovers = []
		for (const [ filePath, stages ] of unmerged) {
			if (stages[2] || stages[3]) files.push({ path: filePath, stages, isResolved: false })
			else leftovers.push(filePath)
		}
		if (files.length > 0) operation ||= has('MERGE_MSG') ? 'merge' : 'stash' // `git cherry-pick -n` leaves a message for the commit, a stash that comes back none
		if (operation) {
			const [ resolved, all ] = (await Promise.all([ ask('ls-files', '--resolve-undo', '-z'), ask('ls-files', '-s', '-z') ])).map(readEntries)
			for (const [ filePath, stages ] of resolved) {
				if (!unmerged.has(filePath) && (stages[2] || stages[3])) files.push({ path: filePath, stages, isResolved: true, result: all.get(filePath)?.[0] })
			}
			files.sort((a, b) => a.path < b.path ? -1 : 1)
		}
		if (files.length == 0) operation = null
		const conflictsId = operation ? crypto.createHash('sha1').update(JSON.stringify([ operation, commit, files ])).digest('hex').slice(0, 16) : ''

		// The branch, and the one that it follows on the remote. A rebase does its work without a branch, and says which one it is about
		const branchRef = rebaseFolder && read(`${rebaseFolder}/head-name`) || headRef
		const branch = branchRef?.startsWith('refs/heads/') ? branchRef.slice('refs/heads/'.length) : null
		const [ remote, remoteRef, trackingRef ] = branch == null ? [] : await Promise.all([
			ask('config', `branch.${branch}.remote`), ask('config', `branch.${branch}.merge`), ask('for-each-ref', '--format=%(upstream)', branchRef)
		])
		const isRemote = remote && remote != '.' && remoteRef // The dot stands for another branch on this computer
		const trackingCommit = isRemote && trackingRef ? await ask('rev-parse', '-q', '--verify', trackingRef) : undefined
		const url = isRemote ? await ask('ls-remote', '--get-url', remote) : undefined

		const target = isRemote ? `${remote} ${remoteRef} ${url}` : undefined
		const isSameTarget = found != undefined && target == found.target
		const isFetched = isSameTarget && trackingCommit != found.trackingCommit // Somebody has just fetched or pushed, so they can reach the remote
		if (!isSameTarget) checking?.abort()
		if (!isSameTarget || isFetched || commit != found.commit) nextCheck = 0
		let { newest, checked, newestHere } = isSameTarget ? found : {}
		if (!isSameTarget || isFetched) newest = trackingCommit
		else if (lastAnswer) ({ newest, checked } = lastAnswer)
		lastAnswer = undefined
		const behind = newest && await countBehind(newest, commit ? [ 'HEAD', ...has('MERGE_HEAD') ? [ 'MERGE_HEAD' ] : [] ] : [])
		if (behind != undefined) newestHere = newest

		const watchedRefs = [ branchRef, trackingRef ].filter(ref => ref)
		watched = [ ...WATCHED.map(name => path.join(gitFolder, name)), ...[ ...WATCHED_SHARED, ...watchedRefs ].map(name => path.join(sharedFolder, name)) ]
		const prefix = path.relative(root, folder).split(path.sep).join('/')
		return {
			root, prefix, gitFolder, branch, commit, operation, startedAt, began, files, leftovers, conflictsId,
			target, remote, remoteRef, url, trackingCommit, newest, newestHere, checked, behind
		}
	}

	/**
	 * @param {string} newest
	 * @param {string[]} here What is checked out, and what a merge is about to add to it
	 * @returns {Promise<number | undefined>} See `behind`
	 */
	async function countBehind(newest, here) {
		const { code, output } = await run([ 'rev-list', '--count', newest, '--not', ...here ], { environment: { ...QUESTION, GIT_NO_LAZY_FETCH: '1' } })
		if (code == 0) return Number(output)
	}

	/**
	 * Looks at the repository again when something has changed there.
	 * @returns {Promise<void>}
	 */
	function refresh() {
		looking = looking.then(async () => {
			const root = findRoot(folder)
			const signature = [ root, ...watched.map(stampOf) ].join('\n')
			if (signature == lastSignature && !mustLook) return
			mustLook = false
			lastSignature = signature
			const watchedBefore = watched.join('\n')
			watched = root ? [ path.join(root, '.git') ] : []
			found = root && await look(root)
			if (watched.join('\n') != watchedBefore) mustLook = true // The other files may have changed while git answered
			onLook(found)
		}).catch(err => console.error(red('Git error:'), err))
		return looking
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// The remote
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * Git makes the helpers forget a password as soon as the remote refuses it, and store one that works. Whoever pulls can expect that, but not from
	 * a check in the background: one failure over there would sign out everybody. So here the helpers are only asked for passwords.
	 * @returns {Promise<string[][]>} Settings that take the place of the configured helpers: the same ones, for the same addresses, in the same order
	 */
	async function readOnlyHelpers() {
		const settings = splitNames(await ask('config', '-z', '--get-regexp', '^credential\\.(.*\\.)?helper$')).map((setting) => {
			const [ , key, helper ] = setting.match(/^(.*)\n?([^]*)$/)
			if (helper == '') return [ key, '' ] // Leaves out all before it
			const command = helper.startsWith('!') ? helper.slice(1) : path.isAbsolute(helper) ? helper : `git credential-${helper}`
			return [ key, `!only_get() { [ "$1" = get ] || return 0\n${command} get\n}; only_get` ]
		})
		return [ [ 'credential.helper', '' ], ...settings ]
	}

	/**
	 * @returns {Promise<Object>} What git needs in its environment so that it reaches the remote without asking anybody
	 */
	async function remoteEnvironment() {
		const environment = { ...QUESTION }
		const ssh = process.env.GIT_SSH_COMMAND || await ask('config', 'core.sshCommand') || (process.env.GIT_SSH ? '' : 'ssh')
		if (/(^|[\\/'"\s])ssh(\.exe)?['"]?(\s|$)/i.test(ssh)) environment.GIT_SSH_COMMAND = `${ssh} -o BatchMode=yes -o ConnectTimeout=10`
		const settings = await readOnlyHelpers()
		if (usesToken) settings.push([ 'http.https://github.com/.extraHeader', `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` ])
		const count = Number(process.env.GIT_CONFIG_COUNT) || 0
		environment.GIT_CONFIG_COUNT = String(count + settings.length)
		settings.forEach(([ key, value ], index) => {
			environment[`GIT_CONFIG_KEY_${count + index}`] = key
			environment[`GIT_CONFIG_VALUE_${count + index}`] = value
		})
		return environment
	}

	/**
	 * Asks the remote for the newest commit of the branch. When it is not here yet, its objects are downloaded, but no name in the repository says so:
	 * nothing looks different, and `git pull` finds them there.
	 * @param {AbortSignal} signal
	 */
	async function check(signal) {
		const { target, remote, remoteRef } = found
		const isOver = () => found?.target != target // Somebody has changed the branch meanwhile
		const environment = await remoteEnvironment()
		const answer = await run([ '-c', 'credential.interactive=false', 'ls-remote', remote, remoteRef ], { environment, timeout: REMOTE_TIMEOUT, signal })
		if (isOver()) return
		if (answer.code != 0) {
			fail(answer)
			return
		}
		problem = null
		const line = answer.output.toString().split('\n').find(line => line.endsWith(`\t${remoteRef}`)) // Git also lists others that only end like it
		const newest = line?.split('\t')[0]
		if (newest == found.newest) {
			found.checked = Date.now()
		} else {
			lastAnswer = { newest, checked: Date.now() }
			mustLook = true
			await refresh()
			if (isOver()) return
		}
		if (!found.newest || found.behind != undefined) {
			failures = 0
			return
		}

		// Without a name for it, git would not know that it has the last download already
		const known = [ found.commit, found.newestHere ].filter(commit => commit).map(commit => `--negotiation-tip=${commit}`)
		const quiet = [ 'credential.interactive=false', 'maintenance.auto=false', 'gc.auto=0', 'fetch.writeCommitGraph=false', 'http.lowSpeedLimit=1000', 'http.lowSpeedTime=60' ]
		const download = await run([
			...quiet.flatMap(setting => [ '-c', setting ]),
			'fetch', '--quiet', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules', '--no-prune', '--refmap=', ...known, remote, remoteRef
		], { environment, timeout: DOWNLOAD_TIMEOUT, signal })
		if (isOver()) return
		if (download.code == 0) {
			failures = 0
		} else {
			found.newestHere = undefined // In case that git has cleaned it up
			waitLonger(MAX_PAUSE)
		}
		mustLook = true
		await refresh()
	}

	/**
	 * After a failure, the next check waits longer than the last one did, unless something changes.
	 * @param {number} maxPause
	 */
	function waitLonger(maxPause) {
		nextCheck = performance.now() + Math.min(checkSeconds * SECOND * 2 ** failures, maxPause)
		failures++
		lastAddresses = addresses()
	}

	/**
	 * @param {Result} answer
	 */
	function fail({ errors }) {
		const { url } = found
		const place = placeOf(url)
		const isSignIn = SIGN_IN_FAILURE.test(errors)
		const takesToken = /^https:\/\/([^@/]*@)?github\.com\//i.test(url)
		if (isSignIn && token && takesToken && !usesToken) {
			usesToken = true
			nextCheck = 0
			return
		}
		// Whoever only has GitHub Desktop reads this every day when the project is private, because that keeps its sign-in to itself
		const known = 'so it only knows what was fetched last. Press Fetch origin in GitHub Desktop to see what is new'
		problem = !isSignIn ? `${place} cannot be reached at the moment, so Lync does not know whether there is something new. It tries again by itself`
			: usesToken ? `GitHub does not accept the GithubAccessToken in the settings of Lync, ${known}. Whoever has set up Lync here has to enter a new token`
			: `Lync cannot sign in to ${place}, ${known}${takesToken ? '. Whoever has set up Lync here can change that with a GithubAccessToken in its settings' : ''}`
		waitLonger(isSignIn ? MAX_SIGN_IN_PAUSE : MAX_PAUSE)
	}

	/**
	 * @returns {string} Changes when this computer joins or leaves a network
	 */
	function addresses() {
		return Object.values(os.networkInterfaces()).flat().filter(({ internal }) => !internal).map(({ address }) => address).join()
	}

	function checkWhenDue() {
		if (!found?.target || checking || !(checkSeconds > 0) || performance.now() - lastAsked > CLIENT_TIME) return
		if (performance.now() < nextCheck && !(failures > 0 && addresses() != lastAddresses)) return
		nextCheck = performance.now() + checkSeconds * SECOND
		checking = new AbortController()
		check(checking.signal).catch(err => console.error(red('Git error:'), err)).finally(() => {
			checking = undefined
		})
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/**
	 * @returns {State?} What clients show. Nothing without a repository, or when git does not work
	 */
	function state() {
		lastAsked = performance.now()
		if (!found) return null
		const { branch, commit, target, remote, remoteRef, newest, checked, behind, operation, files, conflictsId } = found
		const isGone = checked != undefined && !newest // Somebody has deleted the branch there
		const name = remoteRef?.replace(/^refs\/heads\//, '')
		return {
			Branch: branch,
			Commit: commit.slice(0, 7),
			Upstream: !target || isGone ? null : /[:\\]|^\//.test(remote) ? name : `${remote}/${name}`, // It can also be an address instead of a name
			Behind: behind ?? null,
			HasNews: Boolean(newest) && behind != 0,
			CheckedSecondsAgo: checked == undefined ? null : Math.max(0, Math.round((Date.now() - checked) / SECOND)),
			AsksRemote: checkSeconds > 0,
			Problem: target ? problem : null,
			Operation: operation,
			Conflicts: files.filter(({ isResolved }) => !isResolved).length,
			ConflictsId: conflictsId
		}
	}

	async function poll() {
		await refresh()
		checkWhenDue()
		if (timer) timer = setTimeout(poll, LOOK_INTERVAL)
	}

	function start() {
		timer = setTimeout(poll)
	}

	/**
	 * Called when Lync ends, so it cannot wait for anything.
	 */
	function stop() {
		clearTimeout(timer)
		timer = undefined
		checking?.abort()
	}

	/**
	 * @param {function(Repository?): void} func Is called after every look at the repository
	 */
	function follow(func) {
		onLook = func
	}

	return { start, stop, state, refresh, follow, repository: () => found, run, ask, change }
}

module.exports = { createGit, readEntries, splitNames }
