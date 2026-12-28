/*
	What somebody can take from either side: every object that only one version has, and every change of an object that both have. What does not
	work without something else is tied to it, and then there is one decision for both.
*/

const { Link } = require('./rbxm.js')
const { MINOR, unitOf } = require('./properties.js')
const { numbersOf } = require('./values.js')
const { SIDES, otherSide } = require('./merge.js')
const { isPart, groupBy } = require('./match.js')
const { scaleAround, unitsOf } = require('./describe.js')
const { nodeOf, isHelper } = require('./report.js')
const { isGui } = require('./preview.js')

/** @typedef {import('./rbxm.js').Node} Node */
/** @typedef {import('./merge.js').Entity} Entity */
/** @typedef {import('./merge.js').Merge} Merge */
/** @typedef {import('./merge.js').Side} Side */
/** @typedef {ReturnType<import('./report.js').clashesOf>[0]} Question */

/** What the scale tool changes everywhere in a model, besides other numbers that get larger in the same way */
const SCALED = new Set([ 'CFrame', 'CFrame0', 'Move', 'Nudge', 'PhysicalConfigData', 'PivotOffset', 'ScaleFactor', 'WorldPivotData', 'joint', 'mesh', 'size' ])
/**
 * What somebody changes at once with one tool, the most important first. A part that has got larger on one side is somewhere else because of that, and
 * so is a part with another mesh.
 */
const FAMILIES = [
	[ 'Move', 'CFrame', 'size', 'mesh', 'PivotOffset', 'WorldPivotData', 'ScaleFactor' ],
	[ 'TopLeftRadius', 'TopRightRadius', 'BottomLeftRadius', 'BottomRightRadius' ],
	[ 'PaddingLeft', 'PaddingRight', 'PaddingTop', 'PaddingBottom' ],
	[ 'Size', 'AutomaticSize' ],
]

/**
 * @typedef {Object} Choice
 * @property {Entity} entity
 * @property {string?} unit See Entity. Nothing if it is about the object itself, which only one version has
 * @property {Side[]} changers Who has done something about it
 * @property {Side?} usual What becomes of it if nobody picks anything. Nothing if somebody has to
 * @property {Question?} question The one that it belongs to
 * @property {Choice?} leader The one that it is tied to
 * @property {Entity} subject What a decision is about to which others are tied
 * @property {boolean} isReplacement Whether it is what a side has put in the place of the object that it is tied to
 * @property {boolean} isBoth Whether each side has put an object of its own in the same place, so that both of them can stay
 */

/** @param {Entity} entity @returns {Side?} The only side that has it, nothing if both do */
const holderOf = (entity) => entity.mine && entity.theirs ? null : entity.mine ? 'mine' : entity.theirs ? 'theirs' : null

/**
 * @param {Choice} choice
 * @returns {Choice} The one that everything is tied to that belongs together
 */
function leaderOf(choice) {
	while (choice.leader) choice = choice.leader
	return choice
}

/**
 * @param {Merge} merge
 * @param {Question[]} questions
 * @returns {Map<Entity, Map<string?, Choice>>} By object and unit
 */
function choicesOf(merge, questions) {
	const questionOf = new Map(questions.flatMap(question => question.members.map(member => [ member, question ])))
	/** @type {Map<Entity, Map<string, Question>>} */
	const asked = new Map()
	for (const [ clash, question ] of questionOf) {
		for (const [ entity, units ] of clash.units) for (const unit of units) asked.set(entity, (asked.get(entity) ?? new Map()).set(unit, question))
	}
	const choices = new Map()
	const add = (entity, unit, changers, question) => {
		const usual = changers.length == 1 || !question || MINOR.has(unit) ? changers[0] : null
		if (!choices.has(entity)) choices.set(entity, new Map())
		choices.get(entity).set(unit, { entity, unit, changers, usual, question, leader: null, subject: entity, isReplacement: false, isBoth: false })
	}
	for (const entity of merge.entities) {
		const question = entity.owner ? questionOf.get(entity.owner) : null
		const holder = holderOf(entity)
		if (holder) add(entity, null, [ entity.base ? otherSide(holder) : holder ], question)
		if (!entity.mine || !entity.theirs) continue
		for (const [ unit, changers ] of merge.openUnits(entity)) {
			// The order of parts does not matter to anybody, that in a GUI can
			if (unit != 'Order' || entity.mine.children.some(isGui)) add(entity, unit, changers, question ?? asked.get(entity)?.get(unit) ?? null)
		}
	}
	tieObjects(merge, choices)
	tieUnits(merge, choices)
	// A question does not answer itself, also if each side has done something else
	for (const list of groupBy([ ...choices.values() ].flatMap(own => [ ...own.values() ]), ({ question }) => question).values()) {
		if (list[0].question && list.every(({ usual }) => usual)) for (const choice of list) choice.usual = null
	}
	return choices
}

