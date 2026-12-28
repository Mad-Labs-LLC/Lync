/*
	What people get to read about a merge: a list of what each side has done, and a few questions about what does not fit together.
*/

const { SIDES, otherSide } = require('./merge.js')
const { isPart, groupBy } = require('./match.js')
const { MINOR } = require('./properties.js')
const { describe, unitsOf, classOf, isTrivial, count } = require('./describe.js')
const { isGui } = require('./preview.js')

/** @typedef {import('./rbxm.js').Node} Node */
/** @typedef {import('./merge.js').Entity} Entity */
/** @typedef {import('./merge.js').Merge} Merge */
/** @typedef {import('./merge.js').Side} Side */
/** @typedef {import('./merge.js').Clash} Clash */

const MAX_CHANGES = 200
const MAX_CLASHES = 12
/** So many things in the same model become one */
const GROUP_FROM = 3
/** The same for things that are in different models inside of one */
const LIFT_FROM = 8

/** The version of an object that everybody knows, or else the new one */
const versionOf = (entity) => entity.base ? 'base' : entity.mine ? 'mine' : 'theirs'
const nodeOf = (entity) => entity[versionOf(entity)]

/**
 * @param {Merge} merge
 * @param {Entity} entity
 * @returns {Entity[]} What an object is in, from the outside to the inside
 */
function placeOf(merge, entity) {
	const place = []
	for (let next = merge.parentOf(entity, versionOf(entity)); next; next = merge.parentOf(next, versionOf(next))) place.unshift(next)
	return place
}

/** @returns {string} "Bank / Vault" */
const nameOfPlace = (place) => place.map(entity => nodeOf(entity).name).join(' / ')

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Changes
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * @typedef {Object} Line
 * @property {string} Action
 * @property {string} Text With a % for the number of objects if it `isInside`
 * @property {Entity} entity The first object that it is about, or the model that they all are in
 * @property {Entity[]} place What the objects are in, not always directly
 * @property {number} objects
 * @property {number} weight The most important lines come first
 * @property {boolean} isInside Whether it is about different objects in a model
 */

/**
 * @param {Merge} merge
 * @param {Side} side
 * @returns {{ changes: import('./index.js').Change[], count: number }} How many objects a side has changed, and the list about them
 */
function changesOf(merge, side) {
	/** @type {Line[]} */
	const lines = []
	const add = (entity, Action, weight, Text) => {
		lines.push({ Action, Text, entity, place: placeOf(merge, entity), objects: 1, weight, isInside: false })
	}
	let concerned = 0

	// What was added or deleted, with everything inside. Children come after their parents, so they are counted first
	const isNew = (entity) => entity != null && !entity.base && entity[side] != null
	const isGone = (entity) => entity != null && merge.isDeleted(entity, side)
	const insides = new Map()
	const outermost = []
	for (const entity of [ ...merge.entities ].reverse()) {
		if (!isNew(entity) && !isGone(entity)) continue
		concerned++
		const parent = merge.parentOf(entity, isNew(entity) ? side : 'base')
		if (isNew(entity) ? isNew(parent) : isGone(parent)) insides.set(parent, (insides.get(parent) ?? 0) + (insides.get(entity) ?? 0) + 1)
		else outermost.unshift(entity)
	}
	for (const entity of outermost) {
		const inside = insides.get(entity) ?? 0
		add(entity, isNew(entity) ? 'added' : 'deleted', inside + (isHelper(nodeOf(entity)) ? 1 : 3), inside > 0 ? `with ${count(inside, 'object')} inside` : '')
	}
	for (const entity of merge.entities) {
		if (!entity.base || !entity[side]) continue
		// The order of parts does not matter to anybody, that in a GUI can
		const units = unitsOf(merge, entity, side).filter(unit => unit != 'Order' || entity.base.children.some(isGui))
		if (units.length == 0) continue
		concerned++
		const texts = describe(merge, entity, side, units)
		const only = new Set(texts.map(({ of }) => of)).size == 1 && texts[0].of
		const Action = only == 'renamed' ? 'renamed' : only == 'moved' ? 'moved' : 'changed'
		const weight = units.every(unit => MINOR.has(unit)) ? 0 : units.includes('Move') ? 2 + entity.base.children.length : isHelper(entity.base) ? 0.5 : 1
		add(entity, Action, weight, texts.map(({ text }) => text).join(', '))
	}

	const changes = shorten(lines).sort((a, b) => b.weight - a.weight).slice(0, MAX_CHANGES).map(line => {
		const { name: Name, className: ClassName } = nodeOf(line.entity)
		const Text = line.Text.replace(line.isInside ? '%' : '', line.isInside ? count(line.objects, 'object') : '')
		return { Action: line.Action, Name, ClassName, Where: nameOfPlace(line.place), Count: line.isInside ? 1 : line.objects, Text }
	})
	return { count: concerned, changes }
}

