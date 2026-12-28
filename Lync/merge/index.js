/*
	Merges a model that two people have changed at the same time, which git cannot do. Most of the time they have changed different
	objects, and then both fit together. What does not is put into a few questions.
*/

const { readModel, writeModel } = require('./rbxm.js')
const { alignProperties, addMissing } = require('./properties.js')
const { SIDES, otherSide, mergeModels } = require('./merge.js')
const { changesOf, clashesOf } = require('./report.js')
const { showsOf, showsAround, cutOut } = require('./preview.js')
const { listNames, isAboutQuestions, layOutPieces } = require('./pieces.js')
const { analyzeTerrain } = require('./terrain.js')

/**
 * @typedef {Object} Change
 * @property {'added' | 'deleted' | 'changed' | 'moved' | 'renamed'} Action
 * @property {string} Name
 * @property {string} ClassName
 * @property {string} Where "Bank / Vault", nothing for the object at the top
 * @property {number} Count Objects like this one
 * @property {string} Text Enum items are in it like {Part.Material:512}, because only Studio knows their names
 */

/**
 * @typedef {Object} Clash What both sides have changed in different ways
 * @property {string} Id For the picks
 * @property {string} Name
 * @property {string} ClassName
 * @property {string} Where
 * @property {string} Mine What my side has done
 * @property {string} Theirs
 * @property {'3d' | 'gui' | 'none'} Shows How to look at it
 */

/**
 * @typedef {Object} Analysis
 * @property {'model' | 'terrain' | 'whole'} kind 'whole': only one of the two files can be taken
 * @property {string?} reason Why it is 'whole', for people
 * @property {Change[]} mine What each side has done, the most important first
 * @property {Change[]} theirs
 * @property {number} mineCount Objects concerned
 * @property {number} theirsCount
 * @property {Clash[]} clashes
 * @property {'3d' | 'gui' | 'none'} shows
 * @property {function(): import('./pieces.js').Piece[]} pieces Everything that is not the same on both sides, to choose what to keep of it
 * @property {function(Picks): Buffer} build The merged file. Needs a pick for every clash, or for every piece in it that has no `Default`
 * @property {function(string, { clash: string?, picks: Picks }): Buffer?} preview A small model to look at, of one of the sides 'base', 'mine',
 * 'theirs' and 'combined'. `clash` can also be a piece
 */

/**
 * What somebody wants to keep, by the ID of a clash or of a piece without others inside. The pick for a piece counts more than the one for its clash
 * @typedef {Object<string, 'mine' | 'theirs' | 'both'>} Picks
 */

/** @param {import('./merge.js').Entity} entity */
const anyVersion = ({ base, mine, theirs }) => mine ?? theirs ?? base

/**
 * @param {string} reason
 * @returns {Analysis}
 */
function wholeOnly(reason) {
	return {
		kind: 'whole', reason, mine: [], theirs: [], mineCount: 0, theirsCount: 0, clashes: [], shows: 'none',
		build() {
			throw new Error(reason)
		},
		pieces: () => [],
		preview: () => null,
	}
}

/**
 * @param {{ base: Buffer?, mine: Buffer, theirs: Buffer }} files
 * @returns {Analysis}
 */
function analyze({ base, mine, theirs }) {
	try {
		const models = { mine: readModel(mine), theirs: readModel(theirs) }
		if (base) models.base = readModel(base)
		alignProperties(Object.values(models))
		const richer = addMissing(models)
		return analyzeTerrain(models, { mine, theirs }) ?? analyzeModels(models, { mine, theirs }, richer)
	} catch (err) {
		return wholeOnly(`Lync cannot look into this file, so you can only keep one of the two versions as a whole. (${err.message})`)
	}
}

/**
 * @param {{ base: import('./rbxm.js').Model?, mine: import('./rbxm.js').Model, theirs: import('./rbxm.js').Model }} models
 * @param {{ mine: Buffer, theirs: Buffer }} files
 * @param {Set<string>} richer See addMissing
 * @returns {Analysis}
 */
