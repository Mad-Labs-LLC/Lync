/*
	Finds out which object of one version of a model is which object of another one. The files do not say it: objects have no IDs in
	them, and hundreds of siblings can have the same name. A wrong pair turns into changes that nobody has made, so two objects that
	have little in common stay apart, and then one of them was deleted and the other one added.
*/

const { Link, eachNode } = require('./rbxm.js')
const { DERIVED, unitOf } = require('./properties.js')
const { NOWHERE, placementOf, combine, invert, isSamePlacement } = require('./values.js')

/** @typedef {import('./rbxm.js').Node} Node */
/** @typedef {import('./values.js').Placement} Placement */

/**
 * @typedef {Object} Traits What there is to compare of an object. The numbers stand for contents: the same number, the same contents
 * @property {Placement?} place Where the part is in the world, nothing for other objects
 * @property {Placement?} anchor The place of the part, or of the first part inside
 * @property {Placement?} center The place of the part, or the middle of all parts inside, which is the same in whatever order they are
 * @property {string} key Class and name
 * @property {(string | undefined)[]} look The values that say what it is, without its name, its place and what it refers to
 * @property {number} own All of the look
 * @property {number?} body Name, size and mesh of a part, which stay the same when somebody paints or moves a whole model
 * @property {number} shape The look, and names and looks of everything inside
 * @property {number} exact The shape, and the place of everything
 * @property {number} count Objects inside, with itself
 * @property {number} parts Parts inside, with itself
 */

/** @param {Node} node */
const isPart = (node) => node.values.has('CFrame') && node.values.has('size')

/** @param {Node} node */
const meshOf = (node) => node.values.get('MeshContent') ?? node.values.get('MeshId') ?? ''

/**
 * Compares only properties that every version knows, because a newer Studio writes more of them.
 * @param {import('./rbxm.js').Model[]} models
 * @returns {Map<Node, Traits>}
 */
function readTraits(models) {
	const lists = new Map()
	const nodeLists = models.map(({ root }) => {
		const nodes = []
		const seen = new Set()
		eachNode(root, node => {
			nodes.push(node)
			if (seen.has(node.className)) return
			seen.add(node.className)
			const isKnown = lists.get(node.className)
			lists.set(node.className, [ ...node.values.keys() ].filter(property => isKnown ? isKnown.includes(property) : property != 'Name' && !DERIVED.has(property)))
		})
		nodes.push(root)
		return nodes
	})

	const numbers = new Map()
	const numberOf = (contents) => {
		const known = numbers.get(contents)
		if (known) return known
		numbers.set(contents, numbers.size + 1)
		return numbers.size
	}

	/** @param {Traits[]} children */
	const centerOf = (children) => {
		const inside = children.filter(child => child.center)
		const parts = inside.reduce((sum, child) => sum + child.parts, 0)
		return parts == 0 ? null : [ 0, 1, 2 ].map(axis => inside.reduce((sum, child) => sum + child.center[axis] * child.parts, 0) / parts).concat(NOWHERE.slice(3))
	}

	const traits = new Map()
	for (const nodes of nodeLists) {
		const root = nodes.pop()
		for (const node of [ ...nodes.reverse(), root ]) { // Children before their parents
			const place = isPart(node) ? placementOf(node.values.get('CFrame')) : null
			const look = (lists.get(node.className) ?? []).map(property => {
				const value = node.values.get(property)
				return value instanceof Link || property == 'CFrame' && place || property == 'WorldPivotData' ? undefined : value
			})
			const children = node.children.map(child => traits.get(child))
			const own = numberOf(node.className + '\n' + look.join('\n'))
			const shape = children.length == 0 ? own : numberOf(own + children.map(child => child.key + child.shape).join('\n'))
			traits.set(node, {
				place, look, own, shape,
				body: place && numberOf(node.className + node.name + node.values.get('size') + meshOf(node)),
				anchor: place ?? children.find(child => child.anchor)?.anchor ?? null,
				center: place ?? centerOf(children),
				key: node.className + '\n' + node.name + '\n',
				exact: numberOf(shape + (place ? node.values.get('CFrame') : '') + children.map(child => child.exact).join(' ')),
				count: children.reduce((sum, child) => sum + child.count, 1),
				parts: children.reduce((sum, child) => sum + child.parts, place ? 1 : 0),
			})
		}
	}
	return traits
}

