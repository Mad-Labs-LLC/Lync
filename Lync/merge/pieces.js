/*
	Everything that is not the same in the two versions, in rows that are arranged like the model. In each of them somebody can choose what to
	keep. What can be chosen at all, and what belongs together: choices.js
*/

const crypto = require('crypto')

const { TYPE, Link, typeOf } = require('./rbxm.js')
const { DERIVED, MINOR, unitOf } = require('./properties.js')
const { numbersOf, attributesOf, tagsOf } = require('./values.js')
const { SIDES } = require('./merge.js')
const { isPart, groupBy } = require('./match.js')
const { unitsOf, rankOf, isTrivial, isSetting, count } = require('./describe.js')
const { nodeOf, versionOf, placeOf, nameOfPlace, isHelper, endOf, deedAbout, deedsWith, textsOfDeeds } = require('./report.js')
const { holderOf, leaderOf, choicesOf } = require('./choices.js')

/** @typedef {import('./merge.js').Entity} Entity */
/** @typedef {import('./merge.js').Merge} Merge */
/** @typedef {import('./merge.js').Side} Side */
/** @typedef {import('./choices.js').Choice} Choice */
/** @typedef {import('./choices.js').Question} Question */
/** @typedef {import('./report.js').Deed} Deed */

const MAX_ROWS = 3000
/** So many rows next to each other get one around them if they have the same name, or if they say the same */
const GROUP_FROM = 6

/** @param {any[]} values @returns {any} What all of them are, or null */
const common = (values) => values.every(value => value === values[0]) ? values[0] : null

/** @param {(string | Buffer)[]} contents @returns {string} A short text that stands for them */
function digest(contents) {
	const hash = crypto.createHash('sha1')
	for (const content of contents) hash.update(content).update('\n')
	return hash.digest('hex').slice(0, 16)
}

/**
 * @param {{ Id: string }[]} questions
 * @param {Object<string, string>} picks
 * @returns {boolean} Whether there is a pick for every question and none for a piece
 */
const isAboutQuestions = (questions, picks) => questions.every(({ Id }) => SIDES.includes(picks[Id])) && Object.keys(picks).length == questions.length

/**
 * @typedef {Object} Row
 * @property {Entity} entity
 * @property {string} name
 * @property {string} className
 * @property {string?} unit What of the object it is about, if it is not about the object itself. 'settings' for several small things
 * @property {number} count So many objects like this one
 * @property {boolean} isBoth Whether both versions can stay, because they are two different objects
 * @property {Choice[]} choices All that it decides, also those of the rows inside
 * @property {Side?} usual What becomes of all of it if nobody picks anything. Nothing if somebody has to, or if it is not the same for all of it
 * @property {Question?} question The one that all of it belongs to
 * @property {Row[]} rows What is inside
 * @property {boolean} isGathered Whether there is no object that they are in. They only have something in common
 * @property {Deed[][]} deeds Those of both sides
 * @property {string[]} texts Likewise
 * @property {Choice[]} followers What nobody would look for, such as the pivot of a model in which somebody has changed parts. It comes from the side
 * that was picked for everything else in the row
 */

/**
 * @param {Merge} merge
 * @param {Choice[]} choices Those that are tied to each other
 * @param {Entity} subject
 * @param {Side} side
 * @returns {(Deed & { isInner: boolean })[]} What a side has done. If it `isInner`, it has only come with what the side has done to the model around it
 */