/** @param {Choice?} choice @param {Choice?} leader If only one of the two belongs to a question, or if they come from different sides, they stay apart */
function tie(choice, leader) {
	if (!choice || !leader || choice.question != leader.question || !choice.question && choice.usual != leader.usual) return
	const [ first, last ] = [ leaderOf(choice), leaderOf(leader) ]
	if (first != last) first.leader = last
}

/**
 * @param {Entity} entity
 * @param {Side} side
 * @param {string} unit
 * @param {number} factor
 * @returns {boolean} Whether all numbers of it are so many times as large as before
 */
function isGrown(entity, side, unit, factor) {
	const names = entity.changes[side].get(unit) ?? []
	return names.length > 0 && names.every(name => {
		const values = [ entity.base, entity[side] ].map(node => node.values.get(name))
		const [ before, after ] = values.every(value => typeof value == 'string') ? values.map(numbersOf) : []
		return before?.length > 0 && after.length == before.length && before.some(number => number != 0) && before.every((number, index) => Math.abs(after[index] - number * factor) <= 0.01 * Math.abs(number * factor))
	})
}

/**
 * Ties objects that only one version has to those that they are in, and what has come with them or gone with them.
 * @param {Merge} merge
 * @param {Map<Entity, Map<string?, Choice>>} choices
 */
function tieObjects(merge, choices) {
	const { entities, parentOf, childrenOf, entityOf } = merge
	const choiceOf = (entity) => choices.get(entity)?.get(null)

	/** @type {Map<Node, boolean>} */
	const known = new Map()
	const hasParts = (node) => {
		if (!known.has(node)) known.set(node, isPart(node) || node.children.some(hasParts))
		return known.get(node)
	}
	/** Textures, effects, attachments and welds. Nobody wants to have them without their part */
	const contents = new Set()
	const isContent = (node, around) => !hasParts(node) && (isHelper(node) || node.className == 'PackageLink' || isPart(nodeOf(around)) || contents.has(around))

	/** Whether a side has changed something about an object, besides what the scale tool changes everywhere in a model */
	const isChangedAlone = (entity, side) => {
		const factor = scaleAround(merge, entity, side)
		return unitsOf(merge, entity, side).some(unit => !MINOR.has(unit) && !(factor && isGrown(entity, side, unit, factor)))
	}

	/** For everything that a side has deleted: the outermost object that it has deleted with it */
	const tops = new Map()
	/** Those in which the other side has done something */
	const contested = new Set()
	/** What the other side has changed there, or added. It stays apart from the rest that nobody has touched */
	const touched = new Set()
	const insides = []
	for (const entity of choices.keys()) {
		const holder = holderOf(entity)
		if (!holder) continue
		const { base, [holder]: node } = entity
		const other = otherSide(holder)
		const around = parentOf(entity, base ? 'base' : holder)
		if (around && isContent(node, around)) contents.add(entity)
		const isInside = around && holderOf(around) == holder
		const isUsed = base && (merge.isChanged(entity, holder) || childrenOf(entity, holder).some(child => child.base && child[other] && child.changes[holder].has('Parent')))
		if (base) tops.set(entity, isInside ? tops.get(around) : entity)
		if (isUsed) contested.add(tops.get(entity))
		if (!isInside) continue
		const isNewInOld = !base && around.base
		if (isNewInOld && !merge.dissolvedInto(around, other)) contested.add(tops.get(around))
		insides.push([ entity, around ])
		if (isNewInOld || base && isChangedAlone(entity, holder)) {
			// Something in a part that is new or not as before is a change of the part
			let next = entity
			while (contents.has(next)) next = parentOf(next, next.base ? 'base' : holder)
			touched.add(next)
		}
	}
	for (const [ entity, around ] of insides) if (contents.has(entity) || !touched.has(entity)) tie(choiceOf(entity), choiceOf(around))

	for (const entity of entities) {
		const holder = holderOf(entity)
		const choice = choiceOf(entity)
		if (!entity.mine && !entity.theirs) {
			const replacements = SIDES.map(side => choiceOf(merge.replacementOf(entity, side)))
			if (!replacements.every(Boolean)) continue
			tie(...replacements)
			for (const replacement of replacements) replacement.isBoth = replacement.question != null
		} else if (holder && entity.base) {
			// If the object is still in question, nobody can say what usually becomes of it
			if (choice.question && contested.has(tops.get(entity))) {
				if (merge.isChanged(entity, holder)) choice.changers = SIDES
				choice.usual = null
			}
			const other = otherSide(holder)
			const replacement = choiceOf(merge.replacementOf(entity, other))
			tie(replacement, choice)
			if (replacement) replacement.isReplacement = leaderOf(replacement) == leaderOf(choice)
			for (const child of merge.dissolvedInto(entity, other) ? childrenOf(entity, 'base') : []) {
				const parent = choices.get(child)?.get('Parent')
				if (parent?.changers.join() == other) tie(parent, choice)
			}
		} else if (holder && choice.question) {
			const around = parentOf(entity, holder)
			if (around?.base && holderOf(around) == holder && contested.has(tops.get(around))) Object.assign(choice, { changers: SIDES, usual: null })
		}
		// A joint that is not in its part
		if (holder && !choice.leader && isHelper(entity[holder])) {
			for (const [ property, value ] of entity[holder].values) {
				const target = unitOf(property) == 'joint' && value instanceof Link && entityOf(value.target)
				if (target && holderOf(target) == holder && !target.base == !entity.base) tie(choice, choiceOf(target))
				if (choice.leader) break
			}
		}
	}
}

