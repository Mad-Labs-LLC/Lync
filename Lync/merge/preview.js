/*
	Cuts a small model out of a large one, to look at: what matters and what is around it. It has only what can be seen.
*/

const { TYPE, NO_OBJECT, NO_CONTENT, Link, Node, textValue, eachNode } = require('./rbxm.js')
const { isPart } = require('./match.js')
const { placementOf, invert, combine, numbersOf, attributesOf, attributesValue } = require('./values.js')

const MAX_OBJECTS = 1500

/** What makes a part look the way it does */
const LOOKS = new Set([ 'SurfaceAppearance', 'Decal', 'Texture', 'SpecialMesh', 'BlockMesh', 'CylinderMesh', 'SurfaceGui' ])
/** They are large, and nobody can see them */
const INVISIBLE = [ 'PhysicalConfigData', 'PhysicsData', 'AeroMeshData', 'ChildData', 'ChildData2' ]

const isGui = (node) => node.values.has('ZIndexBehavior') || node.values.has('BackgroundTransparency') || node.values.has('GroupTransparency')
const isScreen = (node) => node.className == 'ScreenGui'
const isScript = (node) => node.values.has('Source')

/**
 * @param {Node} node
 * @returns {'3d' | 'gui' | 'none'} What there is to see of an object and what is inside of it
 */
function showsOf(node) {
	const isParts = (next) => isPart(next) || !isGui(next) && next.children.some(isParts)
	if (isParts(node)) return '3d'
	const isGuis = (next) => isGui(next) || next.children.some(isGuis)
	return isGuis(node) ? 'gui' : 'none'
}

/**
 * @param {Node} node An object of a clash
 * @returns {'3d' | 'gui' | 'none'} How to look at it. A light or a sign is shown with its part
 */
function showsAround(node) {
	for (let next = node; next.parent; next = next.parent) {
		if (isPart(next)) return '3d'
		if (isScreen(next)) return 'gui'
	}
	const shows = showsOf(node)
	if (shows != 'none') return shows
	for (let next = node.parent; next?.parent; next = next.parent) if (isGui(next)) return 'gui'
	return 'none'
}

const BOOL = (value) => String.fromCharCode(TYPE.BOOL, value ? 1 : 0)

/**
 * @param {Node} root
 * @param {Map<Node, string>} marks For the attribute LyncMark
 * @param {Node[]} focus What has to be in it
 * @param {Node[]} elsewhere The same things in other versions, in case that there is no focus here
 * @param {'3d' | 'gui' | 'none'} shows
 * @returns {Node?} The root of a new model with one object in it
 */
function cutOut(root, marks, focus, elsewhere, shows) {
	if (shows == 'none') return null
	const chosen = shows == '3d' ? chooseParts(root, focus, elsewhere) : chooseScreens(root, focus, elsewhere)
	if (chosen.size == 0) return null

	const needed = new Set()
	for (const node of chosen) for (let next = node; next.parent && !needed.has(next); next = next.parent) needed.add(next)
	// Nobody can see a light or an attachment, so its part is what to look at
	for (const node of focus) {
		if (marks.get(node) != 'focus' || needed.has(node)) continue
		let next = node.parent
		while (next?.parent && !needed.has(next)) next = next.parent
		if (next?.parent) marks.set(next, 'focus')
	}
	// What matters can be on a page of a GUI that is hidden at first
	const aroundFocus = new Set()
	for (const node of focus) for (let next = node.parent; next && !aroundFocus.has(next); next = next.parent) aroundFocus.add(next)

	/** @type {Map<Node, Node>} */
	const copies = new Map()
	const copy = (node) => {
		const attributes = attributesOf(node.values.get('AttributesSerialize')) ?? new Map()
		attributes.delete('LyncMark')
		if (marks.has(node)) attributes.set('LyncMark', '\x02' + textValue(marks.get(node)).substring(1))
		// Whatever holds parts together becomes a plain Model. So does a part that is too far away, but has others inside
		if (!chosen.has(node) || node.className == 'Model') {
			return new Node('Model', new Map([ [ 'Name', textValue(node.name) ], [ 'AttributesSerialize', attributesValue(attributes) ] ]))
		}
		const values = new Map(node.values)
		values.set('AttributesSerialize', attributesValue(attributes))
		if (isPart(node)) {
			values.set('Anchored', BOOL(true))
			for (const property of INVISIBLE) values.delete(property)
		}
		if (aroundFocus.has(node)) for (const property of [ 'Enabled', 'Visible' ]) if (values.has(property)) values.set(property, BOOL(true))
		return new Node(node.className, values)
	}
	const copyTree = (node, parent) => {
		if (!needed.has(node)) return
		const made = copy(node)
		copies.set(node, made)
		parent.add(made)
		for (const child of node.children) copyTree(child, made)
	}
	const result = new Node('', new Map())
	for (const child of root.children) copyTree(child, result)
	for (const made of copies.values()) {
		for (const [ property, value ] of made.values) {
			if (!(value instanceof Link)) continue
			made.values.set(property, copies.has(value.target) ? new Link(value.type, copies.get(value.target)) : value.type == TYPE.REFERENT ? NO_OBJECT : NO_CONTENT)
		}
	}
	return result
}