function deedsOf(merge, choices, subject, side) {
	const objects = new Set(choices.filter(({ unit }) => unit == null).map(({ entity }) => entity))
	const regrouped = choices.filter(({ unit, changers }) => unit == 'Parent' && changers.includes(side)).length
	const deeds = []
	/** The units of the objects that both have */
	const changed = new Map()
	for (const { entity, unit, changers, isReplacement, isBoth } of choices) {
		if (!changers.includes(side)) continue
		if (unit != null) {
			// Where the parts of a group are now is said with the group if that is new or gone
			if (unit != 'Parent' || objects.size == 0) changed.set(entity, [ ...changed.get(entity) ?? [], unit ])
			continue
		}
		const holder = holderOf(entity)
		const around = merge.parentOf(entity, entity.base ? 'base' : holder)
		if (entity.base && side == holder) deeds.push(...deedsWith(merge, entity, side, unitsOf(merge, entity, side).filter(unit => !MINOR.has(unit)), subject))
		// What it is in says it already, but not if this side has added it to something that the other one has deleted
		else if (objects.has(around) && !(around.base && side == holder) || isReplacement) continue
		else if (entity.base) deeds.push({ ...deedAbout(entity, endOf(merge, entity, side)), isInner: around != null && holderOf(around) == holder })
		else if (side != holder) deeds.push({ object: entity, of: 'around', text: `deleted "${nodeOf(around).name}" with everything in it`, isInner: true })
		else if (regrouped > 0) deeds.push({ object: entity, of: 'added', text: `added it and put ${count(regrouped, 'object')} into it` })
		else deeds.push(isBoth ? deedAbout(subject, 'replaced') : deedAbout(entity, 'added'))
	}
	// That a model has another scale says enough about the places and sizes in it
	const said = [ ...changed ].map(([ entity, units ]) => [ entity, entity.base ? units.filter(unit => unitsOf(merge, entity, side).includes(unit)) : units ]).filter(([ , units ]) => units.length > 0)
	for (const [ entity, units ] of said.length > 0 ? said : changed) deeds.push(...deedsWith(merge, entity, side, units, subject))
	// A weld that has only come with its part is not worth a word
	const important = deeds.filter(({ object }) => object == subject || !isHelper(nodeOf(object)))
	return (important.length > 0 ? important : deeds).map(deed => ({ exact: deed.text, isInner: false, ...deed }))
}

/**
 * @param {Entity} entity
 * @param {(Deed & { isInner: boolean })[][]} deeds Of both sides
 * @returns {string[]} The texts of a row, as short as they can be
 */
function textsOf(entity, deeds) {
	const lists = deeds.map(all => {
		const outer = all.filter(({ isInner }) => !isInner)
		const list = outer.length > 0 ? outer : all
		const important = list.filter(({ of }) => !isSetting(of))
		// Two of the small things are enough as an example
		const examples = [ ...new Set(list.map(({ of }) => of)) ].slice(0, 2)
		return { list, important: important.length > 0 ? important : list.filter(({ of }) => examples.includes(of)) }
	})
	const texts = textsOfDeeds(entity, lists.map(({ important }) => important)).map((text, index) => {
		return lists[index].important.length < lists[index].list.length && !text.endsWith(' and more') ? text + ' and more' : text
	})
	return texts[0] == texts[1] ? textsOfDeeds(entity, lists.map(({ list }) => list)) : texts
}

/**
 * @param {Merge} merge
 * @returns {function(Choice[]): string} A short text for what they decide, and between what. It is the same in another version of the file as long as
 * nobody has changed any of that
 */