/**
 * @template T
 * @param {T[]} list
 * @param {function(T): any} keyOf
 * @returns {Map<any, T[]>} In the order in which the keys appear
 */
function groupBy(list, keyOf) {
	const groups = new Map()
	for (const item of list) {
		const key = keyOf(item)
		if (!groups.has(key)) groups.set(key, [])
		groups.get(key).push(item)
	}
	return groups
}

/**
 * @param {string[]} listA
 * @param {string[]} listB
 * @returns {number} How many entries the two have in common
 */
function countShared(listA, listB) {
	const left = new Map()
	for (const key of listA) left.set(key, (left.get(key) ?? 0) + 1)
	return listB.filter(key => {
		const count = left.get(key) ?? 0
		left.set(key, count - 1)
		return count > 0
	}).length
}

/**
 * @param {Placement} move
 * @param {[ Placement, Placement ][]} pairs Where parts were, and where they are now
 * @returns {number} How many of them have moved like that
 */
const supportOf = (move, pairs) => pairs.filter(([ before, after ]) => isSamePlacement(combine(move, before), after)).length

/**
 * @param {[ Placement, Placement ][]} pairs At least one
 * @returns {Placement} The move that most of them have in common, as far as a few samples show it
 */
function commonMove(pairs) {
	const moves = Array.from({ length: 8 }, (_, index) => pairs[Math.floor(index * pairs.length / 8)]).map(([ before, after ]) => combine(after, invert(before)))
	const supports = moves.map(move => supportOf(move, pairs))
	return moves[supports.indexOf(Math.max(...supports))]
}

/**
 * How somebody has moved a model as a whole. As long as something in it is still where it was, somebody has moved what is inside of it, and
 * not the model.
 * @param {Node} a
 * @param {Node} b The same model in another version
 * @param {Map<Node, Node>} forward The objects of the one version, and what they are in the other one
 * @param {Map<Node, Traits>} traits
 * @param {{ inherited: Placement, least: number, share: number }} options How the model around it has moved, and how many of the parts have to
 * have moved in the same way. A part that somebody has resized is somewhere else because of that, so it does not count for this
 * @returns {Placement?}
 */
function wholeMove(a, b, forward, traits, { inherited, least, share }) {
	const inside = new Set()
	eachNode({ children: [ b ] }, node => inside.add(node))
	const everything = []
	const pairs = []
	eachNode({ children: [ a ] }, node => {
		const partner = forward.get(node)
		// What somebody has taken out of it does not move with it
		if (!inside.has(partner)) return
		const [ before, after ] = [ node, partner ].map(node => traits.get(node))
		if (!before.place || !after.place) return
		everything.push([ before.place, after.place ])
		if (before.body == after.body) pairs.push([ before.place, after.place ])
	})
	if (pairs.length < least || supportOf(inherited, everything) > 0) return
	const move = commonMove(pairs)
	return supportOf(move, pairs) >= share * pairs.length ? move : undefined
}

/** How much a difference in a property says against two objects being the same one */
const WEIGHTS = { mesh: 3, size: 2, script: 3, image: 2, maps: 2, Text: 2 }
const ENOUGH = 2

/**
 * @typedef {Object} Match
 * @property {Map<Node, Node>} forward From the first version to the second one
 * @property {Map<Node, Node>} back
 * @property {Map<Node, Placement>} moves For each paired object of the first version: how the whole model around it has moved. It is
 * the same table as that of its parent, unless it has moved inside of the parent as a whole
 */

/**
 * What is known about two versions that both come from a third one. The rest was added on both sides
 * @typedef {Object} Known
 * @property {Map<Node, Node?>} forward From the first version to the second one. An object that has no partner is in it without one
 * @property {Map<Node, Node?>} back
 * @property {Map<Node, Placement>} between How the known models of the first version have to move to be where they are in the second one, if
 * they are not at the same place
 */

/**
 * @param {Node} rootA
 * @param {Node} rootB
 * @param {Map<Node, Traits>} traits Of both versions
 * @param {{ known: Known?, canRename: boolean }} options `canRename`: whether objects with different names can be the same one
 * @returns {Match}
 */
