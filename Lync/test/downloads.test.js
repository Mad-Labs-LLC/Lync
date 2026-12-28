// Requests to the outside, packages, FETCH and updates. A small server stands in for GitHub and everybody else, so nothing here needs a
// network, and shell scripts stand in for the packaged program.
const assert = require('assert/strict')
const { spawn } = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

// The settings are read when the modules load, and must not be those of the user
const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-')))
Object.assign(process.env, { HOME: folder, APPDATA: folder, XDG_CONFIG_HOME: folder })
const NODE = process.execPath
Object.defineProperty(process, 'execPath', { value: path.join(folder, 'lync') })
process.chdir(folder)

const { CONFIG } = require('../config.js')
const { request } = require('../download.js')
const { fetchSources } = require('../fetch.js')
const { compareVersions } = require('../github.js')
const { version } = require('../package.json')
const { resolvePackage } = require('../packages.js')

/** An address without https:// to what is sent for it: { status, headers, body }, or a function that gets the request and the response. */
const answers = {}
const asked = []
const server = http.createServer((req, res) => {
	const address = req.headers.host + req.url
	asked.push(address)
	const answer = answers[address] || { status: 404, body: '{"message":"Not Found"}' }
	if (typeof answer == 'function') {
		answer(req, res)
		return
	}
	res.writeHead(answer.status || 200, answer.headers)
	res.end(answer.body)
})

/** Sends all requests of a process to that server, whatever address they are for. */
function redirectRequests(port) {
	const http = require('http')
	const { request } = http
	http.request = require('https').request = (options, callback) => request({
		...options, protocol: 'http:', hostname: '127.0.0.1', port, agent: undefined, headers: { ...options.headers, Host: options.hostname }
	}, callback)
}

/** A ZIP archive without compression. `files`: names to contents, or to { linkTo } for a symbolic link. */
function zip(files) {
	const parts = []
	const directory = []
	let offset = 0
	for (const [ name, content ] of Object.entries(files)) {
		const bytes = Buffer.from(content.linkTo || content)
		const head = Buffer.alloc(26)
		head.writeUInt16LE(20, 0)
		head.writeUInt32LE(bytes.length, 14)
		head.writeUInt32LE(bytes.length, 18)
		head.writeUInt16LE(Buffer.byteLength(name), 22)
		const tail = Buffer.alloc(14)
		tail.writeUInt32LE((content.linkTo ? 0o120777 : 0o100644) * 0x10000, 6)
		tail.writeUInt32LE(offset, 10)
		parts.push(Buffer.from('PK\x03\x04'), head, Buffer.from(name), bytes)
		directory.push(Buffer.from('PK\x01\x02\x14\x03'), head, tail, Buffer.from(name))
		offset += 4 + head.length + Buffer.byteLength(name) + bytes.length
	}
	const end = Buffer.alloc(18)
	end.writeUInt16LE(Object.keys(files).length, 6)
	end.writeUInt32LE(Buffer.concat(directory).length, 8)
	end.writeUInt32LE(offset, 12)
	return Buffer.concat([ ...parts, ...directory, Buffer.from('PK\x05\x06'), end ])
}

/** Publishes a release: the files of the repository, and what is attached to the release. */
function publish(repository, tag, files, assets = {}) {
	const release = { body: JSON.stringify({ id: 1, tag_name: tag, assets: Object.keys(assets).map(name => ({ id: name, name })) }) }
	answers[`api.github.com/repos/${repository}/releases/latest`] = release
	answers[`api.github.com/repos/${repository}/releases/tags/${encodeURIComponent(tag)}`] = release
	answers[`api.github.com/repos/${repository}/zipball/${encodeURIComponent(tag)}`] = { status: 302, headers: { Location: `https://codeload.github.com/${repository}` } }
	answers[`codeload.github.com/${repository}`] = { body: zip(Object.fromEntries(Object.entries(files).map(([ name, content ]) => [ 'top-folder/' + name, content ]))) }
	for (const name in assets) answers[`api.github.com/repos/${repository}/releases/assets/${name}`] = { body: assets[name] }
}

const read = file => fs.readFileSync(file, 'utf8')
const write = (file, text) => {
	fs.mkdirSync(path.dirname(file), { recursive: true })
	fs.writeFileSync(file, text)
}