/** Things that nobody would look for: joints, and what arranges a GUI */
const isHelper = (node) => /Weld|Motor6D|Constraint|^UI/.test(node.className)

/**
 * Makes one line of many about the same: about objects with the same name, or about different objects in the same model.
 * @param {Line[]} lines
 * @returns {Line[]}
 */
function shorten(lines) {
	const join = (group, changes) => {
		const sum = (key) => group.reduce((total, line) => total + line[key], 0)
		return { ...group[0], objects: sum('objects'), weight: sum('weight'), ...changes }
	}
	const nameKey = ({ Action, entity, Text }) => [ Action, nodeOf(entity).className, nodeOf(entity).name, Text ].join('\n')

	/** @param {Line[]} list Everything that is inside of the last object of a place */
	const shortenIn = (place, list) => {
		const isEnough = (group, least) => group.length >= (group.every(line => !line.isInside && line.place.length == place.length) ? least : LIFT_FROM)
		list = [ ...groupBy(list, line => line.isInside ? line : nameKey(line)).values() ].flatMap(group => isEnough(group, 1) ? [ join(group, { place }) ] : group)
		if (place.length == 0) return list

		const model = { entity: place[place.length - 1], place: place.slice(0, -1), isInside: true }
		const textOf = (line) => line.Text.replace('% inside: ', '')
		list = [ ...groupBy(list, line => line.Action == 'changed' ? textOf(line) : line).values() ].flatMap(group => {
			return group[0].Action == 'changed' && isEnough(group, GROUP_FROM) ? [ join(group, { ...model, Text: `% inside: ${textOf(group[0])}` }) ] : group
		})
		for (const [ Action, text ] of [ [ 'added', /^$/ ], [ 'deleted', /^$/ ], [ 'moved', /studs?|°|tiny/ ] ]) {
			const single = list.filter(line => line.Action == Action && line.place.length == place.length && text.test(line.Text))
			if (single.length < 2 * GROUP_FROM) continue
			const names = single.slice(0, 3).map(({ entity }) => nodeOf(entity).name).join(', ')
			list = list.filter(line => !single.includes(line)).concat(join(single, { ...model, Action: 'changed', Text: `${Action} %: ${names} and more` }))
		}
		return list
	}

	// From the innermost models to the file. What is still a line of its own can have more like it further outside
	for (let depth = Math.max(0, ...lines.map(({ place }) => place.length)); depth >= 0; depth--) {
		const [ inside = [], outside = [] ] = [ true, false ].map(isInside => lines.filter(({ place }) => place.length >= depth == isInside))
		lines = outside.concat([ ...groupBy(inside, ({ place }) => place[depth - 1]).values() ].flatMap(list => shortenIn(list[0].place.slice(0, depth), list)))
	}
	return lines
}

//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
// Clashes
//------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/**
 * Several clashes that are one question
 * @typedef {Object} Group
 * @property {Entity} entity What all of them are in, or what the only one is about
 * @property {Clash[]} members
 */

/**
 * Something that a side has done to an object, see describe
 * @typedef {{ object: Entity, of: string, text: string, exact: string }} Deed
 */

/**
 * @param {Merge} merge
 * @param {Entity} entity
 * @param {Side} side One that does not have the object any more
 * @returns {string} What has become of it there, for deedAbout
 */
function endOf(merge, entity, side) {
	return merge.replacementOf(entity, side) ? 'replaced' : merge.isMovedAway(entity, side) ? 'moved' : merge.dissolvedInto(entity, side) ? 'ungrouped' : 'deleted'
}

/**
 * @param {Entity} object
 * @param {string} of 'added', or what endOf says
 * @returns {Deed} About the object as a whole
 */
function deedAbout(object, of) {
	const text = of == 'replaced' ? 'put a new one in its place' : `${of} it`
	return { object, of, text, exact: text }
}

/**
 * @param {Merge} merge
 * @param {Entity} object
 * @param {Side} side
 * @param {Iterable<string>} units
 * @param {Entity} subject What people are asked about
 * @returns {Deed[]}
 */