function keyOfChoices(merge) {
	// A computation leaves something behind in the last digits. The usual steps of a grid are not at the limit between two of these numbers. After the position
	// comes the rotation, where a tenth of a degree is not more than 0.0017
	const placeText = (placement) => placement.map((number, index) => Math.round(number * (index < 3 ? 100 : 1000) + 0.17)).join()
	const paths = new Map([ [ null, '' ] ])
	/** Many objects have the same name, so it needs the places as well: those in the common version, which stay the same */
	const pathOf = (entity) => {
		if (!paths.has(entity)) {
			const names = [ ...placeOf(merge, entity), entity ].map(next => nodeOf(next).name + (next.base ? placeText(merge.placeOf(next, 'base')) : ''))
			paths.set(entity, names.join(' / '))
		}
		return paths.get(entity)
	}
	/** The same for every way in which one version of Studio or another one writes a value */
	const plainText = (name, value) => {
		const type = typeOf(value)
		const attributes = name == 'AttributesSerialize' && attributesOf(value)
		if (attributes) return [ ...attributes ].map(([ attribute, bytes ]) => attribute + bytes).sort().join('\n')
		if (name == 'Tags') return tagsOf(value).sort().join('\n')
		if (type == TYPE.STRING || type == TYPE.CONTENT) return value.substring(5)
		if (type == TYPE.SHARED_STRING) return value.substring(1)
		const numbers = numbersOf(value)
		if (!numbers || [ TYPE.INT32, TYPE.INT64, TYPE.FLOAT64 ].includes(type)) return value
		return type == TYPE.CFRAME || type == TYPE.OPTIONAL_CFRAME ? placeText(numbers) : numbers.map(number => Math.abs(number) < 0.0001 ? 0 : number.toPrecision(5)).join()
	}
	const valueText = (entity, side, name) => {
		const { values } = entity[side]
		const value = values.get(name)
		if (name.startsWith('@')) return attributesOf(values.get('AttributesSerialize'))?.get(name.substring(1)) ?? ''
		if (name.startsWith('#')) return String(tagsOf(values.get('Tags')).includes(name.substring(1)))
		if (name == 'CFrame' && isPart(entity[side])) return placeText(merge.placeIn(entity, side, name))
		if (!(value instanceof Link)) return value ? plainText(name, value) : ''
		const target = merge.entityOf(value.target)
		return pathOf(target) + (isPart(nodeOf(target)) ? placeText(merge.placeIn(target, versionOf(target), 'CFrame')) : '')
	}
	/** By class: an object of the common version, which stays the same. What others have like this one does not say anything about them */
	const examples = new Map()
	for (const { base } of merge.entities) if (base && !examples.has(base.className)) examples.set(base.className, base.values)
	const isUsual = (name, value, example) => value === example || typeof value == 'string' && typeof example == 'string' && plainText(name, value) == plainText(name, example)
	const contentOf = ({ entity, unit }, side) => {
		const { [side]: node, changes } = entity
		if (!node) return ''
		if (unit == 'Move') return placeText(merge.ownMove(entity, side))
		if (unit == 'Parent') return pathOf(merge.parentOf(entity, side))
		if (unit == 'ClassName') return node.className
		if (unit == 'Order') return merge.childrenOf(entity, side).filter(({ base }) => base).map(({ base }) => base.name).join()
		if (MINOR.has(unit)) return ''
		if (unit != null) return (changes[side].get(unit) ?? [ unit ]).map(name => valueText(entity, side, name)).sort().join('\n')
		// Without the names of the properties, because some have got another one. A newer Studio also writes more of them, all with their usual values
		const example = examples.get(node.className)
		const names = [ ...node.values.keys() ].filter(name => !DERIVED.has(name) && !MINOR.has(unitOf(name)) && (name == 'CFrame' || !isUsual(name, node.values.get(name), example?.get(name))))
		return [ node.className, ...names.map(name => valueText(entity, side, name)).sort() ].join('\n')
	}
	return (choices) => digest(choices.map(choice => digest([ pathOf(choice.entity), choice.unit ?? '', ...SIDES.map(side => contentOf(choice, side)) ])).sort())
}

/** @param {Iterable<string>} names @returns {string} "Wall, Roof and 5 more" */
function listNames(names) {
	const all = [ ...names ]
	const shown = all.length > 3 ? [ ...all.slice(0, 2), `${all.length - 2} more` ] : all
	return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown[0]
}

/** What to call something about an object, by what describe says it is */
const LABELS = {
	moved: 'place', renamed: 'name', 'the kind': 'kind of object', AutomaticSize: 'size', TopLeftRadius: 'corners', TopRightRadius: 'corners', BottomLeftRadius: 'corners', BottomRightRadius: 'corners', PaddingLeft: 'padding',
	PaddingRight: 'padding', PaddingTop: 'padding', PaddingBottom: 'padding',
}

/**
 * @param {Row} row About one object
 * @returns {string} What of the object it is about, for the row next to others about the same object
 */
function labelOf({ entity, unit, deeds }) {
	if (unit == 'Parent') return 'Group'
	if (unit == 'settings') return 'Other settings'
	if (unit.startsWith('#')) return `Tag ${unit.substring(1)}`
	const labels = [ ...new Set(deeds.flat().filter(({ object }) => object == entity).map(({ of }) => LABELS[of] ?? of.replace(/^the /, ''))) ]
	const text = labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels[0]
	return text[0].toUpperCase() + text.substring(1)
}

/**
 * @param {Merge} merge
 * @param {Map<Entity, Map<string?, Choice>>} choices
 * @returns {{ rows: Row[], whereIn: function(Entity, Entity?): string }} The rows of the objects at the top
 */
