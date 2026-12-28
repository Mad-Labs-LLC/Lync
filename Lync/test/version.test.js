// The version stands in three places. The release job writes the tag of the release into package.json before it runs this.
const assert = require('assert/strict')
const fs = require('fs')
const path = require('path')
const test = require('node:test')

const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8')

test('server, plugin and package.json have the same version', () => {
	const server = /^const VERSION = '(.*)'/m.exec(read('index.js'))[1]
	const plugin = /^const VERSION = "(.*)"/m.exec(read('RobloxPluginSource/Plugin.luau'))[1]
	const { version } = JSON.parse(read('package.json'))
	assert.equal(plugin, server, `The plugin (${plugin}) refuses to connect to the server (${server}). Raise VERSION in both`)
	assert.equal(server, 'Alpha ' + version.split('.')[1], `VERSION is '${server}', which does not belong to version ${version}`)
})
