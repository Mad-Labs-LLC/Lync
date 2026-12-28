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

const { createJobs } = require('./jobs.js')
const { classNameOf, normalizeLocalPath, spelledAsOnDisk } = require('./mapper.js')
const { red, yellow, green, cyan } = require('./output.js')
const { generateSourcemap, sourcemapPartOf } = require('./sourcemap/sourcemap.js')

const POLL_INTERVAL = 500
const QUIET_INTERVAL = 1000
const QUIET_AFTER = 5 * 60 * 1000
const MAX_PAUSE = 10000
const SETTLE_INTERVAL = 120
const SETTLE_LIMIT = 5000
const SOURCEMAP_DELAY = 600 // Longer than clients wait between two questions for changes, because writing it keeps them waiting
const MAX_PRINTED_FILES = 30

/**
 * @typedef {Object} Live
 * @property {string} sessionId Changes with every start of Lync
 * @property {string} projectId The same for the same project file on this computer
 * @property {function(): Promise<Object>} refresh Brings the map up to date with the disk and returns the mapping, see mapper.js. The
 * functions below may only be called after the first refresh
 * @property {function(): Object} info What a client has to know about the project and this server
 * @property {function(): Object} tree Every entry, for a client that builds all of it
 * @property {function(): number} revision Goes up with every change
 * @property {function(number): Object} changesSince The entries that changed after a revision, `false` for removed ones
 * @property {function(number): (Object | undefined)} collisionGroupsSince The collision groups, if they changed after a revision
 * @property {function(string): (string | undefined)} fileOf The path of a file as the map knows it, if the map refers to that file
 * @property {function(string): boolean} isIgnored Whether the project leaves out a file, which need not exist
 * @property {function(string, string): void} checkSent Called with every file that a client gets, and the hash of what it gets
 * @property {function(): void} start Follows changes on disk from now on
 * @property {function(): void} stop Called when Lync ends, so it cannot wait for anything
 */

/**
 * @typedef {Object} Snapshot The project as it was on disk at one time
 * @property {Object?} mapping From mapper.js
 * @property {Object?} collisionGroups Those of the mapping, complete
 * @property {Map<string, string>?} entries The JSON of every map entry, to compare them
 * @property {string?} rest The JSON of what else can change
 * @property {(string | Error)?} failure Why there is no mapping
 */

/**
 * @param {Snapshot} a
 * @param {Snapshot} b
 * @returns {boolean}
 */
function isSame(a, b) {
	if (a.failure || b.failure) return String(a.failure) == String(b.failure)
	if (a.rest != b.rest || a.entries.size != b.entries.size) return false
	for (const [ key, json ] of a.entries) if (b.entries.get(key) != json) return false
	return true
}

/**
 * @param {Object?} before A map entry
 * @param {Object?} after What it has become
 * @returns {boolean} Whether a client makes a new instance of it, which starts empty
 */
function isReplaced(before, after) {
	if (!before || !after) return false
	const className = classNameOf(after)
	return classNameOf(before) != className || className == undefined && (before.Hash != after.Hash || before.Stamp != after.Stamp)
}

/**
 * @param {Snapshot} before
 * @param {Snapshot} after
 * @returns {Set<string>} The keys of all entries that clients have to look at
 */
function changedKeys(before, after) {
	const changed = new Set()
	for (const key of before.entries.keys()) if (!after.entries.has(key)) changed.add(key)
	for (const [ key, json ] of after.entries) if (before.entries.get(key) != json) changed.add(key)
	for (const key of [ ...changed ]) {
		if (!isReplaced(before.mapping.tree[key], after.mapping.tree[key])) continue
		for (const otherKey of after.entries.keys()) if (otherKey.startsWith(key + '/')) changed.add(otherKey)
	}
	return changed
}

/**
 * Groups collide unless the file says otherwise. Clients compare every pair, so the pairs that the file leaves out are filled in.
 * @param {Object<string, Object<string, boolean>>?} groups
 * @returns {Object<string, Object<string, boolean>> | undefined}
 */
