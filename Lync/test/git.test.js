// What clients learn about the branch and the remote. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const { execFileSync, spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { createGit } = require('../git.js')
const { at, home, model, repository, sleep, until } = require('./repositories.js')

const running = new Set()

/** A test that leaves nothing running, also when it fails. */
const scenario = (name, options, func = options) => test(name, func == options ? {} : options, async (t) => {
	const { PATH } = process.env
	try {
		await func(t)
	} finally {
		end()
		process.env.PATH = PATH
		for (const server of servers.splice(0)) server.close()
	}
})
const servers = []

/** Follows a repository like Lync does. `wait` returns the state as soon as it has these values, or the one after some seconds. */
function follow(folder, options) {
	const git = createGit({ folder, checkSeconds: 0.2, ...options })
	const wait = async (wanted, milliseconds) => {
		let state;
		const isIt = () => {
			state = git.state()
			return wanted == null ? state == null : state && Object.entries(wanted).every(([ key, value ]) => state[key] == value)
		}
		await until(isIt, milliseconds)
		return state
	}
	git.start()
	running.add(git)
	return { ...git, wait }
}

function end() {
	for (const git of running) git.stop()
	running.clear()
}

/** A remote, somebody else who works with it, and me. */
function team() {
	const remote = repository({ args: [ '--bare' ] })
	const max = repository({ from: remote.folder, name: 'Max', email: 'max@example.com' })
	max.commit('Start', { 'src/Bank.rbxm': model('base') })
	max.git('push', '-q', '-u', 'origin', 'main')
	return { remote, max, me: repository({ from: remote.folder }) }
}

const push = (someone, message, ...args) => {
	const commit = someone.commit(message, { [`${message}.rbxm`]: model(message) })
	someone.git('push', '-q', ...args)
	return commit
}

/** Serves repositories over HTTP. `rule` can answer a request itself, and returns true then. */
async function serve(folder, rule = () => false) {
	const requests = []
	const { PATH } = process.env
	const server = http.createServer((req, res) => {
		requests.push(req.url)
		if (rule(req, res)) return
		const [ pathname, query = '' ] = req.url.split('?')
		const env = {
			...process.env, PATH, GIT_PROJECT_ROOT: folder, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: decodeURIComponent(pathname), QUERY_STRING: query, REQUEST_METHOD: req.method,
			CONTENT_TYPE: req.headers['content-type'] || '', HTTP_CONTENT_ENCODING: req.headers['content-encoding'] || '', GIT_PROTOCOL: req.headers['git-protocol'] || ''
		}
		const child = spawn('git', [ 'http-backend' ], { env })
		req.pipe(child.stdin)
		const parts = []
		child.stdout.on('data', part => parts.push(part))
		child.on('close', () => {
			const bytes = Buffer.concat(parts)
			const split = bytes.indexOf('\r\n\r\n')
			for (const line of bytes.subarray(0, split).toString().split('\r\n')) res.setHeader(...line.split(': '))
			res.end(bytes.subarray(split + 4))
		})
	})
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
	servers.push({ close: () => server.close(() => {}) && server.closeAllConnections() })
	return { url: `http://127.0.0.1:${server.address().port}/`, requests }
}

/** Puts a script in front of git, which can do something first. Returns what it has written to $LOG. */
function wrapGit(script) {
	const folder = fs.mkdtempSync(path.join(home, 'bin-'))
	const log = path.join(folder, 'log')
	const real = execFileSync('/bin/sh', [ '-c', 'command -v git' ]).toString().trim()
	fs.writeFileSync(path.join(folder, 'git'), `#!/bin/sh\nLOG='${log}'\n${script}\nexec '${real}' "$@"\n`, { mode: 0o755 })
	process.env.PATH = `${folder}:${process.env.PATH}`
	return { log: () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '', expire: () => fs.writeFileSync(`${log}.expired`, '') }
}
const noScripts = { skip: process.platform == 'win32' && 'needs a shell' }

scenario('a project without git', noScripts, async () => {
	const wrapper = wrapGit('echo "$@" >> "$LOG"')
	const folder = fs.mkdtempSync(path.join(home, 'plain-'))
	const git = follow(folder)
	await sleep(1500)
	assert.equal(git.state(), null)
	assert.equal(wrapper.log(), '') // It does not even look for the program

	execFileSync('git', [ 'init', '-q', '-b', 'later', folder ])
	assert.deepEqual(await git.wait({ Branch: 'later' }), {
		Branch: 'later', Commit: '', Upstream: null, Behind: null, HasNews: false, CheckedSecondsAgo: null, AsksRemote: true, Problem: null, Operation: null, Conflicts: 0, ConflictsId: ''
	})
	fs.rmSync(path.join(folder, '.git'), { recursive: true })
	assert.equal(await git.wait(null), null)
})

