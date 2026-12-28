/*
	Terrain that was saved into a file: one TerrainRegion, with all of its cells in the property SmoothGrid. Two people can work on
	different places of it, and even next to each other, because it is merged cell by cell.

	SmoothGrid: a version (1), the size of a chunk as a power of two (5: 32 × 32 × 32 cells of 4 studs), and then the chunks. A chunk
	has its position as the difference to the one before (three big-endian Int32, all first bytes, then all second bytes and so on),
	and runs of equal cells, first along x, then z, then y. A run starts with the material (6 bits). 0x40: the next byte says how full
	the cells are, which are full otherwise (or empty for air, material 0). 0x80: the next byte is the number of cells - 1. If that is
	0 although there is a byte for the fullness, a byte for the water in the cell follows.
*/

const { TYPE, Node, textValue, writeModel } = require('./rbxm.js')
const { SIDES, otherSide, mergeModels } = require('./merge.js')
const { changesOf, clashesOf } = require('./report.js')
const { common, digest, isAboutQuestions, layOutPieces } = require('./pieces.js')
const { NOWHERE, floatsValue, placementValue, attributesValue } = require('./values.js')

const CHUNK_SIZE = 32
const CELLS = CHUNK_SIZE ** 3
const CELL_STUDS = 4
const MAX_CLASHES = 6
const MAX_CHANGES = 200
const MAX_CHUNKS_READ = 100 // Enough to say what somebody has done to an area
const WATER = 1 // The number of the material

/** The materials by their numbers in SmoothGrid, and the colors that they usually have */
const MATERIALS = [
	[ 'air', [ 0, 0, 0 ] ], [ 'water', [ 30, 110, 170 ] ], [ 'grass', [ 106, 127, 63 ] ], [ 'slate', [ 63, 127, 107 ] ], [ 'concrete', [ 127, 102, 63 ] ], [ 'brick', [ 138, 86, 62 ] ],
	[ 'sand', [ 143, 126, 95 ] ], [ 'wood planks', [ 139, 109, 79 ] ], [ 'rock', [ 102, 108, 111 ] ], [ 'glacier', [ 101, 176, 234 ] ], [ 'snow', [ 195, 199, 218 ] ], [ 'sandstone', [ 137, 90, 71 ] ],
	[ 'mud', [ 58, 46, 36 ] ], [ 'basalt', [ 30, 30, 37 ] ], [ 'ground', [ 102, 92, 59 ] ], [ 'cracked lava', [ 232, 156, 74 ] ], [ 'asphalt', [ 115, 123, 107 ] ], [ 'cobblestone', [ 132, 123, 90 ] ],
	[ 'ice', [ 129, 194, 224 ] ], [ 'leafy grass', [ 115, 132, 74 ] ], [ 'salt', [ 198, 189, 181 ] ], [ 'limestone', [ 206, 173, 148 ] ], [ 'pavement', [ 148, 148, 140 ] ],
]

/**
 * @typedef {Object} Chunk
 * @property {number[]} position In chunks
 * @property {Buffer} runs
 */

/**
 * @param {string} value Of SmoothGrid
 * @returns {Map<string, Chunk>?} Nothing if it is stored in an unknown way
 */
function readGrid(value) {
	const data = Buffer.from(value.substring(5), 'latin1')
	if (data[0] != 1 || 1 << data[1] != CHUNK_SIZE) return
	const chunks = new Map()
	let position = [ 0, 0, 0 ]
	let at = 2
	while (at < data.length) {
		position = position.map((before, axis) => (before + (data[at + axis] << 24 | data[at + 3 + axis] << 16 | data[at + 6 + axis] << 8 | data[at + 9 + axis])) | 0)
		const start = at += 12
		for (let cells = 0; cells < CELLS;) {
			if (at >= data.length) return
			const head = data[at++]
			if (head & 0x40) at++
			if (!(head & 0x80)) {
				cells++
				continue
			}
			const length = data[at++] + 1
			if (length == 1 && head & 0x40) at++
			cells += length
			if (cells > CELLS) return
		}
		chunks.set(position.join(), { position, runs: data.subarray(start, at) })
	}
	return at == data.length ? chunks : undefined
}

