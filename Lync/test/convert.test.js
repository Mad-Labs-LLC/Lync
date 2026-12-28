// How data files, translations and Excel tables arrive, and what is said about files with mistakes. Run `node --test` in the Lync folder.
const assert = require('assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const process = require('process')
const test = require('node:test')

const XLSX = require('xlsx')

const { convertSource } = require('../convert/index.js')
const { withholdErrors } = require('../output.js')
const { validate } = require('../validator/validator.js')

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'lync-test-'))
process.on('exit', () => fs.rmSync(folder, { force: true, recursive: true }))

const TYPES = { '.json': 'JSON', '.yaml': 'YAML', '.toml': 'TOML', '.csv': 'Localization', '.txt': 'PlainText' }

/** Converts a file with the given contents. The result is text, for translations the entries. */
function convert(name, contents) {
	const file = path.join(folder, name)
	fs.writeFileSync(file, contents)
	const type = name.endsWith('.model.json') ? 'JsonModel' : name.endsWith('.excel.json') ? 'Excel' : TYPES[path.extname(name)]
	const result = convertSource(type, file).toString()
	return type == 'Localization' ? JSON.parse(result) : result
}

/** The same, for a module on a single line. */
function convertToLine(name, contents) {
	return convert(name, contents).replace(/\n\t*/g, ' ')
}