scenario('the branch', async (t) => {
	const { me } = team()
	const git = follow(me.path('src')) // The project is in a folder of the repository

	await t.test('is there at the start', async () => {
		const { Branch, Commit, Upstream } = await git.wait({ Branch: 'main' })
		assert.deepEqual([ Branch, Commit, Upstream ], [ 'main', me.git('rev-parse', 'HEAD').slice(0, 7), 'origin/main' ])
		assert.equal(git.repository().prefix, 'src')
	})

	await t.test('follows commits, switches and names of all kinds within about a second', async () => {
		const names = [ 'max/bäume "neu" & ünique', '-dash', 'a.b/c' ].slice(0, process.platform == 'win32' ? 0 : 3).filter((name) => {
			return me.tryGit('check-ref-format', '--branch', name) == 0
		})
		assert.ok(names.length > 0 || process.platform == 'win32')
		for (const name of [ ...names, 'plain' ]) {
			me.git('symbolic-ref', 'HEAD', `refs/heads/${name}`)
			const commit = me.commit(name)
			const startTime = performance.now()
			const state = await git.wait({ Branch: name, Commit: commit.slice(0, 7) })
			assert.deepEqual([ state.Branch, state.Commit, state.Upstream, state.Behind ], [ name, commit.slice(0, 7), null, null ])
			assert.ok(performance.now() - startTime < 2000, `took ${performance.now() - startTime} ms`)
		}
		me.git('checkout', '-q', '--detach')
		assert.equal((await git.wait({ Branch: null })).Commit, me.git('rev-parse', 'HEAD').slice(0, 7))
		me.git('checkout', '-q', 'main')
		assert.equal((await git.wait({ Upstream: 'origin/main' })).Branch, 'main')
	})

	await t.test('packed names and a linked working tree', async () => {
		me.git('pack-refs', '--all')
		const place = path.join(home, 'linked tree')
		me.git('worktree', 'add', '-q', '-b', 'linked', place)
		const linked = at(place)
		assert.ok(fs.statSync(linked.path('.git')).isFile())
		const other = follow(linked.path('src'))
		assert.ok((await other.wait({ Branch: 'linked' })).Commit)
		const commit = linked.commit('there')
		assert.equal((await other.wait({ Commit: commit.slice(0, 7) })).Branch, 'linked')
		assert.equal(git.state().Branch, 'main')
	})
})