function completeCollisionGroups(groups) {
	if (!groups) return
	const names = new Set([ ...Object.keys(groups), ...Object.values(groups).flatMap(pairs => Object.keys(pairs)), 'Default' ])
	const complete = {}
	for (const name of names) {
		complete[name] = {}
		for (const otherName of names) complete[name][otherName] = groups[name]?.[otherName] !== false && groups[otherName]?.[name] !== false
	}
	return complete
}

/**
 * Prints which files were deleted (D), added (A) and modified (M), and what is wrong now that was not before.
 * @param {Object} before A mapping
 * @param {Object} after
 */
function printChanges(before, after) {
	const lines = []
	for (const localPath of before.hashes.keys()) {
		if (!after.hashes.has(localPath)) lines.push(`${fs.existsSync(localPath) ? 'Not used any more:' : 'D'} ${cyan(localPath)}`)
	}
	for (const [ localPath, hash ] of after.hashes) {
		if (!before.hashes.has(localPath)) lines.push(`A ${cyan(localPath)}`)
		else if (before.hashes.get(localPath) != hash) lines.push(`M ${cyan(localPath)}`)
	}
	for (const line of lines.slice(0, MAX_PRINTED_FILES)) console.log(line)
	if (lines.length > MAX_PRINTED_FILES) console.log(`. . . and ${lines.length - MAX_PRINTED_FILES} more files`)

	const knownMessages = new Set(before.problems.map(({ message }) => message))
	for (const { message } of after.problems) if (!knownMessages.has(message)) console.error(message)
}

/**
 * @param {Object} before A mapping
 * @param {Object} after
 * @param {Set<string>} changed The keys of the changed entries
 * @returns {boolean} Whether sourcemap.json has to be written again
 */
function sourcemapDiffers(before, after, changed) {
	const partOf = ({ tree }, key) => tree[key] && sourcemapPartOf(tree[key])
	return [ ...changed ].some(key => partOf(before, key) != partOf(after, key)) || JSON.stringify(before.project.sourcemapEnabled) != JSON.stringify(after.project.sourcemapEnabled)
}

/**
 * Keeps the map of a project current while clients are connected. This is all the HTTP server knows about the project.
 *
 * The project is mapped from disk again and again, and the results are compared. So whatever happens on disk, clients end up with what they
 * would get from a server that was just started. File system events would come sooner, but they differ between systems and can get lost.
 * @param {Object} options
 * @param {Object} options.mapper From createMapper
 * @param {string} options.version
 * @param {string} options.projectFile The name of the project file
 * @param {string} options.mode 'serve', 'open', or 'build'
 * @param {boolean} options.debug
 * @param {boolean} options.sourcemap Whether to write sourcemap.json. A build leaves one that is there alone, because it may be of another
 * project
 * @param {Object} options.jobCommands The command line for each job command name, from the settings
 * @param {string} options.configPath The settings file, to name it in messages
 * @returns {Live}
 */