/**
 * Ties changes to the new objects that they need, and to other changes that they belong to.
 * @param {Merge} merge
 * @param {Map<Entity, Map<string?, Choice>>} choices
 */
function tieUnits(merge, choices) {
	const { parentOf, entityOf } = merge
	/** A new object that only this side has */
	const additionOf = (entity, side) => entity && !entity.base && holderOf(entity) == side ? choices.get(entity).get(null) : null

	for (const [ entity, own ] of choices) {
		if (holderOf(entity)) continue
		for (const choice of own.values()) {
			const { unit, changers: [ side, second ] } = choice
			if (second) continue
			if (unit == 'Parent') tie(choice, additionOf(parentOf(entity, side), side))
			const links = (entity.changes[side].get(unit) ?? []).map(name => entity[side].values.get(name)).filter(value => value instanceof Link)
			tie(choice, links.map(({ target }) => additionOf(entityOf(target), side)).find(Boolean))
		}
		// Joints say where parts are to each other
		const joint = [ 'joint', 'CFrame0', 'State' ].map(unit => own.get(unit)).filter(Boolean)
		for (const choice of joint) {
			const targets = [ ...entity[choice.changers[0]].values ].filter(([ property, value ]) => unitOf(property) == 'joint' && value instanceof Link).map(([ , { target } ]) => entityOf(target))
			tie(choice, targets.map(target => choices.get(target)?.get('CFrame')).find(Boolean) ?? joint[0])
		}
		for (const family of FAMILIES) {
			const members = family.map(unit => own.get(unit)).filter(Boolean)
			members.forEach((choice, index) => {
				for (const other of members.slice(0, index)) if (choice.changers.join() == other.changers.join()) tie(choice, other)
			})
		}
		// A new kind of object does not have everything that the old one had
		for (const [ unit, choice ] of own) if (merge.isLost(entity, unit)) tie(choice, own.get('ClassName'))
	}

	for (const entity of merge.entities) {
		const [ side ] = SIDES.filter(side => entity[side])
		if (!side) continue
		// What comes from one version of a package does not fit to another one
		const link = merge.childrenOf(entity, side).find(child => nodeOf(child).className == 'PackageLink')
		const version = link && (choices.get(link)?.get('package') ?? (link.base && holderOf(link) && link.changes[side].has('package') ? choices.get(entity)?.get(null) : null))
		if (version) {
			version.subject = entity
			for (const next of merge.region(entity, () => true)) for (const choice of choices.get(next)?.values() ?? []) tie(choice, version)
		}
		if (!entity.mine || !entity.theirs) continue
		for (const side of SIDES) {
			const factor = merge.scaleOf(entity, side)
			const scale = factor && choices.get(entity)?.get('ScaleFactor')
			if (!scale) continue
			// What the other side has done in it does not fit to the new sizes
			if (scale.question) scale.usual = null
			for (const next of merge.region(entity, ({ base, mine, theirs }) => base && mine && theirs)) {
				for (const [ unit, choice ] of holderOf(next) || !next.base ? [] : choices.get(next) ?? []) {
					if (SCALED.has(unit) || isGrown(next, side, unit, factor)) tie(choice, scale)
				}
			}
		}
	}
}

module.exports = { holderOf, leaderOf, choicesOf }