scenario('what there is to pull', async (t) => {
	const { remote, max, me } = team()
	const git = follow(me.folder)
	assert.deepEqual((({ Behind, HasNews, CheckedSecondsAgo, Problem }) => [ Behind, HasNews, CheckedSecondsAgo, Problem ])(await git.wait({ CheckedSecondsAgo: 0 })), [ 0, false, 0, null ])

	await t.test('is counted, and nothing that belongs to the user changes', async () => {
		const [ refs, files ] = [ me.git('for-each-ref'), fs.readdirSync(me.path('.git')).sort() ]
		push(max, 'one')
		push(max, 'two')
		assert.equal((await git.wait({ Behind: 2 })).HasNews, true)
		assert.deepEqual([ me.git('for-each-ref'), fs.readdirSync(me.path('.git')).sort() ], [ refs, files ])
		assert.equal(me.git('status', '--porcelain'), '')
	})

	await t.test('git pull finds the download there', async () => {
		const trace = path.join(home, 'trace')
		execFileSync('git', [ 'pull', '-q' ], { cwd: me.folder, env: { ...process.env, GIT_TRACE_PACKET: trace } })
		assert.doesNotMatch(fs.readFileSync(trace, 'utf8'), /fetch> want/)
		assert.equal((await git.wait({ Behind: 0 }, 2000)).HasNews, false)
	})

	await t.test('commits of the user do not count, those of a diverged or rewritten branch do', async () => {
		me.commit('mine')
		assert.equal((await git.wait({ Commit: me.git('rev-parse', 'HEAD').slice(0, 7) })).Behind, 0)
		push(max, 'three')
		assert.equal((await git.wait({ Behind: 1 })).Behind, 1)
		max.git('reset', '-q', '--hard', 'HEAD~3')
		push(max, 'rewritten', '--force')
		push(max, 'again')
		assert.equal((await git.wait({ Behind: 2 })).Behind, 2)
	})

	await t.test('while a merge brings it, it does not count any more', async () => {
		me.git('fetch', '-q')
		me.git('merge', '-q', '--no-commit', '-s', 'ours', 'origin/main')
		assert.equal((await git.wait({ Behind: 0 })).HasNews, false)
		me.git('commit', '-q', '-m', 'merged')
	})

	await t.test('what git does without a conflict is nobody\'s business', async () => {
		const quiet = ({ Branch, Operation, Conflicts, ConflictsId }) => assert.deepEqual([ Branch, Operation, Conflicts, ConflictsId ], [ 'main', null, 0, '' ])
		me.git('checkout', '-q', '-b', 'side')
		me.commit('side')
		me.git('checkout', '-q', 'main')
		me.git('merge', '-q', '--no-ff', '--no-commit', 'side')
		await git.refresh()
		quiet(git.state())
		assert.ok(git.repository().startedAt)
		me.git('merge', '--abort')
		assert.equal(me.tryGit('rebase', '-q', '--exec', 'false', 'HEAD~1'), 1) // Somebody has stopped it at this commit
		await git.refresh()
		quiet(git.state())
		assert.ok(git.repository().startedAt)
		me.git('rebase', '--abort')
	})

	await t.test('a branch that is not on the remote, or not any more', async () => {
		me.git('checkout', '-q', '-b', 'topic')
		assert.deepEqual((({ Upstream, Behind, HasNews }) => [ Upstream, Behind, HasNews ])(await git.wait({ Branch: 'topic' })), [ null, null, false ])
		me.git('push', '-q', '-u', 'origin', 'topic')
		assert.equal((await git.wait({ Upstream: 'origin/topic', Behind: 0 })).HasNews, false)
		remote.git('branch', '-D', 'topic')
		assert.deepEqual((({ Upstream, Behind, HasNews, Problem }) => [ Upstream, Behind, HasNews, Problem ])(await git.wait({ Upstream: null })), [ null, null, false, null ])
		me.git('checkout', '-q', '-b', 'local', '--track', 'main') // It follows a branch on this computer
		assert.equal((await git.wait({ Branch: 'local' })).Upstream, null)
		me.git('checkout', '-q', 'main')
	})

	await t.test('a clone of one branch, and an address instead of a name', async () => {
		max.git('push', '-q', 'origin', 'HEAD:other')
		const single = repository({ from: remote.folder, args: [ '--single-branch' ] })
		single.git('fetch', '-q', 'origin', 'other')
		single.git('checkout', '-q', '-b', 'other', 'FETCH_HEAD')
		single.git('config', 'branch.other.remote', 'origin')
		single.git('config', 'branch.other.merge', 'refs/heads/other')
		const other = follow(single.folder)
		assert.equal((await other.wait({ Upstream: 'origin/other', Behind: 0 })).HasNews, false)
		push(max, 'more', 'origin', 'HEAD:other')
		assert.equal((await other.wait({ Behind: 1 })).HasNews, true)
		single.git('config', 'branch.other.remote', remote.folder)
		assert.equal((await other.wait({ Upstream: 'other', Behind: 1 })).Behind, 1)
	})

	await t.test('without asking the remote, a fetch of the user counts', async () => {
		const quiet = follow(me.folder, { checkSeconds: 0 })
		me.git('fetch', '-q')
		const { Behind } = await quiet.wait({ Branch: 'main' })
		push(max, 'late')
		await sleep(1500)
		assert.deepEqual([ quiet.state().Behind, quiet.state().CheckedSecondsAgo, quiet.state().AsksRemote ], [ Behind, null, false ])
		me.git('fetch', '-q')
		assert.equal((await quiet.wait({ Behind: Behind + 1 }, 2500)).HasNews, true)
	})
})