function deedsWith(merge, object, side, units, subject) {
	// Nobody knows a PackageLink. It says something about the model that it is in
	const about = object != subject && nodeOf(object).className == 'PackageLink' ? merge.parentOf(object, versionOf(object)) : object
	return describe(merge, object, side, units).map(deed => ({ object: about, ...deed }))
}

/**
 * What a side has done to the objects of a clash
 * @param {Merge} merge
 * @param {Group} group
 * @param {Side} side
 * @returns {Deed[]}
 */
function deedsOf(merge, { entity: subject, members }, side) {
	const deeds = []
	const note = (object, units) => deeds.push(...deedsWith(merge, object, side, units, subject))
	const noteAll = (object, of) => deeds.push(deedAbout(object, of))
	for (const { units, wholes } of members) {
		for (const { entity, deletedBy } of wholes) {
			if (deletedBy == side || !entity[side]) {
				noteAll(entity, endOf(merge, entity, side))
				continue
			}
			for (const object of merge.region(entity, next => !deletedBy || merge.isDeleted(next, deletedBy) && next[side] != null)) {
				// Only the topmost ones of what was added or deleted, because the rest came or went with them
				const parent = merge.parentOf(object, versionOf(object))
				if (!object.base) {
					if (object != entity && object.mine && object.theirs) note(object, [ ...object.changes[side].keys() ].filter(unit => !MINOR.has(unit)))
					else if (object[side] && (object == entity || parent.base || parent[otherSide(side)])) noteAll(object, 'added')
				} else if (!object[side]) {
					if (!parent || !merge.isDeleted(parent, side)) noteAll(object, 'deleted')
				} else if (merge.isChanged(object, side)) {
					note(object, unitsOf(merge, object, side).filter(unit => !MINOR.has(unit)))
				}
				// It is also a use of a model to put something into it
				if (deletedBy && object[side]) for (const child of merge.childrenOf(object, side)) if (child.base && child[deletedBy] && child.changes[side].has('Parent')) note(child, [ 'Parent' ])
			}
		}
		// Next to wholes, the units are what somebody has taken out of a group, and "ungrouped it" says that already
		for (const [ object, set ] of wholes.length > 0 ? [] : units) {
			if (object.base) {
				note(object, [ ...set ].filter(unit => object.changes[side].has(unit)))
				continue
			}
			const details = describe(merge, object, side, set).map(({ exact }) => exact.replace(/ now$/, ''))
			deeds.push({ object, of: 'added', text: `added it: ${details.slice(0, 3).join(', ')}`, exact: details.join(', ') })
		}
	}
	return deeds
}

/**
 * @param {Entity} entity
 * @param {Deed[]} deeds
 * @param {Deed[]} others Those of the other side
 * @param {number} detail Similar deeds need more of it: 0 for as short as possible, 1 for an example with its name, 2 for exact values
 * @returns {string}
 */
function textOfDeeds(entity, deeds, others, detail) {
	const wording = detail == 2 ? 'exact' : 'text'
	const said = new Map()
	for (const { object, of, [wording]: text } of others) said.set(object, (said.get(object) ?? new Map()).set(of, text))
	/** The same object for both sides, one that they have not changed in the same way. The order of the objects can be another one on the other side */
	const exampleOf = (list) => {
		const keyed = list.map(deed => {
			const texts = [ deed[wording], said.get(deed.object)?.get(deed.of) ?? '' ]
			return { deed, key: [ texts[0] == texts[1] ? 1 : 0, nodeOf(deed.object).name, ...texts.sort() ].join('\n') }
		})
		return keyed.reduce((best, next) => next.key < best.key ? next : best).deed
	}

	const own = deeds.filter(({ object }) => object == entity).map(({ of, text, [wording]: words }) => ({ of, objects: Infinity, words: of == 'added' ? text : words }))
	const inside = [ ...groupBy(deeds.filter(({ object }) => object != entity), ({ of }) => of).values() ].map(list => {
		const objects = new Set(list.map(({ object }) => object))
		const nouns = count(objects.size, [ ...objects ].every(object => isPart(nodeOf(object))) ? 'part' : 'object')
		const deed = detail > 0 ? exampleOf(list) : list[0]
		const { of } = deed
		const example = detail > 0 ? ` (such as "${nodeOf(deed.object).name}": ${of == 'added' ? deed.exact : deed[wording]})` : ''
		const isSame = list.every(({ text }) => text == deed.text) && deed[wording] == deed.text
		const words = of == 'moved' ? `moved ${nouns}${example}` : of == 'added' ? `added ${nouns} inside${example}` : [ 'deleted', 'ungrouped', 'replaced', 'renamed' ].includes(of) ? `${of} ${nouns}`
			: isSame ? `${deed.text} (${nouns})` : `changed ${of} of ${nouns}${example}`
		return { of, objects: objects.size, words }
	})
	const all = [ ...own, ...inside ]
	const important = all.filter(({ of }) => !isTrivial(of))
	// Only three of many are said. These have to be those that somebody sees
	const texts = (important.length > 0 ? important : all).sort((a, b) => classOf(a.of) - classOf(b.of) || (a.objects == b.objects ? 0 : b.objects - a.objects)).map(({ words }) => words)
	return texts.length > 4 ? `${texts.slice(0, 3).join(', ')} and more` : texts.join(', ')
}

