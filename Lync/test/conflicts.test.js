// What git cannot merge, and how people decide it from Studio. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const { execFileSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const path = require('path')
const process = require('process')
const test = require('node:test')

const { createConflicts } = require('../conflicts.js')
const { createGit } = require('../git.js')
const { sourceHash } = require('../hash.js')
const { createLive } = require('../live.js')
const { createMapper } = require('../mapper.js')
const { createServer } = require('../server.js')
const { at, home, model, repository, sleep, until } = require('./repositories.js')

const noRights = { skip: (process.platform == 'win32' || process.getuid() == 0) && 'needs rights that can be taken away' }

/** Stands in for the comparison of models: every one has a single clash with one piece in it, and what is combined says which side was taken. */
function analyze({ base, mine, theirs }) {
	const text = bytes => bytes && bytes.toString().replace('<roblox!\0', '')
	if (text(mine) == 'damaged') return { kind: 'whole', reason: 'Your file cannot be read', mine: [], theirs: [], mineCount: 0, theirsCount: 0, clashes: [], shows: 'none', pieces: () => [], build() {}, preview: () => null }
	return {
		kind: 'model', reason: null, mine: [ text(mine) ], theirs: [ text(theirs) ], mineCount: 1, theirsCount: 1, clashes: [ { Id: 'c1' } ], shows: '3d',
		pieces: () => [ { Id: 'p1', Clash: 'c1', Mine: text(mine), Theirs: text(theirs) } ],
		build(picks) {
			const pick = picks.p1 || picks.c1
			if (!pick) throw new Error('Something is not decided yet')
			return model(`${text(base)}+${{ mine: text(mine), theirs: text(theirs) }[pick]}`)
		},
		preview: (side, { clash, picks }) => side == 'base' && !base ? null : model([ side, text({ base, mine, theirs }[side]), clash, picks.c1 ].join())
	}
}

/** The conflicts of a repository, and what a client would do with them. */
function open(place, { folder = place.folder, known = '../shared/Tree.rbxm' } = {}) {
	const refreshes = []
	const live = { refresh: async () => refreshes.push(1), fileOf: file => file == known ? file : undefined }
	const git = createGit({ folder, checkSeconds: 0 })
	const conflicts = createConflicts({ git, live, analyze })
	const take = async (file, choice, picks = {}) => conflicts.resolve(file, (await conflicts.describe(file)).Token, choice, picks)
	const names = async () => (await conflicts.list()).Files.filter(({ IsResolved }) => !IsResolved).map(({ Path }) => Path)
	return { ...conflicts, git, take, names, refreshes, state: async () => { await git.refresh(); return git.state() } }
}

const refuses = (promise, status, pattern) => assert.rejects(promise, (err) => {
	assert.equal(err.status, status, err.stack)
	assert.match(err.message, pattern)
	return true
})

/** Me on `main` and Max on `max`, both from the same commit. */
function fork(base, mine, theirs) {
	const me = repository()
	me.commit('Start', base)
	me.git('checkout', '-q', '-b', 'max')
	me.commit('Work of Max\n\nwith details', theirs, 'Max')
	me.git('checkout', '-q', 'main')
	me.commit('My work', mine)
	return me
}

test('a merge with conflicts of every kind', async (t) => {
	const long = 'a line that stays the same\n'.repeat(20) // Git recognizes a renamed file by what is still the same
	const binary = text => Buffer.from(`PNG\0${text}`)
	const strange = process.platform == 'win32' ? '-Bäume & co.rbxm' : '-Bäume "neu" [x]*\\.rbxm'
	const me = fork(
		{
			'game/Bank.rbxm': model('base'), 'game/IDeleted.rbxm': model('base'), 'game/MaxDeleted.rbxm': model('base'), 'game/Renamed.rbxm': model(`${long}base`),
			'game/Twice.rbxm': model(`another, ${long}`), [`game/${strange}`]: model('base'), 'game/logo.png': binary('base'), 'game/Code.luau': 'return 1\n',
			'shared/Tree.rbxm': model('base'), 'docs/plan.rbxm': model('base'), 'game/Same.rbxm': model('base')
		},
		{
			'game/Bank.rbxm': model('mine'), 'game/IDeleted.rbxm': null, 'game/MaxDeleted.rbxm': model('mine'), 'game/Renamed.rbxm': null, 'game/New name.rbxm': model(`${long}mine`),
			'game/Twice.rbxm': null, 'game/TwiceMine.rbxm': model(`another, ${long}`), [`game/${strange}`]: model('mine'), 'game/logo.png': binary('mine'), 'game/Code.luau': 'return 2\n',
			'shared/Tree.rbxm': model('mine'), 'docs/plan.rbxm': model('mine'), 'game/Both.rbxm': model('mine'), 'game/Place.rbxm': model('a file')
		},
		{
			'game/Bank.rbxm': model('theirs'), 'game/IDeleted.rbxm': model('theirs'), 'game/MaxDeleted.rbxm': null, 'game/Renamed.rbxm': model(`${long}theirs`),
			'game/Twice.rbxm': null, 'game/TwiceTheirs.rbxm': model(`another, ${long}`), [`game/${strange}`]: model('theirs'), 'game/logo.png': binary('theirs'), 'game/Code.luau': 'return 3\n',
			'shared/Tree.rbxm': model('theirs'), 'docs/plan.rbxm': model('theirs'), 'game/Both.rbxm': model('theirs'), 'game/Place.rbxm/a.rbxm': model('a'), 'game/Place.rbxm/b.rbxm': model('b')
		}
	)
	const mine = me.git('rev-parse', 'HEAD')
	const theirs = me.git('rev-parse', 'max')
	assert.equal(me.tryGit('merge', 'max'), 1)
	const ui = open(me, { folder: me.path('game') })
	const before = await ui.list()

	await t.test('the list', async () => {
		assert.deepEqual([ before.Operation, before.TheirName, before.TheirBranch, before.CanFinish ], [ 'merge', 'Max', 'max', false ])
		const { Mine, Theirs, ...bank } = before.Files.find(({ Name }) => Name == 'Bank')
		assert.deepEqual(bank, { Path: 'game/Bank.rbxm', File: 'Bank.rbxm', Name: 'Bank', Kind: 'model', HasBase: true, HasMyCommits: false, IsResolved: false, Resolution: null })
		assert.deepEqual([ Mine.Exists, Mine.Name, Mine.Message, Theirs.Exists, Theirs.Name, Theirs.Message ], [ true, 'You', 'My work', true, 'Max', 'Work of Max' ])
		assert.ok(Math.abs(Mine.SecondsAgo - Theirs.SecondsAgo) == 60 && Mine.SecondsAgo > 0)
		assert.deepEqual(before.Files.map(({ Path, File, Kind, Mine, Theirs }) => [ Path, File, Kind, Mine.Exists, Theirs.Exists ]), [
			[ 'docs/plan.rbxm', null, 'model', true, true ],
			[ `game/${strange}`, strange, 'model', true, true ],
			[ 'game/Bank.rbxm', 'Bank.rbxm', 'model', true, true ],
			[ 'game/Both.rbxm', 'Both.rbxm', 'model', true, true ],
			[ 'game/Code.luau', 'Code.luau', 'text', true, true ],
			[ 'game/IDeleted.rbxm', 'IDeleted.rbxm', 'model', false, true ],
			[ 'game/MaxDeleted.rbxm', 'MaxDeleted.rbxm', 'model', true, false ],
			[ 'game/New name.rbxm', 'New name.rbxm', 'model', true, true ],
			[ 'game/Place.rbxm~HEAD', 'Place.rbxm~HEAD', 'model', true, false ],
			[ 'game/TwiceMine.rbxm', 'TwiceMine.rbxm', 'model', true, false ],
			[ 'game/TwiceTheirs.rbxm', 'TwiceTheirs.rbxm', 'model', false, true ],
			[ 'game/logo.png', 'logo.png', 'binary', true, true ],
			[ 'shared/Tree.rbxm', '../shared/Tree.rbxm', 'model', true, true ]
		])
		assert.equal(before.Files.find(({ Path }) => Path == 'game/Place.rbxm~HEAD').Name, 'Place')
		assert.deepEqual(before.Files.filter(({ HasBase }) => !HasBase).map(({ Name }) => Name), [ 'Both', 'Place', 'TwiceMine', 'TwiceTheirs' ])
		const state = await ui.state()
		assert.deepEqual([ state.Operation, state.Conflicts, state.ConflictsId ], [ 'merge', 13, before.Id ])
	})

	await t.test('one file', async () => {
		const bank = await ui.describe('game/Bank.rbxm')
		assert.deepEqual([ bank.Path, bank.Kind, bank.Reason, bank.Mine, bank.Theirs, bank.MineCount, bank.Shows, bank.Clashes ], [
			'game/Bank.rbxm', 'model', null, [ 'mine' ], [ 'theirs' ], 1, '3d', [ { Id: 'c1' } ]
		])
		assert.equal((await ui.describe('game/Bank.rbxm')).Token, bank.Token)
		assert.equal((await ui.preview('game/Bank.rbxm', 'theirs', 'c1', { c1: 'mine' })).toString(), '<roblox!\0theirs,theirs,c1,mine')
		assert.equal(await ui.preview('game/Both.rbxm', 'base', null, {}), null)
		assert.deepEqual(await ui.pieces('game/Bank.rbxm', bank.Token), { Token: bank.Token, Pieces: [ { Id: 'p1', Clash: 'c1', Mine: 'mine', Theirs: 'theirs' } ] })
		await refuses(ui.pieces('game/Bank.rbxm', 'old'), 409, /has changed/)
		for (const [ file, reason, picture ] of [
			[ 'IDeleted.rbxm', null, 'theirs' ], [ 'MaxDeleted.rbxm', null, 'mine' ], [ 'TwiceMine.rbxm', 'Only one side has a file with this name', 'mine' ], [ 'logo.png', 'Files of this kind cannot be combined' ]
		]) {
			const { Kind, Reason, Shows, Token } = await ui.describe(`game/${file}`)
			assert.deepEqual((await ui.pieces(`game/${file}`, Token)).Pieces, [])
			assert.deepEqual([ Kind, Reason?.slice(0, reason?.length) ?? null, Shows ], [ 'whole', reason, picture ? '3d' : 'none' ])
			for (const side of [ 'mine', 'theirs', 'combined' ]) {
				assert.equal(Boolean(await ui.preview(`game/${file}`, side, null, {})), side == picture)
			}
			await refuses(ui.take(`game/${file}`, 'combined'), 400, /Choose one of the two versions/)
		}
		await refuses(ui.describe('game/Same.rbxm'), 404, /not in conflict/)
		await refuses(ui.describe('game/Code.luau'), 415, /Code\.luau is a text file.*editor/)
		await refuses(ui.resolve('game/Code.luau', '', 'mine', {}), 415, /editor/)
		await refuses(ui.take('game/Bank.rbxm', 'combined'), 400, /not decided yet/)
		await refuses(ui.take('game/Bank.rbxm', 'nothing'), 400, /no choice/)
		await refuses(ui.finish(), 409, /13 files are still in conflict/)
	})

	await t.test('decisions', async () => {
		const { Conflicts } = await ui.take('game/Bank.rbxm', 'combined', { c1: 'theirs' })
		assert.equal(me.read('game/Bank.rbxm'), 'base+theirs')
		assert.notEqual(Conflicts.Id, before.Id)
		assert.equal(ui.refreshes.length, 1)
		assert.deepEqual((({ IsResolved, Resolution }) => [ IsResolved, Resolution ])(Conflicts.Files[2]), [ true, 'combined' ])
		await refuses(ui.describe('game/Bank.rbxm'), 404, /not in conflict any more/)
		const choices = {
			'docs/plan.rbxm': 'mine', [`game/${strange}`]: 'theirs', 'game/Both.rbxm': 'theirs', 'game/IDeleted.rbxm': 'mine', 'game/MaxDeleted.rbxm': 'theirs', 'game/New name.rbxm': 'theirs',
			'game/Place.rbxm~HEAD': 'mine', 'game/TwiceMine.rbxm': 'mine', 'game/TwiceTheirs.rbxm': 'mine', 'game/logo.png': 'theirs', 'shared/Tree.rbxm': 'theirs'
		}
		for (const [ file, choice ] of Object.entries(choices)) await ui.take(file, choice)
		const { Files, CanFinish } = await ui.list()
		assert.deepEqual(Object.fromEntries(Files.map(({ Path, Resolution }) => [ Path, Resolution ])), { ...choices, 'game/Bank.rbxm': 'combined', 'game/Code.luau': null })
		assert.equal(CanFinish, false)
		assert.deepEqual(fs.readdirSync(me.path('game')).filter(name => name.includes('~') || name.includes('.lync')), [])

		me.write({ 'game/Code.luau': 'return 5\n' })
		me.git('add', 'game/Code.luau')
		const { Files: files, CanFinish: canFinish } = await ui.list()
		assert.deepEqual([ files[4].Resolution, canFinish ], [ 'other', true ])
		assert.equal(me.git('diff', '--name-only', '--diff-filter=U'), '') // Also the old name of the file that both have renamed
	})

	await t.test('the commit', async () => {
		const { Conflicts, Message } = await ui.finish()
		assert.deepEqual(Conflicts, { Id: '', Operation: null, TheirName: 'The other version', TheirBranch: null, Files: [], CanFinish: false })
		assert.match(Message, /^The merge is finished$/) // There is no place to push to
		assert.equal(me.git('log', '-1', '--format=%P %B'), `${mine} ${theirs} Merge branch 'max'`)
		assert.equal(me.git('status', '--porcelain'), '')
		assert.deepEqual(me.git('-c', 'core.quotepath=off', 'ls-files', '-z').split('\0').filter(name => name != '').sort(), [
			'docs/plan.rbxm', `game/${strange}`, 'game/Bank.rbxm', 'game/Both.rbxm', 'game/Code.luau', 'game/New name.rbxm', 'game/Place.rbxm', 'game/Same.rbxm', 'game/TwiceMine.rbxm', 'game/logo.png', 'shared/Tree.rbxm'
		].sort())
		const contents = [ 'docs/plan.rbxm', `game/${strange}`, 'game/Both.rbxm', 'game/New name.rbxm', 'game/Place.rbxm', 'shared/Tree.rbxm' ].map(me.read)
		assert.deepEqual(contents, [ 'mine', 'theirs', 'theirs', `${long}theirs`, 'a file', 'theirs' ])
		await refuses(ui.finish(), 409, /nothing to finish/)
	})
})