function rowsOf(merge, choices) {
	const positions = new Map(merge.entities.map((entity, index) => [ entity, index ]))
	const around = (entity) => merge.parentOf(entity, versionOf(entity))
	/** @param {Entity?} container @returns {string} What is between it and an object in it */
	const whereIn = (entity, container) => {
		const place = []
		for (let next = entity; next != container; next = around(next)) if (next != entity) place.unshift(next)
		return nameOfPlace(place)
	}
	/** @param {Entity} entity @param {Row[]} rows @returns {Row} One for all of them. They are only in it if somebody wants to see them */
	const makeRow = (entity, rows) => {
		const choices = rows.flatMap(({ choices }) => choices)
		const [ usual, question ] = [ 'usual', 'question' ].map(name => common(choices.map(choice => choice[name])))
		const deeds = SIDES.map((_, index) => rows.flatMap(({ deeds }) => deeds[index]))
		const { name, className } = nodeOf(entity)
		return { entity, name, className, count: 1, isBoth: false, isGathered: false, choices, usual, question, followers: [], rows: [], deeds, texts: textsOf(entity, deeds) }
	}

	/** By object: what is decided about itself, and the objects inside with something to decide */
	const branches = new Map()
	const branchOf = (entity) => {
		if (!branches.has(entity)) {
			branches.set(entity, { own: [], inside: [] })
			if (entity) branchOf(around(entity)).inside.push(entity)
		}
		return branches.get(entity)
	}
	for (const [ { subject, unit }, members ] of groupBy([ ...choices.values() ].flatMap(own => [ ...own.values() ]), leaderOf)) {
		const deeds = SIDES.map(side => deedsOf(merge, members, subject, side))
		branchOf(subject).own.push({ ...makeRow(subject, [ { choices: members, deeds } ]), unit, isBoth: members.some(({ isBoth }) => isBoth) })
	}

	/** Numbers for contents: the same number, the same contents */
	const numbers = new Map()
	const contents = new Map()
	const keyOf = (row, container) => {
		if (!contents.has(row)) {
			const text = [ row.name, row.className, ...row.texts, row.usual, row.question?.Id, ...row.rows.map(inside => keyOf(inside, row.entity)).sort() ].join('\n')
			if (!numbers.has(text)) numbers.set(text, numbers.size)
			contents.set(row, numbers.get(text))
		}
		return `${contents.get(row)} ${whereIn(row.entity, container)}`
	}
	/** @param {Row[]} rows With the same key, so there is the same in all of them, maybe in another order */
	const joinRows = (rows) => {
		if (rows.length == 1) return rows[0]
		const [ first, ...others ] = rows.map(({ entity, rows }) => groupBy(rows, row => keyOf(row, entity)))
		return {
			...rows[0], count: rows.reduce((sum, { count }) => sum + count, 0), choices: rows.flatMap(({ choices }) => choices), followers: rows.flatMap(({ followers }) => followers),
			deeds: SIDES.map((_, index) => rows.flatMap(({ deeds }) => deeds[index])),
			rows: [ ...first ].flatMap(([ key, list ]) => list.map((row, index) => joinRows([ row, ...others.map(groups => groups.get(key)[index]) ]))),
		}
	}
	/** What only one side has changed of the many small things about an object, in one row */
	const joinSettings = (entity, own) => {
		const small = (row) => row.usual && row.deeds.flat().every(({ of }) => isSetting(of)) ? row.usual + row.question?.Id : row
		return [ ...groupBy(own, small).values() ].map(rows => rows.length == 1 ? rows[0] : { ...makeRow(entity, rows), unit: 'settings' })
	}
	/** Puts one row around those that have the same name, or that say the same, so that there are fewer of them at once */
	const gather = (entity, rows) => {
		const around = (keyOf, about) => {
			rows = [ ...groupBy(rows, keyOf).values() ].flatMap(group => {
				return group.length < GROUP_FROM || group.length == rows.length ? group : { ...makeRow(entity, group), className: group[0].className, isGathered: true, rows: group, ...about(group) }
			})
		}
		around(row => [ row.name, row.className, row.question?.Id ].join('\n'), group => ({ name: group[0].name, count: group.reduce((sum, { count }) => sum + count, 0) }))
		around(row => row.rows.length > 0 ? row : [ ...row.texts, row.usual, row.question?.Id ].join('\n'), group => ({ name: listNames(new Set(group.map(({ name }) => name))) }))
		return rows
	}
	const layOut = (entity) => {
		const { own, inside } = branches.get(entity)
		const found = inside.sort((a, b) => positions.get(a) - positions.get(b)).flatMap(layOut)
		const rows = [ ...groupBy(found, row => keyOf(row, entity)).values() ].map(joinRows)
		// If nothing else is left of a question, it has to be a row nevertheless
		const isMinor = (row) => row.deeds.flat().every(({ of }) => isTrivial(of) && of != 'the order inside')
			&& (row.usual || [ ...own, ...rows ].some(other => other != row && !other.usual && other.question == row.question))
		const minor = rows.length > 0 || !own.every(isMinor) ? own.filter(isMinor) : []
		const about = joinSettings(entity, own.filter(row => !minor.includes(row)))
		const all = [ ...about, ...rows ]
		const followers = minor.flatMap(({ choices }) => choices)
		if (!entity || all.length < 2) return all.map(row => ({ ...row, followers: [ ...row.followers, ...followers ] }))
		const rank = (row) => rankOf(row.deeds.flat()[0].of)
		const changes = about.filter(({ unit }) => unit != null).sort((a, b) => rank(a) - rank(b)).map(row => ({ ...row, name: labelOf(row) }))
		const rest = about.filter(({ unit }) => unit == null).map(row => {
			const deeds = row.deeds.map(list => list.filter(({ of }) => !isTrivial(of)))
			return { ...row, deeds, texts: textsOf(entity, deeds), name: `The rest of ${row.name}` }
		})
		const contents = [ ...changes, ...gather(entity, rows), ...rest ]
		return [ { ...makeRow(entity, contents), followers, rows: contents } ]
	}
	/** Too many rows are of no use to anybody. Then the model with the most of them gets one for each question, and for what each side has done */
	const shorten = (rows) => {
		const sizes = new Map()
		const sizeOf = (row) => sizes.get(row) ?? sizes.set(row, row.rows.reduce((sum, inside) => sum + sizeOf(inside), 1)).get(row)
		const leavesOf = (row) => row.rows.length > 0 ? row.rows.flatMap(leavesOf) : [ row ]
		const short = new Set()
		const modelsIn = (rows) => rows.flatMap(row => row.isGathered ? modelsIn(row.rows) : row.rows.length > 0 && !short.has(row) ? row : [])
		const everything = { rows }
		while (sizeOf(everything) > MAX_ROWS) {
			// Down to where the rows are, so that everything around it can still be chosen one by one
			const path = [ everything ]
			for (let next; ; path.push(next)) {
				const model = path[path.length - 1]
				const inside = modelsIn(model.rows)
				next = inside.reduce((best, row) => best && sizeOf(best) >= sizeOf(row) ? best : row, undefined)
				if (!next || model != everything && sizeOf(next) < sizeOf(model) - inside.reduce((sum, row) => sum + sizeOf(row), 0)) break
			}
			const model = path.pop()
			if (model == everything) break
			short.add(model)
			const groups = [ ...groupBy(leavesOf(model), ({ usual, question }) => `${usual} ${question?.Id}`).values() ].map(group => {
				const objects = group.reduce((sum, { count }) => sum + count, 0)
				return { ...makeRow(model.entity, group), name: count(objects, 'object'), followers: group.flatMap(({ followers }) => followers) }
			})
			if (groups.length == 1) model.followers.push(...groups[0].followers)
			const before = sizeOf(model)
			model.rows = groups.length == 1 ? [] : groups
			sizes.set(model, 1 + model.rows.length)
			// Rows that only gather others are not in the path, but their size does not matter
			for (const row of path) sizes.set(row, sizeOf(row) - before + sizeOf(model))
		}
		return rows
	}
	branchOf(null)
	return { rows: shorten(layOut(null)), whereIn }
}

