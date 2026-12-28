// Makes real git repositories for the tests, far away from the settings of whoever runs them.
const { execFileSync, spawnSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-')))
process.on('exit', () => {
	process.chdir(os.tmpdir())
	fs.rmSync(home, { force: true, recursive: true, maxRetries: 3 })
})
Object.assign(process.env, { HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, 'gitconfig'), LC_ALL: 'C' })
fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[init]\n\tdefaultBranch = main\n[protocol "file"]\n\tallow = always\n[advice]\n\tmergeConflict = false\n')

let count = 0
let time = Math.floor(Date.now() / 1000) - 100000

const model = text => Buffer.from(`<roblox!\0${text}`)

/** A folder of its own, with functions that work in it. The folder of `clone` is a clone of `from`. */
function repository({ from, name = 'Me', email = 'me@example.com', args = [] } = {}) {
	const folder = path.join(home, `repository ${++count}`)
	if (from) execFileSync('git', [ 'clone', '-q', ...args, from, folder ])
	else execFileSync('git', [ 'init', '-q', ...args, folder ])
	return at(folder, { name, email })
}

function at(folder, { name, email } = {}) {
	const own = {
		folder,
		path: file => path.join(folder, file),
		/** @returns {string} What it prints. Fails like git does */
		git: (...args) => execFileSync('git', args, { cwd: folder, stdio: 'pipe', maxBuffer: 1e9 }).toString().trim(),
		/** For commands that stop with a conflict. */
		tryGit: (...args) => spawnSync('git', args, { cwd: folder }).status,
		/** Files by name; without contents they are deleted. */
		write(files) {
			for (const [ file, contents ] of Object.entries(files)) {
				fs.mkdirSync(path.dirname(own.path(file)), { recursive: true })
				if (contents == null) fs.rmSync(own.path(file), { recursive: true, force: true })
				else fs.writeFileSync(own.path(file), contents)
			}
		},
		read: file => fs.existsSync(own.path(file)) ? fs.readFileSync(own.path(file)).toString().replace('<roblox!\0', '') : undefined,
		/** Writes the files and commits them, a minute after the commit before, no matter in which repository that was. */
		commit(message, files = {}, author) {
			own.write(files)
			own.git('add', '-A')
			time += 60
			const env = { ...process.env, GIT_AUTHOR_DATE: `${time} +0000`, GIT_COMMITTER_DATE: `${time} +0000` }
			execFileSync('git', [ 'commit', '-q', '--allow-empty', '-m', message, ...author ? [ `--author=${author} <${author.toLowerCase()}@example.com>` ] : [] ], { cwd: folder, env, stdio: 'pipe' })
			return own.git('rev-parse', 'HEAD')
		}
	}
	if (name) own.git('config', 'user.name', name)
	if (email) own.git('config', 'user.email', email)
	return own
}

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

/** @returns {Promise<any>} What `func` returns as soon as it is true. After too long, whatever it returns then. */
async function until(func, milliseconds = 8000) {
	const giveUpTime = performance.now() + milliseconds
	for (;;) {
		const result = await func()
		if (result || performance.now() > giveUpTime) return result
		await sleep(20)
	}
}

module.exports = { at, home, model, repository, sleep, until }