/** The parts of the focus and those that are nearest to them, with their looks */
function chooseParts(root, focus, elsewhere) {
	const parts = []
	eachNode(root, node => {
		if (!isPart(node)) return
		for (let parent = node.parent; parent; parent = parent.parent) if (isGui(parent)) return
		parts.push(node)
	})
	/** The parts of an object, or the part that a light or a sign belongs to */
	const partsOf = (object) => {
		const found = isPart(object) ? [ object ] : []
		eachNode(object, node => {
			if (isPart(node)) found.push(node)
		})
		for (let next = object.parent; found.length == 0 && next; next = next.parent) if (isPart(next)) found.push(next)
		return found
	}
	const boxOf = (node) => {
		const size = numbersOf(node.values.get('size'))
		return { node, place: placementOf(node.values.get('CFrame')), size, radius: Math.hypot(...size) / 2 }
	}
	const wanted = new Set(focus.flatMap(partsOf))
	const places = parts.map(boxOf)
	const seen = (wanted.size > 0 ? [ ...wanted ] : elsewhere.flatMap(partsOf)).map(boxOf)
	const center = [ 0, 1, 2 ].map(axis => {
		const ends = (seen.length > 0 ? seen : places).flatMap(({ place, radius }) => [ place[axis] - radius, place[axis] + radius ])
		return (ends.reduce((a, b) => Math.min(a, b), Infinity) + ends.reduce((a, b) => Math.max(a, b), -Infinity)) / 2
	})
	const extent = seen.reduce((sum, { place, radius }) => Math.max(sum, Math.hypot(...[ 0, 1, 2 ].map(axis => place[axis] - center[axis])) + radius), 0)
	/** From the center to the nearest point of a part */
	const distanceTo = ({ place, size }) => {
		const local = combine(invert(place), [ ...center, 1, 0, 0, 0, 1, 0, 0, 0, 1 ])
		return Math.hypot(...[ 0, 1, 2 ].map(axis => Math.max(0, Math.abs(local[axis]) - size[axis] / 2)))
	}
	const reach = seen.length > 0 ? Math.max(40, 3 * extent) : Infinity
	const order = places.map(part => ({ ...part, distance: wanted.has(part.node) ? -1 : distanceTo(part) })).filter(({ distance }) => distance < reach)
		.sort((a, b) => a.distance - b.distance || b.radius - a.radius)

	const chosen = new Set()
	const around = new Set()
	for (const { node } of order) {
		if (chosen.size + around.size > MAX_OBJECTS) break
		for (let next = node.parent; next.parent; next = next.parent) around.add(next)
		const looks = []
		const collect = (next) => {
			looks.push(next)
			next.children.filter(child => next == node ? LOOKS.has(child.className) : !isScript(child)).forEach(collect)
		}
		collect(node)
		if (chosen.size + looks.length > MAX_OBJECTS) {
			if (chosen.size > 0) break
			looks.length = 1
		}
		for (const next of looks) chosen.add(next)
	}
	return chosen
}

/** The screens that the focus is in, whole if they are small enough. Otherwise what is next to the focus comes first. */
function chooseScreens(root, focus, elsewhere) {
	const screens = new Set()
	const screenOf = (node) => {
		let found = null
		for (let next = node; next.parent; next = next.parent) if (isGui(next)) found = next
		return found
	}
	const findIn = (node) => {
		if (isGui(node)) screens.add(node)
		else node.children.forEach(findIn)
	}
	for (const node of focus) screenOf(node) ? screens.add(screenOf(node)) : findIn(node)
	if (screens.size == 0) {
		// The screen that it is not in any more
		const names = new Set(elsewhere.map(screenOf).filter(Boolean).map(({ name }) => name))
		findIn(root)
		const same = [ ...screens ].filter(({ name }) => names.has(name))
		if (same.length > 0) {
			screens.clear()
			for (const screen of same) screens.add(screen)
		}
	}

	const chosen = new Set()
	const add = (node) => {
		if (chosen.has(node) || isScript(node)) return
		const nodes = [ node ]
		eachNode(node, next => isScript(next) || nodes.push(next))
		if (chosen.size + nodes.length > MAX_OBJECTS) return
		for (const next of nodes) chosen.add(next)
	}
	for (const screen of screens) add(screen)
	for (const node of focus) {
		const path = []
		for (let next = node; next.parent && screens.has(screenOf(next)); next = next.parent) path.push(next)
		for (const next of path) if (chosen.size < MAX_OBJECTS) chosen.add(next)
		for (const next of path) next.children.forEach(add)
	}
	return chosen
}

module.exports = { isGui, showsOf, showsAround, cutOut }