test('a folder on one side and a file on the other', async () => {
	const me = fork({ 'a.rbxm': model('') }, { 'Place.rbxm': model('file') }, { 'Place.rbxm/in.rbxm': model('in') })
	assert.equal(me.tryGit('merge', 'max'), 1)
	const ui = open(me)
	me.write({ 'Place.rbxm/new.rbxm': model('from Studio') })
	await refuses(ui.take('Place.rbxm~HEAD', 'mine'), 409, /folder Place\.rbxm were changed or added/)
	assert.equal(me.read('Place.rbxm/new.rbxm'), 'from Studio')
	me.write({ 'Place.rbxm/new.rbxm': null })
	assert.equal((await ui.take('Place.rbxm~HEAD', 'mine')).Conflicts.Files[0].Resolution, 'mine')
	await refuses(ui.reopen('Place.rbxm~HEAD'), 409, /cannot be taken back/)
	assert.equal(me.read('Place.rbxm'), 'file')

	me.git('merge', '--abort')
	assert.equal(me.tryGit('merge', 'max'), 1)
	assert.equal((await ui.take('Place.rbxm~HEAD', 'theirs')).Conflicts.CanFinish, true)
	assert.deepEqual([ me.read('Place.rbxm/in.rbxm'), fs.existsSync(me.path('Place.rbxm~HEAD')) ], [ 'in', false ])
	await ui.finish()
	assert.equal(me.git('ls-files'), 'Place.rbxm/in.rbxm\na.rbxm')
})

test('a pull that rebases several commits', async () => {
	const remote = repository({ args: [ '--bare' ] })
	const max = repository({ from: remote.folder, name: 'Max', email: 'max@example.com' })
	max.commit('Start', { 'A.rbxm': model('base'), 'B.rbxm': model('base'), 'C.rbxm': model('base'), 'code.luau': 'return 1\n' })
	max.git('push', '-q', 'origin', 'main')
	const me = repository({ from: remote.folder })
	max.commit('Max works', { 'A.rbxm': model('max'), 'B.rbxm': model('max') })
	max.commit('Sam works', { 'C.rbxm': model('sam') }, 'Sam')
	max.git('push', '-q', 'origin', 'main')
	me.commit('My first', { 'A.rbxm': model('my A') })
	me.commit('My second', { 'B.rbxm': model('my B'), 'C.rbxm': model('my C') })
	me.commit('My third', { 'code.luau': 'return 2\n', 'B.rbxm': model('my last B') })
	me.write({ 'code.luau': 'return "in no commit"\n' })

	assert.equal(me.tryGit('pull', '-q', '--rebase', '--autostash'), 1)
	const ui = open(me)
	const first = await ui.list()
	assert.deepEqual([ first.Operation, first.TheirName, first.TheirBranch, first.CanFinish ], [ 'rebase', 'Max', 'origin/main', false ])
	assert.deepEqual([ first.Files[0].Mine.Message, first.Files[0].Mine.Name, first.Files[0].Theirs.Message ], [ 'My first', 'You', 'Max works' ])
	const state = await ui.state()
	assert.deepEqual([ state.Branch, state.Behind, state.Operation, state.Conflicts ], [ 'main', 0, 'rebase', 1 ])
	assert.deepEqual((({ Mine, Theirs }) => [ Mine, Theirs ])(await ui.describe('A.rbxm')), [ [ 'my A' ], [ 'max' ] ])
	assert.equal(me.read('A.rbxm'), 'max')
	await ui.take('A.rbxm', 'mine')
	assert.equal(me.read('A.rbxm'), 'my A')

	const second = await ui.finish()
	assert.match(second.Message, /next one of your commits is in conflict/)
	assert.deepEqual([ second.Conflicts.TheirName, second.Conflicts.Files.map(({ Path }) => Path) ], [ 'Max and Sam', [ 'B.rbxm', 'C.rbxm' ] ])
	await ui.take('B.rbxm', 'theirs')
	await ui.take('C.rbxm', 'theirs') // So nothing is left of my second commit

	const third = await ui.finish()
	assert.deepEqual([ third.Conflicts.Files.map(({ Path, Mine }) => [ Path, Mine.Message ]) ], [ [ [ 'B.rbxm', 'My third' ] ] ])
	await ui.take('B.rbxm', 'combined', { c1: 'mine' })
	const { Conflicts, Message } = await ui.finish()
	assert.deepEqual([ Conflicts.Operation, Conflicts.Files ], [ null, [] ])
	assert.match(Message, /^The merge is finished\. Push now/)
	assert.deepEqual([ 'A.rbxm', 'B.rbxm', 'C.rbxm', 'code.luau' ].map(me.read), [ 'my A', 'my B+my last B', 'sam', 'return "in no commit"\n' ])
	assert.equal(me.git('log', '--format=%s').replace(/\n/g, ', '), 'My third, My first, Sam works, Max works, Start')
	assert.equal(me.git('stash', 'list'), '')
	assert.equal((await ui.state()).Branch, 'main')
})

test('a rebase in which several commits are about the same file', async () => {
	for (const choice of [ 'combined', 'theirs' ]) {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('first') }, { 'A.rbxm': model('theirs') })
		me.commit('My second', { 'A.rbxm': model('second') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		assert.equal((await ui.list()).Files[0].HasMyCommits, false)
		await ui.take('A.rbxm', choice, { c1: 'theirs' })
		const { Files } = (await ui.finish()).Conflicts
		assert.deepEqual(Files.map(({ IsResolved, HasMyCommits }) => [ IsResolved, HasMyCommits ]), [ [ false, true ] ]) // Max has not dropped anything of the first commit
	}
})

test('a rebase in the older way', async () => {
	const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
	me.commit('My next', { 'B.rbxm': model('b') })
	assert.equal(me.tryGit('rebase', '-q', '--apply', 'max'), 1)
	const ui = open(me)
	const { Operation, TheirName, TheirBranch, Files } = await ui.list()
	assert.deepEqual([ Operation, TheirName, TheirBranch, Files[0].Mine.Message ], [ 'rebase', 'Max', 'max', 'My work' ])
	await ui.take('A.rbxm', 'theirs')
	me.write({ 'B.rbxm': model('saved meanwhile') })
	me.git('add', '-N', 'B.rbxm')
	await refuses(ui.finish(), 409, /changes in other files that are in no commit: B\.rbxm/) // git rebase --skip would throw them away
	assert.equal(me.read('B.rbxm'), 'saved meanwhile')
	me.git('reset', '-q', 'B.rbxm')
	me.write({ 'B.rbxm': null })
	assert.match((await ui.finish()).Message, /^The merge is finished/)
	assert.equal(me.git('log', '--format=%s').replace(/\n/g, ', '), 'My next, Work of Max\n\nwith details, Start'.replace('\n\nwith details', ''))
})

test('a stash that comes back', async (t) => {
	await t.test('after somebody else has changed the file', async () => {
		const me = repository()
		me.commit('Start', { 'A.rbxm': model('base'), 'B.rbxm': model('base') })
		me.write({ 'A.rbxm': model('my work'), 'B.rbxm': model('my work') })
		me.git('stash')
		me.commit('Max works', { 'A.rbxm': model('max'), 'B.rbxm': model('max') }, 'Max')
		assert.equal(me.tryGit('stash', 'pop'), 1)
		const ui = open(me)
		const { Operation, TheirName, CanFinish, Files, Id } = await ui.list()
		assert.deepEqual([ Operation, TheirName, CanFinish, Files[0].Theirs.Message, Files[0].Mine.Name, Files[0].Mine.SecondsAgo ], [ 'stash', 'Max', false, 'Max works', 'You', null ])
		assert.ok(Id)
		assert.deepEqual((({ Mine, Theirs }) => [ Mine, Theirs ])(await ui.describe('A.rbxm')), [ [ 'my work' ], [ 'max' ] ])
		assert.equal((await ui.take('A.rbxm', 'mine')).Conflicts.Files.length, 2)
		const { Conflicts } = await ui.take('B.rbxm', 'theirs')
		assert.deepEqual([ Conflicts.Operation, Conflicts.Id, Conflicts.CanFinish ], [ null, '', false ])
		assert.deepEqual([ me.read('A.rbxm'), me.read('B.rbxm') ], [ 'my work', 'max' ])
		await refuses(ui.finish(), 409, /nothing to finish/)
	})

	await t.test('at the end of a merge', async () => {
		const me = fork({ 'A.rbxm': model('base'), 'B.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs'), 'B.rbxm': model('theirs') })
		me.write({ 'B.rbxm': model('in no commit') })
		assert.equal(me.tryGit('merge', '--autostash', 'max'), 1)
		const ui = open(me)
		assert.deepEqual([ (await ui.list()).Operation, await ui.names() ], [ 'merge', [ 'A.rbxm' ] ])
		await ui.take('A.rbxm', 'mine')
		const { Conflicts, Message } = await ui.finish()
		assert.match(Message, /changes that were in no commit are in conflict as well/)
		assert.deepEqual([ Conflicts.Operation, Conflicts.Files.map(({ Path }) => Path) ], [ 'stash', [ 'B.rbxm' ] ])
		assert.deepEqual((({ Mine, Theirs }) => [ Mine, Theirs ])(await ui.describe('B.rbxm')), [ [ 'in no commit' ], [ 'theirs' ] ])
	})
})