scenario('a remote over the network', async (t) => {
	const { remote, max, me } = team()
	let rule = () => false
	const server = await serve(path.dirname(remote.folder), (req, res) => rule(req, res))
	me.git('remote', 'set-url', 'origin', server.url + encodeURIComponent(path.basename(remote.folder)))
	let git = follow(me.folder)
	assert.equal((await git.wait({ CheckedSecondsAgo: 0 })).Problem, null)

	await t.test('is only asked while a client is there', async () => {
		push(max, 'one')
		assert.equal((await git.wait({ Behind: 1 })).HasNews, true)
		end()
		git = follow(me.folder) // Nobody has asked this one
		await sleep(1000) // The one before can still be in the middle of something
		const { length } = server.requests
		await sleep(1500)
		assert.equal(server.requests.length, length)
		assert.equal((await git.wait({ Behind: 1 })).HasNews, true)
	})

	await t.test('that has news which cannot be downloaded', async () => {
		rule = (req, res) => req.method == 'POST' && req.headers['content-length'] > 200 && res.writeHead(500).end()
		push(max, 'two')
		const state = await git.wait({ Behind: null })
		assert.deepEqual([ state.HasNews, state.Behind, state.Problem ], [ true, null, null ])
		rule = () => false
		assert.equal((await git.wait({ Behind: 2 })).HasNews, true)
	})

	await t.test('that wants a password', async () => {
		rule = (req, res) => !req.headers.authorization && res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }).end()
		assert.match((await until(() => git.state().Problem && git.state())).Problem, /^Lync cannot sign in to 127\.0\.0\.1.*GitHub Desktop to see what is new$/)
		me.git('config', 'credential.helper', '!echo username=me; echo password=secret #')
		assert.equal((await git.wait({ Problem: null })).Behind, 2)
	})

	await t.test('whose passwords it neither stores nor throws away', noScripts, async () => {
		const [ saved, log ] = [ path.join(home, 'saved passwords'), path.join(home, 'helpers') ]
		const contents = `${server.url.replace('//', '//me:secret@').slice(0, -1)}\n`
		fs.writeFileSync(saved, contents)
		me.git('config', '--unset-all', 'credential.helper')
		me.git('config', '--add', 'credential.helper', `!f() { echo "left out" >> '${log}'; }; f`)
		me.git('config', '--add', `credential.${server.url}.helper`, '') // Whoever writes this does not want the ones before
		me.git('config', '--add', `credential.${server.url}.helper`, `!f() { echo "$1" >> '${log}'; }; f`)
		me.git('config', '--add', `credential.${server.url}.helper`, `store --file='${saved}'`)
		me.git('config', '--add', 'credential.http://example.org.helper', '!f() { echo elsewhere; }; f')
		const passwords = new Set()
		rule = (req, res) => {
			passwords.add(req.headers.authorization)
			if (!req.headers.authorization || passwords.has('refuse')) return res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="x"' }).end()
		}
		await git.wait({ CheckedSecondsAgo: 0 })
		await until(() => passwords.size == 2)
		assert.deepEqual([ ...passwords ], [ undefined, `Basic ${Buffer.from('me:secret').toString('base64')}` ])
		passwords.add('refuse')
		assert.match((await until(() => git.state().Problem && git.state())).Problem, /cannot sign in/)
		assert.equal(fs.readFileSync(saved, 'utf8'), contents)
		await new Promise(resolve => spawn('git', [ 'fetch', '-q' ], { cwd: me.folder }).on('close', resolve)) // This is what git does by itself
		assert.equal(fs.readFileSync(saved, 'utf8'), '')
		rule = () => false
		const calls = fs.readFileSync(log, 'utf8').trim().split('\n')
		assert.ok(calls.length > 1 && calls.slice(0, -1).every(call => call == 'get') && calls.at(-1) == 'erase', calls.join())
	})

	await t.test('that does not answer keeps nothing waiting, and is left alone when Lync ends', async () => {
		let waiting = 0
		rule = (req) => {
			waiting++
			req.on('close', () => waiting--)
			return true
		}
		await until(() => waiting > 0)
		const commit = me.commit('meanwhile')
		const startTime = performance.now()
		assert.equal((await git.wait({ Commit: commit.slice(0, 7) })).Branch, 'main')
		assert.ok(performance.now() - startTime < 2000)
		end()
		await until(() => waiting == 0, 3000)
		assert.equal(waiting, 0)
	})

	await t.test('that is gone, and comes back', async () => {
		rule = () => false
		git = follow(me.folder)
		await git.wait({ CheckedSecondsAgo: 0 })
		rule = (req, res) => {
			res.destroy()
			return true
		}
		assert.match((await until(() => git.state().Problem && git.state())).Problem, /^127\.0\.0\.1 cannot be reached at the moment/)
		assert.equal(git.state().Behind, 2) // What is known stays
		rule = () => false
		assert.equal((await git.wait({ Problem: null })).Problem, null)
	})

	await t.test('whose address was wrong is asked again as soon as that is corrected', async () => {
		const address = me.git('remote', 'get-url', 'origin')
		rule = (req, res) => req.url.startsWith('/elsewhere') && res.writeHead(404).end()
		me.git('remote', 'set-url', 'origin', `${server.url}elsewhere`)
		const patient = follow(me.folder, { checkSeconds: 60 })
		assert.match((await until(() => patient.state()?.Problem && patient.state())).Problem, /^Lync cannot sign in/) // Hosts do not tell strangers what there is
		me.git('remote', 'set-url', 'origin', address)
		assert.equal((await patient.wait({ Problem: null, CheckedSecondsAgo: 0 })).Problem, null)
	})
})