function matchTrees(rootA, rootB, traits, { known, canRename }) {
	const forward = known?.forward ?? new Map()
	const back = known?.back ?? new Map()
	/** Where to look for what is in a model */
	const ways = new Map()
	const properties = new Map()
	/** What is new in them can be the same thing, or two things that have nothing to do with each other */
	const isOld = new Set(forward.keys())
	/** Whether both sides have got new things from the same place, such as a commit that both have */
	let isShared = false

	/** How well an object fits to another one. Everything above ENOUGH is good enough. */
	const likeness = (a, b, move) => {
		const [ x, y ] = [ traits.get(a), traits.get(b) ]
		let differences = 0
		let hasSameMesh = false
		if (x.own != y.own) {
			if (!properties.has(a.className)) properties.set(a.className, [ ...a.values.keys() ].filter(property => property != 'Name' && !DERIVED.has(property) && b.values.has(property)))
			const units = new Set()
			for (const property of properties.get(a.className)) {
				const [ value, other ] = [ a.values.get(property), b.values.get(property) ]
				if (value === other || value instanceof Link || other instanceof Link || property == 'CFrame' && x.place || property == 'WorldPivotData') continue
				units.add(unitOf(property))
			}
			for (const unit of units) differences += WEIGHTS[unit] ?? 1
			hasSameMesh = !units.has('mesh') && meshOf(a).length > 5
		}
		let score = 3 * Math.max(0, 1 - differences / 6) + (hasSameMesh ? 1 : 0)
		if (x.anchor && y.anchor) {
			const distance = Math.min(...[ 'anchor', 'center' ].map(point => {
				const place = combine(move, x[point])
				return Math.hypot(place[0] - y[point][0], place[1] - y[point][1], place[2] - y[point][2])
			}))
			score += distance < 0.02 ? 2 : Math.max(0, 1.5 - 0.15 * distance)
		} else {
			score += 1
		}
		if (x.count > 1 || y.count > 1) score += 1.5 * (sharedChildren(a, b) + sharedChildren(a, b, move)) / Math.max(a.children.length, b.children.length) - 1
		return score
	}

	/** Rounded, to find what is at the same place */
	const cellOf = (placement) => placement.slice(0, 3).map(part => Math.round(part * 8)).join(' ')
	const cellIn = (node, move) => {
		const { anchor } = traits.get(node)
		return !anchor ? '' : cellOf(move == NOWHERE ? anchor : combine(move, anchor))
	}

	/** How many children of two objects have the same names, and are at the same places if there is a move */
	const sharedChildren = (a, b, move) => {
		const keysOf = (node, move) => node.children.map(child => traits.get(child).key + (move ? cellIn(child, move) : ''))
		return countShared(keysOf(a, move), keysOf(b, move && NOWHERE))
	}

	/**
	 * How nearly all of the parts inside have moved. That is where the others have to be looked for, whether somebody has moved the model or
	 * only what is inside of it.
	 * @param {Node} a
	 * @param {Node} b
	 * @param {Placement} inherited The same for the model around it
	 * @returns {Placement}
	 */
	const wayOf = (a, b, inherited) => {
		if (traits.get(a).parts < 2 || traits.get(b).parts < 2 || inherited == NOWHERE && traits.get(a).exact == traits.get(b).exact) return inherited
		const byBody = new Map()
		const collect = (node, side) => {
			const { place, body } = traits.get(node)
			if (!place) return
			if (!byBody.has(body)) byBody.set(body, [ [], [] ])
			byBody.get(body)[side].push(place)
		}
		collect(a, 0)
		eachNode(a, node => collect(node, 0))
		collect(b, 1)
		eachNode(b, node => collect(node, 1))
		const lists = [ ...byBody.values() ].filter(([ before, after ]) => before.length == after.length)
		const unique = lists.filter(([ before ]) => before.length == 1)
		const used = unique.length >= 5 ? unique : lists
		const pairs = used.flatMap(([ before, after ]) => before.map((place, index) => [ place, after[index] ]))
		if (pairs.length < 2) return inherited

		if (supportOf(inherited, pairs) >= pairs.length / 2) return inherited
		const move = commonMove(pairs)
		// If somebody deletes the first one of a row and adds one at its end, every part is where the next one was. They have not moved, unless things
		// that are the only ones of their kind have moved like that as well
		const staying = used.reduce((sum, [ before, after ]) => sum + countShared(before.map(place => cellOf(combine(inherited, place))), after.map(cellOf)), 0)
		const isRow = unique.length == 0 || supportOf(move, unique.map(([ [ before ], [ after ] ]) => [ before, after ])) < unique.length
		if (isRow && staying >= pairs.length / 2) return inherited
		if (supportOf(move, pairs) < Math.max(2, pairs.length * 0.8)) return inherited
		// Parts that have got another size as well are not among the pairs, but they tell something too if they are still at their places
		const cellsOf = (node, move) => {
			const cells = new Set()
			eachNode({ children: [ node ] }, part => traits.get(part).place && cells.add(traits.get(part).key + cellIn(part, move)))
			return cells
		}
		const [ stayed, moved ] = [ inherited, move ].map(move => cellsOf(a, move))
		const now = [ ...cellsOf(b, NOWHERE) ]
		return now.filter(cell => stayed.has(cell) && !moved.has(cell)).length > now.filter(cell => moved.has(cell)).length / 4 ? inherited : move
	}

	const pair = (a, b, move) => {
		forward.set(a, b)
		back.set(b, a)
		move = wayOf(a, b, move)
		ways.set(a, move)
		if (move == NOWHERE && traits.get(a).exact == traits.get(b).exact) {
			a.children.forEach((child, index) => {
				if (!forward.has(child) && !back.has(b.children[index])) pair(child, b.children[index], move)
			})
		}
		matchChildren(a, b, move)
	}

	/** Whether both sides have put something that was there before into them, but different things, and what is new in them is not alike either */
	const isOtherGroup = (a, b, move) => {
		const hasOld = (node, pairs) => node.children.some(child => pairs.get(child))
		return known != undefined && hasOld(a, forward) && hasOld(b, back) && !a.children.some(child => forward.get(child)?.parent == b) && sharedChildren(a, b, move) == 0
	}

	/**
	 * Pairs the objects of two lists that have the same key, one after the other.
	 * @param {number?} most Only if there are as many of them on both sides, and not more than this
	 */
	const pairByKey = (listA, listB, keyA, keyB, move, most, isGood) => {
		const table = new Map()
		const put = (node, key, side) => {
			if (key == undefined) return
			if (!table.has(key)) table.set(key, [ [], [] ])
			table.get(key)[side].push(node)
		}
		for (const node of listA) if (!forward.has(node)) put(node, keyA(node), 0)
		for (const node of listB) if (!back.has(node)) put(node, keyB(node), 1)
		for (const [ as, bs ] of table.values()) {
			if (most && (as.length != bs.length || as.length > most)) continue
			for (let index = 0; index < Math.min(as.length, bs.length); index++) {
				const [ x, y ] = [ as[index], bs[index] ]
				if (!forward.has(x) && !back.has(y) && !isOtherGroup(x, y, move) && (!isGood || isGood(x, y))) pair(x, y, move)
			}
		}
	}

	/**
	 * Pairs children that have the same key. If several have it, those are the same ones that are next to the same siblings.
	 */
	const pairSiblings = (a, b, keyA, keyB, move) => {
		const [ listA, listB ] = [ a.children, b.children ]
		const [ keysA, keysB ] = [ listA.map(node => forward.has(node) ? null : keyA(node)), listB.map(node => back.has(node) ? null : keyB(node)) ]
		const isPair = (i, j) => keysA[i] != null && keysA[i] === keysB[j] && !forward.has(listA[i]) && !back.has(listB[j])
		const spread = (i, j, direction) => {
			for (i += direction, j += direction; isPair(i, j); i += direction, j += direction) pair(listA[i], listB[j], move)
		}
		spread(-1, -1, 1)
		spread(listA.length, listB.length, -1)
		const positions = new Map(listB.map((node, index) => [ node, index ]))
		const known = listA.flatMap((node, index) => positions.has(forward.get(node)) ? [ [ index, positions.get(forward.get(node)) ] ] : [])
		for (const direction of [ 1, -1 ]) for (const [ i, j ] of known) spread(i, j, direction)
		pairByKey(listA, listB, keyA, keyB, move)
	}

	/** Pairs the objects of two lists that have the same key and fit to each other well enough, the best pairs first */
	const pairBest = (listA, listB, keyOf, move, least, isGood = () => true) => {
		const groups = groupBy(listA.map((node, index) => ({ node, index })).filter(({ node }) => !forward.has(node)), ({ node }) => keyOf(node))
		const candidates = []
		listB.forEach((node, index) => {
			if (back.has(node)) return
			let group = groups.get(keyOf(node)) ?? []
			if (group.length > 300) group = group.filter(other => Math.abs(other.index - index) < 150)
			for (const other of group) {
				const score = likeness(other.node, node, move)
				if (score > least && isGood(other.node, node)) candidates.push([ score, Math.abs(other.index - index), other.node, node ])
			}
		})
		candidates.sort((x, y) => y[0] - x[0] || x[1] - y[1])
		for (const [ , , x, y ] of candidates) if (!forward.has(x) && !back.has(y)) pair(x, y, move)
	}

	/** @returns {Map<Node, Placement>} See Match. Only when everything has its partner, it is certain which models have moved */
	const findMoves = () => {
		const moves = new Map([ [ rootA, NOWHERE ] ])
		eachNode(rootA, a => {
			const b = forward.get(a)
			if (!b || isOld.has(a)) return
			// What somebody has put into another group is still where it was, or it has moved with everything else
			const isRegrouped = forward.get(a.parent) != b.parent
			const inherited = (!isRegrouped ? moves.get(a.parent) ?? known?.between.get(a.parent) : ways.get(a) != NOWHERE && moves.get(rootA.children[0])) || NOWHERE
			const isFolder = a.className == 'Folder'
			// A few things that somebody has moved together are not the folder that they are in, and the only thing in a folder is not either
			const isPossible = [ a, b ].every(node => traits.get(node).parts > (isFolder || isPart(node) ? 1 : 0) && (!isFolder || node.children.filter(child => traits.get(child).parts > 0).length > 1))
			const isAsBefore = inherited == NOWHERE && traits.get(a).exact == traits.get(b).exact
			const move = isPossible && !isAsBefore ? wholeMove(a, b, forward, traits, { inherited, least: isFolder ? 5 : Math.min(2, traits.get(a).parts), share: 0.8 }) : null
			moves.set(a, move ?? inherited)
		})
		return moves
	}

	/** For each of the two versions: what has a place, by what it is and where */
	const twins = known ? null : [ rootA, rootB ].map(root => {
		const nodes = []
		eachNode(root, node => traits.get(node).anchor && nodes.push(node))
		return groupBy(nodes, node => traits.get(node).key + traits.get(node).exact)
	})
	/** @returns {function(Node, any): Node[]} Finds the children of an object by a key, without going through all of them each time */
	const childrenBy = (keyOf) => {
		const tables = new Map()
		return (node, key) => {
			if (!tables.has(node)) tables.set(node, groupBy(node.children, keyOf))
			return tables.get(node).get(key) ?? []
		}
	}
	const lookOf = (node) => traits.get(node).key + traits.get(node).shape
	const [ namedIn, alikeIn ] = [ node => node.name, lookOf ].map(childrenBy)
	/** The groups of the first version that one of the second version can have been. A new group has none */
	const formersOf = (group) => back.has(group) ? [ back.get(group) ] : formersOf(group.parent).flatMap(former => namedIn(former, group.name))
	/** The other way round: what a group of the first version can be in the second one */
	const heirsOf = (group) => forward.has(group) ? [ forward.get(group) ] : heirsOf(group.parent).flatMap(heir => namedIn(heir, group.name))
	/** Whether a group still has the same contents, but nothing of that is where it was */
	const hasMovedAway = (group) => {
		const contentsOf = (node) => node.children.map(child => traits.get(child).key + traits.get(child).exact)
		const heirs = heirsOf(group)
		return heirs.length > 0 && heirs.every(heir => lookOf(heir) == lookOf(group) && countShared(contentsOf(heir), contentsOf(group)) == 0)
	}
	/**
	 * Pairs an object with the one that is exactly like it at the same place, but in another group. If there is still something like it in its old
	 * group, that is a copy. But when somebody moves a row of equal models by one step, each part is where the one of its neighbour was. Then no
	 * group has more of them than before, or, next to a group that is new or has another name, the old group of the part has moved with it.
	 */
	const pairElsewhere = (node) => {
		const { anchor, key, exact } = traits.get(node)
		if (!anchor || forward.has(node) || back.has(node)) return
		const [ [ x, ...moreA ], [ y, ...moreB ] ] = twins.map(nodes => nodes.get(key + exact) ?? [])
		if (!x || !y || moreA.length + moreB.length > 0 || forward.has(x) || back.has(y)) return
		const countIn = (group) => alikeIn(group, lookOf(y)).length
		if (formersOf(y.parent).every(former => former == x.parent || countIn(former) < countIn(y.parent)) && !hasMovedAway(x.parent)) pair(x, y, NOWHERE)
	}

	const matchChildren = (a, b, move) => {
		const listA = a.children.filter(child => !forward.has(child))
		const listB = b.children.filter(child => !back.has(child))
		if (listA.length == 0 || listB.length == 0) return
		const get = (node) => traits.get(node)
		const placeA = (node) => cellIn(node, move)
		const placeB = (node) => cellIn(node, NOWHERE)
		const exact = (node) => get(node).key + get(node).exact
		if (move == NOWHERE) {
			pairByKey(listA, listB, exact, exact, move, 1)
			pairSiblings(a, b, exact, exact, move)
		}
		pairSiblings(a, b, node => get(node).key + get(node).shape + placeA(node), node => get(node).key + get(node).shape + placeB(node), move)
		if (known) {
			// Two new groups with the same thing in them are the same group
			for (const x of listA) {
				const y = x.children.map(child => forward.get(child)?.parent).find(parent => parent?.parent == b && !back.has(parent) && get(parent).key == get(x).key)
				if (y && !forward.has(x)) pair(x, y, move)
			}
		} else {
			for (const node of [ ...listA, ...listB ]) pairElsewhere(node)
		}
		// Most of them have moved, but some can still be where they were
		if (move != NOWHERE) pairByKey(listA, listB, exact, exact, NOWHERE, 1)
		// Two people can have added different things with the same name to something that was there before
		const isUnsure = isOld.has(a)
		// A name of its own says more than the place, and the place says more than a name that many have. A model has only one PackageLink
		const isNamed = (x, y) => (x.name != x.className || x.className == 'PackageLink') && !(isUnsure ? get(x).anchor : get(x).place) || likeness(x, y, move) > (isUnsure ? 2 : 0.5) * ENOUGH
		const placed = (func) => (node) => get(node).anchor ? func(node) : undefined
		pairByKey(listA, listB, placed(node => get(node).key + placeA(node)), placed(node => get(node).key + placeB(node)), move, 1)
		const centered = (move) => (node) => get(node).parts > 1 ? get(node).key + get(node).parts + ' ' + cellOf(combine(move, get(node).center)) : undefined
		pairByKey(listA, listB, centered(move), centered(NOWHERE), move, 1)
		const names = groupBy([ ...a.children, ...b.children ], node => get(node).key)
		const alone = (node) => names.get(get(node).key).length <= 2 ? get(node).key : undefined
		// If both have got it from the same place, one of them can have moved it since. In something that is new itself, it can have changed in any way
		const isSameAddition = (x, y) => !canRename && (!isUnsure || isShared && x.name != x.className && get(x).shape == get(y).shape)
		pairByKey(listA, listB, alone, alone, move, 1, (x, y) => isNamed(x, y) || isSameAddition(x, y))
		if (canRename) pairByKey(listA, listB, placed(node => node.className + get(node).shape + placeA(node)), placed(node => node.className + get(node).shape + placeB(node)), move, 1)
		pairByKey(listA, listB, node => get(node).key, node => get(node).key, move, 1, isNamed)
		if (isUnsure) return

		// As long as nobody has added or deleted something with this name, what still looks the same is the same thing, wherever it is now
		const [ namesA, namesB ] = [ a, b ].map(node => groupBy(node.children, child => get(child).key))
		const looks = (node) => namesA.get(get(node).key)?.length == namesB.get(get(node).key)?.length ? get(node).key + get(node).shape : undefined
		pairByKey(listA, listB, looks, looks, move, 1)
		pairBest(listA, listB, node => get(node).key, move, ENOUGH)
		// When somebody scales a model, nothing in it has the same size or place any more, but everything is still in the same order
		pairByKey(listA, listB, node => get(node).key, node => get(node).key, move, Infinity, (x, y) => likeness(x, y, move) >= ENOUGH)
		if (!canRename) return
		pairByKey(listA, listB, node => node.className + get(node).shape, node => node.className + get(node).shape, move, Infinity)
		pairBest(listA.filter(node => get(node).anchor || get(node).count > 1), listB, node => node.className, move, 1.75 * ENOUGH, (x, y) => get(x).place || x.children.length == 0 || sharedChildren(x, y) > 0)
		// A Model that somebody has made into a Folder, or the other way round
		pairByKey(listA, listB, node => node.name, node => node.name, move, 1, (x, y) => sharedChildren(x, y) >= Math.max(2, Math.min(x.children.length, y.children.length) / 2))
	}

	if (known) {
		const moveAround = (a) => known.between.get(a) ?? NOWHERE
		const matchAdded = () => isOld.forEach(a => forward.get(a) && matchChildren(a, forward.get(a), moveAround(a)))
		matchAdded()
		// Without anything new at the same place, two people have put the same model into the world, and want both of them
		isShared = [ ...forward ].some(([ a, b ]) => !isOld.has(a) && isOld.has(a.parent) && traits.get(a).anchor && cellIn(a, moveAround(a.parent)) == cellIn(b, NOWHERE))
		if (isShared) matchAdded()
		return { forward, back, moves: findMoves() }
	}
	const [ topA, topB ] = [ rootA.children, rootB.children ]
	if (topA.length == 1 && topB.length == 1) pair(topA[0], topB[0], NOWHERE)
	pair(rootA, rootB, NOWHERE)

	// What has got another parent. Things that are nothing special, such as a UICorner, have been made anew instead.
	const rest = (root, pairs) => {
		const nodes = []
		eachNode(root, node => {
			if (!pairs.has(node)) nodes.push(node)
		})
		return nodes.sort((x, y) => traits.get(y).count - traits.get(x).count)
	}
	const restA = rest(rootA, forward)
	const restB = rest(rootB, back)
	const rootMove = ways.get(rootA.children[0]) ?? NOWHERE
	const isSpecial = (node) => traits.get(node).count >= 3 || node.name != node.className || (node.values.get('Source') ?? meshOf(node)).length > 25
	/** @param {function(Traits, Node, function(Placement): Placement): string?} func */
	const pairRest = (listA, listB, func, move, most, isGood) => {
		const keyOf = (move) => (node) => func(traits.get(node), node, (placement) => cellOf(combine(move, placement)))
		pairByKey(listA, listB, keyOf(move), keyOf(NOWHERE), move, most, isGood)
	}
	// Whole models before single things, because what is inside of them comes along
	for (const least of [ 2, 1 ]) {
		const [ listA, listB ] = [ restA, restB ].map(list => list.filter(node => traits.get(node).count >= least))
		pairRest(listA, listB, ({ anchor, key, exact }) => anchor ? key + exact : undefined, NOWHERE)
		pairRest(listA, listB, ({ anchor, key, shape }, _, cellOf) => anchor ? key + shape + cellOf(anchor) : undefined, rootMove)
		pairRest(listA, listB, ({ key, shape }, node) => isSpecial(node) ? key + shape : undefined, rootMove, 1)
		// It can have been changed as well. Then it is still at the same place in the world, or there is too much alike inside for a coincidence
		pairRest(listA, listB, ({ anchor, key }, _, cellOf) => anchor ? key + cellOf(anchor) : undefined, rootMove, 1, (x, y) => likeness(x, y, rootMove) > 1.5 * ENOUGH)
		pairRest(listA, listB, ({ anchor, key, count }, node) => !anchor && count >= 8 && node.name != node.className ? key : undefined, rootMove, 1, (x, y) => likeness(x, y, rootMove) >= 2 * ENOUGH)
	}

	// The only label, picture or frame that is gone and the only one that is new in the same group, if they are alike. When there is still one left
	// that looks as before, somebody has put it into another group, and the new one is something else
	const [ gone, added ] = [ restA, restB ].map(list => list.filter(node => node.values.has('BackgroundTransparency') && traits.get(node).count == 1 && !forward.has(node) && !back.has(node)))
	const looks = new Set(added.map(lookOf))
	const changed = gone.filter(node => !looks.has(lookOf(node)))
	for (const className of new Set(changed.map(node => node.className))) {
		const inGroup = (groupOf) => (node) => node.className == className ? groupOf(node) : undefined
		pairByKey(changed, added, inGroup(node => forward.get(node.parent)), inGroup(node => node.parent), NOWHERE, 1, (x, y) => likeness(x, y, NOWHERE) >= 1.5 * ENOUGH)
	}
	return { forward, back, moves: findMoves() }
}

module.exports = { isPart, groupBy, wholeMove, readTraits, matchTrees }
