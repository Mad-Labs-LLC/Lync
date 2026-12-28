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
const fs = require('fs')
const process = require('process')

const picomatch = require('picomatch')

const { joinPath, leadsBack } = require('./mapper.js')
const { red, yellow, green, fileError } = require('./output.js')

// What is kept of the output of a command, for the case that it fails
const MAX_OUTPUT = 2000
const MAX_OUTPUT_LINES = 10

/**
 * Lists the files and folders that a job waits for. Folders in which nothing can match are not entered, because a project folder may hold far
 * more than the game.
 * @param {string} globPath
 * @returns {Map<string, string>} By path: 'folder', or for a file a stamp that changes with it
 */
function listMatches(globPath) {
	const matches = new Map()
	const pattern = globPath.replace(/^(\.?\/)+/, '')
	if (pattern == '') return matches

	const isMatch = picomatch(pattern)
	const { base, glob, negated } = picomatch.scan(pattern, { unescape: true })
	const maxDepth = negated || glob.includes('**') ? Infinity : glob.split('/').filter(part => part != '').length
	const canBeHidden = /(^|[/{(,|])\./.test(glob)

	const visit = (localPath, openFolders, isLink) => {
		try {
			const stats = fs.statSync(localPath)
			const isFolder = stats.isDirectory()
			if (isFolder && isLink && leadsBack(localPath, openFolders)) return
			if (localPath != '.' && isMatch(localPath)) matches.set(localPath, isFolder ? 'folder' : `${stats.mtimeMs}:${stats.size}`)
			if (!isFolder || openFolders.length >= maxDepth) return
			for (const file of fs.readdirSync(localPath, { withFileTypes: true })) {
				const filePath = joinPath(localPath, file.name)
				if (file.name == '.git' || file.name.startsWith('.') && !canBeHidden) continue
				if (filePath == 'sourcemap.json') continue // Written by Lync itself after most changes
				if (file.isFile() && !isMatch(filePath)) continue
				visit(filePath, [ ...openFolders, localPath ], file.isSymbolicLink())
			}
		} catch (err) {
			// It is gone, or it cannot be read, so there is nothing to wait for
		}
	}
	visit(negated || base == '' ? '.' : base.replace(/\/$/, ''), [], false)
	return matches
}

/**
 * @param {Map<string, string>} before From listMatches
 * @param {Map<string, string>} after
 * @returns {Set<string>} What has happened, in the words that jobs use
 */
function eventsBetween(before, after) {
	const events = new Set()
	for (const [ localPath, stamp ] of after) {
		if (!before.has(localPath)) events.add(stamp == 'folder' ? 'addDir' : 'add')
		else if (before.get(localPath) != stamp) events.add('change')
	}
	for (const [ localPath, stamp ] of before) {
		if (!after.has(localPath)) events.add(stamp == 'folder' ? 'unlinkDir' : 'unlink')
	}
	return events
}

/**
 * Runs the commands of a project when something happens to the files they wait for.
 * @param {Object} options
 * @param {Object} options.commands The command line for each command name, from the settings
 * @param {string} options.configPath The settings file, to name it when a command is missing there
 * @returns {{ check: function(Object[]?): void, stop: function(): void }} `check` takes the `jobs` of the project file. The first call starts
 * those that run on start, and every later one those for whose files something has happened since the last call. `stop` ends all commands
 */
function createJobs({ commands, configPath }) {
	const running = new Map() // By the JSON of the job
	let lastMatches; // Likewise

	/**
	 * Starts the command of a job. While it is running already, it is only noted that it has to run once more.
	 * @param {Object} job
	 */
	function run(job) {
		const key = JSON.stringify(job)
		if (running.has(key)) {
			running.get(key).isDue = true
			return
		}
		console.log('Running job command', green(job.commandName))
		if (!(job.commandName in commands)) {
			console.error(fileError(configPath), yellow('Missing job command'), green(job.commandName))
			return
		}

		// The packaged program marks every command it starts, and a Lync with that mark takes its first argument for a script to run
		const unmark = process.platform == 'win32' ? 'set "PKG_EXECPATH=" & ' : 'unset PKG_EXECPATH; '
		const child = spawn(unmark + commands[job.commandName], [], {
			stdio: [ 'ignore', 'pipe', 'pipe' ],
			detached: true,
			shell: true,
			windowsHide: true
		})
		const state = { child, isDue: false }
		running.set(key, state)

		let output = ''
		for (const stream of [ child.stdout, child.stderr ]) {
			stream?.on('error', () => {}) // The child itself says why it could not start
			stream?.setEncoding('utf8').on('data', (text) => {
				output = (output + text).slice(-MAX_OUTPUT)
			})
		}

		const finish = (failure) => {
			if (!running.delete(key)) return
			if (failure) {
				const lines = output.split(/[\r\n]+/).filter(line => line.trim() != '').slice(-MAX_OUTPUT_LINES)
				console.error([ `${red('Job command')} ${green(job.commandName)} ${red(`failed (${failure})`)}`, ...lines ].join('\n    '))
			}
			if (state.isDue) run(job)
		}
		child.on('error', err => finish(err.message))
		// Not on 'close', which waits for programs that the command has left behind. What it has printed last arrives within the pause.
		child.on('exit', (code, signal) => setTimeout(finish, 100, code != 0 && (signal || `exit code ${code}`)))
	}

	function check(jobs = []) {
		const matches = new Map()
		for (const job of jobs) {
			const key = JSON.stringify(job)
			const before = lastMatches?.get(key)
			const after = listMatches(job.globPath)
			matches.set(key, after)
			const events = before ? eventsBetween(before, after) : !lastMatches && after.size > 0 ? new Set([ 'start' ]) : new Set()
			if (job.on.some(event => events.has(event))) run(job)
		}
		lastMatches = matches
	}

	function stop() {
		for (const { child } of running.values()) {
			try {
				if (process.platform == 'win32') spawnSync('taskkill', [ '/pid', child.pid, '/T', '/F' ], { stdio: 'ignore', windowsHide: true })
				else process.kill(-child.pid) // The minus stands for everything it has started as well
			} catch (err) {
				// It has just ended by itself
			}
		}
		running.clear()
	}

	return { check, stop }
}

module.exports = { createJobs }