/**
 * @param {Chunk?} chunk
 * @returns {Int32Array} For every cell: the material, 2^8 * how full it is, and 2^16 * the water in it. Without a chunk, all is air
 */
function readCells(chunk) {
	const cells = new Int32Array(CELLS)
	for (let index = 0, at = 0; chunk && index < CELLS;) {
		const head = chunk.runs[at++]
		const material = head & 0x3F
		const fullness = head & 0x40 ? chunk.runs[at++] : material == 0 ? 0 : 255
		const length = head & 0x80 ? chunk.runs[at++] + 1 : 1
		const water = length == 1 && (head & 0xC0) == 0xC0 ? chunk.runs[at++] : 0
		cells.fill(material | fullness << 8 | water << 16, index, index += length)
	}
	return cells
}

/** @returns {number[]} The position of a cell of a chunk, in cells */
const cellAt = (position, index) => [ index % CHUNK_SIZE, index >> 10, (index >> 5) % CHUNK_SIZE ].map((part, axis) => position[axis] * CHUNK_SIZE + part)

/**
 * @param {number[]} position
 * @param {Int32Array} cells
 * @returns {Chunk?} The same bytes as Studio writes. Nothing if all is air
 */
function writeCells(position, cells) {
	if (cells.every(cell => cell == 0)) return null
	const runs = []
	for (let index = 0; index < CELLS;) {
		const cell = cells[index]
		const material = cell & 255
		const fullness = cell >> 8 & 255
		const water = cell >> 16
		let length = 1
		while (!water && length < 256 && index + length < CELLS && cells[index + length] == cell) length++
		const hasFullness = water || fullness != (material == 0 ? 0 : 255)
		runs.push(material | (hasFullness ? 0x40 : 0) | (length > 1 || water ? 0x80 : 0))
		if (hasFullness) runs.push(fullness)
		if (length > 1 || water) runs.push(length - 1)
		if (water) runs.push(water)
		index += length
	}
	return { position, runs: Buffer.from(runs) }
}

/**
 * @param {Chunk[]} chunks
 * @returns {string} The value of SmoothGrid
 */
function writeGrid(chunks) {
	const parts = [ Buffer.from([ 1, Math.log2(CHUNK_SIZE) ]) ]
	let before = [ 0, 0, 0 ]
	for (const { position, runs } of chunks.sort(({ position: a }, { position: b }) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])) {
		const difference = position.map((next, axis) => next - before[axis])
		parts.push(Buffer.from([ 24, 16, 8, 0 ].flatMap(shift => difference.map(number => number >> shift & 255))), runs)
		before = position
	}
	const data = Buffer.concat(parts)
	const head = Buffer.alloc(5, TYPE.STRING)
	head.writeUInt32LE(data.length, 1)
	return Buffer.concat([ head, data ]).toString('latin1')
}

/**
 * @param {string[]} keys Of chunks
 * @returns {string[][]} Those that touch each other are together, the largest areas first
 */
function areasOf(keys) {
	const left = new Set(keys)
	const areas = []
	for (const key of left) {
		left.delete(key)
		const area = [ key ]
		for (const next of area) {
			const [ x, y, z ] = next.split(',').map(Number)
			for (let index = 0; index < 27; index++) {
				const other = [ x + index % 3 - 1, y + Math.floor(index / 3) % 3 - 1, z + Math.floor(index / 9) - 1 ].join()
				if (left.delete(other)) area.push(other)
			}
		}
		areas.push(area)
	}
	return areas.sort((a, b) => b.length - a.length)
}

/**
 * @param {number[][]} positions
 * @param {number} studs How long one step is
 * @returns {{ Where: string, extent: string }} "the area around 64, 0, -320" and "128 × 256 studs"
 */
function describeArea(positions, studs) {
	const ends = [ 0, 1, 2 ].map(axis => {
		const all = positions.map(position => position[axis])
		return [ all.reduce((a, b) => Math.min(a, b)) * studs, (all.reduce((a, b) => Math.max(a, b)) + 1) * studs ]
	})
	return {
		Where: `the area around ${ends.map(([ from, to ]) => Math.round((from + to) / 2)).join(', ')}`,
		extent: `${ends[0][1] - ends[0][0]} × ${ends[2][1] - ends[2][0]} studs`,
	}
}