scenario('nobody is asked for anything', noScripts, async (t) => {
	await t.test('by ssh, whose command stays the one of the user', async () => {
		const { me } = team()
		const log = path.join(home, 'ssh log')
		fs.writeFileSync(path.join(home, 'my ssh'), `#!/bin/sh\necho "$@" > '${log}'\necho "me@example.org: Permission denied (publickey)." >&2\nexit 255\n`, { mode: 0o755 })
		me.git('config', 'core.sshCommand', `'${path.join(home, 'my ssh')}' -i key`)
		me.git('remote', 'set-url', 'origin', 'git@example.org:team/game.git')
		const git = follow(me.folder)
		assert.match((await until(() => git.state()?.Problem && git.state())).Problem, /^Lync cannot sign in to example\.org/)
		assert.match(fs.readFileSync(log, 'utf8'), /^-i key -o BatchMode=yes -o ConnectTimeout=10 /)
	})

	await t.test('by GitHub, where the token of the settings helps', async () => {
		const { me } = team()
		me.git('remote', 'set-url', 'origin', 'https://github.com/team/game.git')
		const sha = me.git('rev-parse', 'HEAD')
		const wrapper = wrapGit(`case "$*" in
			*"ls-remote origin"*)
				echo "$GIT_TERMINAL_PROMPT[$GIT_ASKPASS]$PKG_EXECPATH $GIT_CONFIG_KEY_1=$GIT_CONFIG_VALUE_1 $*" >> "$LOG"
				if [ -z "$GIT_CONFIG_VALUE_1" ] || [ -e "$LOG.expired" ]; then echo "fatal: could not read Username for 'https://github.com': terminal prompts disabled" >&2; exit 128; fi
				printf '${sha}\\trefs/heads/main\\n'; exit 0;;
		esac`)
		process.env.PKG_EXECPATH = 'lync'
		const without = follow(me.folder)
		assert.match((await until(() => without.state()?.Problem && without.state())).Problem, /^Lync cannot sign in to GitHub.*fetched last.*with a GithubAccessToken/)
		end()
		const git = follow(me.folder, { token: 'secret' })
		assert.equal((await git.wait({ CheckedSecondsAgo: 0 })).Problem, null)
		wrapper.expire()
		assert.match((await until(() => git.state().Problem && git.state())).Problem, /^GitHub does not accept the GithubAccessToken.*new token$/)
		end()
		delete process.env.PKG_EXECPATH
		const last = wrapper.log().trim().split('\n').pop()
		assert.match(last, /^0\[\] http\.https:\/\/github\.com\/\.extraHeader=Authorization: Basic (\S+) /)
		assert.equal(Buffer.from(last.match(/Basic (\S+)/)[1], 'base64').toString(), 'x-access-token:secret')
		assert.doesNotMatch(last.split(' -c ')[1], /secret|Basic/) // Not in the command line, which everybody on this computer can read
	})
})

scenario('git comes with GitHub Desktop', { skip: !fs.existsSync('/Applications/GitHub Desktop.app') && 'it is not installed here' }, async () => {
	const { remote, max, me } = team()
	const server = await serve(path.dirname(remote.folder))
	me.git('remote', 'set-url', 'origin', server.url + encodeURIComponent(path.basename(remote.folder)))
	push(max, 'one')
	const { PATH } = process.env
	process.env.PATH = '/bin' // Without any git
	const git = follow(me.folder)
	const state = await git.wait({ Behind: 1 })
	const program = await git.ask('--exec-path')
	process.env.PATH = PATH
	assert.equal(state.Behind, 1)
	assert.match(program, /GitHub Desktop\.app/)
})