/** What a function returns, and what it prints without the colors. */
function listen(func) {
	const { result, errors } = withholdErrors(func)
	return { result, printed: errors.join('\n').replace(/\x1b\[\d+m/g, '') }
}

test('data modules', async (t) => {
	await t.test('layout', () => {
		assert.equal(convert('a.json', '{ "list": [1, { "a": true }], "none": [], "empty": {}, "null": null, "A b": "x" }'),
			'return {\n\tlist = {\n\t\t1,\n\t\t{\n\t\t\ta = true,\n\t\t},\n\t},\n\tnone = {},\n\tempty = {},\n\tnull = nil,\n\t["A b"] = "x",\n}')
		for (const text of [ 'null', 'false', '0', '""', '"x"' ]) assert.equal(convert('a.json', text), 'return ' + text.replace('null', 'nil'))
	})

	await t.test('text keeps every character', () => {
		assert.equal(convertToLine('a.json', JSON.stringify({ t: 'a\nb\r"c" \\d\\ \t\u0001é\u007f' })), 'return { t = "a\\nb\\r\\"c\\" \\\\d\\\\ \t\\001é\u007f", }')
	})

	await t.test('keys that are not names get brackets', () => {
		assert.equal(convertToLine('a.json', '{ "end": 1, "true": 2, "1": 3, "a-b": 4, "": 5, "continue": 6, "constructor": 7, "__proto__": 8 }'),
			'return { ["1"] = 3, ["end"] = 1, ["true"] = 2, ["a-b"] = 4, [""] = 5, continue = 6, constructor = 7, __proto__ = 8, }')
	})

	await t.test('YAML', () => {
		assert.equal(convertToLine('a.yaml', '1: one\n"2": two\ntrue: yes\n1.5: x\n~: y\n'), 'return { [1] = "one", ["2"] = "two", [true] = "yes", [1.5] = "x", [""] = "y", }')
		assert.equal(convertToLine('a.yaml', 'b: 1\n"10": 2\n"9": 3\n'), 'return { ["9"] = 3, ["10"] = 2, b = 1, }') // As from JSON
		assert.equal(convertToLine('a.yaml', 'base: &base { hp: 1, mp: 2 }\nboss:\n  <<: *base\n  hp: 9\n'), 'return { base = { hp = 1, mp = 2, }, boss = { hp = 9, mp = 2, }, }')
		assert.equal(convertToLine('a.yaml', 'a: .inf\nb: -.inf\nc: .nan\nd: 2026-12-20\n'), 'return { a = math.huge, b = -math.huge, c = 0/0, d = "2026-12-20", }')
		assert.equal(convertToLine('a.yaml', 'a: !!set { x, y }\n'), 'return { a = { x = true, y = true, }, }')
		assert.equal(convert('a.yaml', 'a: &a 7\nb:\n' + '  - *a\n'.repeat(300)).split('7').length, 302)
		for (const text of [ '', '# beta: true\n' ]) assert.equal(convert('a.yaml', text), 'return {}')
	})

	await t.test('TOML 1.0', () => {
		assert.equal(convertToLine('a.toml', 'physics.gravity = 196.2\nlist = [1, 2.5, "x"]\nhex = 0xFF\nfar = inf\nid = 9007199254740993\n'),
			'return { physics = { gravity = 196.2, }, list = { 1, 2.5, "x", }, hex = 255, far = math.huge, id = 9007199254740992, }')
		assert.equal(convertToLine('a.toml', 'a = 2026-12-20T00:00:00-08:00\nb = 2026-12-20\nc = 08:30:00\nd = 2026-12-20T08:30:00.5\n'),
			'return { a = "2026-12-20T08:00:00.000Z", b = "2026-12-20", c = "08:30:00", d = "2026-12-20T08:30:00.500", }')
	})

	await t.test('line endings of the file do not get into texts', () => {
		assert.equal(convertToLine('a.yaml', 'a: |\r\n  one\r\n  two\r\n'), 'return { a = "one\\ntwo\\n", }')
		assert.equal(convertToLine('a.toml', 'a = """\r\none\r\ntwo"""\r\n'), 'return { a = "one\\ntwo", }')
	})

	await t.test('a byte order mark is ignored, other encodings are refused', () => {
		assert.equal(convertToLine('a.json', '\ufeff{ "a": 1 }'), 'return { a = 1, }')
		assert.equal(convertToLine('a.toml', '\ufeffa = 1'), 'return { a = 1, }')
		assert.equal(convertToLine('a.yaml', '\ufeffa: 1'), 'return { a = 1, }')
		assert.equal(convert('a.model.json', '\ufeff{}'), '{}')
		assert.equal(convert('a.txt', '\ufeffa\r\n'), 'a\r\n')
		for (const name of [ 'a.csv', 'a.json' ]) assert.throws(() => convert(name, Buffer.from('Key\n"\xc9p\xe9e"', 'latin1')), /UTF-8/)
	})

	await t.test('mistakes are explained with their line', () => {
		assert.throws(() => convert('a.json', '{\n"a": 1,\n}'), /^Error: Malformed JSON: .*\(line 3/)
		assert.throws(() => convert('a.yaml', 'a: 1\na: 2\n'), /^Error: Malformed YAML: .* at line 2/)
		assert.throws(() => convert('a.toml', 'a = 1\nb =\n'), /^Error: Malformed TOML: .*\(line 2, column 4\)$/)
	})
})

test('translations', async (t) => {
	const entry = (Key, Source, Values) => ({ Key, Source, Values })

	await t.test('quotation marks, apostrophes, line breaks and spaces', () => {
		assert.deepEqual(convert('a.csv', '\ufeffKey,Source,Context,Example,fr\r\nA,"Hi, ""you""",,,L\'île\r\n"B","two\nlines",x,y," z "\r\n#1,5" gun,,,C:\\new\r\n'), [
			{ Key: 'A', Source: 'Hi, "you"', Context: '', Example: '', Values: { fr: 'L\'île' } },
			{ Key: 'B', Source: 'two\nlines', Context: 'x', Example: 'y', Values: { fr: ' z ' } },
			{ Key: '#1', Source: '5" gun', Context: '', Example: '', Values: { fr: 'C:\\new' } }
		])
	})

	await t.test('blank rows are left out', () => {
		assert.deepEqual(convert('a.csv', 'Key,Source,fr,it\nA,a,,x\n\n,,,\n  ,,x,\n,b,y,\n'), [ entry('A', 'a', { fr: '', it: 'x' }), entry('', 'b', { fr: 'y' }) ])
	})

	await t.test('of rows for the same text only the first is used, and that is said once', () => {
		const { result, printed } = listen(() => convert('a.csv', 'Key,Source,Context,fr\nA,a,,1\nB,a,,2\nA,b,,3\nA,c,,4\n,a,,5\n,a,Gui,6\n,a\n'))
		assert.deepEqual(result.map(({ Values }) => Values.fr), [ '1', '2', '5', '6' ])
		assert.match(printed, /^\[.*a\.csv\]\n └── There is more than one row for 'A', 'a'; only the first one is used$/)
	})

	await t.test('other separators and spellings', () => {
		assert.deepEqual(convert('a.csv', 'key;SOURCE;fr\nA;a,b;"x;y"\n'), [ entry('A', 'a,b', { fr: 'x;y' }) ])
		assert.deepEqual(convert('a.csv', 'Key, Source, fr\nA, a, "x, y"\n'), [ entry('A', 'a', { fr: 'x, y' }) ])
	})

	await t.test('a table that cannot work is explained', () => {
		for (const text of [ '', 'Name,fr\nA,x\n', 'Key\tSource\nA\ta\n' ]) assert.throws(() => convert('a.csv', text), /Key or Source/)
		const { result, printed } = listen(() => convert('a.csv', 'Key,Source,fr\nA,Hello, you,x\n'))
		assert.deepEqual(result, [ entry('A', 'Hello', { fr: ' you' }) ])
		assert.match(printed, /a\.csv[^]*'A'/)
	})
})

test('Excel tables', async (t) => {
	const sheets = {
		Ranks: [ [ 'Rank', 'Title', 0, null ], [ 0, 'New', 5, 'x' ], [ 1, 'Old', 6, null ], [ false, 'Off', 7, null ], [ null, null, null, null ], [ null, 'Lost', 8, null ] ],
		'Dana\'s List': [ [ 'Id', 'Cost' ], [ 'Axe', 3 ], [ 'constructor', 4 ] ],
		Loot: [ [ 'Goblin', 'Gold', 5 ], [ 'Goblin', 'Knife', 1 ], [ 'Ogre', 'Gold', 9 ], [ 'Ogre', 'Gold', 2 ] ],
		Faulty: [ [ 'Hat', { t: 'e', v: 0x17 } ], [ 'Cape', 25 ], [ 'Hat', { t: 'e', v: 0x2A } ] ],
		Empty: []
	}
	const workbook = XLSX.utils.book_new()
	for (const name in sheets) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheets[name]), name)
	workbook.Workbook = { Names: [
		{ Name: 'Costs', Ref: '\'Dana\'\'s List\'!$A$1:$B$2' }, { Name: 'Gone', Ref: 'Ranks!#REF!' },
		{ Name: 'Copied', Sheet: 0, Ref: 'Ranks!$A$1:$B$1' }, { Name: 'Copied', Ref: 'Loot!$A$1:$B$1' },
		{ Name: 'Local', Sheet: 0, Ref: 'Ranks!$A$1:$B$1' }, { Name: 'Local', Sheet: 2, Ref: 'Loot!$A$1:$B$1' }
	] }
	XLSX.writeFile(workbook, path.join(folder, 'Book.xlsx'))
	delete workbook.Workbook
	XLSX.writeFile(workbook, path.join(folder, 'Old.xls'), { bookType: 'biff8' })

	const table = (ref, hasHeader, numColumnKeys, lastColumnKeyUsesIndices = false, spreadsheet = 'Book.xlsx') =>
		convertToLine('a.excel.json', JSON.stringify({ spreadsheet, ref, hasHeader, numColumnKeys, lastColumnKeyUsesIndices }))

	await t.test('keys keep their type, and only rows without a key are left out', () => {
		const { result, printed } = listen(() => table('Ranks!A1:D6', true, 1))
		assert.equal(result, 'return { [0] = { Title = "New", [0] = 5, ["2"] = "x", }, [1] = { Title = "Old", [0] = 6, ["2"] = nil, }, [false] = { Title = "Off", [0] = 7, ["2"] = nil, }, }')
		assert.match(printed, /a\.excel\.json[^]*Left out row 6:/)
	})

	await t.test('lists have no entries for blank rows', () => {
		assert.equal(table('Ranks!A4:B6', false, 0), 'return { { false, "Off", }, { nil, "Lost", }, }')
		assert.equal(table('Loot!B2:C99', false, 0), 'return { { "Knife", 1, }, { "Gold", 9, }, { "Gold", 2, }, }')
		assert.equal(table('Empty!A:C', true, 1), 'return {}')
	})

	await t.test('several keys', () => {
		const { result, printed } = listen(() => table('Loot!A:C', false, 2))
		assert.equal(result, 'return { Goblin = { Gold = { 5, }, Knife = { 1, }, }, Ogre = { Gold = { 2, }, }, }')
		assert.match(printed, /There is more than one row for 'Ogre \/ Gold'; only the last one is used$/)
		assert.deepEqual(listen(() => table('Loot!A3:C', false, 2, true)), { result: 'return { Ogre = { Gold = { { 9, }, { 2, }, }, }, }', printed: '' })
	})

	await t.test('cells that show an error are named, and so are keys that are there twice', () => {
		const { result, printed } = listen(() => table('Faulty!A1:B3', false, 1))
		assert.equal(result, 'return { Hat = { nil, }, Cape = { 25, }, }')
		assert.match(printed, /^\[.*a\.excel\.json\]\n └── These cells of 'Book\.xlsx' show an error, so they have no value: B1 \(#REF!\), B3 \(#N\/A\)\n\[.*\]\n └── There is more than one row for 'Hat'; .*$/)
	})

	await t.test('names of sheets and ranges', () => {
		const expected = 'return { Axe = { Cost = 3, }, }'
		for (const ref of [ 'Costs', '=costs', 'Dana\'s List!A1:B2', '\'dana\'\'s list\'!$a$1:$b$2' ]) assert.equal(table(ref, true, 1), expected)
		assert.equal(table('Dana\'s List!A1:B3', true, 1), 'return { Axe = { Cost = 3, }, constructor = { Cost = 4, }, }')
		assert.equal(table('A2:B2', false, 0, false, 'Old.xls'), 'return { { 0, "New", }, }')
	})

	await t.test('names that a copy of a sheet has as well', () => {
		assert.deepEqual(listen(() => table('Copied', false, 0)), { result: 'return { { "Goblin", "Gold", }, }', printed: '' })
		const { result, printed } = listen(() => table('Local', false, 0))
		assert.equal(result, 'return { { "Rank", "Title", }, }')
		assert.match(printed, /'Local' is a name on 2 sheets of 'Book\.xlsx'; the one on 'Ranks' is used$/)
	})

	await t.test('what is wrong with a table is explained', () => {
		assert.throws(() => table('Ranking!A1:C6', true, 1), /'Book\.xlsx' has no sheet 'Ranking', only 'Ranks', /)
		assert.throws(() => table('Gone', true, 1), /deleted/)
		for (const ref of [ 'Cots', 'Ranks!', 'Ranks!1:3', 'Ranks!C6:A1' ]) assert.throws(() => table(ref, true, 1), /neither a range/)
		assert.throws(() => table('Ranks!A1:B6', true, 2), /'numColumnKeys'/)
		assert.throws(() => table('Ranks!A1:B6', true, 1, false, 'Missing.xlsx'), /'Missing\.xlsx' does not exist/)
	})
})

test('validators', async (t) => {
	await t.test('a file that cannot be used is named, and nothing is thrown', () => {
		for (const type of [ 'MainProject', 'SubProject', 'Meta', 'Model', 'Excel' ]) {
			for (const text of [ '{ "a": 1, }', '', 'null', '[]' ]) {
				const { result, printed } = listen(() => validate(type, 'src/File.json', text))
				assert.equal(result, undefined)
				assert.match(printed, /src.File\.json\]\n └── (Malformed JSON: |Must be an object$)/)
			}
		}
	})

	await t.test('meta files', () => {
		assert.deepEqual(validate('Meta', 'a.meta.json', '\ufeff{ "className": "Actor" }'), { className: 'Actor' })
		assert.deepEqual(validate('Meta', 'a.meta.yaml', 'properties: &x { Level: 1 }\nattributes:\n  <<: *x\n'), { properties: { Level: 1 }, attributes: { Level: 1 } })
		assert.deepEqual(validate('Meta', 'a.meta.yaml', '# nothing yet'), {})
		assert.deepEqual({ ...validate('Meta', 'a.meta.toml', 'className = "Actor"') }, { className: 'Actor' })
	})

	await t.test('JSON models', () => {
		const check = json => listen(() => validate('Model', 'src/Shop.model.json', JSON.stringify(json)))
		const model = { name: 'Shop', className: 'Model', attributes: { Rent: 1 }, tags: [ 'Rentable' ], children: [ { className: 'Part', attributes: {}, tags: [] } ] }
		assert.deepEqual(check(model), { result: model, printed: '' })
		assert.match(check({ ...model, name: 'Store' }).printed, /'name'[^]*no effect/)
		assert.match(check({ children: [ { properties: { Name: 'Lid' } } ] }).printed, /Name'[^]*'className'/)
		for (const json of [ { tags: 'Rentable' }, { attributes: [ 1 ] } ]) assert.equal(check(json).result, undefined)
	})
})