test('downloads', async (t) => {
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
	redirectRequests(server.address().port)

	await t.test('a request fails unless a complete answer arrives', async () => {
		answers['example.com/good'] = { status: 302, headers: { Location: 'https://example.org/moved' } }
		answers['example.org/moved'] = { body: 'contents' }
		assert.equal((await request('https://example.com/good')).toString(), 'contents')
		assert.equal((await request('http://example.org/moved')).toString(), 'contents')

		answers['example.com/limit'] = { status: 403, body: '{"message":"API rate limit exceeded"}' }
		await assert.rejects(request('https://example.com/limit'), /^Error: https:\/\/example\.com\/limit answered 403 Forbidden: API rate limit exceeded$/)
		answers['example.com/page'] = { status: 503, body: '<html>Sorry</html>' }
		await assert.rejects(request('https://example.com/page'), /^Error: https:\/\/example\.com\/page answered 503 Service Unavailable$/)
		answers['example.com/half'] = (_req, res) => {
			res.writeHead(200, { 'Content-Length': 1000 })
			res.write('half')
			setTimeout(() => res.destroy(), 50)
		}
		await assert.rejects(request('https://example.com/half'), /closed before everything had arrived/)
		await assert.rejects(request('ftp://example.com/'), /http/)
	})

	await t.test('a request does not wait for a silent server', async () => {
		const { setTimeout: realTimeout } = global
		global.setTimeout = (func, ms) => realTimeout(func, ms / 200)
		answers['example.com/silent'] = () => {}
		answers['example.com/stalled'] = (_req, res) => res.write('half')
		try {
			for (const page of [ 'silent', 'stalled' ]) await assert.rejects(request('https://example.com/' + page), /example\.com sent nothing for 30 seconds/)
		} finally {
			global.setTimeout = realTimeout
		}
	})

	await t.test('versions are compared by their numbers', () => {
		for (const [ older, newer ] of [ [ '0.31.3', '0.32.0' ], [ 'r9', 'r10' ], [ 'v1.9.2', 'v1.10' ], [ '1.0.0-rc.2', '1.0.0' ], [ '1.0.0-rc.2', '1.0.0-rc.10' ], [ '0.32', '0.32.0.1' ] ]) {
			assert.ok(compareVersions(older, newer) < 0, `${older} < ${newer}`)
			assert.ok(compareVersions(newer, older) > 0, `${newer} > ${older}`)
		}
		assert.equal(compareVersions('v0.32', '0.32.0'), 0)
	})

	await t.test('a package is downloaded once', async () => {
		publish('acme/widgets', 'v2', { 'init.lua': 'return 2', 'lib/Part.lua': 'return "part"' })
		const source = { package: 'acme/widgets', type: 'repo' }
		const found = await Promise.all([ resolvePackage(source), resolvePackage(source) ])
		assert.deepEqual([ ...found, await resolvePackage(source) ], new Array(3).fill({ localPath: '.lync-packages/acme/widgets/v2' }))
		assert.deepEqual([ read('.lync-packages/acme/widgets/v2/init.lua'), read('.lync-packages/acme/widgets/v2/lib/Part.lua') ], [ 'return 2', 'return "part"' ])
		assert.deepEqual(fs.readdirSync('.lync-packages/acme/widgets'), [ 'v2' ])
		assert.equal(asked.filter(address => address.includes('acme/widgets')).length, 3)

		assert.deepEqual(await resolvePackage({ package: 'acme/widgets@v2', type: 'repo' }), { localPath: '.lync-packages/acme/widgets/v2' })
		assert.equal(asked.filter(address => address.includes('acme/widgets')).length, 3)
	})

	await t.test('nobody has to wait for a package', async () => {
		publish('acme/slow', 'v1', { 'init.lua': '' })
		const release = answers['api.github.com/repos/acme/slow/releases/latest']
		let answer;
		answers['api.github.com/repos/acme/slow/releases/latest'] = (_req, res) => {
			answer = () => res.end(release.body)
		}
		const source = { package: 'acme/slow', type: 'repo' }
		for (let run = 0; run < 2; run++) assert.deepEqual(await resolvePackage(source, false), {})
		while (!answer) await new Promise(resolve => setTimeout(resolve, 5))
		assert.deepEqual(await resolvePackage(source, false), {})
		answer()
		const found = { localPath: '.lync-packages/acme/slow/v1' }
		assert.deepEqual([ await resolvePackage(source), await resolvePackage(source, false) ], [ found, found ])

		if (process.platform != 'win32' && process.getuid() != 0) {
			fs.chmodSync('.lync-packages/acme/slow', 0) // It is not gone, only nobody can tell at the moment
			assert.deepEqual(await resolvePackage(source, false), found)
			fs.chmodSync('.lync-packages/acme/slow', 0o755)
		}
		fs.rmSync('.lync-packages/acme/slow', { recursive: true })
		answers['api.github.com/repos/acme/slow/releases/latest'] = release
		assert.deepEqual([ await resolvePackage(source, false), await resolvePackage(source) ], [ {}, found ])
		assert.equal(asked.filter(address => address.endsWith('acme/slow/releases/latest')).length, 2)
	})

	await t.test('one release can have packages of every type', async () => {
		publish('acme/kit', 'release/1.0', { 'init.lua': 'return "repo"' }, {
			'Kit.lua': 'return "file"', 'Kit.zip': zip({ 'init.lua': 'return "zip"', 'Part.lua': 'return "part"' }), 'Kit.txt': ''
		})
		const name = 'acme/kit@release/1.0'
		const paths = {}
		for (const type of [ 'repo', 'lua', 'zip' ]) paths[type] = (await resolvePackage({ package: name, type })).localPath
		assert.deepEqual([ read(paths.repo + '/init.lua'), read(paths.lua), read(paths.zip + '/init.lua') ], [ 'return "repo"', 'return "file"', 'return "zip"' ])
		assert.match((await resolvePackage({ package: name, type: 'rbxm' })).error, /no \.rbxm file/)
	})

	await t.test('without a new version the newest one from before is used', async () => {
		for (const [ version, day ] of [ [ 'r10', 1 ], [ 'r9', 20 ], [ 'r2', 25 ] ]) {
			write(`.lync-packages/acme/old/${version}/init.lua`, '')
			fs.utimesSync(`.lync-packages/acme/old/${version}`, new Date(2026, 1, day), new Date(2026, 1, day))
		}
		assert.deepEqual(await resolvePackage({ package: 'acme/old', type: 'repo' }), { localPath: '.lync-packages/acme/old/r10' })
		assert.match((await resolvePackage({ package: 'acme/old@r11', type: 'repo' })).error, /tags\/r11 answered 404 Not Found\. There is no such .* release .* needs a GithubAccessToken/)
		CONFIG.GithubAccessToken = 'mine'
		assert.match((await resolvePackage({ package: 'acme/old@r12', type: 'repo' })).error, /tags\/r12 answered 404 .* release .* the GithubAccessToken in the settings may not read it$/)
		CONFIG.GithubAccessToken = ''
	})

	await t.test('a package that is missing is asked for again after some minutes', async () => {
		const source = { package: 'acme/late', type: 'repo' }
		const { now } = Date
		const { error: print } = console
		const printed = []
		console.error = (...message) => printed.push(message.join(' '))
		try {
			assert.match((await resolvePackage(source)).error, /404/)
			assert.ok((await resolvePackage(source)).error)
			assert.equal(asked.filter(address => address.includes('acme/late')).length, 1)

			Date.now = () => now() - 6 * 60 * 1000 // Somebody has set the clock back
			assert.ok((await resolvePackage(source)).error)
			for (let tries = 0; tries < 100 && printed.length == 0; tries++) await new Promise(resolve => setTimeout(resolve, 20))
			assert.match(printed.join(), /Still cannot download package.*'acme\/late'/)

			publish('acme/late', 'v1', { 'init.lua': '' })
			assert.ok((await resolvePackage(source)).error)
			Date.now = now
			assert.ok((await resolvePackage(source)).error) // The project does not wait
			for (let tries = 0; tries < 100 && (await resolvePackage(source)).error; tries++) await new Promise(resolve => setTimeout(resolve, 20))
			assert.deepEqual(await resolvePackage(source), { localPath: '.lync-packages/acme/late/v1' })
		} finally {
			Date.now = now
			console.error = print
		}
	})

	await t.test('an archive cannot place a symbolic link', async () => {
		fs.mkdirSync('outside')
		publish('acme/links', 'v1', { 'init.lua': '', 'way': { linkTo: path.join(folder, 'outside') }, 'way/out.lua': 'return "out"' })
		assert.match((await resolvePackage({ package: 'acme/links', type: 'repo' })).error, /symbolic link/)
		assert.deepEqual([ fs.readdirSync('outside'), fs.readdirSync('.lync-packages/acme/links') ], [ [], [] ])

		publish('acme/copies', 'v1', { 'AGENTS.md': 'text', 'CLAUDE.md': { linkTo: 'AGENTS.md' }, 'Gone.md': { linkTo: 'nowhere' } })
		const { localPath } = await resolvePackage({ package: 'acme/copies', type: 'repo' })
		assert.deepEqual(fs.readdirSync(localPath).sort(), [ 'AGENTS.md', 'CLAUDE.md' ])
		assert.ok(fs.lstatSync(localPath + '/CLAUDE.md').isFile())
	})

	await t.test('FETCH replaces a file only by the one it asked for', async () => {
		const source = (name, more) => ({ name, url: `https://example.com/${name}`, type: 'GET', headers: {}, path: `data/${name}`, ...more })
		for (const name of [ 'new.json', 'refused.json', 'login.xlsx' ]) write('data/' + name, 'old')
		answers['example.com/new.json'] = { body: 'new' }
		answers['example.com/refused.json'] = { status: 404, body: 'Not here' }
		answers['example.com/login.xlsx'] = { body: '\n<!DOCTYPE html><html>Please sign in</html>' }
		answers['example.com/form.json'] = async (req, res) => {
			for await (const part of req) res.write(`${req.method} ${req.headers['content-type']} ${part}`)
			res.end()
		}
		assert.equal(await fetchSources({ sources: [ source('refused.json'), source('login.xlsx'), source('new.json') ] }), false)
		assert.deepEqual([ 'refused.json', 'login.xlsx', 'new.json' ].map(name => read('data/' + name)), [ 'old', 'old', 'new' ])
		assert.equal(await fetchSources({ sources: [ source('form.json', { type: 'POST', postData: { a: 1 } }) ] }), true)
		assert.equal(read('data/form.json'), 'POST application/json {"a":1}')
	})

	await t.test('an update', { skip: process.platform == 'win32' }, async (t) => {
		const asset = `lync-99.0.0-${process.platform == 'darwin' ? 'macos' : 'linux'}-${os.arch()}.zip`
		let count = 0

		/** Starts a program that updates itself to version 99.0.0, for which there is `newProgram`, and then does its work. */
		async function start(newProgram, { tag = '99.0.0', settings, prepare, onOutput = () => {} } = {}) {
			publish('acme/lync', tag, {}, { [asset.replace('99.0.0', tag)]: zip({ lync: newProgram }) })
			const home = path.join(folder, `install-${++count}`)
			write(home + '/lync-config.json', JSON.stringify({ AutoUpdate_Repo: 'acme/lync', ...settings }))
			write(home + '/main.js', `(${redirectRequests})(${server.address().port})
				Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(home + '/lync')} })
				require(${JSON.stringify(path.resolve(__dirname, '../updater.js'))}).updateLync().then(() => console.log('old version:', process.argv[2]))`)
			write(home + '/lync', `#!/bin/sh\nexec "${NODE}" "${home}/main.js" "$@"\n`)
			fs.chmodSync(home + '/lync', 0o755)
			if (prepare) prepare(home)
			const child = spawn(home + '/lync', [ 'work' ])
			let output = ''
			for (const stream of [ child.stdout, child.stderr ]) stream.on('data', (part) => {
				output += part
				onOutput(output, child)
			})
			const code = await new Promise(resolve => child.on('close', resolve))
			return {
				code, output,
				isNew: read(home + '/lync') == newProgram,
				isNoted: read(home + '/lync-config.json').includes('AutoUpdate_LatestId'),
				files: fs.readdirSync(home).filter(name => ![ 'lync', 'lync-config.json', 'main.js' ].includes(name))
			}
		}

		await t.test('runs in place of the old version, which ends with its exit code', async () => {
			const { output, ...result } = await start('#!/bin/sh\n[ "$1" = help ] && exit 0\necho "new version: $1"\nexit 3\n')
			assert.deepEqual(result, { code: 3, isNew: true, isNoted: true, files: [ 'lync.temp' ] })
			assert.match(output, /new version: work/)
			assert.doesNotMatch(output, /old version:/)
		})

		await t.test('gets the signals', async () => {
			const { code } = await start('#!/bin/sh\n[ "$1" = help ] && exit 0\ntrap "exit 9" TERM\necho ready\nwhile :; do sleep 0.05; done\n', {
				onOutput: (output, child) => output.includes('ready') && child.kill('SIGTERM')
			})
			assert.equal(code, 9)
		})

		await t.test('is not installed when it does not start, or when the old program cannot be moved', async () => {
			for (const [ program, options ] of [ [ '#!/bin/sh\nexit 1\n' ], [ 'no program' ], [ '#!/bin/sh\n', { prepare: home => write(home + '/lync.temp/in-the-way', '') } ] ]) {
				const { output, ...result } = await start(program, options)
				assert.deepEqual(result, { code: 0, isNew: false, isNoted: false, files: options ? [ 'lync.temp' ] : [] })
				assert.match(output, /Failed to update[^]*old version: work/)
			}
		})

		await t.test('is installed once, also by a second copy of Lync with the same settings', { skip: version.includes('-') }, async () => {
			const settings = { AutoUpdate_LatestId: 1 } // The number of every release here
			assert.equal((await start('#!/bin/sh\n', { settings })).isNew, true)
			assert.equal((await start('#!/bin/sh\n', { tag: version + '.1' })).isNew, true)
			assert.equal((await start('#!/bin/sh\n', { tag: version + '.1', settings })).isNew, false)
		})

		await t.test('has to be newer', async () => {
			for (const tag of [ '0.31.3', version, 'alpha24' ]) {
				const { output, ...result } = await start('#!/bin/sh\n', { tag })
				assert.deepEqual(result, { code: 0, isNew: false, isNoted: false, files: [] })
				assert.doesNotMatch(output, /Failed/)
			}
		})
	})

	server.close()
	server.closeAllConnections()
	process.chdir(os.tmpdir())
	fs.rmSync(folder, { force: true, recursive: true })
})