test('one commit from elsewhere, and one taken back', async () => {
	const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
	const ui = open(me)
	assert.equal(me.tryGit('cherry-pick', 'max'), 1)
	const picked = await ui.list()
	assert.deepEqual([ picked.Operation, picked.TheirName, picked.Files[0].Mine.Message ], [ 'cherry-pick', 'Max', 'My work' ])
	await ui.take('A.rbxm', 'combined', { c1: 'theirs' })
	assert.equal((await ui.finish()).Conflicts.Operation, null)
	assert.deepEqual([ me.git('log', '-1', '--format=%an %B'), me.read('A.rbxm') ], [ 'Max Work of Max\n\nwith details', 'base+theirs' ])

	assert.equal(me.tryGit('cherry-pick', 'max'), 1)
	const commit = me.git('rev-parse', 'HEAD')
	await ui.take('A.rbxm', 'mine') // Nothing is left of the commit then
	assert.equal((await ui.finish()).Conflicts.Operation, null)
	assert.deepEqual([ me.git('rev-parse', 'HEAD'), me.git('status', '--porcelain') ], [ commit, '' ])

	assert.equal(me.tryGit('revert', '--no-edit', 'HEAD~1'), 1)
	const reverted = await ui.list()
	assert.deepEqual([ reverted.Operation, reverted.TheirName, reverted.Files[0].Theirs.Name ], [ 'revert', 'The earlier version', 'The earlier version' ])
	await ui.take('A.rbxm', 'theirs')
	await ui.finish()
	assert.deepEqual([ me.git('log', '-1', '--format=%s'), me.read('A.rbxm') ], [ 'Revert "My work"', 'base' ])
})

test('names', async (t) => {
	const nameOf = async (me, ...command) => {
		assert.equal(me.tryGit(...command), 1)
		const { TheirName, Files } = await open(me).list()
		return [ TheirName, Files[0].Theirs.Name ]
	}
	const twoBranches = (author) => {
		const me = repository()
		me.commit('Start', { 'A.rbxm': model('base') })
		me.git('checkout', '-q', '-b', 'trees')
		me.commit('Other work', { 'A.rbxm': model('other') }, author)
		me.git('checkout', '-q', 'main')
		me.commit('My work', { 'A.rbxm': model('mine') })
		return me
	}
	await t.test('two branches of the same person', async () => {
		assert.deepEqual(await nameOf(twoBranches(), 'merge', 'trees'), [ 'Your other branch', 'Your other branch' ])
		const me = twoBranches('Raees')
		me.git('config', 'user.email', 'RAEES@example.com') // The name is another one on this computer
		assert.deepEqual(await nameOf(me, 'merge', 'trees'), [ 'Your other branch', 'Your other branch' ])
	})
	await t.test('the same branch from another computer', async () => {
		const remote = repository({ args: [ '--bare' ] })
		const there = repository({ from: remote.folder })
		there.commit('Start', { 'A.rbxm': model('base') })
		there.git('push', '-q', 'origin', 'main')
		const here = repository({ from: remote.folder })
		there.commit('There', { 'A.rbxm': model('there') })
		there.git('push', '-q', 'origin', 'main')
		here.commit('Here', { 'A.rbxm': model('here') })
		assert.deepEqual(await nameOf(here, 'pull', '-q', '--no-rebase'), [ 'The online version', 'The online version' ])
		here.git('merge', '--abort')
		assert.deepEqual(await nameOf(here, 'pull', '-q', '--rebase'), [ 'The online version', 'The online version' ])
	})
	await t.test('several people', async () => {
		const files = Object.fromEntries([ 'Max', 'Sam', 'Kim' ].map(name => [ `${name}.rbxm`, model('base') ]))
		const me = repository()
		me.commit('Start', files)
		me.git('checkout', '-q', '-b', 'team')
		for (const name of [ 'Max', 'Sam', 'Kim' ]) me.commit(name, { [`${name}.rbxm`]: model(name) }, name)
		me.git('checkout', '-q', 'main')
		me.commit('Mine', Object.fromEntries(Object.keys(files).map(file => [ file, model('mine') ])))
		assert.deepEqual(await nameOf(me, 'merge', 'team'), [ '3 people', 'Kim' ])
	})
	await t.test('a stash that GitHub Desktop has already removed', async () => {
		const me = repository()
		me.commit('Start', { 'A.rbxm': model('base') })
		me.write({ 'A.rbxm': model('mine') })
		me.git('stash')
		me.commit('Other', { 'A.rbxm': model('other') }, 'Max')
		me.git('checkout', '-q', '-b', 'elsewhere', 'HEAD~1')
		me.commit('Later', { 'A.rbxm': model('later') }, 'Kim')
		me.git('checkout', '-q', 'main')
		me.tryGit('stash', 'pop')
		me.git('stash', 'drop')
		const { TheirName, Files: [ file ] } = await open(me).list()
		assert.deepEqual([ TheirName, file.Theirs.Name, file.Theirs.Message ], [ 'Max', 'Max', 'Other' ])
	})
	await t.test('a merge that is given up, and another one from the same commit', async () => {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('red') })
		const ui = open(me)
		me.tryGit('merge', 'max')
		assert.equal((await ui.list()).TheirName, 'Max')
		me.git('merge', '--abort')
		me.git('checkout', '-q', 'max')
		me.commit('Blue', { 'A.rbxm': model('blue') }, 'Sam')
		me.git('checkout', '-q', 'main')
		me.tryGit('merge', 'max')
		const { TheirName, Files: [ file ] } = await ui.list()
		assert.deepEqual([ TheirName, file.Theirs.Name, file.Theirs.Message ], [ 'Sam', 'Sam', 'Blue' ])
	})
	await t.test('the next commit of a rebase, when nothing is left of the first', async () => {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('door') }, { 'A.rbxm': model('theirs') })
		me.commit('My vault', { 'A.rbxm': model('vault') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		assert.equal((await ui.list()).Files[0].Mine.Message, 'My work')
		await ui.take('A.rbxm', 'theirs')
		assert.equal((await ui.finish()).Conflicts.Files[0].Mine.Message, 'My vault')
	})
})