/**
 * @param {Entity} entity
 * @param {Deed[][]} deeds Of both sides
 * @returns {string[]} The text for each of them. They are only as exact as it takes to tell them apart
 */
function textsOfDeeds(entity, [ mine, theirs ]) {
	let texts;
	for (let detail = 0; detail <= 2 && texts?.[0] == texts?.[1]; detail++) texts = [ textOfDeeds(entity, mine, theirs, detail), textOfDeeds(entity, theirs, mine, detail) ]
	return texts
}

/**
 * Makes one question of many about the same thing.
 * @param {Merge} merge
 * @returns {Group[]}
 */
function groupClashes(merge) {
	let groups = merge.clashes.map(clash => ({ entity: clash.entity, place: [ ...placeOf(merge, clash.entity), clash.entity ], members: [ clash ] }))
	const join = (joined, place) => {
		const group = { entity: place[place.length - 1], place, members: joined.flatMap(({ members }) => members) }
		groups = groups.filter(other => !joined.includes(other)).concat(group)
	}
	/** The groups inside of every object that has several, the innermost objects first */
	const containers = () => {
		const deepest = Math.max(0, ...groups.map(({ place }) => place.length))
		return Array.from({ length: deepest }, (_, index) => deepest - index).flatMap(depth => {
			return [ ...groupBy(groups.filter(({ place }) => place.length >= depth), ({ place }) => place[depth - 1]).values() ].filter(list => list.length > 1).map(list => ({ list, place: list[0].place.slice(0, depth) }))
		})
	}

	for (;;) {
		// In a large folder, a few things have nothing to do with each other
		const next = containers().find(({ list, place }) => place.length > 1 && list.length >= (nodeOf(place[place.length - 1]).children.length > 40 ? LIFT_FROM : GROUP_FROM))
		if (!next) break
		join(next.list, next.place)
	}
	// The same thing has happened to many models
	const kinds = (group) => SIDES.map(side => [ ...new Set(deedsOf(merge, group, side).map(({ of }) => of.replace('replaced', 'deleted'))) ].sort().join()).join('\n')
	for (const list of groupBy(groups, group => kinds(group) + (group.place.length > 1 ? merge.entities.indexOf(group.place[0]) : groups.indexOf(group))).values()) {
		if (list.length >= 2 * GROUP_FROM) join(list, list[0].place.slice(0, 1))
	}
	while (groups.length > MAX_CLASHES) {
		const [ next ] = containers()
		if (!next) break // Objects at the top of a file that has several of them
		join(next.list, next.place)
	}
	return groups.map(({ entity, members }) => ({ entity, members }))
}

/**
 * @param {Merge} merge
 * @returns {(Group & { Id: string, Name: string, ClassName: string, Where: string, Mine: string, Theirs: string })[]}
 */
function clashesOf(merge) {
	const positions = new Map(merge.entities.map((entity, index) => [ entity, index ]))
	const groups = groupClashes(merge).sort((a, b) => b.members.length - a.members.length || positions.get(a.entity) - positions.get(b.entity))
	return groups.map((group, index) => {
		const { name: Name, className: ClassName } = nodeOf(group.entity)
		const [ Mine, Theirs ] = textsOfDeeds(group.entity, SIDES.map(side => deedsOf(merge, group, side)))
		return { ...group, Id: `c${index + 1}`, Name, ClassName, Where: nameOfPlace(placeOf(merge, group.entity)), Mine, Theirs }
	})
}

module.exports = { nodeOf, versionOf, placeOf, nameOfPlace, isHelper, endOf, deedAbout, deedsWith, textsOfDeeds, changesOf, clashesOf }