function analyzeModels(models, files, richer) {
	const merge = mergeModels(models)
	const { entities } = merge
	const shared = entities.filter(({ base, mine, theirs }) => !base && mine && theirs).length
	if (!models.base && shared < 0.3 * Math.max(...SIDES.map(side => entities.filter(entity => entity[side]).length))) {
		return wholeOnly('Both sides have added a file with this name, and the two have little in common. You can only keep one of them here.')
	}

	const clashes = clashesOf(merge)
	const reports = { mine: changesOf(merge, 'mine'), theirs: changesOf(merge, 'theirs') }
	const groupOf = new Map(clashes.flatMap(clash => clash.members.map(member => [ member, clash ])))
	let layout;
	// Not before somebody asks for the pieces, or has picked some
	const layOut = () => layout ??= layOutPieces(merge, clashes)
	const buildWith = (picks) => merge.build(isAboutQuestions(clashes, picks) ? merge.picksOf(member => picks[groupOf.get(member).Id]) : layOut().picksOf(picks))
	const meta = new Map([ ...models.theirs.meta, ...models.mine.meta ])
	const shows = showsOf(models.mine.root)

	const nodesOf = (side, picks) => {
		if (side == 'combined') {
			return buildWith({ ...Object.fromEntries(clashes.map(({ Id }) => [ Id, 'mine' ])), ...picks })
		}
		return { root: models[side].root, nodes: new Map(entities.filter(entity => entity[side]).map(entity => [ entity, entity[side] ])) }
	}

	return {
		kind: 'model', reason: null, shows,
		mine: reports.mine.changes, theirs: reports.theirs.changes, mineCount: reports.mine.count, theirsCount: reports.theirs.count,
		clashes: clashes.map(({ entity, Id, Name, ClassName, Where, Mine, Theirs }) => {
			return { Id, Name, ClassName, Where, Mine, Theirs, Shows: showsAround(anyVersion(entity)) }
		}),

		pieces: () => layOut().pieces,

		build(picks = {}) {
			const isSimple = isAboutQuestions(clashes, picks)
			const { open, winner } = isSimple ? { open: [] } : layOut().decide(picks)
			if (open.length > 0) throw new Error(`Choose a version of ${listNames(open)} first`)
			if (files.mine.equals(files.theirs)) return files.mine
			if (winner) return files[winner]
			const whole = SIDES.filter(side => !richer.has(otherSide(side)))
			for (const side of isSimple ? whole : []) if (merge.isUntouched(otherSide(side))) return files[side]
			const bytes = writeModel({ root: buildWith(picks).root, meta })
			// A file stays exactly as it is if there is nothing to add. Then git sees that as well
			return files[whole.find(side => bytes.equals(writeModel({ root: models[side].root, meta })))] ?? bytes
		},

		preview(side, { clash: id, picks = {} }) {
			if (!models[side] && side != 'combined') return null
			const clash = clashes.find(({ Id }) => Id == id)
			const piece = clash || !id ? undefined : layOut().find(id)
			const { root, nodes } = nodesOf(side, picks)
			const marks = new Map()
			for (const [ entity, node ] of nodes) {
				// A side shows what it has done itself, the others what both have done
				const changers = SIDES.includes(side) ? [ side ] : SIDES
				if (!entity.base) marks.set(node, 'added')
				else if (side == 'base' && (!entity.mine || !entity.theirs)) marks.set(node, 'deleted')
				else if (changers.some(changer => entity[changer] && merge.isChanged(entity, changer))) marks.set(node, 'changed')
			}
			if (!clash && !piece) {
				const small = cutOut(root, marks, [ ...marks.keys() ], [], shows)
				return small && writeModel({ root: small, meta })
			}
			const concerned = piece?.concerned ?? clash.members.flatMap(({ units, wholes }) => [
				...units.keys(),
				...wholes.flatMap(({ entity }) => [ entity, ...SIDES.map(changer => entity[changer] ? null : merge.replacementOf(entity, changer)) ]).filter(Boolean),
			])
			const focus = concerned.map(entity => nodes.get(entity)).filter(Boolean)
			for (const node of focus) marks.set(node, 'focus')
			// If it is not there, look at where it is in another version
			const elsewhere = concerned.map(anyVersion)
			const small = cutOut(root, marks, focus, elsewhere, showsAround(anyVersion((piece ?? clash).entity)))
			return small && writeModel({ root: small, meta })
		},
	}
}

module.exports = { analyze }
