/*
	Combines two versions of a model that both come from a third one: per object and property. What only one side has changed is taken
	from that side. What both have changed in different ways is a clash, and somebody has to pick a side.

	If somebody has moved a whole model, its parts do not count as moved. The move belongs to the model then, and what the other side
	has changed or added inside of it moves along.
*/

const { TYPE, NO_OBJECT, NO_CONTENT, Link, Node, typeOf, eachNode } = require('./rbxm.js')
const { DERIVED, MINOR, unitOf, usualValue, areUsual } = require('./properties.js')
const { isPart, groupBy, wholeMove, readTraits, matchTrees } = require('./match.js')
const { NOWHERE, placementOf, placementValue, combine, invert, numbersOf, isSamePlacement, isNudge, isSameValue, attributesOf, attributesValue, tagsOf, tagsValue } = require('./values.js')

/** @typedef {import('./values.js').Placement} Placement */
/** @typedef {'mine' | 'theirs'} Side */

/** @type {Side[]} */
const SIDES = [ 'mine', 'theirs' ]
const otherSide = (side) => side == 'mine' ? 'theirs' : 'mine'

/**
 * An object, whichever versions it is in
 * @typedef {Object} Entity
 * @property {Node?} base
 * @property {Node?} mine
 * @property {Node?} theirs
 * @property {{ mine: Map<string, string[]>, theirs: Map<string, string[]> }} changes What each side has changed: units, see properties.js,
 * with their properties. There are these units besides: `Parent`, `ClassName`, `Move` (the whole model), `Nudge` (a move too small for a
 * question), `Order` (of the children), `@Name` for an attribute and `#Name` for a tag
 * @property {Clash?} owner If the whole object comes from the side that is picked for this clash
 */

/**
 * @typedef {Object} Clash
 * @property {Entity} entity What it is about
 * @property {Map<Entity, Set<string>>} units What it decides, by object
 * @property {{ entity: Entity, deletedBy: Side? }[]} wholes Objects of which it decides everything, with what is inside of them. Nobody
 * has deleted it if a side has scaled it, if both have another version of it as a package, or if both have replaced it by an object of their own
 */

/**
 * @typedef {Object} Merge
 * @property {Entity[]} entities Parents before their children, and as in the files otherwise
 * @property {Clash[]} clashes One for each object. They are not in groups yet
 * @property {function(Node): Entity} entityOf
 * @property {function(Entity, Side): Entity?} parentOf Nothing at the top
 * @property {function(Entity, Side): Entity[]} childrenOf
 * @property {function(Entity, Side): boolean} isDeleted
 * @property {function(Entity, Side): boolean} isChanged Not counting what is of no importance
 * @property {function(Side): boolean} isUntouched Whether a side has the same as the base version
 * @property {function(Entity, Side): Entity?} replacementOf What a side has put in the place of an object that it has deleted
 * @property {function(Entity, Side): boolean} isMovedAway Whether an object that seems to be deleted is where the other side has put a copy of it
 * @property {function(Entity, Side): { parent: Entity? }?} dissolvedInto Where the contents of a group are now that a side has only taken apart
 * @property {function(Entity, function(Entity): boolean): Entity[]} region What is inside of an object, see below
 * @property {function(Entity, Side | 'base', string): Placement?} placeIn The place of a part as if the model around it had not moved
 * @property {function(Entity, Side): Placement} placeOf Where the middle of an object was, or where it is if the side has added it
 * @property {function(Entity, Side): Placement} ownMove How a side has moved a model as a whole
 * @property {function(Entity, Side): number?} scaleOf How many times as big a side has made a model with the scale tool, if it has
 * @property {function(Entity): Map<string, Side[]>} openUnits What is not the same on both sides of an object that both have, by unit, and who
 * has changed it
 * @property {function(Entity, string): boolean} isLost Whether one side has changed something about an object that the other kind of object does not
 * have which it is on the other side
 * @property {function(function(Clash): Side): Pick} picksOf The picks for the clashes, for `build`
 * @property {function(Pick): { root: Node, nodes: Map<Entity, Node> }} build
 */

/**
 * @callback Pick
 * @param {Entity} entity
 * @param {string?} unit
 * @returns {Side?} Whose version of a unit was picked, or, without a unit, whose version of the whole object. If that is a side that does not have
 * the object, it is left out. Nothing if nobody was asked. Then it is as the only side has it that has changed something
 */

/**
 * @param {{ base: import('./rbxm.js').Model?, mine: import('./rbxm.js').Model, theirs: import('./rbxm.js').Model }} models Aligned
 * @returns {Merge}
 */