/**
 * @typedef {Object} Piece
 * @property {string} Id For the picks, and for the clash of a preview
 * @property {string} Name
 * @property {string} ClassName
 * @property {string} Where What is between this row and the one around it
 * @property {number} Count So many objects with this name of which the same is said
 * @property {string?} Mine What my side has done, nothing if it has left it as it was
 * @property {string?} Theirs
 * @property {Side?} Default What becomes of it if nobody picks anything. Nothing if somebody has to
 * @property {boolean} CanBoth Whether both versions can be kept, because they are two different objects
 * @property {string?} Clash The question that it belongs to
 * @property {string?} Key The same in another version of the file as long as it is about the same thing, and nobody has changed that. See keyOfChoices.
 * Only if nothing is inside
 * @property {Piece[]} Pieces What is inside. If there is something, all decisions are there
 */

/**
 * @typedef {Object} Layout
 * @property {Piece[]} pieces
 * @property {function(Object<string, string>): { sides: Map<Choice, Side>, open: string[], winner: Side? }} decide What the picks mean: the side
 * for everything that somebody has decided, the names of what is still open, and the side that everything comes from in the end, if it is only one
 * @property {function(Object<string, string>): import('./merge.js').Pick} picksOf Likewise, for the merge
 * @property {function(string): { entity: Entity, concerned: Entity[] }?} find What a piece is about, by its ID: the object of the row, and the
 * outermost objects in which something is decided
 */