/** What the differences between two states of cells look like, the most frequent ones first. `isCounted` picks the cells @returns {string[]} */
function describeCells(pairs, isCounted = () => true) {
	const counts = { 'added ground': 0, 'took ground away': 0, 'painted the ground': 0, 'changed the water': 0 }
	for (const [ before, after, chunk ] of pairs) {
		for (let index = 0; index < CELLS; index++) {
			const [ from, to ] = [ before[index], after[index] ]
			if (from == to || !isCounted(chunk, index)) continue
			const [ wasSolid, isSolid ] = [ from, to ].map(cell => (cell & 255) > 1 ? cell >> 8 & 255 : 0)
			if (wasSolid == 0 && isSolid == 0 || from >> 16 != to >> 16) counts['changed the water']++
			else if (wasSolid == isSolid) counts['painted the ground']++
			else counts[isSolid > wasSolid ? 'added ground' : 'took ground away']++
		}
	}
	const all = Object.values(counts).reduce((sum, number) => sum + number, 0)
	return Object.entries(counts).filter(([ , number ]) => number > 0.15 * all).sort((a, b) => b[1] - a[1]).map(([ text ]) => text)
}

/** @param {number[]} cells @returns {{ ground: number, material: string }} How much ground there is, and the most frequent material */
function summaryOf(cells) {
	const counts = new Map()
	for (const cell of cells) counts.set(cell & 255, (counts.get(cell & 255) ?? 0) + 1)
	const [ [ material ] ] = [ ...counts ].sort((a, b) => b[1] - a[1])
	return { ground: cells.reduce((sum, cell) => sum + ((cell & 255) == WATER ? 0 : cell >> 8 & 255), 0), material: MATERIALS[material]?.[0] ?? 'another material' }
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Pictures
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const MARGIN = 4 // Cells around what it is about
const MAX_BLOCKS = 1200

/** @param {[ string, string ][]} attributes */
const modelOf = (name, attributes) => new Node('Model', new Map([ [ 'Name', textValue(name) ], [ 'AttributesSerialize', attributesValue(new Map(attributes)) ] ]))

/** A block of ground or water on a square of cells, from one height to another one. All of it in cells */
function blockOf(x, z, width, from, to, material) {
	const isWater = material == WATER
	const place = [ x + width / 2, (from + to) / 2, z + width / 2 ].map(cells => cells * CELL_STUDS)
	return new Node('Part', new Map([
		[ 'Name', textValue(isWater ? 'Water' : 'Ground') ], [ 'AttributesSerialize', attributesValue(new Map()) ], [ 'Anchored', '\x02\x01' ], [ 'CFrame', placementValue(TYPE.CFRAME, place.concat(NOWHERE.slice(3))) ],
		[ 'Color3uint8', String.fromCharCode(TYPE.COLOR3_UINT8, ...(MATERIALS[material] ?? MATERIALS[8])[1]) ], [ 'Material', String.fromCharCode(TYPE.ENUM, 0, 0, 1, 16) ],
		[ 'Transparency', floatsValue(TYPE.FLOAT32, isWater ? 0.4 : 0) ], [ 'size', floatsValue(TYPE.VECTOR3, width * CELL_STUDS, (to - from) * CELL_STUDS, width * CELL_STUDS) ],
	]))
}

/**
 * A model of an area that is made of blocks, because people cannot decide about terrain that they do not see.
 * @param {number[][]} open The cells that it is about. Their columns are marked, all together
 * @param {function(string): Int32Array?} cellsAt The cells of a chunk by its key, nothing if all is air
 * @returns {Node?} The root, nothing if there is only air
 */
function buildRelief(open, cellsAt) {
	const [ low, high ] = [ [ Math.min, -MARGIN ], [ Math.max, MARGIN + 1 ] ].map(([ limit, margin ]) => [ 0, 1, 2 ].map(axis => open.reduce((end, cell) => limit(end, cell[axis]), open[0][axis]) + margin))
	const [ width, , depth ] = high.map((end, axis) => end - low[axis])
	const columnOf = (x, z) => (z - low[2]) * width + x - low[0]
	const [ ground, water, materials, isOpen ] = [ Float32Array, Float32Array, Uint8Array, Uint8Array ].map(List => new List(width * depth))
	for (const [ x, , z ] of open) isOpen[columnOf(x, z)] = 1

	const [ first, last ] = [ low, high.map(end => end - 1) ].map(corner => corner.map(cell => Math.floor(cell / CHUNK_SIZE)))
	for (let cx = first[0]; cx <= last[0]; cx++) for (let cy = first[1]; cy <= last[1]; cy++) for (let cz = first[2]; cz <= last[2]; cz++) {
		const cells = cellsAt([ cx, cy, cz ].join())
		if (!cells) continue
		const corner = [ cx, cy, cz ].map(chunk => chunk * CHUNK_SIZE)
		const [ from, to ] = [ corner.map((cell, axis) => Math.max(cell, low[axis])), corner.map((cell, axis) => Math.min(cell + CHUNK_SIZE, high[axis])) ]
		for (let y = from[1]; y < to[1]; y++) for (let z = from[2]; z < to[2]; z++) for (let x = from[0]; x < to[0]; x++) {
			const cell = cells[x - corner[0] + (z - corner[2]) * CHUNK_SIZE + (y - corner[1]) * CHUNK_SIZE ** 2]
			if (cell == 0) continue
			const [ column, height, fullness ] = [ columnOf(x, z), y - low[1], (cell >> 8 & 255) / 255 ]
			if ((cell & 255) == WATER) {
				water[column] = Math.max(water[column], height + fullness)
				continue
			}
			if (cell >> 16) water[column] = Math.max(water[column], height + (cell >> 16) / 255)
			if (height + fullness > ground[column]) [ ground[column], materials[column] ] = [ height + fullness, cell & 255 ]
		}
	}

	const build = (step) => {
		const [ changed, around ] = [ modelOf('Changed', [ [ 'LyncMark', '\x02' + textValue('focus').substring(1) ] ]), modelOf('Around', []) ]
		for (let x = low[0]; x < high[0]; x += step) for (let z = low[2]; z < high[2]; z += step) {
			const columns = []
			for (let dx = 0; dx < step && x + dx < high[0]; dx++) for (let dz = 0; dz < step && z + dz < high[2]; dz++) columns.push(columnOf(x + dx, z + dz))
			const [ height, surface ] = [ ground, water ].map(heights => columns.reduce((sum, column) => sum + heights[column], 0) / columns.length)
			const parent = columns.some(column => isOpen[column]) ? changed : around
			if (height > 0) parent.add(blockOf(x, z, step, low[1], low[1] + height, materials[columns.reduce((best, column) => ground[column] > ground[best] ? column : best)]))
			if (surface > height) parent.add(blockOf(x, z, step, low[1] + height, low[1] + surface, WATER))
		}
		return [ changed, around ]
	}
	let step = Math.ceil(Math.sqrt(width * depth / MAX_BLOCKS))
	let groups = build(step)
	while (groups[0].children.length + groups[1].children.length > MAX_BLOCKS) groups = build(++step)
	const [ root, model ] = [ new Node('', new Map()), modelOf('Terrain', []) ]
	root.add(model)
	for (const group of groups) if (group.children.length > 0) model.add(group)
	return model.children.length > 0 ? root : null
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// The Merge
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * @param {{ base: import('./rbxm.js').Model?, mine: import('./rbxm.js').Model, theirs: import('./rbxm.js').Model }} models
 * @param {{ mine: Buffer, theirs: Buffer }} files
 * @returns {import('./index.js').Analysis?} Nothing if the models are not three versions of the same region
 */
function analyzeTerrain(models, files) {
	const regions = [ 'base', ...SIDES ].map(side => models[side]?.root.children).map(nodes => nodes?.length == 1 && nodes[0].children.length == 0 ? nodes[0] : null)
	if (!regions.every(region => region?.values.has('SmoothGrid') && [ 'ExtentsMin', 'ExtentsMax' ].every(name => region.values.get(name) === regions[0].values.get(name)))) return
	const grids = regions.map(region => readGrid(region.values.get('SmoothGrid')))
	if (!grids.every(Boolean)) return
	const [ base, mine, theirs ] = grids
	// Its name, attributes and tags are merged like those of any other object
	for (const region of regions) region.values.set('SmoothGrid', textValue(''))
	const merge = mergeModels(models)

	const isSame = (a, b) => a == b || a != undefined && b != undefined && a.runs.equals(b.runs)
	const keys = [ ...new Set(grids.flatMap(grid => [ ...grid.keys() ])) ]
	const changed = { mine: keys.filter(key => !isSame(base.get(key), mine.get(key))), theirs: keys.filter(key => !isSame(base.get(key), theirs.get(key))) }

	/**
	 * Chunks that both have changed: the cells of both together, those that are not the same, and which sides have cells that only they have changed
	 * @type {Map<string, { position: number[], cells: Int32Array, open: number[], theirs: Int32Array, hasOwn: Object<string, boolean> }>}
	 */
	const mixed = new Map()
	const isChangedByThem = new Set(changed.theirs)
	for (const key of changed.mine) {
		if (!isChangedByThem.has(key) || isSame(mine.get(key), theirs.get(key))) continue
		const [ before, cells, others ] = grids.map(grid => readCells(grid.get(key)))
		const open = []
		const hasOwn = { mine: false, theirs: false }
		for (let index = 0; index < CELLS; index++) {
			if (cells[index] == before[index]) {
				hasOwn.theirs ||= others[index] != before[index]
				cells[index] = others[index]
			} else if (others[index] == before[index]) hasOwn.mine = true
			else if (others[index] != cells[index]) open.push(index)
		}
		mixed.set(key, { position: (mine.get(key) ?? theirs.get(key) ?? base.get(key)).position, cells, open, theirs: others, hasOwn })
	}

	let areas = areasOf([ ...mixed.keys() ].filter(key => mixed.get(key).open.length > 0))
	if (areas.length > MAX_CLASHES) areas = [ areas.flat() ]
	const openCellsOf = (area) => area.flatMap(key => mixed.get(key).open.map(index => cellAt(mixed.get(key).position, index)))
	const clashes = areas.map((area, index) => {
		const { Where, extent } = describeArea(openCellsOf(area), CELL_STUDS)
		const opens = new Map(area.map(key => [ key, new Set(mixed.get(key).open) ]))
		const deeds = [ mine, theirs ].map(grid => {
			const pairs = area.slice(0, MAX_CHUNKS_READ).map(key => [ readCells(base.get(key)), readCells(grid.get(key)), key ])
			return describeCells(pairs, (key, cell) => opens.get(key).has(cell))
		})
		let [ Mine, Theirs ] = deeds.map(texts => `${texts.join(', ')} (${extent})`)
		// The same in another order says as little
		if (deeds[0].slice().sort().join() == deeds[1].slice().sort().join()) {
			const [ ours, others ] = [ 'cells', 'theirs' ].map(name => summaryOf(area.flatMap(key => mixed.get(key).open.map(cell => mixed.get(key)[name][cell]))))
			if (ours.ground != others.ground) {
				Mine += ours.ground > others.ground ? ', the higher one' : ', the lower one'
				Theirs += ours.ground > others.ground ? ', the lower one' : ', the higher one'
			} else if (ours.material != others.material) {
				Mine += `, mostly ${ours.material}`
				Theirs += `, mostly ${others.material}`
			}
		}
		return { Id: `c${index + 1}`, Name: 'Terrain', ClassName: 'TerrainRegion', Where, Mine, Theirs, Shows: '3d' }
	})
	const questions = clashesOf(merge).map((question, index) => ({ ...question, Id: `c${clashes.length + index + 1}` }))
	for (const { Id, Name, ClassName, Where, Mine, Theirs } of questions) clashes.push({ Id, Name, ClassName, Where, Mine, Theirs, Shows: 'none' })

	/** What only one side has changed. Of very many areas, the smallest ones are together @type {{ side: import('./merge.js').Side, keys: string[] }[]} */
	const ownAreas = SIDES.flatMap(side => {
		const isTheirsToo = new Set(changed[otherSide(side)])
		const all = areasOf(changed[side].filter(key => mixed.get(key)?.hasOwn[side] ?? !isTheirsToo.has(key)))
		return [ ...all.slice(0, MAX_CHANGES - 1), all.slice(MAX_CHANGES - 1).flat() ].filter(keys => keys.length > 0).map(keys => ({ side, keys }))
	})
	const objects = layOutPieces(merge, questions)

	const [ mineReport, theirsReport ] = SIDES.map(side => {
		const grid = side == 'mine' ? mine : theirs
		const { changes, count } = changesOf(merge, side)
		const places = areasOf(changed[side]).slice(0, MAX_CHANGES).map(area => {
			const pairs = area.slice(0, MAX_CHUNKS_READ).map(key => [ readCells(base.get(key)), readCells(grid.get(key)) ])
			const { Where, extent } = describeArea(area.map(key => key.split(',').map(Number)), CHUNK_SIZE * CELL_STUDS)
			return { Action: 'changed', Name: 'Terrain', ClassName: 'TerrainRegion', Where, Count: 1, Text: `${describeCells(pairs).join(', ')} (${extent})` }
		})
		return { changes: [ ...changes, ...places ].slice(0, MAX_CHANGES), count: count + changed[side].length }
	})

	/** The areas have IDs of their own, first those that both have changed and then the others */
	const idOf = (index) => `a${index + 1}`
	const decide = (picks) => {
		const open = areas.map((_, index) => [ picks[idOf(index)], picks[clashes[index].Id] ].find(pick => SIDES.includes(pick)))
		const own = ownAreas.map(({ side }, index) => SIDES.find(pick => pick == picks[idOf(areas.length + index)]) ?? side)
		return { open, own }
	}
	/** @param {ReturnType<decide>} sides @returns {function(string): Chunk?} The chunks of the result */
	const chunksWith = ({ open, own }) => {
		const openAt = new Map(areas.flatMap((area, index) => area.map(key => [ key, open[index] ])))
		/** The chunks in which something that only one side has changed is left out, by that side */
		const leftOut = Object.fromEntries(SIDES.map(side => [ side, new Set(ownAreas.flatMap((area, index) => area.side == side && own[index] != side ? area.keys : [])) ]))
		return (key) => {
			const both = mixed.get(key)
			if (!both) return (SIDES.some(side => leftOut[side].has(key)) ? base : isSame(base.get(key), mine.get(key)) ? theirs : mine).get(key)
			const cells = both.cells.slice()
			if (openAt.get(key) == 'theirs') for (const index of both.open) cells[index] = both.theirs[index]
			if (leftOut.mine.has(key) || leftOut.theirs.has(key)) {
				const [ before, ours ] = [ base, mine ].map(grid => readCells(grid.get(key)))
				for (let index = 0; index < CELLS; index++) {
					const isMine = ours[index] != before[index]
					if (isMine != (both.theirs[index] != before[index]) && leftOut[isMine ? 'mine' : 'theirs'].has(key)) cells[index] = before[index]
				}
			}
			return writeCells(both.position, cells)
		}
	}

	/** Which cells of a chunk only one side has changed */
	const ownCellsOf = (side, key) => {
		const [ before, cells, others ] = [ base, ...side == 'mine' ? [ mine, theirs ] : [ theirs, mine ] ].map(grid => readCells(grid.get(key)))
		return { before, cells, isOwn: (index) => cells[index] != before[index] && others[index] == before[index] }
	}
	/** Some of the cells of an area, so many that its extent and all of its columns are among them */
	const outlineOf = ({ side, keys }) => keys.flatMap(key => {
		const corner = key.split(',').map(part => part * CHUNK_SIZE)
		// The picture of a large area is so coarse that it does not matter where in a chunk something has changed
		if (keys.length > MAX_CHUNKS_READ) return Array.from({ length: 64 }, (_, index) => [ corner[0] + index % 8 * 4, corner[1] + index % 2 * (CHUNK_SIZE - 1), corner[2] + (index >> 3) * 4 ])
		const { isOwn } = ownCellsOf(side, key)
		const ends = new Map()
		for (let index = 0; index < CELLS; index++) {
			if (isOwn(index)) ends.set(index % CHUNK_SIZE ** 2, [ ends.get(index % CHUNK_SIZE ** 2)?.[0] ?? index, index ])
		}
		return [ ...ends.values() ].flat().map(index => cellAt(corner.map(part => part / CHUNK_SIZE), index))
	})
	let pieces;
	const describePieces = () => {
		const piece = { Name: 'Terrain', ClassName: 'TerrainRegion', Count: 1, CanBoth: false, Key: null, Pieces: [] }
		const keyOf = (area, ...grids) => digest(area.slice().sort().flatMap(key => [ key, ...grids.map(grid => grid.get(key)?.runs ?? '') ]))
		const rows = areas.map((_, index) => {
			const { Id, Where, Mine, Theirs } = clashes[index]
			return { ...piece, Id: idOf(index), Where, Mine, Theirs, Default: null, Clash: Id, Key: keyOf(areas[index], mine, theirs) }
		})
		ownAreas.forEach(({ side, keys }, index) => {
			const chunks = keys.slice(0, MAX_CHUNKS_READ).map(key => ownCellsOf(side, key))
			const { Where, extent } = describeArea(keys.map(key => key.split(',').map(Number)), CHUNK_SIZE * CELL_STUDS)
			const text = `${describeCells(chunks.map(({ before, cells, isOwn }) => [ before, cells, isOwn ]), (isOwn, cell) => isOwn(cell)).join(', ')} (${extent})`
			rows.push({ ...piece, Id: idOf(areas.length + index), Where, Mine: side == 'mine' ? text : null, Theirs: side == 'theirs' ? text : null, Default: side, Clash: null, Key: keyOf(keys, side == 'mine' ? mine : theirs) })
		})
		rows.push(...objects.pieces)
		if (rows.length < 2) return rows
		const [ Mine, Theirs ] = [ 'Mine', 'Theirs' ].map(name => rows.map(row => row[name]).filter(Boolean)).map(texts => texts.length > 1 ? `changed ${texts.length} places` : texts[0] ?? null)
		return [ { ...piece, Id: idOf(-1), Where: '', Mine, Theirs, Default: common(rows.map(({ Default }) => Default)), Clash: common(rows.map(({ Clash }) => Clash)), Pieces: rows } ]
	}

	return {
		kind: 'terrain', reason: null, shows: 'none', clashes,
		mine: mineReport.changes, theirs: theirsReport.changes, mineCount: mineReport.count, theirsCount: theirsReport.count,

		pieces: () => pieces ??= describePieces(),

		build(picks = {}) {
			const sides = decide(picks)
			const { open, winner } = objects.decide(picks)
			if (!sides.open.every(Boolean) || open.length > 0) throw new Error('Choose a version of the terrain first')
			if (files.mine.equals(files.theirs)) return files.mine
			if (isAboutQuestions(clashes, picks)) {
				for (const side of SIDES) if (changed[otherSide(side)].length == 0 && merge.isUntouched(otherSide(side))) return files[side]
			} else {
				const all = common([ ...sides.open, ...sides.own, ...objects.pieces.length > 0 ? [ winner ] : [] ])
				if (all) return files[all]
			}
			const { root, nodes } = merge.build(objects.picksOf(picks))
			const chunks = keys.map(chunksWith(sides)).filter(Boolean)
			for (const node of nodes.values()) node.values.set('SmoothGrid', writeGrid(chunks))
			return writeModel({ root, meta: models.mine.meta })
		},

		preview(side, { clash, picks = {} }) {
			const index = [ ...areas, ...ownAreas ].findIndex((_, index) => clash == idOf(index) || clash != null && clash == clashes[index]?.Id && index < areas.length)
			if (index == -1) return null
			const cells = index < areas.length ? openCellsOf(areas[index]) : outlineOf(ownAreas[index - areas.length])
			const chunkOf = side == 'combined' ? chunksWith(decide(picks)) : (key) => ({ base, mine, theirs })[side].get(key)
			const root = buildRelief(cells, key => {
				const chunk = chunkOf(key)
				return chunk && readCells(chunk)
			})
			return root && writeModel({ root, meta: models.mine.meta })
		},
	}
}

module.exports = { analyzeTerrain }