function createLive({ mapper, version, projectFile, mode, debug, sourcemap, jobCommands, configPath }) {
	const sessionId = crypto.randomUUID()
	const projectId = crypto.createHash('sha1').update(spelledAsOnDisk(fs.realpathSync(projectFile))).digest('hex').slice(0, 16)
	const jobs = createJobs({ commands: jobCommands, configPath })

	const writesSourcemap = sourcemap && (mode != 'build' || !fs.existsSync('sourcemap.json'))

	let first; // The mapping Lync has started with
	let current; // The snapshot that clients know
	let lastFailure;
	let lastChangeTime = -Infinity
	let mappingTime = 0

	// Every client keeps its own place in these changes. One window polling must never drain another window's edits.
	const changeRevisions = new Map()
	const sentOtherwise = new Set() // Files that were not what the map says when a client got them
	let revision = 0
	let collisionGroupsRevision = 0

	let activeRefresh;
	let nextRefresh;
	let pollTimer;
	let sourcemapTimer;

	/**
	 * @returns {Promise<Snapshot>}
	 */
	async function takeSnapshot() {
		const startTime = performance.now() // Unlike the time of day, nobody can set this back
		try {
			const mapping = await mapper.map()
			if (!mapping) return { failure: `The project file '${projectFile}' is missing. Lync keeps what it has until the file is back` }
			const collisionGroups = completeCollisionGroups(mapping.collisionGroups)
			const entries = new Map(Object.entries(mapping.tree).map(([ key, entry ]) => [ key, JSON.stringify(entry) ]))
			return { mapping, collisionGroups, entries, rest: JSON.stringify([ mapping.project, collisionGroups, mapping.problems ]) }
		} catch (err) {
			return { failure: err }
		} finally {
			mappingTime = performance.now() - startTime
		}
	}

	function writeSourcemap() {
		sourcemapTimer = undefined
		return generateSourcemap(projectFile, current.mapping)
	}

	/**
	 * @param {Iterable<string>} keys
	 */
	function printEntries(keys) {
		for (const key of keys) {
			const { Type = 'nothing', Path = '' } = current.mapping.tree[key] || {}
			console.log('Mapping', Type, green(key), '->', cyan(Path))
		}
	}

	/**
	 * Takes over the snapshot that Lync starts with.
	 * @param {Snapshot} snapshot
	 */
	function begin(snapshot) {
		if (snapshot.failure) throw typeof snapshot.failure == 'string' ? new Error(snapshot.failure) : snapshot.failure
		first = snapshot.mapping
		current = snapshot
		for (const { message } of first.problems) console.error(message)
		if (debug) printEntries(current.entries.keys())
		if (writesSourcemap) {
			const startTime = Date.now()
			console.log('Generating', cyan('sourcemap.json'), '. . .')
			if (writeSourcemap()) console.log('Generated', cyan('sourcemap.json'), 'in', (Date.now() - startTime) / 1000, 'seconds')
		}
	}

	/**
	 * Takes over a snapshot that differs from the current one, and records the changes for the clients.
	 * @param {Snapshot} snapshot
	 */
	function apply(snapshot) {
		const { mapping: before, collisionGroups: collisionGroupsBefore } = current
		const { mapping: after, collisionGroups } = snapshot
		const changed = changedKeys(current, snapshot)
		const collisionGroupsHaveChanged = before.collisionGroupsFile != after.collisionGroupsFile || JSON.stringify(collisionGroupsBefore) != JSON.stringify(collisionGroups)
		current = snapshot
		lastChangeTime = performance.now()

		if (changed.size > 0 || collisionGroupsHaveChanged) revision++
		if (collisionGroupsHaveChanged) collisionGroupsRevision = revision
		for (const key of changed) changeRevisions.set(key, revision)

		printChanges(before, after)
		if (debug) printEntries(changed)
		for (const key of [ 'name', 'port', 'experienceId', 'placeId' ]) {
			if (after.project[key] != before.project[key] && after.project[key] != first.project[key]) console.log(yellow('Restart Lync to use the new'), green(key), yellow('in'), cyan(projectFile))
		}
		if (writesSourcemap && !sourcemapTimer && sourcemapDiffers(before, after, changed)) sourcemapTimer = setTimeout(writeSourcemap, SOURCEMAP_DELAY)
	}

	/**
	 * For a moment a file can be something else than the map says, for example while git changes branches there and back. A client that got it at
	 * that moment has to ask again, although nothing has changed on disk in the end. This has to wait until the project could be mapped, because
	 * before that, asking again leads to the same.
	 */
	function sendAgain() {
		if (sentOtherwise.size == 0) return
		const { tree } = current.mapping
		revision++
		for (const key in tree) {
			if (sentOtherwise.has(tree[key].Path) || sentOtherwise.has(tree[key].TerrainRegion?.[0])) changeRevisions.set(key, revision)
		}
		sentOtherwise.clear()
	}

	/**
	 * Maps the project and takes over what has changed. That happens only when two runs in a row agree, or after a while, so that a branch switch
	 * or an editor that saves in steps arrives in one piece.
	 * @returns {Promise<Object>} The mapping
	 */
	async function update() {
		let snapshot = await takeSnapshot()
		if (!current) {
			begin(snapshot)
			return first
		}
		const giveUpTime = performance.now() + SETTLE_LIMIT
		while (!isSame(snapshot, current) && performance.now() < giveUpTime) {
			await new Promise(resolve => setTimeout(resolve, SETTLE_INTERVAL))
			const lastSnapshot = snapshot
			snapshot = await takeSnapshot()
			if (isSame(snapshot, lastSnapshot)) break
		}

		if (snapshot.failure) {
			if (String(snapshot.failure) != String(lastFailure)) console.error(red('Sync error:'), typeof snapshot.failure == 'string' ? yellow(snapshot.failure) : snapshot.failure)
		} else {
			if (!isSame(snapshot, current)) apply(snapshot)
			sendAgain()
		}
		lastFailure = snapshot.failure
		return current.mapping
	}

	function refresh() {
		if (!activeRefresh) {
			activeRefresh = update().finally(() => {
				activeRefresh = undefined
			})
			return activeRefresh
		}
		// The run that is going on may have looked at the disk before the change that this call is about
		if (!nextRefresh) {
			nextRefresh = activeRefresh.catch(() => {}).then(() => {
				nextRefresh = undefined
				return refresh()
			})
		}
		return nextRefresh
	}

	function info() {
		return {
			Version: version,
			Name: first.info.Name,
			SessionId: sessionId,
			ProjectId: projectId,
			Revision: revision,
			ExperienceId: first.info.ExperienceId,
			PlaceId: first.info.PlaceId,
			Debug: debug,
			CollisionGroupsFile: current.mapping.collisionGroupsFile,
			CollisionGroups: current.collisionGroups
		}
	}

	function tree() {
		return current.mapping.tree
	}

	function changesSince(since) {
		const changes = {}
		for (const [ key, changeRevision ] of changeRevisions) {
			if (changeRevision > since) changes[key] = current.mapping.tree[key] ?? false
		}
		return changes
	}

	function collisionGroupsSince(since) {
		if (collisionGroupsRevision > since) return current.collisionGroups
	}

	function fileOf(localPath) {
		return [ localPath, normalizeLocalPath(localPath) ].find(candidate => current.mapping.files.has(candidate))
	}

	function checkSent(localPath, hash) {
		const { hashes } = current.mapping
		if (hashes.has(localPath) && hashes.get(localPath) != hash) sentOtherwise.add(localPath)
	}

	/**
	 * Looks for changes, and again after a while. The pause is much longer than the work, so that large projects do not keep the computer busy, and
	 * still longer when nobody has changed anything for some minutes, but not so long that the next change would seem to get stuck. It has a limit,
	 * because the work can seem to have taken hours when the computer slept in the middle of it.
	 */
	async function poll() {
		let jobsTime = 0
		try {
			await refresh()
			const startTime = performance.now()
			jobs.check(current.mapping.project.jobs)
			jobsTime = performance.now() - startTime
		} catch (err) {
			console.error(red('Sync error:'), err)
		}
		const workTime = mappingTime + jobsTime
		const isQuiet = performance.now() - lastChangeTime > QUIET_AFTER
		const interval = Math.max(POLL_INTERVAL, workTime * 10, isQuiet ? Math.min(workTime * 30, QUIET_INTERVAL) : 0)
		if (pollTimer) pollTimer = setTimeout(poll, Math.min(interval - workTime, MAX_PAUSE))
	}

	function start() {
		jobs.check(current.mapping.project.jobs)
		pollTimer = setTimeout(poll, POLL_INTERVAL)
	}

	function stop() {
		clearTimeout(pollTimer)
		clearTimeout(sourcemapTimer)
		pollTimer = undefined
		jobs.stop()
	}

	return { sessionId, projectId, refresh, info, tree, revision: () => revision, changesSince, collisionGroupsSince, fileOf, isIgnored: mapper.isIgnored, checkSent, start, stop }
}

module.exports = { completeCollisionGroups, createLive }