/**
 * @param {Merge} merge
 * @param {Question[]} questions
 * @returns {Layout}
 */
function layOutPieces(merge, questions) {
	const choices = choicesOf(merge, questions)
	const { rows, whereIn } = rowsOf(merge, choices)
	/** @type {Map<string, Row>} */
	const byId = new Map()
	const keyOf = keyOfChoices(merge)
	const toPiece = (row, container) => {
		const Id = `p${byId.size + 1}`
		byId.set(Id, row)
		const [ Mine, Theirs ] = row.texts.map(text => text || null)
		return {
			Id, Name: row.name, ClassName: row.className, Where: whereIn(row.entity, container), Count: row.count, Mine, Theirs, Default: row.usual,
			CanBoth: row.isBoth, Clash: row.question?.Id ?? null, Key: row.rows.length > 0 ? null : keyOf(row.choices), Pieces: row.rows.map(inside => toPiece(inside, row.entity)),
		}
	}
	const pieces = rows.map(row => toPiece(row, null))

	const decide = (picks) => {
		const sides = new Map()
		const results = new Map()
		const open = new Map(questions.map(question => [ question, { names: new Set(), isUntouched: true } ]))
		for (const [ id, row ] of byId) {
			if (row.rows.length > 0) continue
			const { usual, question } = row
			const pick = [ picks[id], picks[question?.Id] ].find(pick => SIDES.includes(pick) || pick == 'both' && row.isBoth)
			if (!usual && pick) open.get(question).isUntouched = false
			if (!usual && !pick) open.get(question).names.add(nodeOf(row.entity).name)
			for (const choice of row.choices) {
				results.set(choice, pick ?? usual)
				// Both can stay if what each side has done is done
				if (pick) sides.set(choice, pick == 'both' ? choice.changers[0] : pick)
			}
		}
		for (const { choices, followers } of byId.values()) {
			const side = common(choices.map(choice => results.get(choice)))
			const isPicked = SIDES.includes(side) && choices.some(choice => sides.has(choice))
			for (const choice of followers) {
				const pick = isPicked ? side : picks[choice.question?.Id]
				if (SIDES.includes(pick)) sides.set(choice, pick)
			}
		}
		const all = common([ ...results.values() ])
		return {
			sides, winner: SIDES.find(side => side == all) ?? null,
			open: [ ...open ].flatMap(([ { Name }, { names, isUntouched } ]) => names.size > 0 && isUntouched ? [ Name ] : [ ...names ]),
		}
	}

	return {
		pieces, decide,
		picksOf(picks) {
			const { sides } = decide(picks)
			// What both have never comes from one side as a whole, because something that it refers to can be gone there, but not in the result
			return (entity, unit = null) => sides.get(choices.get(entity)?.get(unit))
		},
		find(id) {
			const row = byId.get(id)
			if (!row) return
			const entities = new Set(row.choices.map(({ entity }) => entity))
			/** Only the outermost objects. The others are in them */
			const isInside = (entity) => {
				for (let next = merge.parentOf(entity, versionOf(entity)); next; next = merge.parentOf(next, versionOf(next))) if (entities.has(next)) return true
				return false
			}
			return { entity: row.entity, concerned: [ ...entities ].filter(entity => !isInside(entity)) }
		},
	}
}

module.exports = { common, digest, listNames, isAboutQuestions, layOutPieces }