test('what somebody saves from Studio after the conflict began', async (t) => {
	await t.test('counts as the version it was made from', async () => {
		const me = fork({ 'A.rbxm': model('base'), 'Gone.rbxm': model('base') }, { 'A.rbxm': model('mine'), 'Gone.rbxm': null }, { 'A.rbxm': model('theirs'), 'Gone.rbxm': model('theirs') })
		me.tryGit('merge', 'max')
		const ui = open(me)
		const { Token } = await ui.describe('A.rbxm')
		me.write({ 'A.rbxm': model('saved'), 'Gone.rbxm': model('saved') })
		await refuses(ui.resolve('A.rbxm', Token, 'mine', {}), 409, /has changed since you have opened it/)
		assert.equal(me.read('A.rbxm'), 'saved')
		assert.deepEqual((({ Mine, Theirs }) => [ Mine, Theirs ])(await ui.describe('A.rbxm')), [ [ 'saved' ], [ 'theirs' ] ])
		await ui.take('A.rbxm', 'mine')
		assert.deepEqual([ me.read('A.rbxm'), (await ui.list()).Files[0].Resolution ], [ 'saved', 'mine' ])
		await ui.take('Gone.rbxm', 'theirs') // Mine is gone, so what was saved comes from theirs
		assert.equal(me.read('Gone.rbxm'), 'saved')

		me.git('reset', '-q', '--hard')
		me.tryGit('rebase', 'max')
		me.write({ 'A.rbxm': model('saved') })
		assert.deepEqual((({ Mine, Theirs }) => [ Mine, Theirs ])(await ui.describe('A.rbxm')), [ [ 'mine' ], [ 'saved' ] ])
	})

	await t.test('and after the decision belongs to the commit', async () => {
		const me = fork({ 'A.rbxm': model('base'), 'B.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ 'A.rbxm': model('better') })
		await ui.finish()
		assert.deepEqual([ me.git('show', 'HEAD:A.rbxm').replace(/^.*\0/, ''), me.git('status', '--porcelain') ], [ 'better', '' ])
	})
})

test('a decision can be taken back', async () => {
	const files = text => ({ 'A.rbxm': model(text), 'B.rbxm': model(text), 'C.rbxm': model(text), 'D/D.rbxm': model(text), 'code.luau': `return "${text}"\n` })
	const me = fork(files('base'), files('mine'), { ...files('theirs'), 'D/D.rbxm': null })
	me.tryGit('merge', 'max')
	const ui = open(me)
	const { Id, Files } = await ui.list()
	me.write({ 'B.rbxm': model('saved') })
	await ui.take('A.rbxm', 'combined', { c1: 'mine' })
	await ui.take('B.rbxm', 'theirs')
	await ui.take('C.rbxm', 'theirs')
	await ui.take('D/D.rbxm', 'theirs')
	assert.equal(fs.existsSync(me.path('D')), false)
	me.git('add', 'code.luau')

	for (const file of [ 'A.rbxm', 'B.rbxm', 'C.rbxm', 'D/D.rbxm' ]) await ui.reopen(file)
	await refuses(ui.reopen('A.rbxm'), 404, /cannot be opened again/)
	await refuses(ui.reopen('code.luau'), 415, /editor/)
	assert.deepEqual([ 'A.rbxm', 'B.rbxm', 'C.rbxm', 'D/D.rbxm' ].map(me.read), [ 'mine', 'saved', 'mine', 'mine' ])
	me.git('checkout', '--merge', 'code.luau')
	const again = await ui.list()
	assert.deepEqual([ again.Files.map(({ Path, IsResolved }) => [ Path, IsResolved ]), again.Id ], [ Files.map(({ Path }) => [ Path, false ]), Id ])

	// Lync was restarted, or another program has made the decision
	await ui.take('A.rbxm', 'theirs')
	const other = open(me)
	assert.equal((await other.list()).Files[0].Resolution, 'theirs')
	assert.equal((await other.reopen('A.rbxm')).Conflicts.Files[0].IsResolved, false)
	assert.equal(me.read('A.rbxm'), 'mine')
})

test('other programs work with the same repository', async (t) => {
	const start = () => {
		const me = fork({ 'A.rbxm': model('base'), 'B.rbxm': model('base') }, { 'A.rbxm': model('mine'), 'B.rbxm': model('mine') }, { 'A.rbxm': model('theirs'), 'B.rbxm': model('theirs') })
		me.tryGit('merge', 'max')
		return { me, ui: open(me) }
	}

	await t.test('they resolve a file', async () => {
		const { me, ui } = start()
		const { Token } = await ui.describe('A.rbxm')
		me.git('checkout', '--theirs', 'A.rbxm')
		me.git('add', 'A.rbxm')
		await refuses(ui.resolve('A.rbxm', Token, 'mine', {}), 404, /not in conflict any more/)
		assert.deepEqual((await ui.list()).Files.map(({ IsResolved, Resolution }) => [ IsResolved, Resolution ]), [ [ true, 'theirs' ], [ false, null ] ])
		me.git('rm', '-q', 'B.rbxm')
		assert.equal((await ui.list()).Files[1].Resolution, 'other')
	})

	await t.test('they resolve all but the old name of a file that both have renamed', async () => {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': null, 'Mine.rbxm': model('base') }, { 'A.rbxm': null, 'Theirs.rbxm': model('base') })
		me.tryGit('merge', 'max')
		me.git('add', 'Mine.rbxm', 'Theirs.rbxm')
		const ui = open(me)
		assert.deepEqual([ (await ui.state()).Conflicts, (await ui.list()).CanFinish ], [ 0, true ])
		assert.equal((await ui.finish()).Conflicts.Operation, null)
		assert.equal(me.git('ls-files'), 'Mine.rbxm\nTheirs.rbxm')
	})

	await t.test('Studio saves the file at the same moment', async () => {
		const { me, ui } = start()
		const work = ui.take('A.rbxm', 'theirs')
		const saving = setInterval(() => me.read('A.rbxm') == 'mine' && me.write({ 'A.rbxm': model('saved') }), 1)
		await Promise.allSettled([ work ])
		clearInterval(saving)
		if (me.read('A.rbxm') == 'saved') await refuses(work, 409, /has changed since/)
		else assert.equal(me.read('A.rbxm'), 'theirs')
	})

	await t.test('they give up the merge, or finish it', async () => {
		const { me, ui } = start()
		const { Token } = await ui.describe('A.rbxm')
		me.git('merge', '--abort')
		await refuses(ui.resolve('A.rbxm', Token, 'theirs', {}), 404, /not in conflict any more/)
		assert.deepEqual([ me.read('A.rbxm'), me.git('status', '--porcelain') ], [ 'mine', '' ])
		assert.equal((await ui.list()).Id, '')

		me.tryGit('merge', 'max')
		await ui.take('A.rbxm', 'theirs')
		me.git('merge', '--abort')
		assert.deepEqual([ me.read('A.rbxm'), me.git('status', '--porcelain') ], [ 'mine', '' ])

		me.tryGit('merge', 'max')
		assert.equal((await ui.list()).Files.length, 2)
		me.git('commit', '-q', '-a', '-m', 'done in a terminal')
		assert.deepEqual([ (await ui.list()).Files, (await ui.state()).Operation ], [ [], null ])
		await refuses(ui.finish(), 409, /nothing to finish/)
	})

	await t.test('a file that the other side has divided', async () => {
		const me = repository()
		me.commit('Start', { 'Guns.rbxm': model('base') })
		me.git('checkout', '-q', '-b', 'max')
		me.commit('Divided', { 'Guns.rbxm': null, 'Guns/Pistol.rbxm': model('pistol'), 'Guns/Rifle.rbxm': model('rifle') }, 'Max')
		me.git('checkout', '-q', '-')
		me.commit('Mine', { 'Guns.rbxm': model('mine') })
		me.tryGit('merge', 'max')
		const ui = open(me)
		assert.match((await ui.describe('Guns.rbxm')).Reason, /^There is a folder with this name now/)
		await ui.take('Guns.rbxm', 'theirs')
		await ui.finish()
		assert.deepEqual([ me.read('Guns.rbxm'), me.read('Guns/Pistol.rbxm'), me.git('status', '--porcelain') ], [ undefined, 'pistol', '' ])
	})

	await t.test('they are busy with it', async () => {
		const { me, ui } = start()
		const lock = me.path('.git/index.lock')
		fs.writeFileSync(lock, '')
		const work = ui.take('A.rbxm', 'theirs')
		await sleep(700)
		fs.rmSync(lock)
		assert.equal((await work).Conflicts.Files[0].IsResolved, true)

		fs.writeFileSync(lock, '')
		await refuses(ui.take('B.rbxm', 'theirs'), 500, /Another program is working with git.*index\.lock'\. Nothing was changed/)
		assert.equal(me.read('B.rbxm'), 'mine')
		fs.rmSync(lock)
		await ui.take('B.rbxm', 'theirs')
		fs.writeFileSync(lock, '')
		await refuses(ui.finish(), 409, /Another program is working with git/)
		fs.rmSync(lock)
		assert.equal((await ui.finish()).Conflicts.Operation, null)
	})

	await t.test('a file that cannot be written stays, and so does the conflict', noRights, async () => {
		const { me, ui } = start()
		fs.chmodSync(me.path('A.rbxm'), 0o444)
		await refuses(ui.take('A.rbxm', 'theirs'), 500, /write-protected\. Nothing was changed/)
		assert.deepEqual([ me.read('A.rbxm'), await ui.names() ], [ 'mine', [ 'A.rbxm', 'B.rbxm' ] ])
	})
})

test('what can keep a commit from being made', async (t) => {
	const start = async () => {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
		me.tryGit('merge', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'theirs')
		return { me, ui }
	}

	await t.test('a hook', { skip: process.platform == 'win32' && 'needs a shell' }, async () => {
		const { me, ui } = await start()
		const hook = me.path('.git/hooks/pre-commit')
		fs.mkdirSync(path.dirname(hook), { recursive: true })
		fs.writeFileSync(hook, '#!/bin/sh\necho "$LC_ALL $GIT_LITERAL_PATHSPECS"\nsleep 60 &\necho "The models are too large" >&2\nexit 1\n', { mode: 0o755 })
		const startTime = performance.now()
		await refuses(ui.finish(), 409, /^Git did not finish\. It says:\nC \nThe models are too large$/)
		assert.ok(performance.now() - startTime < 5000) // What the hook has left behind keeps nobody waiting
		assert.equal((await ui.list()).CanFinish, true)
		fs.rmSync(hook)
		assert.equal((await ui.finish()).Conflicts.Operation, null)
	})

	await t.test('a name that git does not know', async () => {
		const { me, ui } = await start()
		me.git('config', '--unset', 'user.name')
		me.git('config', '--unset', 'user.email')
		me.git('config', 'user.useConfigOnly', 'true')
		await refuses(ui.finish(), 409, /does not know your name yet.*GitHub Desktop/)
		assert.equal((await ui.list()).CanFinish, true)
	})
})

test('a linked working tree', async () => {
	const me = fork({ 'game/A.rbxm': model('base') }, { 'game/A.rbxm': model('mine') }, { 'game/A.rbxm': model('theirs') })
	const place = path.join(home, 'linked for a merge')
	me.git('worktree', 'add', '-q', '-b', 'linked', place, 'main')
	const linked = at(place)
	assert.equal(linked.tryGit('merge', 'max'), 1)
	const ui = open(linked, { folder: linked.path('game') })
	assert.deepEqual((await ui.list()).Files.map(({ Path, File }) => [ Path, File ]), [ [ 'game/A.rbxm', 'A.rbxm' ] ])
	await ui.take('game/A.rbxm', 'theirs')
	await ui.finish()
	assert.deepEqual([ linked.read('game/A.rbxm'), me.read('game/A.rbxm'), linked.git('log', '-1', '--format=%s') ], [ 'theirs', 'mine', 'Merge branch \'max\' into linked' ])
})

test('files that git keeps in another form', async () => {
	const me = repository()
	me.git('config', 'filter.shift.clean', 'tr a-z A-Z')
	me.git('config', 'filter.shift.smudge', 'tr A-Z a-z')
	const files = text => ({ 'A.rbxm': Buffer.from(`model\0${text}`) })
	me.commit('Start', { ...files('base'), '.gitattributes': '*.rbxm binary filter=shift\n*.map -merge\n', 'a.map': 'base' })
	me.git('checkout', '-q', '-b', 'max')
	me.commit('Max', { ...files('theirs'), 'a.map': 'theirs' }, 'Max')
	me.git('checkout', '-q', 'main')
	me.commit('Mine', { ...files('mine'), 'a.map': 'mine' })
	me.tryGit('merge', 'max')
	const ui = open(me)
	assert.deepEqual((await ui.list()).Files.map(({ Path, Kind }) => [ Path, Kind ]), [ [ 'A.rbxm', 'model' ], [ 'a.map', 'binary' ] ])
	assert.deepEqual((await ui.describe('A.rbxm')).Mine, [ 'model\0mine' ]) // Not taken for something that somebody has saved
	await ui.take('A.rbxm', 'theirs')
	assert.equal(fs.readFileSync(me.path('A.rbxm')).toString(), 'model\0theirs')
	await ui.take('a.map', 'mine')
	assert.equal(me.git('diff', '--name-only'), '')
})

test('a model that git has merged like a text', async () => {
	const files = text => ({ 'A.rbxm': `<roblox>\n${text}\n</roblox>\n` })
	const me = fork(files('base'), files('mine'), files('theirs'))
	me.tryGit('merge', 'max')
	assert.match(me.read('A.rbxm'), /<<<<<<< HEAD/)
	const ui = open(me)
	assert.deepEqual((await ui.describe('A.rbxm')).Mine, [ files('mine')['A.rbxm'] ])
	await ui.take('A.rbxm', 'mine')
	assert.equal(me.read('A.rbxm'), files('mine')['A.rbxm'])
})

test('conflicts that no merge has left behind', async (t) => {
	const start = () => fork({ 'A.rbxm': model('base'), 'B.rbxm': model('base') }, { 'A.rbxm': model('mine'), 'B.rbxm': model('mine') }, { 'A.rbxm': model('theirs'), 'B.rbxm': model('theirs') })
	const sides = async (ui) => {
		const { Mine, Theirs } = await ui.describe('A.rbxm')
		return [ (await ui.list()).Operation, Mine, Theirs ]
	}

	await t.test('Squash and merge', async () => {
		const me = start()
		me.git('checkout', '-q', 'max')
		me.commit('Later', { 'A.rbxm': model('their last') }, 'Sam')
		me.git('checkout', '-q', 'main')
		me.tryGit('merge', '--squash', 'max')
		const ui = open(me)
		assert.deepEqual(await sides(ui), [ 'merge', [ 'mine' ], [ 'their last' ] ])
		const { TheirName, Files } = await ui.list()
		assert.deepEqual([ TheirName, Files.map(({ Mine, Theirs }) => [ Mine.Name, Mine.Message, Theirs.Name, Theirs.Message ]) ], [ 'Sam and Max', [
			[ 'You', 'My work', 'Sam', 'Later' ], [ 'You', 'My work', 'Max', 'Work of Max' ]
		] ])
		await ui.take('A.rbxm', 'mine')
		assert.equal((await ui.take('B.rbxm', 'theirs')).Conflicts.CanFinish, true)
		await ui.finish()
		assert.deepEqual([ me.read('A.rbxm'), me.read('B.rbxm'), me.git('status', '--porcelain'), me.git('log', '-1', '--format=%p').split(' ').length ], [ 'mine', 'theirs', '', 1 ])
		assert.match(me.git('log', '-1', '--format=%B'), /^Squashed commit of the following:[^]*Later[^]*Work of Max/)
		assert.doesNotMatch(me.git('log', '-1', '--format=%B'), /Conflicts/)
	})

	await t.test('of which nothing is taken', async () => {
		const me = start()
		me.tryGit('merge', '--squash', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		await ui.take('B.rbxm', 'mine')
		const commit = me.git('rev-parse', 'HEAD')
		assert.deepEqual((await ui.finish()).Conflicts.Files, [])
		assert.deepEqual([ me.git('rev-parse', 'HEAD'), me.git('status', '--porcelain'), fs.existsSync(me.path('.git/SQUASH_MSG')) ], [ commit, '', false ])
	})

	await t.test('a commit from elsewhere that is only taken over', async () => {
		const me = start()
		me.tryGit('cherry-pick', '-n', 'max')
		const ui = open(me)
		assert.deepEqual(await sides(ui), [ 'merge', [ 'mine' ], [ 'theirs' ] ])
		await ui.take('A.rbxm', 'mine')
		const { Conflicts } = await ui.take('B.rbxm', 'theirs') // Whoever has asked for no commit gets none
		assert.deepEqual([ Conflicts.Operation, Conflicts.CanFinish, me.git('status', '--porcelain') ], [ null, false, 'M  B.rbxm' ])
	})

	await t.test('patches', async () => {
		const me = start()
		const patch = path.join(home, 'a.patch')
		fs.writeFileSync(patch, execFileSync('git', [ 'format-patch', '-1', '--stdout', '--binary', '--full-index', 'max' ], { cwd: me.folder }))
		me.tryGit('am', '-q', '-3', patch)
		const ui = open(me)
		assert.deepEqual(await sides(ui), [ 'merge', [ 'mine' ], [ 'theirs' ] ])
		await ui.take('A.rbxm', 'mine')
		await ui.take('B.rbxm', 'theirs')
		await ui.finish()
		assert.deepEqual([ me.git('log', '-1', '--format=%an'), me.git('status', '--porcelain'), (await ui.state()).Operation ], [ 'Max', '', null ])
	})
})

test('a symbolic link', { skip: process.platform == 'win32' && 'needs rights to make one' }, async () => {
	const models = Object.fromEntries([ 'One', 'Two', 'Three' ].map(name => [ `${name}.rbxm`, model(name) ]))
	const link = (me, name) => {
		fs.rmSync(me.path('Tree.rbxm'), { force: true })
		fs.symlinkSync(`${name}.rbxm`, me.path('Tree.rbxm'))
	}
	const me = repository()
	link(me, 'One')
	me.commit('Start', models)
	me.git('checkout', '-q', '-b', 'max')
	link(me, 'Two')
	me.commit('Work of Max', {}, 'Max')
	me.git('checkout', '-q', 'main')
	link(me, 'Three')
	me.commit('My work')
	assert.equal(me.tryGit('merge', 'max'), 1)
	const ui = open(me)
	assert.deepEqual((await ui.list()).Files.map(({ Path, Kind }) => [ Path, Kind ]), [ [ 'Tree.rbxm', 'text' ] ])
	for (const choice of [ 'mine', 'theirs' ]) await refuses(ui.resolve('Tree.rbxm', '', choice, {}), 415, /editor/)
	assert.equal(await ui.save('Tree.rbxm', model('saved'), hash('Three'), true), false) // It can be saved like any other, into the file that it leads to
	assert.deepEqual([ 'One', 'Two', 'Three' ].map(name => me.read(`${name}.rbxm`)), [ 'One', 'Two', 'Three' ])
	assert.deepEqual([ fs.readlinkSync(me.path('Tree.rbxm')), await ui.names() ], [ 'Three.rbxm', [ 'Tree.rbxm' ] ])
})

test('a name with an accent as other programs of a Mac write it', async () => {
	const name = 'Bäume.rbxm'.normalize('NFD')
	const me = fork({ [name]: model('base') }, { [name]: model('mine') }, { [name]: model('theirs') })
	assert.equal(me.tryGit('merge', 'max'), 1)
	const ui = open(me, { known: name })
	const { Path, File } = (await ui.list()).Files[0]
	assert.equal(File, name)
	assert.equal(await ui.save(name, model('saved'), hash('mine'), false), true)
	assert.deepEqual(await sidesOf(ui, Path), [ 'saved', 'theirs' ])
})

test('two names that only differ in case', async (t) => {
	const long = 'something that makes the files less alike '.repeat(5)
	const me = fork({ 'bank.rbxm': model('base') }, { 'bank.rbxm': null }, { 'bank.rbxm': model('theirs') })
	if (me.git('config', '--get', '--default', 'false', 'core.ignorecase') != 'true') return t.skip('needs a disk that ignores the case of names')
	me.git('checkout', '-q', '-f', 'HEAD~1')
	me.git('branch', '-f', 'main')
	me.git('checkout', '-q', 'main')
	me.git('mv', 'bank.rbxm', 'Bank.rbxm')
	me.commit('Renamed', { 'Bank.rbxm': model(long) })
	const names = () => fs.readdirSync(me.folder).filter(name => name.endsWith('.rbxm'))

	for (const [ choice, contents ] of [ [ 'mine', long ], [ 'theirs', 'theirs' ] ]) {
		me.tryGit('merge', 'max')
		const ui = open(me)
		assert.deepEqual((await ui.list()).Files.map(({ Path, Mine }) => [ Path, Mine.Exists ]), [ [ 'bank.rbxm', false ] ])
		assert.equal((await ui.take('bank.rbxm', choice)).Conflicts.Files[0].Resolution, choice)
		assert.deepEqual([ me.read('Bank.rbxm'), names() ], [ contents, [ 'Bank.rbxm' ] ])
		await refuses(ui.reopen('bank.rbxm'), 409, /cannot be taken back/)
		await ui.finish()
		assert.deepEqual([ me.git('status', '--porcelain'), me.git('ls-files') ], [ '', 'Bank.rbxm' ])
		me.git('reset', '-q', '--hard', 'HEAD~1')
	}
})

test('a script that one side has deleted', async () => {
	const me = fork({ 'Shop.luau': 'return 1\n', 'Bank.luau': 'return 1\n' }, { 'Shop.luau': 'return 2\n', 'Bank.luau': 'return 2\n' }, { 'Shop.luau': null, 'Bank.luau': null })
	me.tryGit('merge', 'max')
	const ui = open(me)
	assert.deepEqual((await ui.list()).Files.map(({ Kind }) => Kind), [ 'binary', 'binary' ])
	assert.deepEqual((({ Kind, Reason, Shows }) => [ Kind, Reason, Shows ])(await ui.describe('Shop.luau')), [ 'whole', null, 'none' ])
	await ui.take('Shop.luau', 'mine')
	await ui.take('Bank.luau', 'theirs')
	await ui.finish()
	assert.deepEqual([ me.read('Shop.luau'), me.read('Bank.luau'), me.git('status', '--porcelain') ], [ 'return 2\n', undefined, '' ])
})

test('an empty folder that has to stay', noRights, async () => {
	const me = fork({ 'A.rbxm': model(''), 'locked/in/B.rbxm': model('base') }, { 'locked/in/B.rbxm': model('mine') }, { 'locked/in/B.rbxm': null })
	me.tryGit('merge', 'max')
	fs.chmodSync(me.path('locked'), 0o555)
	try {
		const { Conflicts } = await open(me).take('locked/in/B.rbxm', 'theirs')
		assert.deepEqual([ Conflicts.CanFinish, me.read('locked/in/B.rbxm') ], [ true, undefined ])
	} finally {
		fs.chmodSync(me.path('locked'), 0o755)
	}
})

const hash = text => sourceHash(model(text))
const sidesOf = async (ui, file) => (({ Mine, Theirs }) => [ ...Mine, ...Theirs ])(await ui.describe(file))

test('what Studio saves takes the place of the version it was made from', async (t) => {
	const ways = {
		merge: me => me.tryGit('merge', 'max'),
		rebase: me => me.tryGit('rebase', 'max'),
		stash(me) {
			me.git('reset', '-q', '--soft', 'HEAD~1')
			me.git('stash')
			me.git('merge', '-q', 'max')
			me.tryGit('stash', 'pop')
			me.git('stash', 'drop')
		}
	}
	for (const [ operation, begin ] of Object.entries(ways)) {
		await t.test(operation, async () => {
			const me = fork({ 'A.rbxm': model('base'), 'B.rbxm': model('base') }, { 'A.rbxm': model('mine'), 'B.rbxm': model('mine') }, { 'A.rbxm': model('theirs'), 'B.rbxm': model('theirs') })
			begin(me)
			const ui = open(me)
			assert.equal((await ui.list()).Operation, operation)
			assert.equal((await ui.describe('A.rbxm')).IsMineKept, operation == 'merge')

			assert.equal(await ui.save('A.rbxm', model('mine 2'), hash('mine'), false), true)
			assert.equal(me.read('A.rbxm'), 'mine 2')
			assert.deepEqual(await sidesOf(ui, 'A.rbxm'), [ 'mine 2', 'theirs' ])
			const other = open(me) // Lync was restarted
			assert.equal((await other.describe('A.rbxm')).IsMineKept, false)
			assert.equal(await other.save('A.rbxm', model('mine 3'), hash('mine 2'), false), true)
			assert.deepEqual(await sidesOf(other, 'A.rbxm'), [ 'mine 3', 'theirs' ])

			// Another Studio has never seen that
			await assert.rejects(ui.save('A.rbxm', model('mine 4'), hash('mine'), false), { status: 409, isOutdated: true })
			assert.equal(me.read('A.rbxm'), 'mine 3')
			assert.equal(await ui.save('A.rbxm', model('mine 4'), hash('mine'), true), true)
			assert.deepEqual(await sidesOf(ui, 'A.rbxm'), [ 'mine 4', 'theirs' ])
			assert.equal((await ui.describe('A.rbxm')).IsTheirsKept, true)

			// A change of what the others have made does not become mine, also when it is changed once more
			assert.equal((await ui.describe('B.rbxm')).IsTheirsKept, true)
			await ui.save('B.rbxm', model('theirs 2'), hash('theirs'), false)
			assert.equal((await ui.describe('B.rbxm')).IsTheirsKept, false) // Nobody else has what was saved on top of it
			await other.save('B.rbxm', model('theirs 3'), hash('theirs 2'), false)
			assert.deepEqual(await sidesOf(ui, 'B.rbxm'), [ 'mine', 'theirs 3' ])
			await ui.save('B.rbxm', model('mine 5'), hash('mine'), false)
			assert.deepEqual(await sidesOf(ui, 'B.rbxm'), [ 'mine 5', 'theirs 3' ])

			await ui.take('A.rbxm', 'combined', { c1: 'mine' })
			assert.equal(me.read('A.rbxm'), 'base+mine 4')
			assert.equal(await ui.save('A.rbxm', model('later'), hash('base+mine 4'), false), false) // It is not in conflict any more
			await ui.reopen('A.rbxm')
			assert.deepEqual(await sidesOf(ui, 'A.rbxm'), [ 'mine 4', 'theirs' ])

			// What is saved after the decision continues what was decided. Unless that was only the version of the others, it goes on top of both. Then it is there
			// whatever somebody picks, and nothing that the others have made is there twice or comes back
			for (const [ choice, saved, expected, contents ] of [
				[ 'mine', 'later mine', [ 'later mine', 'mine 4+later mine' ], 'later mine' ], [ 'theirs', 'later theirs', [ 'later mine', 'later theirs' ], 'later theirs' ],
				[ 'combined', 'later', [ 'base+later theirs+later', 'base+later theirs+later' ], 'base+later theirs+later' ]
			]) {
				await ui.take('A.rbxm', choice, { c1: 'theirs' })
				me.write({ 'A.rbxm': model(saved) })
				await open(me).reopen('A.rbxm')
				assert.deepEqual([ await sidesOf(ui, 'A.rbxm'), me.read('A.rbxm') ], [ expected, contents ])
			}
			// The same when it is saved after that
			await ui.take('A.rbxm', 'combined', { c1: 'mine' })
			const decided = me.read('A.rbxm')
			await ui.reopen('A.rbxm')
			assert.equal(await ui.save('A.rbxm', model('last'), hash(decided), false), true)
			assert.deepEqual([ await sidesOf(ui, 'A.rbxm'), me.read('A.rbxm') ], [ [ `${decided}+last`, `${decided}+last` ], `${decided}+last` ])
			// Studio has not got that yet, and somebody saves again
			assert.equal(await ui.save('A.rbxm', model('very last'), hash('last'), false), true)
			assert.ok((await sidesOf(ui, 'A.rbxm')).every(text => text == 'last+very last'))
			// Some of it was saved after the decision, and some of it after that was taken back
			await ui.take('A.rbxm', 'combined', { c1: 'mine' })
			me.write({ 'A.rbxm': model('first') })
			await ui.reopen('A.rbxm')
			assert.equal(await ui.save('A.rbxm', model('second'), hash('first'), false), true)
			assert.ok((await sidesOf(ui, 'A.rbxm')).every(text => text == 'first+second'))
		})
	}

	await t.test('when there is no conflict, or not even a repository, everything is as always', async () => {
		const plain = fs.mkdtempSync(path.join(home, 'plain-'))
		const me = fork({ 'A.rbxm': model('base'), 'B.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
		me.tryGit('merge', 'max')
		for (const place of [ { folder: plain }, me ]) {
			const ui = open(place)
			assert.equal(await ui.save('B.rbxm', model('saved'), hash('base'), false), false)
			fs.writeFileSync(path.join(place.folder, 'B.rbxm'), model('saved'))
			await ui.noteSaved('B.rbxm')
			await ui.noteSaved('../elsewhere.rbxm')
		}
		assert.deepEqual([ fs.readdirSync(plain), me.git('status', '--porcelain').split('\n') ], [ [ 'B.rbxm' ], [ 'UU A.rbxm', ' M B.rbxm' ] ])
	})

	await t.test('that I had deleted', async () => {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': null }, { 'A.rbxm': model('theirs') })
		for (const command of [ 'merge', 'rebase' ]) {
			me.tryGit(command, 'max')
			const ui = open(me)
			const { IsMineKept, IsTheirsKept } = await ui.describe('A.rbxm')
			assert.deepEqual([ IsMineKept, IsTheirsKept ], [ true, true ])
			await ui.save('A.rbxm', model('still there'), hash('base'), false)
			assert.deepEqual(await sidesOf(ui, 'A.rbxm'), [ 'still there', 'theirs' ])
			me.git(command, '--abort')
			await ui.state()
			await ui.list()
			assert.deepEqual([ me.read('A.rbxm'), me.git('status', '--porcelain') ], [ 'still there', '?? A.rbxm' ])
			fs.rmSync(me.path('A.rbxm'))
		}
	})

	await t.test('from the last of several commits', async () => {
		const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('first') }, { 'A.rbxm': model('theirs') })
		me.commit('Second', { 'A.rbxm': model('second') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await assert.rejects(ui.save('A.rbxm', model('old'), hash('base'), false), { isOutdated: true })
		await ui.save('A.rbxm', model('saved'), hash('second'), false)
		assert.deepEqual(await sidesOf(ui, 'A.rbxm'), [ 'saved', 'theirs' ])
	})

	await t.test('from a change that git has put aside until the pull is over', async () => {
		for (const command of [ 'merge', 'rebase' ]) {
			const me = fork({ 'A.rbxm': model('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
			me.write({ 'A.rbxm': model('in no commit') })
			me.tryGit(command, '--autostash', 'max')
			const ui = open(me)
			await ui.save('A.rbxm', model('saved'), hash('in no commit'), false)
			assert.deepEqual(await sidesOf(ui, 'A.rbxm'), [ 'saved', 'theirs' ])
			await ui.take('A.rbxm', 'combined', { c1: 'mine' })
			await ui.finish()
			assert.deepEqual([ (await ui.list()).Operation, await sidesOf(ui, 'A.rbxm') ], [ 'stash', [ 'in no commit', 'base+saved' ] ])
		}
	})
})

/** Lets Lync notice what has happened, and returns what it prints. */
async function settle(ui) {
	const printed = []
	const { log, error } = console
	console.log = console.error = (...message) => printed.push(message.join(' '))
	try {
		await ui.state()
		await ui.list()
	} finally {
		Object.assign(console, { log, error })
	}
	return printed
}

test('what Studio has saved is still there when somebody gives up', async (t) => {
	const files = text => ({ 'A.rbxm': model(text), 'B.rbxm': model(text), 'C.rbxm': model(text) })
	const start = (...command) => {
		const me = fork({ ...files('base'), 'Other.rbxm': model('base'), 'code.luau': 'return 1\n' }, files('mine'), files('theirs'))
		assert.equal(me.tryGit(...command), 1)
		return { me, ui: open(me) }
	}

	for (const command of [ 'merge', 'rebase', 'cherry-pick' ]) {
		await t.test(command, async () => {
			const { me, ui } = start(command, 'max')
			const commit = me.git('rev-parse', 'main')
			await ui.save('A.rbxm', model('saved'), hash('mine'), false)
			await ui.save('B.rbxm', model('saved, but not wanted'), hash('mine'), false)
			await ui.take('B.rbxm', 'theirs')
			me.write({ 'Other.rbxm': model('saved'), 'code.luau': 'return 2\n' })
			await ui.noteSaved('Other.rbxm')
			await ui.noteSaved('code.luau')
			const other = open(me) // Lync was restarted
			await other.list()
			me.git(command, '--abort')
			assert.equal(me.read('A.rbxm'), 'mine')
			const [ line, ...more ] = await settle(other)
			assert.match(line, /given up.*back, but in no commit.*A\.rbxm, B\.rbxm/)
			assert.deepEqual([ more, other.refreshes.length ], [ [], 1 ])
			assert.deepEqual([ 'A.rbxm', 'B.rbxm', 'C.rbxm', 'Other.rbxm', 'code.luau' ].map(me.read), [ 'saved', 'saved, but not wanted', 'mine', 'saved', 'return 2\n' ])
			assert.deepEqual([ me.git('rev-parse', 'HEAD'), me.git('diff', '--name-only', '--cached') ], [ commit, '' ])
			me.git('checkout', '-q', '.')
			assert.deepEqual([ await settle(ui), me.read('A.rbxm') ], [ [], 'mine' ]) // Only once
		})
	}

	await t.test('on top of the own version after a decision was taken back', async () => {
		const { me, ui } = start('merge', 'max')
		await ui.take('A.rbxm', 'combined', { c1: 'theirs' })
		me.write({ 'A.rbxm': model('later') })
		await ui.noteSaved('A.rbxm')
		await ui.reopen('A.rbxm')
		me.git('merge', '--abort')
		assert.match((await settle(ui))[0], /given up.*back.*A\.rbxm/)
		assert.equal(me.read('A.rbxm'), 'base+theirs+later')
	})

	await t.test('but not when it was finished', async () => {
		for (const finish of [ async ui => ui.finish(), async (ui, me) => me.git('commit', '-q', '--no-edit') ]) {
			const { me, ui } = start('merge', 'max')
			await ui.save('A.rbxm', model('saved'), hash('mine'), false)
			for (const file of [ 'A.rbxm', 'B.rbxm', 'C.rbxm' ]) await ui.take(file, 'theirs')
			await finish(ui, me)
			assert.deepEqual([ await settle(ui), me.read('A.rbxm'), me.git('status', '--porcelain') ], [ [], 'theirs', '' ])
			me.git('reset', '-q', '--hard', 'HEAD~1')
			assert.deepEqual([ await settle(ui), me.read('A.rbxm') ], [ [], 'mine' ])
		}
		const { me, ui } = start('cherry-pick', 'max') // Nothing is left of this commit, so the commit before stays the last one
		await ui.save('A.rbxm', model('their version, changed'), hash('theirs'), false)
		for (const file of [ 'A.rbxm', 'B.rbxm', 'C.rbxm' ]) await ui.take(file, 'mine')
		await ui.finish()
		assert.deepEqual([ await settle(ui), me.read('A.rbxm') ], [ [], 'mine' ])
	})

	await t.test('after some commits of a rebase, over nothing that somebody else has put there', async () => {
		const me = fork(files('base'), { 'A.rbxm': model('mine') }, files('theirs'))
		me.commit('Second', { 'B.rbxm': model('mine') })
		me.write({ 'C.rbxm': model('in no commit') })
		me.tryGit('rebase', '--autostash', 'max')
		const ui = open(me)
		await ui.save('A.rbxm', model('saved'), hash('mine'), false)
		await ui.take('A.rbxm', 'mine')
		await ui.finish()
		me.write({ 'C.rbxm': model('saved') })
		await ui.noteSaved('C.rbxm')
		me.git('rebase', '--abort')
		const lines = await settle(ui)
		assert.equal(lines.length, 3)
		assert.match(lines[0], /is back.*A\.rbxm/)
		assert.match(lines[1], /something else now in files.*C\.rbxm/)
		assert.deepEqual([ 'A.rbxm', 'B.rbxm', 'C.rbxm' ].map(me.read), [ 'saved', 'mine', 'in no commit' ])
	})

	await t.test('or it says how to get all of it', async () => {
		const names = Array.from({ length: 12 }, (_, index) => `models/${index} é [x].rbxm`)
		const all = text => Object.fromEntries(names.map(name => [ name, model(text) ]))
		const me = fork({ 'A.rbxm': model('base'), ...all('base') }, { 'A.rbxm': model('mine') }, { 'A.rbxm': model('theirs') })
		me.write({ ...all('in no commit'), 'B.rbxm': model('untouched') })
		me.tryGit('merge', '--autostash', 'max')
		const ui = open(me)
		me.write(all('saved'))
		for (const name of names) await ui.noteSaved(name)
		me.git('checkout', '-q', '--', 'models')
		me.git('merge', '--abort')
		const [ , line ] = await settle(ui)
		assert.deepEqual(names.map(me.read), names.map(() => 'in no commit'))
		const [ command, ...args ] = line.match(/git checkout \w+ -- :\/$/)[0].split(' ')
		execFileSync(command, args, { cwd: me.path('models') })
		assert.deepEqual([ names.map(me.read), me.read('A.rbxm'), me.read('B.rbxm') ], [ names.map(() => 'saved'), 'mine', 'untouched' ])
	})

	await t.test('over a change that git had put aside for the pull, if that is in it', async () => {
		for (const command of [ 'merge', 'rebase' ]) {
			const me = fork(files('base'), files('mine'), files('theirs'))
			me.write(files('in no commit'))
			me.tryGit(command, '--autostash', 'max')
			const ui = open(me)
			for (const file of [ 'A.rbxm', 'B.rbxm' ]) {
				await ui.save(file, model('saved'), hash('in no commit'), false)
				await ui.save(file, model('saved again'), hash('saved'), false)
			}
			await ui.save('C.rbxm', model('their version, changed'), hash('theirs'), false)
			await ui.take('A.rbxm', 'combined', { c1: 'mine' })
			await ui.take('B.rbxm', 'theirs') // This drops what the user had
			me.write({ 'A.rbxm': model('later'), 'B.rbxm': model('later') })
			await ui.noteSaved('A.rbxm')
			await ui.noteSaved('B.rbxm')
			me.git('add', 'A.rbxm', 'B.rbxm') // Otherwise git refuses to give up a merge
			me.git(command, '--abort')
			const [ back, left ] = await settle(ui)
			assert.match(back, /is back.*\[A\.rbxm\]/)
			assert.match(left, /something else now.*\[B\.rbxm, C\.rbxm\]/)
			assert.deepEqual([ 'A.rbxm', 'B.rbxm', 'C.rbxm' ].map(me.read), [ 'later', 'in no commit', 'in no commit' ])
		}
	})

	await t.test('and begins again before Lync has noticed', async () => {
		for (const command of [ 'merge', 'rebase' ]) {
			const { me, ui } = start(command, 'max')
			await ui.save('A.rbxm', model('saved'), hash('mine'), false)
			await ui.save('B.rbxm', model('their version, changed'), hash('theirs'), false)
			me.git(command, '--abort')
			me.tryGit(command, 'max')
			assert.match((await settle(ui))[0], /is back.*A\.rbxm, B\.rbxm/)
			assert.deepEqual([ await sidesOf(ui, 'A.rbxm'), await sidesOf(ui, 'B.rbxm') ], [ [ 'saved', 'theirs' ], [ 'mine', 'their version, changed' ] ])
			me.git(command, '--abort')
			await settle(ui)
			assert.deepEqual([ 'A.rbxm', 'B.rbxm', 'C.rbxm' ].map(me.read), [ 'saved', 'their version, changed', 'mine' ])
		}
	})

	await t.test('and goes on to something else before Lync has noticed', async () => {
		for (const command of [ 'merge', 'rebase' ]) {
			const { me, ui } = start(command, 'max')
			me.git('branch', 'other', 'main~1')
			await ui.save('A.rbxm', model('saved'), hash('mine'), false)
			me.write({ 'Other.rbxm': model('saved') })
			await ui.noteSaved('Other.rbxm')
			me.git(command, '--abort')
			me.git('checkout', '-q', '.')
			me.git('checkout', '-q', 'other')
			const [ back, left, advice ] = await settle(open(me))
			assert.match(back, /is back.*\[Other\.rbxm\]/)
			assert.match(left, /something else now.*\[A\.rbxm\]/)
			assert.deepEqual([ 'A.rbxm', 'Other.rbxm' ].map(me.read), [ 'base', 'saved' ])
			me.git(...advice.match(/git (checkout \w+ -- :\/)$/)[1].split(' '))
			assert.equal(me.read('A.rbxm'), 'saved')
			assert.deepEqual(await settle(ui), [])
		}
		const { me, ui } = start('merge', 'max')
		await ui.save('A.rbxm', model('saved'), hash('mine'), false)
		me.git('merge', '--abort')
		me.commit('Next')
		assert.match((await settle(ui))[0], /is back.*\[A\.rbxm\]/)
		assert.deepEqual([ me.read('A.rbxm'), me.git('status', '--porcelain') ], [ 'saved', 'M A.rbxm' ])
	})

	await t.test('and gives up the next one as well', async () => {
		for (const command of [ 'merge', 'rebase' ]) {
			const { me, ui } = start(command, 'max')
			await ui.save('A.rbxm', model('saved'), hash('mine'), false)
			me.write({ 'New.rbxm': model('new') })
			await ui.noteSaved('New.rbxm')
			for (const next of [ 'Next', 'And another one' ]) {
				me.git('add', '-A')
				me.git(command, '--abort')
				me.commit(next, { 'Next.rbxm': model(next) })
				assert.equal(me.tryGit(command, 'max'), 1)
				assert.match((await settle(ui))[0], /is back.*\[A\.rbxm, New\.rbxm\]/)
				assert.deepEqual([ 'A.rbxm', 'New.rbxm' ].map(me.read), [ 'saved', 'new' ])
			}
		}
	})

	await t.test('but not when it was finished before that', async () => {
		for (const command of [ 'merge', 'rebase' ]) {
			const { me, ui } = start(command, 'max')
			await ui.save('A.rbxm', model('saved'), hash('mine'), false)
			for (const file of [ 'A.rbxm', 'B.rbxm', 'C.rbxm' ]) await ui.take(file, 'theirs')
			me.git('-c', 'core.editor=:', ...command == 'merge' ? [ 'commit', '-q', '--no-edit' ] : [ 'rebase', '--skip' ])
			me.git('checkout', '-q', '-b', 'other', 'max~1')
			assert.deepEqual([ await settle(ui), me.git('status', '--porcelain') ], [ [], '' ])
		}
	})

	await t.test('like GitHub Desktop does it after "Squash and merge"', async () => {
		const { me, ui } = start('merge', '--squash', 'max')
		await ui.save('A.rbxm', model('saved'), hash('mine'), false)
		const commit = me.git('rev-parse', 'HEAD')
		me.git('add', '.')
		me.git('commit', '-q', '--no-edit')
		assert.deepEqual(await settle(ui), [])
		me.git('reset', '-q', '--hard', commit)
		assert.match((await settle(ui))[0], /is back.*A\.rbxm/)
		assert.deepEqual([ me.read('A.rbxm'), me.git('status', '--porcelain') ], [ 'saved', 'M A.rbxm' ])

		me.git('checkout', '-q', '.')
		me.tryGit('merge', '--squash', 'max')
		await ui.save('A.rbxm', model('saved'), hash('mine'), false)
		me.git('add', '.')
		me.git('commit', '-q', '--no-edit')
		await settle(ui)
		me.commit('Something else') // So this was no way to give up
		await settle(ui)
		me.git('reset', '-q', '--hard', commit)
		assert.deepEqual([ await settle(ui), me.read('A.rbxm') ], [ [], 'mine' ])
	})

	await t.test('under the name that the file had before', async () => {
		const long = 'a line that stays the same\n'.repeat(20)
		const me = fork({ 'Boat.rbxm': model(`${long}base`) }, { 'Boat.rbxm': model(`${long}mine`) }, { 'Boat.rbxm': null, 'Ship.rbxm': model(`${long}theirs`) })
		me.tryGit('merge', 'max')
		const ui = open(me)
		assert.deepEqual(await ui.names(), [ 'Ship.rbxm' ])
		await ui.save('Ship.rbxm', model('saved'), hash(`${long}mine`), false)
		await ui.save('Ship.rbxm', model('saved again'), hash('saved'), false)
		me.git('merge', '--abort')
		await settle(ui)
		assert.deepEqual([ me.read('Boat.rbxm'), me.git('status', '--porcelain') ], [ 'saved again', 'M Boat.rbxm' ])
	})

	await t.test('and never under that of a copy', async () => {
		const long = 'a line that stays the same\n'.repeat(20)
		const crates = text => ({ 'A/Crate.rbxm': model(long + text), 'B/Crate.rbxm': model(long + text) })
		const me = fork(crates('base'), crates('mine'), { 'B/Crate.rbxm': null, 'B/Box.rbxm': model(`${long}theirs`) })
		me.tryGit('merge', 'max')
		const ui = open(me)
		await ui.save('B/Box.rbxm', model('saved'), hash(`${long}mine`), false)
		me.git('merge', '--abort')
		await settle(ui)
		assert.deepEqual([ me.read('B/Crate.rbxm'), me.git('status', '--porcelain') ], [ 'saved', 'M B/Crate.rbxm' ])
	})
})

test('changes in other files make way for a rebase', async (t) => {
	const start = (mine = {}) => {
		const hut = process.platform == 'win32' ? 'Hut [x].rbxm' : 'Hut "1" [x]*.rbxm'
		const files = { 'A.rbxm': model('base'), [hut]: model('base'), 'Gone.rbxm': model('base'), 'code.luau': 'return 1\n' }
		return { me: fork(files, { 'A.rbxm': model('mine'), ...mine }, { 'A.rbxm': model('theirs'), 'N.rbxm': model('theirs') }), hut }
	}

	await t.test('and come back', async () => {
		const { me, hut } = start({ 'code.luau': 'return "mine"\n' })
		me.write({ 'code.luau': 'return 0\n' })
		me.git('stash') // Of the user
		const stash = me.git('rev-parse', 'refs/stash')
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'combined', { c1: 'theirs' })
		me.write({ [hut]: model('saved'), 'Gone.rbxm': null, 'code.luau': 'return "saved"\n', 'New.rbxm': model('new') })
		const { Message, Conflicts } = await ui.finish()
		assert.deepEqual([ Message, Conflicts.Operation ], [ 'The merge is finished', null ])
		assert.deepEqual([ 'A.rbxm', hut, 'Gone.rbxm', 'code.luau', 'New.rbxm' ].map(me.read), [ 'base+theirs', 'saved', undefined, 'return "saved"\n', 'new' ])
		assert.equal(me.git('show', 'HEAD:code.luau'), 'return "mine"') // What was saved later is in no commit
		assert.deepEqual([ me.git('rev-parse', 'refs/stash'), me.git('stash', 'list').split('\n').length, me.git('diff', '--cached', '--name-only') ], [ stash, 1, '' ])
		assert.deepEqual(me.git('log', '--format=%s').split('\n'), [ 'My work', 'Work of Max', 'Start' ])
	})

	await t.test('also when the next commit is in conflict, or a hook refuses this one', async () => {
		const { me, hut } = start()
		me.commit('Second', { 'N.rbxm': model('mine') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved') })
		if (process.platform != 'win32') {
			const hook = me.path('.git/hooks/prepare-commit-msg')
			fs.mkdirSync(path.dirname(hook), { recursive: true })
			fs.writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n', { mode: 0o755 })
			await refuses(ui.finish(), 409, /It says:\nno/)
			assert.deepEqual([ me.read(hut), (await ui.list()).CanFinish, me.git('stash', 'list') ], [ 'saved', true, '' ])
			fs.rmSync(hook)
		}
		const { Message, Conflicts } = await ui.finish()
		assert.match(Message, /more to decide$/)
		assert.deepEqual([ Conflicts.Files.map(({ Path }) => Path), me.read(hut), me.git('stash', 'list') ], [ [ 'N.rbxm' ], 'saved', '' ])
		await ui.take('N.rbxm', 'theirs')
		await ui.finish()
		assert.deepEqual([ me.read(hut), me.git('stash', 'list'), (await ui.state()).Operation ], [ 'saved', '', null ])
	})

	await t.test('or are one more conflict when a later commit is about the same file, but bring nothing else', async () => {
		const { me, hut } = start({ 'Tree.rbxm': model('tried'), 'Rock.rbxm': model('first') })
		me.commit('Second', { [hut]: model('later'), 'Tree.rbxm': null, 'Rock.rbxm': model('second') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved'), 'code.luau': 'return 2\n' })
		const { Message, Conflicts } = await ui.finish()
		assert.match(Message, /^That is done\. Your changes that were in no commit are in conflict/)
		assert.deepEqual([ Conflicts.Operation, Conflicts.Files.map(({ Path }) => Path), await sidesOf(ui, hut), me.read('code.luau') ], [ 'stash', [ hut ], [ 'saved', 'later' ], 'return 2\n' ])
		assert.deepEqual([ me.read('Tree.rbxm'), me.read('Rock.rbxm'), me.git('stash', 'list') ], [ undefined, 'second', '' ])
		await ui.take(hut, 'mine')
		assert.deepEqual(me.git('diff', 'HEAD', '--name-only').split('\n').length, 2) // The script and the hut
	})

	await t.test('or wait until everything is over', async () => {
		const { me, hut } = start()
		me.commit('Second', { [hut]: model('later') })
		me.commit('Third', { 'N.rbxm': model('mine') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved'), 'code.luau': 'return 2\n' })
		const { Message, Conflicts } = await ui.finish()
		assert.match(Message, /more to decide\. Your newest changes in Hut .*\.rbxm are put aside until everything is finished, and come back by themselves$/)
		assert.deepEqual([ Conflicts.Files.map(({ Path }) => Path), me.read(hut), me.read('code.luau') ], [ [ 'N.rbxm' ], 'later', 'return 2\n' ])
		assert.equal(me.git('show', `refs/stash:${hut}`).replace(/^.*\0/, ''), 'saved')

		// Also when Lync is closed meanwhile, and somebody else finishes
		ui.git.follow(() => {}) // It stays in the same process, but does nothing by itself any more
		await ui.list()
		me.git('checkout', '-q', '--', 'code.luau')
		me.git('add', 'N.rbxm')
		me.git('-c', 'core.editor=:', 'rebase', '--continue')
		const other = open(me)
		assert.match((await settle(other)).join(), /put aside to finish a rebase is back.*Hut/)
		assert.deepEqual([ (await other.state()).Operation, await sidesOf(other, hut), me.git('stash', 'list') ], [ 'stash', [ 'saved', 'later' ], '' ])
	})

	await t.test('or until somebody gives up', async () => {
		const { me, hut } = start()
		me.commit('Second', { [hut]: model('later'), 'N.rbxm': model('mine') })
		me.tryGit('rebase', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved') })
		await ui.noteSaved(hut)
		assert.match((await ui.finish()).Message, /put aside until everything is finished/)
		me.git('rebase', '--abort')
		assert.deepEqual([ (await settle(ui)).length, me.read(hut), me.read('A.rbxm') ], [ 1, 'saved', 'mine' ])
		assert.deepEqual([ me.git('diff', '--name-only').split('\n').length, me.git('stash', 'list') ], [ 1, '' ])
	})

	await t.test('or until another conflict is decided', async () => {
		const { me, hut } = start()
		me.commit('Second', { [hut]: model('later') })
		me.write({ 'N.rbxm': model('new here') })
		me.git('add', 'N.rbxm')
		me.git('stash', '--quiet')
		me.git('stash', 'apply', '--quiet')
		const stash = me.git('rev-parse', 'refs/stash')
		me.tryGit('rebase', '--autostash', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved') })
		const { Message, Conflicts } = await ui.finish()
		assert.match(Message, /^That is done\. Your changes that were in no commit are in conflict.*Hut .*come back by themselves$/)
		assert.deepEqual(Conflicts.Files.map(({ Path }) => Path), [ 'N.rbxm' ])
		await ui.take('N.rbxm', 'theirs')
		await settle(ui)
		assert.deepEqual([ await ui.names(), await sidesOf(ui, hut) ], [ [ hut ], [ 'saved', 'later' ] ])
		assert.deepEqual(me.git('stash', 'list', '--format=%gs').split('\n').length, 2) // Only those that are not from Lync
		assert.equal(me.git('rev-parse', 'stash@{1}'), stash)
	})

	await t.test('also when Lync ends in the middle of it', { skip: process.platform == 'win32' && 'needs a shell' }, async () => {
		const { me, hut } = start()
		me.tryGit('rebase', 'max')
		await open(me).take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved'), '.git/hooks/prepare-commit-msg': '#!/bin/sh\nkill -9 $LYNC\nexit 1\n' })
		fs.chmodSync(me.path('.git/hooks/prepare-commit-msg'), 0o755)
		const script = path.join(home, 'finish.js')
		fs.writeFileSync(script, `
			process.env.LYNC = process.pid
			const git = require(${JSON.stringify(require.resolve('../git.js'))}).createGit({ folder: ${JSON.stringify(me.folder)}, checkSeconds: 0 })
			require(${JSON.stringify(require.resolve('../conflicts.js'))}).createConflicts({ git, live: { refresh() {}, fileOf() {} } }).finish()
		`)
		assert.throws(() => execFileSync(process.execPath, [ script ]), { signal: 'SIGKILL' })
		assert.equal(me.read(hut), 'base')
		const other = open(me)
		assert.match((await settle(other)).join(), /put aside to finish a rebase is back.*Hut/)
		assert.deepEqual([ me.read(hut), me.git('stash', 'list') ], [ 'saved', '' ])
	})

	await t.test('or when git has brought back something else that was in no commit', async () => {
		const { me, hut } = start()
		me.write({ [hut]: model('before the pull') })
		me.tryGit('rebase', '--autostash', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved'), 'Gone.rbxm': model('saved') })
		const { Message, Conflicts } = await ui.finish()
		assert.match(Message, /^The merge is finished\. Changes in Hut .*\.rbxm that were in no commit could not be brought back/)
		assert.deepEqual([ Conflicts.Operation, me.read(hut), me.read('Gone.rbxm') ], [ null, 'before the pull', 'saved' ])
		me.commit('Now they are in one')
		assert.equal(me.tryGit(...Message.match(/"git (stash apply \w+)"/)[1].split(' ')), 1)
		assert.deepEqual([ await ui.names(), await sidesOf(ui, hut) ], [ [ hut ], [ 'saved', 'before the pull' ] ])
	})

	await t.test('while git itself cannot bring something back after a merge', async () => {
		const { me, hut } = start()
		me.write({ [hut]: model('before the pull') })
		me.tryGit('merge', '--autostash', 'max')
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		me.write({ [hut]: model('saved') })
		const { Message } = await ui.finish()
		assert.match(Message, /^The merge is finished\. Changes in Hut .*\.rbxm that were in no commit could not be brought back/)
		assert.deepEqual([ me.read(hut), me.git('show', `${Message.match(/stash apply (\w+)/)[1]}:${hut}`).replace(/^.*\0/, '') ], [ 'saved', 'before the pull' ])
	})

	await t.test('unless they are the state of a submodule', async () => {
		const library = repository()
		const old = library.commit('Old', { a: '1' })
		library.commit('New', { a: '2' })
		const { me } = start()
		me.git('checkout', '-q', 'HEAD~1')
		me.git('submodule', '--quiet', 'add', library.folder, 'lib')
		at(me.path('lib')).git('checkout', '-q', old)
		me.commit('With a library')
		me.git('branch', '-f', 'main')
		me.git('checkout', '-q', '-B', 'max')
		at(me.path('lib')).git('checkout', '-q', 'main')
		me.commit('Newer library', { 'A.rbxm': model('theirs') }, 'Max')
		me.git('checkout', '-q', 'main')
		me.git('submodule', '--quiet', 'update')
		me.commit('Mine', { 'A.rbxm': model('mine') })
		assert.equal(me.tryGit('rebase', 'max'), 1)
		const ui = open(me)
		await ui.take('A.rbxm', 'mine')
		assert.equal((await ui.finish()).Conflicts.Operation, null)
		assert.deepEqual([ me.git('stash', 'list'), me.git('log', '-1', '--format=%s') ], [ '', 'Mine' ])
	})
})

test('300 files', async () => {
	const files = text => Object.fromEntries(Array.from({ length: 300 }, (_, index) => [ `folder ${index % 7}/Model ${index}.rbxm`, model(`${text} ${index}`) ]))
	const me = fork(files('base'), files('mine'), files('theirs'))
	me.tryGit('merge', 'max')
	const ui = open(me)
	let startTime = performance.now()
	const { Files } = await ui.list()
	assert.deepEqual([ Files.length, new Set(Files.map(({ Theirs }) => Theirs.Name)).size, Files[299].Mine.Message ], [ 300, 1, 'My work' ])
	assert.ok(performance.now() - startTime < 3000, `the list took ${performance.now() - startTime} ms`)
	startTime = performance.now()
	for (const { Path } of Files.slice(0, 10)) await ui.take(Path, 'theirs')
	assert.ok(performance.now() - startTime < 10000, `ten decisions took ${performance.now() - startTime} ms`)
	me.git('checkout', '-q', '--ours', '.')
	me.git('add', '.')
	const { CanFinish, Files: resolved } = await ui.list()
	assert.deepEqual([ CanFinish, resolved[50].Resolution ], [ true, 'mine' ])
	await ui.finish()
})

test('over HTTP, with the map of the project', async (t) => {
	const PROJECT = JSON.stringify({ name: 'Test', port: 0, experienceId: 1, placeId: 2, tree: { ServerStorage: { $path: 'src' } } })
	const more = { 'src/Module.luau': 'local a = 1\nreturn a\n', 'src/Data.toml': 'a = 1\n', 'src/Notes.txt': 'one\n' }
	const theirs = { 'src/Module.luau': 'local a = 3\nreturn a\n', 'src/Data.toml': 'a = 3\n', 'src/Notes.txt': 'three\n' }
	const mine = { 'src/Module.luau': 'local a = 2\nreturn a\n', 'src/Data.toml': 'a = 2\n', 'src/Notes.txt': 'two\n' }
	const me = fork(
		{ 'default.project.json': PROJECT, 'src/Bank & co.rbxm': model('base'), ...more },
		{ 'default.project.json': PROJECT.replace('Test', 'Mine'), 'src/Bank & co.rbxm': model('mine'), ...mine },
		{ 'default.project.json': PROJECT.replace('Test', 'Theirs'), 'src/Bank & co.rbxm': model('theirs'), ...theirs }
	)
	process.chdir(me.folder)
	const serve = async () => {
		const mapper = createMapper({ projectFile: 'default.project.json', resolvePackage: async () => ({ error: 'offline' }) })
		const live = createLive({ mapper, version: 'Test', projectFile: 'default.project.json', mode: 'serve', debug: false, sourcemap: false, jobCommands: {}, configPath: '' })
		const git = createGit({ folder: me.folder, checkSeconds: 0 })
		const server = createServer({ live, git, conflicts: createConflicts({ git, live, analyze }), mode: 'serve', configPath: '' })
		const port = await server.listen(0, '127.0.0.1')
		await live.refresh()
		await git.refresh()
		server.setReady()
		const ask = (type, parameters = {}, body, headers = {}) => new Promise((resolve, reject) => {
			const url = `/?${Object.entries(parameters).map(([ name, value ]) => `${name}=${encodeURIComponent(value)}`).join('&')}`
			const req = http.request({ port, host: '127.0.0.1', path: url, agent: false, method: body == undefined ? 'GET' : 'POST', headers: { Key: 'me', Type: type, ...headers } }, (res) => {
				const parts = []
				res.on('data', part => parts.push(part))
				res.on('end', () => {
					const bytes = Buffer.concat(parts)
					resolve({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString(), get json() { return JSON.parse(bytes) } })
				})
			})
			req.on('error', reject)
			req.end(body)
		})
		return { live, git, ask, close: server.close, entry: name => live.tree()[`tree/ServerStorage/${name}`] }
	}
	const errors = []
	const print = console.error
	console.error = (...message) => errors.push(message.join(' '))
	const { live, git, ask, close, entry } = await serve()
	const before = { ...live.tree() }
	const batch = async file => (await ask('SourceBatch', {}, JSON.stringify([ [ file, 'Lua' ] ]))).bytes.readUInt32LE(0)

	await t.test('the map and every answer say how things stand', async () => {
		const { Git } = (await ask('Map')).json.info
		assert.deepEqual([ Git.Branch, Git.Operation, Git.Conflicts, Git.ConflictsId ], [ 'main', null, 0, '' ])
		me.tryGit('merge', 'max')
		await git.refresh()
		await live.refresh()
		const answer = (await ask('ModifiedSince', {}, undefined, { Session: live.sessionId, Revision: '0' })).json
		assert.deepEqual([ answer.Git.Operation, answer.Git.Conflicts ], [ 'merge', 5 ])
	})

	await t.test('files with both versions in them do not reach Studio, and nothing disappears there', async () => {
		assert.match(me.read('src/Module.luau'), /^<<<<<<< /)
		assert.deepEqual(live.tree(), before)
		assert.deepEqual(live.changesSince(0), {})
		assert.equal(await batch('src/Module.luau'), 0xFFFFFFFF)
		await live.refresh()
		const files = [ 'default.project.json', 'src/Data.toml', 'src/Module.luau', 'src/Notes.txt' ]
		assert.deepEqual(files.map(file => errors.filter(error => error.replaceAll('\\', '/').includes(file) && error.includes('merge conflict')).length), [ 1, 1, 1, 1 ])
		for (const Force of [ '0', '1' ]) {
			const answer = await ask('ReverseSync', { Path: 'src/Module.luau', BaseHash: entry('Module').Hash, Force }, 'return "Studio"\n')
			assert.equal(answer.status, 500)
			assert.match(answer.text, /merge conflict/)
		}
		assert.match(me.read('src/Module.luau'), /^<<<<<<< /)
	})

	await t.test('a server that starts now leaves those alone in Studio', async () => {
		me.git('checkout', '--ours', 'default.project.json')
		const other = await serve()
		assert.deepEqual([ 'Module', 'Data', 'Notes' ].map(name => other.entry(name).Missing), [ true, true, true ])
		assert.ok(other.entry('Bank & co').Hash)
		other.close()
	})

	await t.test('the requests', async () => {
		const { Files, TheirName } = (await ask('Conflicts')).json
		assert.deepEqual([ TheirName, Files.map(({ File, Kind }) => [ File, Kind ]) ], [ 'Max', [
			[ 'default.project.json', 'text' ], [ 'src/Bank & co.rbxm', 'model' ], [ 'src/Data.toml', 'text' ], [ 'src/Module.luau', 'text' ], [ 'src/Notes.txt', 'text' ]
		] ])
		const { Path } = Files[1]
		const { Token, Clashes } = (await ask('Conflict', { Path })).json
		assert.equal(Clashes.length, 1)
		assert.deepEqual((await ask('ConflictPieces', { Path, Token })).json, { Token, Pieces: [ { Id: 'p1', Clash: 'c1', Mine: 'mine', Theirs: 'theirs' } ] })
		assert.equal((await ask('ConflictPieces', { Path, Token: 'old' })).status, 409)
		const many = Object.fromEntries(Array.from({ length: 3000 }, (_, index) => [ `p${index}`, 'mine' ]))
		const shown = await ask('ConflictPreview', { Path, Side: 'mine', Clash: 'c1' }, JSON.stringify({ Picks: { ...many, c1: 'theirs' } }))
		assert.deepEqual([ shown.status, shown.text ], [ 200, '<roblox!\0mine,mine,c1,theirs' ])
		assert.equal((await ask('ConflictPreview', { Path, Side: 'theirs' })).text, '<roblox!\0theirs,theirs,,')
		assert.equal((await ask('ConflictPreview', { Path, Side: 'elsewhere' })).status, 400)
		assert.equal((await ask('Conflict', { Path: 'src/Other.rbxm' })).status, 404)
		assert.equal((await ask('Conflict')).status, 404)
		assert.deepEqual((({ status, text }) => [ status, text ])(await ask('ResolveConflict', { Path, Token: 'old' }, '{"Choice":"mine"}')).map(String)[0], '409')
		for (const body of [ '{', '{"Choice":"combined"}', 'null' ]) assert.equal((await ask('ResolveConflict', { Path, Token }, body)).status, 400)
		assert.equal((await ask('FinishConflicts', {}, '')).status, 409)

		const revision = live.revision()
		const resolved = (await ask('ResolveConflict', { Path, Token }, '{"Choice":"combined","Picks":{"c1":"theirs"}}')).json
		assert.equal(resolved.Conflicts.Files[1].Resolution, 'combined')
		assert.deepEqual(Object.keys(live.changesSince(revision)), [ 'tree/ServerStorage/Bank & co' ]) // Studio gets it with its next question
		assert.equal((await ask('ReopenConflict', { Path }, '')).json.Conflicts.Files[1].IsResolved, false)
		await ask('ResolveConflict', { Path, Token }, '{"Choice":"combined","Picks":{"c1":"theirs","p1":"mine"}}')
		assert.equal(me.read(Path), 'base+mine')
		await ask('ReopenConflict', { Path }, '')

		const made = await ask('NewFile', { Folder: 'src', Name: 'Barn', Extension: 'rbxm', Project: live.projectId }, model('new'))
		assert.equal(made.status, 200, made.text)
		assert.deepEqual(Object.keys(JSON.parse(me.read('.git/lync-saved.json')).files), [ 'src/Barn.rbxm' ]) // Giving up can remove it as well
		const save = (BaseHash, text) => ask('ReverseSync', { Path, BaseHash }, model(text))
		const refused = await save(hash('something else'), 'saved')
		assert.deepEqual([ refused.status, refused.headers['x-lync-conflict'], me.read(Path) ], [ 409, '1', 'mine' ])
		// Studio can still have what was decided before. The file gets more than that, and Studio gets it as well, because the answer is about what it has sent
		assert.deepEqual([ (await save(hash('base+mine'), 'later')).json, me.read(Path), entry('Bank & co').Hash ], [ { Hash: hash('later') }, 'base+mine+later', hash('base+mine+later') ])
		assert.deepEqual((await save(hash('base+mine+later'), 'saved')).json, { Hash: hash('saved') })
		const now = (await ask('Conflict', { Path })).json
		assert.deepEqual([ now.Mine, now.Theirs, now.IsMineKept ], [ [ 'saved' ], [ 'base+mine+later' ], false ])
		await ask('ResolveConflict', { Path, Token: now.Token }, '{"Choice":"theirs"}')

		me.write({ 'src/Module.luau': 'return 4\n' }) // An editor has resolved it, but nobody has told git
		await live.refresh()
		assert.equal(await batch('src/Module.luau'), 9)
		me.write({ 'src/Data.toml': 'a = 4\n', 'src/Notes.txt': 'four\n' })
		me.git('add', '.')
		const finished = await ask('FinishConflicts', {}, '')
		assert.deepEqual([ finished.status, finished.json.Conflicts.Operation, finished.json.Message ], [ 200, null, 'The merge is finished' ])
		assert.equal(me.git('status', '--porcelain'), '')
	})
	console.error = print
	close()
})