function mergeModels({ base, mine, theirs }) {
	const traits = readTraits([ base, mine, theirs ].filter(Boolean))
	const roots = { mine: mine.root, theirs: theirs.root }
	/** @type {{ mine: import('./match.js').Match, theirs: import('./match.js').Match }?} */
	const matches = base && { mine: matchTrees(base.root, mine.root, traits, { canRename: true }), theirs: matchTrees(base.root, theirs.root, traits, { canRename: true }) }

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Entities
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/** @type {Entity[]} */
	const entities = []
	/** @type {Map<Node, Entity>} */
	const entityOf = new Map()
	const addEntity = (base, mine, theirs) => {
		const entity = { base, mine, theirs, changes: { mine: new Map(), theirs: new Map() }, owner: null }
		for (const node of [ base, mine, theirs ]) if (node) entityOf.set(node, entity)
		entities.push(entity)
	}
	const parentOf = (entity, side) => entityOf.get(entity[side].parent) ?? null
	const childrenOf = (entity, side) => (entity ? entity[side]?.children ?? [] : (side == 'base' ? base.root : roots[side]).children).map(child => entityOf.get(child))

	/** By the object of the base version. What both have added counts as moved by them if it is not where I have it */
	const moves = { mine: matches?.mine.moves ?? new Map(), theirs: matches?.theirs.moves ?? new Map() }
	/** How the model around an object has moved, or the one that it is itself. What was added is part of what it was added to. */
	const moveOf = (entity, side) => entity ? moves[side].get(entity.base ?? entity.mine) ?? moveOfParent(entity, side) : NOWHERE
	const moveOfParent = (entity, side) => moveOf(parentOf(entity, entity.base ? 'base' : side), side)

	/**
	 * What else a side has done to a model can hide that it has moved it as well: only half of its parts have a move in common then. That
	 * matters if the other side has moved it too, or has done the same. Otherwise the move of the model and those of its parts would add up.
	 */
	const findHiddenMoves = (entity) => {
		const found = SIDES.map(side => {
			const [ move, inherited ] = [ moveOf(entity, side), moveOfParent(entity, side) ]
			const isOwn = move != inherited
			const isAsBefore = inherited == NOWHERE && traits.get(entity.base).exact == traits.get(entity[side]).exact
			const hidden = isOwn || isAsBefore ? undefined : wholeMove(entity.base, entity[side], matches[side].forward, traits, { inherited, least: 1, share: 0.5 })
			return { side, move, inherited, isOwn, hidden }
		})
		found.forEach(({ side, inherited, hidden }, index) => {
			const other = found[1 - index]
			if (!hidden || !other.isOwn && !isSamePlacement(hidden, other.hidden ?? other.move)) return
			// What is in a folder does not have to belong together
			if (other.hidden && entity.base.className == 'Folder') return
			const spread = (node) => {
				const move = moves[side].get(node) ?? inherited
				if (move != inherited && !isSamePlacement(move, hidden)) return
				moves[side].set(node, hidden)
				node.children.forEach(spread)
			}
			spread(entity.base)
		})
	}

	/** @returns {import('./match.js').Known} What was in the base version has a partner already, or it was deleted on the other side */
	const findKnown = () => {
		const known = { forward: new Map([ [ roots.mine, roots.theirs ] ]), back: new Map([ [ roots.theirs, roots.mine ] ]), between: new Map() }
		for (const entity of entities) {
			const { mine, theirs } = entity
			if (mine) known.forward.set(mine, theirs)
			if (theirs) known.back.set(theirs, mine)
			const [ from, to ] = SIDES.map(side => moveOf(entity, side))
			if (mine && theirs && from != to && !isSamePlacement(from, to)) known.between.set(mine, combine(to, invert(from)))
		}
		return known
	}

	const movedAway = { mine: new Set(), theirs: new Set() }
	if (base) {
		for (const side of SIDES) alignTwins(roots, matches, traits, side, movedAway[otherSide(side)])
		eachNode(base.root, node => addEntity(node, matches.mine.forward.get(node) ?? null, matches.theirs.forward.get(node) ?? null))
		for (const entity of entities) if (entity.mine && entity.theirs && traits.get(entity.base).parts > 1) findHiddenMoves(entity)
	}
	const known = base && findKnown()
	const added = matchTrees(roots.mine, roots.theirs, traits, { known, canRename: false })
	eachNode(roots.mine, node => {
		if (entityOf.has(node)) return
		addEntity(null, node, added.forward.get(node) ?? null)
		const move = added.moves.get(node)
		if (move && move != (added.moves.get(node.parent) ?? known?.between.get(node.parent) ?? NOWHERE)) moves.theirs.set(node, combine(move, moveOf(entityOf.get(node), 'mine')))
	})
	eachNode(roots.theirs, node => entityOf.has(node) || addEntity(null, null, node))

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Changes
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	const isEmpty = (value) => value === NO_OBJECT || value === NO_CONTENT
	const isSame = (a, b, sideB) => {
		if (a instanceof Link && b instanceof Link) return a.type == b.type && entityOf.get(a.target) == entityOf.get(b.target)
		// It is only empty because the object is gone
		return a instanceof Link && isEmpty(b) && sideB != 'base' && !entityOf.get(a.target)[sideB] || isSameValue(a, b)
	}

	/** The placement of a part as if nobody had moved the model around it */
	const placeIn = (entity, side, property) => {
		const place = placementOf(entity[side].values.get(property))
		const move = side == 'base' ? NOWHERE : moveOf(entity, side)
		return place && move != NOWHERE ? combine(invert(move), place) : place
	}
	const isSamePlace = (a, b) => !a || !b ? a == b : isSamePlacement(a, b)
	const isWorldly = (node, property) => property == 'CFrame' ? isPart(node) : property == 'WorldPivotData'
	/** Whether both sides have it at the same place, however it has come there */
	const isTogether = ({ mine, theirs }, property) => {
		const [ a, b ] = [ mine, theirs ].map(node => node.values.get(property))
		return a === b || isSamePlace(placementOf(a), placementOf(b))
	}

	/** The names of all properties, attributes and tags that differ between two versions of an object */
	const differences = (entity, sideA, sideB) => {
		const [ a, b ] = [ entity[sideA], entity[sideB] ]
		const isMoved = [ sideA, sideB ].some(side => side != 'base' && moveOf(entity, side) != NOWHERE)
		const names = []
		for (const [ property, value ] of a.values) {
			const other = b.values.get(property)
			if (other == undefined || value === other && !isMoved || DERIVED.has(property)) continue
			if (isWorldly(a, property)) {
				const [ place, otherPlace ] = [ sideA, sideB ].map(side => placeIn(entity, side, property))
				const isElsewhere = !isSamePlace(place, otherPlace)
				if (isElsewhere && (sideA == 'base' || !isTogether(entity, property))) names.push(property)
				if (!isElsewhere && sideA == 'base' && property == 'CFrame' && !isMoved && isNudge(place, otherPlace)) names.push('Nudge')
			} else if (property == 'AttributesSerialize') {
				const [ attributes, others ] = [ attributesOf(value), attributesOf(other) ]
				if (!attributes || !others) names.push(property)
				else for (const name of new Set([ ...attributes.keys(), ...others.keys() ])) if (attributes.get(name) !== others.get(name)) names.push('@' + name)
			} else if (property == 'Tags') {
				const [ tags, others ] = [ tagsOf(value), tagsOf(other) ]
				names.push(...tags.filter(tag => !others.includes(tag)).concat(others.filter(tag => !tags.includes(tag))).map(tag => '#' + tag))
			} else if (!isSame(value, other, sideB) && !areUsual(property, value, other)) {
				names.push(property)
			}
		}
		if (sideA == 'base' && entity.mine && entity.theirs) {
			// Nobody knows how it was, see addMissing. If the sides do not have the same, both count as a change
			for (const property of b.values.keys()) {
				const values = SIDES.map(side => entity[side].values.get(property))
				if (!a.values.has(property) && !DERIVED.has(property) && values.every(Boolean) && !isSame(...values, 'theirs') && !areUsual(property, ...values)) names.push(property)
			}
		}
		return names
	}

	/** Whether the children that were there before are in another order now */
	const isReordered = (entity, side) => {
		const positions = new Map(entity.base.children.map((child, index) => [ entityOf.get(child), index ]))
		const order = childrenOf(entity, side).map(child => positions.get(child)).filter(position => position != undefined)
		return order.some((position, index) => index > 0 && position < order[index - 1])
	}

	for (const entity of entities) {
		const { base: node, mine, theirs, changes } = entity
		const names = {}
		if (node) {
			for (const side of SIDES) if (entity[side]) names[side] = differences(entity, 'base', side)
		} else if (mine && theirs) {
			// A tag or attribute that only one of them has is no contradiction
			const [ attributes, others ] = SIDES.map(side => attributesOf(entity[side].values.get('AttributesSerialize')))
			names.mine = names.theirs = differences(entity, 'mine', 'theirs').filter(name => {
				return !name.startsWith('#') && (!name.startsWith('@') || attributes.has(name.substring(1)) && others.has(name.substring(1)))
			})
			if (moveOf(entity, 'theirs') != moveOfParent(entity, 'theirs')) for (const side of SIDES) changes[side].set('Move', [])
		}
		// The size and the collision shape of a part belong to its mesh, but they can also change without it
		const hasNewMesh = Object.values(names).some(list => list.some(name => unitOf(name) == 'mesh'))
		for (const side of SIDES) {
			for (const name of names[side] ?? []) {
				const unit = hasNewMesh && (name == 'size' || name == 'PhysicalConfigData') ? 'mesh' : unitOf(name)
				if (!changes[side].has(unit)) changes[side].set(unit, [])
				changes[side].get(unit).push(name)
			}
			if (!node || !entity[side]) continue
			if (parentOf(entity, side) != parentOf(entity, 'base')) changes[side].set('Parent', [])
			if (entity[side].className != node.className) changes[side].set('ClassName', [])
			if (moveOf(entity, side) != moveOfParent(entity, side)) changes[side].set('Move', [])
			if (isReordered(entity, side)) changes[side].set('Order', [])
		}
	}

	/** How a side has moved a model as a whole, not counting how the model around it has moved */
	const ownMove = (entity, side) => {
		if (!entity.changes[side].has('Move')) return NOWHERE
		return combine(invert(moveOfParent(entity, side)), moveOf(entity, side))
	}

	/** @type {Map<Entity, string[]>} */
	const contrasts = new Map()
	/** The differences between the two sides */
	const contrastOf = (entity) => {
		if (!contrasts.has(entity)) contrasts.set(entity, differences(entity, 'mine', 'theirs'))
		return contrasts.get(entity)
	}
	/** Whether both sides have the same of it now */
	const isAgreed = (entity, unit) => {
		if (unit == 'Parent') return parentOf(entity, 'mine') == parentOf(entity, 'theirs')
		if (unit == 'ClassName') return entity.mine.className == entity.theirs.className
		if (unit == 'Move') return [ moveOf, ownMove ].some(func => isSamePlacement(func(entity, 'mine'), func(entity, 'theirs')))
		if (unit == 'Nudge') return entity.mine.values.get('CFrame') === entity.theirs.values.get('CFrame')
		if (unit == 'Order') {
			const [ order, others ] = SIDES.map(side => childrenOf(entity, side).filter(child => child.mine?.parent == entity.mine && child.theirs?.parent == entity.theirs))
			return order.every((child, index) => child == others[index])
		}
		if (!entity.base) return false
		const names = new Set(SIDES.flatMap(side => entity.changes[side].get(unit)))
		return !contrastOf(entity).some(name => names.has(name))
	}

	const isLost = (entity, unit) => entity.mine.className != entity.theirs.className && SIDES.some(side => {
		return entity.changes[side].get(unit)?.some(name => !/^[@#]/.test(name) && !entity[otherSide(side)].values.has(name))
	})

	const openUnits = (entity) => {
		const units = new Map()
		for (const unit of new Set(SIDES.flatMap(side => [ ...entity.changes[side].keys() ]))) {
			// The merge computes it from the places of the parts, see alignWelds
			if (unit == 'CFrame0' && entity.mine.className == 'WeldConstraint' && SIDES.every(side => isExact(entity[side]))) continue
			if (!isAgreed(entity, unit) || isLost(entity, unit)) units.set(unit, SIDES.filter(side => entity.changes[side].has(unit)))
		}
		// Each side has put the same new object into another model
		if (!entity.base && !isAgreed(entity, 'Parent')) units.set('Parent', SIDES)
		// What only one of two new objects has, see above
		for (const name of entity.base ? [] : contrastOf(entity)) {
			if (!units.has(name) && /^[@#]/.test(name)) units.set(name, SIDES.filter(side => name.startsWith('#') ? tagsOf(entity[side].values.get('Tags')).includes(name.substring(1)) : attributesOf(entity[side].values.get('AttributesSerialize')).has(name.substring(1))))
		}
		return units
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// Clashes
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	const isDeleted = (entity, side) => entity.base != null && !entity[side]

	/** Whether a side has changed an object on purpose */
	const isChanged = (entity, side) => [ ...entity.changes[side].keys() ].some(unit => !MINOR.has(unit))

	/** Where the contents of a group have gone if a side has only taken the group apart, maybe with other groups inside of it */
	const dissolvedInto = (entity, side) => {
		const survivors = entity.base.children.map(child => entityOf.get(child)).flatMap(child => child[side] ? { parent: parentOf(child, side) } : dissolvedInto(child, side) ?? [])
		return survivors.length > 0 && survivors.length >= entity.base.children.length / 2 ? survivors[0] : null
	}

	/** All objects that were inside of one in the base version, with itself, and what the sides have added there */
	const region = (entity, isInside) => {
		const found = new Set()
		const visit = (next) => {
			if (!isInside(next)) return
			found.add(next)
			for (const child of next.base ? childrenOf(next, 'base') : []) visit(child)
		}
		const visitAdded = (next, side) => {
			for (const child of childrenOf(next, side)) {
				if (child.base) continue
				found.add(child)
				visitAdded(child, side)
			}
		}
		visit(entity)
		for (const next of [ ...found ]) {
			for (const side of SIDES) if (next[side] && !(isDeleted(next, otherSide(side)) && dissolvedInto(next, otherSide(side)))) visitAdded(next, side)
		}
		return [ ...found ]
	}

	/** By version and object: the children by their names in the base version, or by those that they were added with */
	const namesIn = { base: new Map(), mine: new Map(), theirs: new Map() }
	const childrenNamed = (entity, version, name) => {
		if (!namesIn[version].has(entity)) namesIn[version].set(entity, groupBy(childrenOf(entity, version), child => (child.base ?? child[version]).name))
		return namesIn[version].get(entity).get(name) ?? []
	}
	/** The object that a side has put in the place of one that it has deleted: with the same name, as the only one */
	const replacementOf = (entity, side) => {
		const parent = parentOf(entity, 'base')
		if (parent && !parent[side]) return
		const [ former, added ] = [ 'base', side ].map(version => childrenNamed(parent, version, entity.base.name))
		return former.length == 1 && added.length == 1 && !added[0].base ? added[0] : undefined
	}

	/** @type {Map<Entity, Clash>} */
	const clashes = new Map()
	const clashOf = (entity) => {
		if (!clashes.has(entity)) clashes.set(entity, { entity, units: new Map(), wholes: [] })
		return clashes.get(entity)
	}
	const claim = (entity, deletedBy, owned) => {
		const clash = clashOf(entity)
		clash.wholes.push({ entity, deletedBy })
		for (const next of owned) next.owner = next.owner ?? clash
	}
	/** Whether a side has done something to an object that the other side has not done as well */
	const hasOwnChange = (entity, side) => {
		const others = entity.changes[otherSide(side)]
		return [ ...entity.changes[side].keys() ].some(unit => !MINOR.has(unit) && !(others.has(unit) && isAgreed(entity, unit)))
	}

	for (const entity of entities) {
		if (entity.owner) continue
		// Two versions of the same package. What comes from one does not fit to what comes from the other one
		const link = entity.mine && entity.theirs && childrenOf(entity, 'mine').find(({ mine, theirs }) => theirs && mine.className == 'PackageLink')
		if (link && SIDES.every(side => link.changes[side].has('package')) && !isAgreed(link, 'package')) claim(entity, null, region(entity, () => true))
		if (!entity.base) continue
		if (!entity.mine && !entity.theirs) {
			const replacements = SIDES.map(side => replacementOf(entity, side))
			if (replacements.every(Boolean) && replacements[0] != replacements[1]) claim(entity, null, replacements.flatMap(next => region(next, () => true)))
		}
		for (const side of SIDES) {
			if (entity.owner) break
			const other = otherSide(side)
			if (isDeleted(entity, side) && entity[other]) {
				const parent = parentOf(entity, 'base')
				if (parent && isDeleted(parent, side) && parent[other]) continue
				const isApart = (next) => next.base != null && isDeleted(next, side) && dissolvedInto(next, side) != null
				// When the other side has scaled what this one has taken apart, the sizes of the parts belong to the question as well
				const isScaled = entity.changes[other].has('ScaleFactor') && isApart(entity)
				const owned = region(entity, next => isScaled || isDeleted(next, side) && next[other] != null)
				const isTouched = (next) => !next.base || isChanged(next, other) || childrenOf(next, other).some(child => child.base && child[side] && child.changes[other].has('Parent'))
				if (!owned.some(isTouched)) continue
				const replacement = replacementOf(entity, side)
				claim(entity, side, replacement ? owned.concat(region(replacement, () => true)) : owned)
				// Whoever keeps the group wants to have its contents in it
				for (const child of owned.filter(isApart).flatMap(group => childrenOf(group, 'base'))) {
					if (!child.owner && child[side] && child[other] && child.changes[side].has('Parent') && !child.changes[other].has('Parent')) clashOf(entity).units.set(child, new Set([ 'Parent' ]))
				}
			} else if (entity.changes[side].has('ScaleFactor') && entity[other]) {
				// Every size and place in it is another one, so nothing of the other side fits any more
				const owned = region(entity, () => true)
				const isTouched = (next) => {
					if (!next.base) return next[other] != null && !next[side]
					if (!next[other]) return next[side] != null
					return hasOwnChange(next, other) && !(next == entity && [ ...next.changes[other].keys() ].every(unit => unit == 'Move' || MINOR.has(unit)))
				}
				if (owned.some(isTouched)) claim(entity, null, owned)
			}
		}
	}
	for (const entity of entities) {
		if (entity.owner || !entity.mine || !entity.theirs) continue
		const { changes } = entity
		const units = new Set([ ...changes.mine.keys() ].filter(unit => !MINOR.has(unit) && changes.theirs.has(unit) && !isAgreed(entity, unit)))
		for (const side of SIDES) {
			const lost = changes[side].has('ClassName') ? [ ...changes[otherSide(side)].keys() ].filter(unit => !MINOR.has(unit) && isLost(entity, unit)) : []
			for (const unit of lost.length > 0 ? [ 'ClassName', ...lost ] : []) units.add(unit)
		}
		// Whoever takes one of two new objects has it where that side has put it
		if (units.size > 0 && !entity.base && !isAgreed(entity, 'Parent')) units.add('Parent')
		if (units.size > 0) clashOf(entity).units.set(entity, units)
	}

	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
	// The Result
	//--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

	/** The types of all properties, and what to write for an object of an older file that does not have one */
	const columns = new Map()
	for (const { root } of [ base, mine, theirs ].filter(Boolean)) {
		eachNode(root, node => {
			if (!columns.has(node.className)) columns.set(node.className, new Map())
			const known = columns.get(node.className)
			for (const property of node.values.keys()) if (!known.has(property)) known.set(property, null)
		})
	}
	const defaultOf = (className, property) => {
		const known = columns.get(className)
		if (known.get(property)) return known.get(property)
		const nodes = entities.flatMap(({ base, mine, theirs }) => [ base, mine, theirs ]).filter(node => node?.className == className && node.values.has(property))
		known.set(property, usualValue(property, nodes.map(node => node.values.get(property))).value)
		return known.get(property)
	}

	const picksOf = (pickOf) => {
		const picks = new Map()
		for (const clash of clashes.values()) for (const [ entity, units ] of clash.units) for (const unit of units) picks.set(entity, (picks.get(entity) ?? new Map()).set(unit, pickOf(clash)))
		return (entity, unit) => unit ? picks.get(entity)?.get(unit) : entity.owner && pickOf(entity.owner)
	}

	const build = (pickFor) => {
		const decided = new Map(entities.map(entity => [ entity, pickFor(entity) ]))
		/** Which side decides about a unit of an object, nothing if neither has changed it */
		const sideFor = (entity, unit) => {
			// If both have changed it and nobody was asked, they have done the same, or it is of no importance
			return decided.get(entity) ?? pickFor(entity, unit) ?? SIDES.find(side => entity.changes[side].has(unit))
		}

		const exists = (entity) => {
			if (decided.get(entity)) return entity[decided.get(entity)] != null
			return entity.base ? entity.mine != null && entity.theirs != null : true
		}
		/** @type {Map<Entity, Node>} */
		const nodes = new Map()
		for (const entity of entities) {
			if (exists(entity)) nodes.set(entity, new Node(entity[sideFor(entity, 'ClassName') ?? SIDES.find(side => entity[side])].className, new Map()))
		}

		// Parents. What was in something that is gone comes to what is in its place, or around it
		const parents = new Map()
		const nextThere = (entity) => {
			while (entity && !nodes.has(entity)) {
				const gone = SIDES.find(side => isDeleted(entity, side))
				const replacement = gone && replacementOf(entity, gone)
				if (nodes.has(replacement)) return replacement
				entity = parentOf(entity, SIDES.find(side => entity[side]) ?? 'base')
			}
			return entity
		}
		const findParent = (entity) => {
			const wanted = parentOf(entity, sideFor(entity, 'Parent') ?? SIDES.find(side => entity[side]))
			if (!wanted || nodes.has(wanted)) return wanted
			const gone = SIDES.find(other => isDeleted(wanted, other))
			const into = gone && dissolvedInto(wanted, gone)
			if (into && (!into.parent || nodes.has(into.parent))) return into.parent
			if (!entity.mine || !entity.theirs) return nextThere(wanted)
			const former = [ 'mine', 'theirs', 'base' ].filter(side => entity[side]).map(side => parentOf(entity, side))
			return former.find(parent => !parent || nodes.has(parent)) ?? nextThere(wanted)
		}
		for (const entity of nodes.keys()) parents.set(entity, findParent(entity))
		// Each side can have put one of two objects into the other one. Then it is as on my side
		const findCircle = () => {
			const checked = new Set()
			for (const entity of nodes.keys()) {
				const path = new Set()
				let next = entity
				for (; next && !checked.has(next) && !path.has(next); next = parents.get(next)) path.add(next)
				if (next && path.has(next)) return [ ...path ]
				for (const member of path) checked.add(member)
			}
		}
		for (let circle = findCircle(); circle; circle = findCircle()) {
			for (const member of circle) if (member.mine) parents.set(member, nextThere(parentOf(member, 'mine')))
		}

		// How the models have moved in the end
		const finalMoves = new Map([ [ null, NOWHERE ] ])
		/**
		 * How something in a model has moved that only one side still has. It stays at its place there if the result does not have the model. If
		 * the other side has only taken it apart, its contents still say where it is.
		 */
		const moveWithout = (model, side) => {
			if (!model || nodes.has(model) || model[otherSide(side)] || model.base && dissolvedInto(model, otherSide(side))) return finalMove(model)
			return combine(moveWithout(parentOf(model, model.base ? 'base' : side), side), ownMove(model, side))
		}
		const finalMove = (entity) => {
			if (finalMoves.has(entity)) return finalMoves.get(entity)
			const { base, mine, theirs, changes } = entity
			// If both have it at the same place, that is where it belongs. One of them can have moved a larger model for that
			const isTogether = mine && theirs && isSamePlacement(moveOf(entity, 'mine'), moveOf(entity, 'theirs'))
			// Of what both have added, only the models around it can have moved. Nobody is asked about that, and then it comes from where the object is in now
			const moveSide = base || pickFor(entity, 'Move') ? sideFor(entity, 'Move') : sideFor(entity, 'Parent') ?? sideFor(entity, 'Move')
			const mover = SIDES.find(side => !isTogether && changes[side].has('Move') && moveSide == side)
			// When somebody has put it into another model and to another place, that is a place in the new model. The other side can have moved the old one,
			// and what both have added has no old one
			const placer = mover ?? SIDES.find(side => changes[side].has('CFrame') && sideFor(entity, 'CFrame') == side)
			const isRegrouped = placer && (!base || changes[placer].has('Parent') && parents.get(entity) == parentOf(entity, placer))
			const [ holder ] = mine && theirs ? [] : SIDES.filter(side => entity[side])
			const model = parentOf(entity, [ isRegrouped && placer, base ? 'base' : sideFor(entity, 'Parent'), ...SIDES ].find(version => entity[version]))
			finalMoves.set(entity, isRegrouped ? moveOf(entity, placer) : NOWHERE) // In case that the new model was in it before, or that each is in the other one
			const around = isRegrouped || holder ? moveWithout(model, isRegrouped ? placer : holder) : finalMove(model)
			let move = around
			if (isRegrouped || mover) {
				const before = moveOf(model, placer)
				move = around == before ? moveOf(entity, placer) : combine(combine(around, invert(before)), moveOf(entity, placer))
			} else if (isTogether) {
				move = moveOf(entity, 'mine')
			}
			finalMoves.set(entity, move)
			return move
		}

		// Values
		const translate = (value) => {
			if (!(value instanceof Link)) return value
			const target = nodes.get(entityOf.get(value.target))
			return target ? new Link(value.type, target) : value.type == TYPE.REFERENT ? NO_OBJECT : NO_CONTENT
		}
		/** Goes through the names that both sides have together. What only one side has is new there, or deleted on the other side. */
		const mergeNames = (entity, prefix, mine, theirs) => [ ...new Set([ ...mine, ...theirs ]) ].flatMap(name => {
			const side = sideFor(entity, prefix + name) ?? (mine.includes(name) ? 'mine' : 'theirs')
			return (side == 'mine' ? mine : theirs).includes(name) ? [ [ name, side ] ] : []
		})
		const mergeAttributes = (entity) => {
			const attributes = { mine: attributesOf(entity.mine.values.get('AttributesSerialize')), theirs: attributesOf(entity.theirs.values.get('AttributesSerialize')) }
			const names = mergeNames(entity, '@', [ ...attributes.mine.keys() ], [ ...attributes.theirs.keys() ])
			return attributesValue(new Map(names.map(([ name, side ]) => [ name, attributes[side].get(name) ])))
		}
		const mergeTags = (entity) => {
			const [ mine, theirs ] = SIDES.map(side => entity[side].values.get('Tags'))
			return tagsValue(typeOf(mine), mergeNames(entity, '#', tagsOf(mine), tagsOf(theirs)).map(([ name ]) => name))
		}
		/** The value of a side, moved to where the model around it is now */
		const valueOf = (entity, side, property) => {
			const value = entity[side].values.get(property)
			if (!isWorldly(entity[side], property)) return value
			const [ from, to ] = [ moveOf(entity, side), finalMove(entity) ]
			if (from == to || isSamePlacement(from, to)) return value
			const place = placementOf(value)
			return place ? placementValue(typeOf(value), combine(combine(to, invert(from)), place)) : value
		}
		const valueFor = (entity, property) => {
			const { base, mine, theirs, changes } = entity
			const having = (decided.get(entity) ? [ decided.get(entity) ] : SIDES).filter(side => entity[side]?.values.has(property))
			if (having.length < 2) return having.length == 1 ? valueOf(entity, having[0], property) : undefined
			const [ a, b ] = [ mine.values.get(property), theirs.values.get(property) ]
			if (a === b) return a
			if (isWorldly(mine, property) && isTogether(entity, property)) return base && a === base.values.get(property) ? b : a
			if (property == 'AttributesSerialize' || property == 'Tags') {
				const prefix = property == 'Tags' ? '#' : '@'
				const changers = SIDES.filter(side => [ ...changes[side].keys() ].some(unit => unit.startsWith(prefix)))
				const isTaken = ([ side ]) => [ ...changes[side].keys() ].every(unit => !unit.startsWith(prefix) || sideFor(entity, unit) == side)
				if (changers.length == 1 && isTaken(changers)) return entity[changers[0]].values.get(property)
				if (changers.length > 0 || !base && !changes.mine.has(property)) return property == 'Tags' ? mergeTags(entity) : mergeAttributes(entity)
			}
			let unit = unitOf(property)
			if ((property == 'size' || property == 'PhysicalConfigData') && !changes.mine.has(property) && !changes.theirs.has(property) && SIDES.some(side => changes[side].has('mesh'))) unit = 'mesh'
			let side = sideFor(entity, unit)
			// Nobody has moved it by itself, but maybe with the model around it
			if (!side && isWorldly(mine, property)) side = sideFor(entity, 'Nudge') ?? SIDES.find(side => moveOf(entity, side) == finalMove(entity))
			// Without a real change, the one that is not exactly as before is newer. Of references, take the one that is still there
			side ??= base && a === base.values.get(property) || b instanceof Link && isEmpty(a) ? 'theirs' : 'mine'
			return valueOf(entity, side, property)
		}
		for (const [ entity, node ] of nodes) {
			node.serviceMark = (entity.mine ?? entity.theirs).serviceMark
			for (const property of columns.get(node.className).keys()) node.values.set(property, translate(valueFor(entity, property) ?? defaultOf(node.className, property)))
		}

		// The order of siblings, which decides what is in front in a GUI. Without a pick it is that of the side that has changed it
		const root = new Node('', new Map())
		const following = new Map()
		for (const [ entity, parent ] of parents) following.set(parent, (following.get(parent) ?? new Set()).add(entity))
		for (const [ parent, children ] of following) {
			const sources = SIDES.filter(side => !parent || parent[side])
			const isTheirs = parent?.changes.theirs.has('Order') && !parent.changes.mine.has('Order')
			if (parent && (pickFor(parent, 'Order') ?? (isTheirs ? 'theirs' : 'mine')) == 'theirs') sources.reverse()
			// The children of the first side in their order. What only the other side has comes after the same child as there
			const order = []
			const after = new Map([ [ null, [] ] ])
			for (const side of sources) {
				const list = childrenOf(parent, side).filter(child => children.has(child))
				// Without a common child there is no place to go by, so it comes last
				let last = list.some(child => after.has(child)) ? null : order[order.length - 1] ?? null
				for (const child of list) {
					if (!after.has(child)) {
						after.set(child, [])
						if (side == sources[0]) order.push(child)
						else after.get(last).push(child)
					}
					last = child
				}
			}
			const node = parent ? nodes.get(parent) : root
			// What a side has added in a row is a chain of thousands sometimes, which is too long for a recursion
			const waiting = [ null, ...order ].reverse()
			while (waiting.length > 0) {
				const child = waiting.pop()
				if (child) node.add(nodes.get(child))
				waiting.push(...after.get(child).reverse())
			}
			for (const child of children) if (!after.has(child)) node.add(nodes.get(child))
		}

		alignWelds(entities, nodes)
		return { root, nodes }
	}

	const isMovedAway = (entity, side) => movedAway[side].has(entity.base)
	const isUntouched = (side) => entities.every(entity => (entity.base ? entity[side] != null : !entity[side]) && entity.changes[side].size == 0)
	const placeOf = (entity, side) => traits.get(entity.base ?? entity[side]).center ?? NOWHERE
	const scales = { mine: new Map(), theirs: new Map() }
	const scaleOf = (entity, side) => {
		if (!entity.base || !entity.changes[side].has('ScaleFactor')) return
		if (!scales[side].has(entity)) {
			// Studio also changes the number when somebody puts other parts into the model
			const [ from, to ] = [ 'base', side ].map(version => numbersOf(entity[version].values.get('ScaleFactor'))[0])
			const isThere = ({ base, [side]: node }) => base != null && node != null
			const ratios = region(entity, isThere).filter(next => isThere(next) && isPart(next.base) && isPart(next[side])).map(next => {
				const [ before, after ] = [ next.base, next[side] ].map(node => Math.hypot(...numbersOf(node.values.get('size'))))
				return after / before / (to / from)
			})
			const fitting = ratios.filter(ratio => Math.abs(ratio - 1) < Math.min(0.02, Math.abs(to / from - 1) / 2))
			scales[side].set(entity, fitting.length > ratios.length / 2 ? to / from : undefined)
		}
		return scales[side].get(entity)
	}
	return { entities, clashes: [ ...clashes.values() ], entityOf: (node) => entityOf.get(node), parentOf, childrenOf, isDeleted, isChanged, isUntouched, replacementOf, isMovedAway, dissolvedInto, region, placeIn, placeOf, ownMove, scaleOf, openUnits, isLost, picksOf, build }
}

/**
 * What both sides have alike at exactly the same place is the same thing. If it is new on one side, but seems to be something of the base
 * version on the other one, that is so on both sides. If the base version's own object is there as well, it is new on both.
 * @param {{ mine: Node, theirs: Node }} roots
 * @param {{ mine: import('./match.js').Match, theirs: import('./match.js').Match }} matches Changes them
 * @param {Map<Node, import('./match.js').Traits>} traits
 * @param {Side} side Where it is new
 * @param {Set<Node>} movedAway Gets the objects of the base version that the other side has moved to where something new is
 */
function alignTwins(roots, matches, traits, side, movedAway) {
	const [ match, others ] = [ matches[side], matches[otherSide(side)] ]
	const contentsOf = (node) => {
		const { key, exact, count, body } = traits.get(node)
		// A single part can have got another color since
		return key + (count == 1 && body ? body + node.values.get('CFrame') : exact)
	}
	const added = new Map()
	eachNode(roots[side], node => {
		if (traits.get(node).anchor && !match.back.has(node)) added.set(contentsOf(node), node)
	})
	if (added.size == 0) return
	/** The two have the same things inside, in the same order */
	const align = (node, twin, isTaken) => {
		const former = others.back.get(twin)
		if (former && isTaken) {
			for (const table of [ others.forward, others.moves ]) table.delete(former)
			others.back.delete(twin)
			movedAway.add(former)
		} else if (former && !match.forward.has(former) && !match.back.has(node)) {
			match.forward.set(former, node)
			match.back.set(node, former)
			match.moves.set(former, others.moves.get(former))
		}
		node.children.forEach((child, index) => align(child, twin.children[index], isTaken))
	}
	eachNode(roots[otherSide(side)], twin => {
		const [ node, former ] = [ added.get(contentsOf(twin)), others.back.get(twin) ]
		if (node && former && !match.back.has(node) && contentsOf(former) != contentsOf(twin)) align(node, twin, match.forward.has(former))
	})
}

/** @param {Node} weld A WeldConstraint @returns {Placement | undefined} Where its second part is, seen from the first one */
function offsetOf(weld) {
	const [ a, b ] = [ weld.values.get('Part0Internal'), weld.values.get('Part1Internal') ]
	if (!(a instanceof Link) || !(b instanceof Link) || !isPart(a.target) || !isPart(b.target)) return
	return combine(invert(placementOf(a.target.values.get('CFrame'))), placementOf(b.target.values.get('CFrame')))
}

/**
 * @param {Node} weld A WeldConstraint
 * @returns {boolean} Whether it says where its parts are, as far as there is something to compare. Studio keeps that up to date, but other programs do not
 */
function isExact(weld) {
	const [ offset, stored ] = [ offsetOf(weld), weld.values.get('CFrame0') ]
	return !offset || !stored || isSamePlacement(offset, placementOf(stored))
}

/**
 * A WeldConstraint holds its parts where they were to each other. If each side has moved one of them, that is somewhere else now.
 * @param {Entity[]} entities
 * @param {Map<Entity, Node>} nodes
 */
function alignWelds(entities, nodes) {
	for (const entity of entities) {
		const node = nodes.get(entity)
		if (node?.className != 'WeldConstraint' || isExact(node) || !SIDES.every(side => !entity[side] || isExact(entity[side]))) continue
		node.values.set('CFrame0', placementValue(TYPE.CFRAME, offsetOf(node)))
	}
}

module.exports = { SIDES, otherSide, mergeModels }
