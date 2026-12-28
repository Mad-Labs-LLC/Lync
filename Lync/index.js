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
const VERSION = 'Alpha 32'

const process = require('process')

if (!process.pkg) {
	console.error('Lync only runs as the packaged program. Compile it with Compile_Lync_Mac.sh or Compile_Lync.bat')
	process.exit(1)
}

const { execSync, spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const { BUILD_EXTENSIONS, build } = require('./build.js')
const { CONFIG, CONFIG_ERROR, CONFIG_PATH, DEFAULTS, PLATFORM, createConfig } = require('./config.js')
const { createConflicts } = require('./conflicts.js')
const { fetchSources } = require('./fetch.js')
const { replaceFile } = require('./files.js')
const { createGit } = require('./git.js')
const { createLive } = require('./live.js')
const { createMapper } = require('./mapper.js')
const { red, yellow, green, cyan } = require('./output.js')
const { version } = require('./package.json')
const { resolvePackage } = require('./packages.js')
const { createServer } = require('./server.js')
const { updateLync } = require('./updater.js')

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Args
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const VERSION_TEXT = `${VERSION} (${version})`

/**
 * @param {string?} err
 * @returns {never}
 */
function argHelp(err) {
	if (err) console.error(red('Argument error:'), yellow(err) + '\n')
	console.log(`┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
┃ LYNC HELP                  Displays the list of available arguments.               ┃
┃      --VERSION             Displays the version of Lync.                           ┃
┃      CONFIG                Lists the settings and opens the settings file.         ┃
┃      SERVE ${cyan('project.json', true)}?   Syncs the project.                                      ┃
┃      OPEN  ${cyan('project.json', true)}?   Opens the place in Roblox Studio and syncs the project. ┃
┃      BUILD ${cyan('project.json', true)}? ${cyan('output', true)}?   Builds the project to a place or model file.    ┃
┃      FETCH ${cyan('project.json', true)}?   Downloads the list of sources in the project file.      ┃
┣╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍╍┫
┃ ${cyan('project.json', true)}?   The project file to read from and serve.                           ┃
┃ ${cyan('output', true)}?         The file BUILD writes; .rbxl, .rbxlx, .rbxm, or .rbxmx.            ┃
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
`)
	process.exit(err && -1 || 0)
}
const ARGS = process.argv.slice(2)
const MODE = (ARGS[0] || 'help').toLowerCase()
if ([ 'help', '--help', '-h' ].includes(MODE)) argHelp()
if ([ 'version', '--version', '-v' ].includes(MODE)) {
	console.log(VERSION_TEXT)
	process.exit(0)
}
if (![ 'config', 'serve', 'open', 'build', 'fetch' ].includes(MODE)) argHelp('Mode must be HELP, CONFIG, SERVE, OPEN, BUILD, or FETCH')
if (MODE == 'open' && PLATFORM == 'linux') argHelp('Cannot use OPEN mode on Linux')
let projectJsonArg = ARGS[1]
let buildOutputArg = ARGS[2]
// BUILD takes an optional output file after the project file; a project file is never named like one, so `lync build out.rbxl` works too
if (MODE == 'build' && projectJsonArg && BUILD_EXTENSIONS.includes(path.extname(projectJsonArg).toLowerCase())) {
	buildOutputArg = projectJsonArg
	projectJsonArg = undefined
}
// Resolve now, before Lync moves into the project folder, so a relative output lands where the command was run, as with Rojo
if (buildOutputArg) buildOutputArg = path.resolve(buildOutputArg)
let PROJECT_JSON = projectJsonArg && projectJsonArg.replace(/\\/g, '/') || 'default.project.json'
// A project folder stands for the default.project.json inside it, as with Rojo
if (fs.existsSync(PROJECT_JSON) && fs.statSync(PROJECT_JSON).isDirectory()) PROJECT_JSON = PROJECT_JSON.replace(/\/+$/, '') + '/default.project.json'

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Helpers
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Ends Lync because something is wrong.
 * @param {...any} reason
 * @returns {never}
 */
function terminate(...reason) {
	console.error(red('Terminated:'), ...reason)
	process.exit(1)
}

/**
 * Lists the settings and opens the settings file in the program that the system uses for it.
 */
function openConfig() {
	createConfig()
	console.log('Settings file:', cyan(CONFIG_PATH))
	if (CONFIG_ERROR) console.error(yellow('Lync cannot read it:'), yellow(CONFIG_ERROR))
	console.log('A setting that is not in the file has its default value. These are all settings with their default values:')
	console.log(JSON.stringify(DEFAULTS, null, '\t'))
	const opener = { windows: '', macos: 'open -n ', linux: 'xdg-open ' }[PLATFORM]
	spawn(`${opener}"${CONFIG_PATH}"`, [], { stdio: 'ignore', detached: true, shell: true, windowsHide: true }).on('exit', (code) => {
		if (code != 0) terminate(yellow('The settings file could not be opened. Open it in a text editor'))
		process.exit(0)
	})
	setTimeout(() => process.exit(0), 2000) // Some editors only return when the file is closed again
}

/**
 * Puts the plugin that belongs to this version into Studio's plugins folder.
 */
function installPlugin() {
	const pluginsPath = path.resolve(CONFIG.Path_RobloxPlugins.replace('%LOCALAPPDATA%', () => process.env.LOCALAPPDATA).replace('$HOME', () => os.homedir()))
	const pluginPath = path.join(pluginsPath, 'Lync.rbxm')
	const plugin = fs.readFileSync(path.resolve(__dirname, 'Plugin.rbxm'))
	try {
		if (fs.existsSync(pluginPath) && plugin.equals(fs.readFileSync(pluginPath))) return
		if (CONFIG.Debug) console.log('Writing the plugin to', cyan(pluginPath))
		fs.mkdirSync(pluginsPath, { recursive: true })
		replaceFile(pluginPath, plugin)
	} catch (err) {
		terminate(yellow(`Could not put the plugin into Studio's plugins folder: ${err.message}. The folder is set as`), green('Path_RobloxPlugins'), yellow('in'), cyan(CONFIG_PATH))
	}
}

/**
 * Opens the project's place in Studio.
 * @param {Object} project
 */
function openPlace(project) {
	try {
		execSync(`${PLATFORM == 'windows' ? 'start' : 'open'} roblox-studio://launchmode/:edit+task:EditPlace+universeId:${project.experienceId}+placeId:${project.placeId}`)
	} catch (err) {
		console.error(red('Could not open the place in Studio:'), yellow(err.message))
	}
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Main
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

// A signal ends Lync like any other reason, so that modules can clean up in process.on('exit')
for (const signal of [ 'SIGINT', 'SIGTERM', 'SIGHUP' ]) process.on(signal, (_name, number) => process.exit(128 + number))

// Lync always ends with process.exit. When Node has nothing left to do before that, something was never answered, and that is no success
process.on('beforeExit', () => terminate(yellow('Lync bug: It stopped in the middle of its work')))

async function main() {
	if (MODE == 'config') {
		openConfig()
		return
	}
	if (CONFIG_ERROR) terminate(yellow('Correct the settings file'), cyan(CONFIG_PATH) + yellow(':'), yellow(CONFIG_ERROR))
	createConfig()
	for (const key in CONFIG) if (!(key in DEFAULTS)) console.error(yellow('Unknown setting'), green(key), yellow('in'), cyan(CONFIG_PATH))
	if ((MODE == 'serve' || MODE == 'open') && CONFIG.Path_RobloxPlugins == '') {
		terminate(yellow('Lync does not know where the plugins folder of Roblox Studio is. Set'), green('Path_RobloxPlugins'), yellow('in'), cyan(CONFIG_PATH))
	}

	if (MODE != 'fetch') {
		console.log('Lync', VERSION_TEXT)
		if (CONFIG.AutoUpdate) await updateLync()
	}

	console.log('Path:', cyan(process.cwd()))
	console.log('Args:', ARGS)

	// Read the project file
	if (!fs.existsSync(PROJECT_JSON)) terminate(yellow('Project'), cyan(PROJECT_JSON), yellow('does not exist'))
	process.chdir(path.dirname(PROJECT_JSON))
	const projectFile = path.basename(PROJECT_JSON) // every later path is relative to the project folder
	const mapper = createMapper({ projectFile, resolvePackage })
	const project = mapper.readProject()
	if (!project) terminate(yellow('Project'), cyan(PROJECT_JSON), yellow('is invalid'))

	// Download sources
	if (MODE == 'fetch') process.exit(await fetchSources(project) ? 0 : 1)

	const live = createLive({
		mapper,
		version: VERSION,
		projectFile,
		mode: MODE,
		debug: CONFIG.Debug,
		sourcemap: CONFIG.GenerateSourcemap,
		jobCommands: CONFIG.JobCommands,
		configPath: CONFIG_PATH
	})
	process.on('exit', live.stop)

	// Build. Only the local Lune process talks to this server, so it takes any free port rather than collide with a SERVE of the same project
	if (MODE == 'build') {
		const mapping = await live.refresh()
		console.log()
		const server = createServer({ live, mode: MODE, configPath: CONFIG_PATH })
		const port = await server.listen(0, '127.0.0.1')
		server.setReady()
		process.exit(await build({ port, mapping, project, outputArg: buildOutputArg }))
	}

	// Sync. The port comes first: when another program has it, Lync must end before it has changed anything
	const git = createGit({ folder: process.cwd(), checkSeconds: CONFIG.GitCheckSeconds, token: CONFIG.GithubAccessToken })
	process.on('exit', git.stop)
	const server = createServer({ live, git, conflicts: createConflicts({ git, live }), mode: MODE, configPath: CONFIG_PATH })
	try {
		await server.listen(project.port, CONFIG.BindHost)
	} catch (err) {
		terminate(yellow(err.message))
	}
	await live.refresh()
	// Otherwise Studio gets a map without git first, and takes a conflict for one that is gone. But a git that hangs must not keep people from their work
	await Promise.race([ git.refresh(), new Promise(resolve => setTimeout(resolve, 10000)) ])
	console.log()
	installPlugin()
	live.start()
	git.start()
	server.setReady()
	console.log(`Serving ${green(live.info().Name)} on port ${yellow(project.port)}`)
	if (MODE == 'open') openPlace(project)
}

// An error with a code comes from the system and says what is wrong. Any other one is a bug, and then the place in the code helps
main().catch(err => terminate(err.code ? yellow(err.message) : err))
