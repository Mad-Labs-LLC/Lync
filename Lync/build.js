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
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')

const { CONFIG, CONFIG_PATH, PLATFORM } = require('./config.js')
const { replaceFile } = require('./files.js')
const { completeCollisionGroups } = require('./live.js')
const { red, yellow, green, cyan } = require('./output.js')

const BUILD_EXTENSIONS = ['.rbxl', '.rbxlx', '.rbxm', '.rbxmx']

/**
 * Copies a file in pieces, because Node reads no more than 2 GiB at once, and an XML place can be larger. A file that is there already keeps its
 * mode, which fs.copyFileSync would change.
 * @param {string} source
 * @param {string} target
 */
function copyFile(source, target) {
	const file = fs.openSync(source)
	try {
		const piece = Buffer.allocUnsafe(1 << 24)
		fs.writeFileSync(target, '')
		for (let length; (length = fs.readSync(file, piece)) > 0;) fs.appendFileSync(target, piece.subarray(0, length))
	} finally {
		fs.closeSync(file)
	}
}

/**
 * Builds the mapped project to a place or model file. The plugin's own build functions run inside Lune against a blank DataModel and
 * get every file from this server, so a build takes the same path as a Studio sync; Lune then serializes the DataModel with the
 * rbx-dom serializer Rojo uses. The output is only replaced when there was no error.
 * @param {Object} options
 * @param {number} options.port Where the server answers, on 127.0.0.1
 * @param {Object} options.mapping From mapper.js
 * @param {Object} options.project The validated project file
 * @param {string?} options.outputArg The output file from the command line
 * @returns {Promise<number>} The exit code for Lync: 0 when the file was written without errors
 */
async function build({ port, mapping, project, outputArg }) {
	const outputPath = path.resolve(outputArg || project.build || mapping.info.Name + '.rbxl')
	const outputExt = path.parse(outputPath).ext.toLowerCase()
	if (!BUILD_EXTENSIONS.includes(outputExt)) {
		console.error(red('Build error:'), yellow('Output file must end in .rbxl, .rbxlx, .rbxm, or .rbxmx:'), cyan(outputPath))
		return 1
	}

	// What could not be mapped would be missing in the file
	const fatalProblems = mapping.problems.filter(problem => problem.fatal)
	if (fatalProblems.length > 0) {
		console.error(red('Build failed:'), yellow(`The project has ${fatalProblems.length} problem(s), see above; no file was written`))
		return 1
	}

	// Extract the plugin's build functions. Lune before 0.11 does not know `const`, so it gets to see `local`
	const pluginSourcePath = path.resolve(__dirname, 'RobloxPluginSource/Plugin.luau')
	const pluginSource = fs.readFileSync(pluginSourcePath, { encoding: 'utf8' })
	const offlineStart = pluginSource.indexOf('--offline-start')
	const offlineEnd = pluginSource.indexOf('--offline-end')
	if (offlineStart == -1 || offlineEnd == -1) {
		console.error(red('Lync bug:'), yellow('Plugin source is missing the offline markers'), cyan(pluginSourcePath))
		return 1
	}
	const buildFunctions = pluginSource.slice(offlineStart + '--offline-start'.length, offlineEnd).replace(/^(\s*)const(\s)/gm, '$1local$2')

	const lunePath = PLATFORM == 'windows' && CONFIG.Path_Lune.replace('%LOCALAPPDATA%', process.env.LOCALAPPDATA)
		|| PLATFORM == 'macos' && CONFIG.Path_Lune.replace('$HOME', process.env.HOME)
		|| CONFIG.Path_Lune
	let buildDir;
	let lune;
	const cleanUp = () => {
		if (lune) lune.kill()
		if (buildDir && !CONFIG.Debug) fs.rmSync(buildDir, { force: true, recursive: true })
	}
	process.once('exit', cleanUp) // Lync can be stopped before Lune is done

	try {
		// Nobody should wait for a build that cannot be written
		if (fs.existsSync(outputPath)) {
			if (fs.statSync(outputPath).isDirectory()) throw new Error(`The output file cannot be written, because there is a folder with its name: ${outputPath}`)
			fs.accessSync(outputPath, fs.constants.W_OK)
		}

		// Write the build script and its inputs to a temporary folder, into which Lune writes the result
		const template = fs.readFileSync(path.resolve(__dirname, 'luneBuildTemplate.luau'), { encoding: 'utf8' })
		buildDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lync-build-'))
		const buildScriptPath = path.join(buildDir, 'build.luau')
		const buildConfigPath = path.join(buildDir, 'build.json')
		const resultPath = path.join(buildDir, 'result' + outputExt)
		fs.writeFileSync(buildScriptPath, template.replace('--lync-plugin-source', () => buildFunctions))
		fs.writeFileSync(buildConfigPath, JSON.stringify({
			Port: port,
			Output: resultPath,
			Format: outputExt.slice(1),
			Map: {
				info: { ...mapping.info, CollisionGroupsFile: mapping.collisionGroupsFile, CollisionGroups: completeCollisionGroups(mapping.collisionGroups) },
				tree: mapping.tree
			}
		}))
		if (CONFIG.Debug) console.log('Wrote build script to', cyan(buildDir))

		// Run Lune
		console.log('Building', cyan(outputPath), '. . .')
		const startTime = Date.now()
		lune = spawn(lunePath, ['run', buildScriptPath, buildConfigPath], {
			cwd: process.cwd(),
			stdio: 'inherit',
			windowsHide: true
		})
		const { err, status, signal } = await new Promise((resolve) => {
			lune.on('error', err => resolve({ err }))
			lune.on('close', (status, signal) => resolve({ status, signal }))
		})
		if (err) {
			console.error(red('Build error:'), yellow('Could not run Lune'), `(${cyan(lunePath, true)}):`, yellow(err.message))
			console.error(yellow('Install Lune (https://lune-org.github.io/docs) or set'), green('Path_Lune'), yellow('in'), cyan(CONFIG_PATH))
			return 1
		}
		if (status != 0) {
			console.error(red('Build failed'), yellow(`(Lune ${signal ? `was stopped by ${signal}` : `exited with status ${status}`})`))
			return status || 1
		}
		fs.mkdirSync(path.dirname(outputPath), { recursive: true })
		replaceFile(outputPath, filePath => copyFile(resultPath, filePath))
		console.log('Built', cyan(outputPath), 'in', (Date.now() - startTime) / 1000, 'seconds')
		return 0
	} catch (err) {
		console.error(red('Build error:'), yellow(err.message))
		return 1
	} finally {
		process.off('exit', cleanUp)
		cleanUp()
	}
}

module.exports = { BUILD_EXTENSIONS, build }
