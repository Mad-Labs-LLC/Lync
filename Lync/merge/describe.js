/*
	Says in the words of an artist what somebody has done to an object. The numbers of Enum items become placeholders such as
	{Part.Material:512}, because only Studio knows their names.
*/

const { TYPE, NO_CONTENT, Link, typeOf, textOf } = require('./rbxm.js')
const { isPart } = require('./match.js')
const { NOWHERE, uint32At, doubleAt, floatAt, combine, invert, angleOf, placementOf, numbersOf, attributesOf, tagsOf } = require('./values.js')

/** @typedef {import('./merge.js').Entity} Entity */
/** @typedef {import('./merge.js').Merge} Merge */
/** @typedef {import('./merge.js').Side} Side */

/** @param {number} number */
const round = (number) => String(+number.toFixed(Math.abs(number) >= 100 ? 0 : Math.abs(number) >= 10 ? 1 : 2))
const count = (number, noun) => `${round(number)} ${noun}${round(number) == '1' ? '' : 's'}`
const shorten = (text, length) => text.length > length ? text.substring(0, length).trim() + '…' : text
const quote = (text) => `"${shorten(text, 40)}"`.replace(/\s+/g, ' ')

/**
 * @param {number[]} color From 0 to 1
 * @param {boolean} isExact
 * @returns {string}
 */
function colorName([ red, green, blue ], isExact) {
	const value = Math.max(red, green, blue)
	const chroma = value - Math.min(red, green, blue)
	const saturation = value == 0 ? 0 : chroma / value
	let name;
	if (value < 0.1) {
		name = 'black'
	} else if (saturation < 0.12) {
		name = value > 0.93 ? 'white' : value > 0.65 ? 'light gray' : value > 0.35 ? 'gray' : 'dark gray'
	} else {
		const sector = value == red ? (green - blue) / chroma : value == green ? 2 + (blue - red) / chroma : 4 + (red - green) / chroma
		const hue = (sector * 60 + 360) % 360
		const names = [ [ 15, 'red' ], [ 42, 'orange' ], [ 68, 'yellow' ], [ 165, 'green' ], [ 195, 'turquoise' ], [ 255, 'blue' ], [ 290, 'purple' ], [ 345, 'pink' ], [ 361, 'red' ] ]
		name = names.find(([ end ]) => hue < end)[1]
		if (name == 'orange' && (value < 0.7 || saturation < 0.5)) name = value < 0.7 ? 'brown' : 'beige'
		else if (value < 0.45) name = 'dark ' + name
		else if (saturation < 0.45 && value > 0.7) name = 'light ' + name
	}
	return isExact ? `${name} (${[ red, green, blue ].map(part => Math.round(part * 255)).join(', ')})` : name
}

/** Where something has gone, from one placement to another one */
function moveText(from, to, isExact) {
	const way = [ 0, 1, 2 ].map(axis => to[axis] - from[axis])
	const distance = Math.hypot(...way)
	const angle = angleOf(combine(invert(from), to))
	const texts = []
	if (distance > 0.002) {
		const isUpright = Math.abs(way[1]) > 0.95 * distance
		texts.push(`moved ${distance < 0.01 ? 'a tiny bit' : count(distance, 'stud')}${isUpright ? (way[1] > 0 ? ' up' : ' down') : ''}`)
	}
	if (angle > 0.05) texts.push(`turned ${round(angle)}°`)
	return (texts.join(' and ') || 'moved a tiny bit') + (isExact ? ` (to ${to.slice(0, 3).map(number => +number.toFixed(1)).join(', ')})` : '')
}

const placeText = (place) => `at ${place.slice(0, 3).map(round).join(', ')}`
/** What tells a part from others with the same name, to put behind the name @param {import('./rbxm.js').Node} node */
const partPlaceText = (node) => isPart(node) ? ' ' + placeText(placementOf(node.values.get('CFrame'))) : ''
const sizeText = (size) => size.map(round).join(' × ')

/** @param {number} factor */
const growthText = (factor) => factor > 1 ? `made ${factor >= 2 ? round(factor) + ' times as big' : round((factor - 1) * 100) + '% bigger'}` : `made ${round((1 - factor) * 100)}% smaller`

/** @param {import('./values.js').Placement} place Of the part. A part that lies on its side gets taller when its width changes */
function resizeText(from, to, place) {
	const changed = [ 0, 1, 2 ].filter(axis => Math.abs(to[axis] - from[axis]) > 0.0001)
	const factor = to[0] / from[0]
	if (changed.length == 3 && [ 1, 2 ].every(axis => Math.abs(to[axis] / from[axis] - factor) < 0.01)) return growthText(factor)
	if (changed.length != 1) return `resized to ${sizeText(to)} studs`
	const [ axis ] = changed
	const difference = to[axis] - from[axis]
	const isUpright = (other) => Math.abs(place[6 + other]) > 0.7
	const isLength = [ 0, 1, 2 ].every(other => isUpright(other) || from[other] <= from[axis])
	const words = isUpright(axis) ? [ 'taller', 'lower' ] : isLength ? [ 'longer', 'shorter' ] : [ 'wider', 'narrower' ]
	return `made ${count(Math.abs(difference), 'stud')} ${words[difference > 0 ? 0 : 1]}`
}

const seeThrough = (name) => ([ value ]) => value >= 0.999 ? `${name}invisible now` : value <= 0.001 ? `${name}not see-through any more` : `${name}${round(value * 100)}% see-through now`
const either = (yes, no) => ([ value ]) => value ? yes : no
const now = (name) => (numbers) => `${name} ${numbers.map(round).join(', ')} now`
const colored = (name) => (color, _, isExact) => `${name}${colorName(color, isExact)} now`

/**
 * What to say about a property. `of` is for several objects at once: "changed the color of 5 parts". `text` gets the numbers of the
 * value and those of the value before, if there was one.
 * @type {Object<string, { of: string, text: function(number[], number[]?, boolean): string }>}
 */
const WORDS = {
	size: { of: 'the size', text: (size) => `${sizeText(size)} studs` },
	Color3uint8: { of: 'the color', text: colored('') },
	Color: { of: 'the color', text: colored('') },
	Color3: { of: 'the color', text: colored('') },
	Transparency: { of: 'the transparency', text: seeThrough('') },
	Reflectance: { of: 'the shine', text: now('reflectance') },
	CastShadow: { of: 'the shadow', text: either('casts a shadow now', 'casts no shadow now') },
	Anchored: { of: 'Anchored', text: either('anchored now', 'not anchored any more') },
	CanCollide: { of: 'the collisions', text: either('solid now (CanCollide on)', 'can be walked through now (CanCollide off)') },
	DoubleSided: { of: 'DoubleSided', text: either('visible from both sides now', 'visible from one side only now') },
	Locked: { of: 'the lock', text: either('locked now', 'unlocked now') },
	Visible: { of: 'the visibility', text: either('visible now', 'hidden now') },
	Enabled: { of: 'Enabled', text: either('switched on', 'switched off') },
	Looped: { of: 'Looped', text: either('repeats now', 'does not repeat any more') },
	Brightness: { of: 'the brightness', text: now('brightness') },
	Range: { of: 'the range', text: now('range') },
	Angle: { of: 'the angle', text: now('angle') },
	Volume: { of: 'the volume', text: now('volume') },
	PlaybackSpeed: { of: 'the speed', text: now('playback speed') },
	TextSize: { of: 'the text size', text: now('text size') },
	TextColor3: { of: 'the text color', text: colored('text ') },
	TextTransparency: { of: 'the text transparency', text: seeThrough('text ') },
	BackgroundColor3: { of: 'the background color', text: colored('background ') },
	BackgroundTransparency: { of: 'the background transparency', text: seeThrough('background ') },
	ImageColor3: { of: 'the picture color', text: colored('picture ') },
	ImageTransparency: { of: 'the picture transparency', text: seeThrough('picture ') },
	BorderColor3: { of: 'the border color', text: colored('border ') },
	ZIndex: { of: 'the layer', text: now('layer (ZIndex)') },
	LayoutOrder: { of: 'the order', text: now('place in the list (LayoutOrder)') },
	Rotation: { of: 'the rotation', text: ([ to ], before) => before ? `turned ${round(Math.abs(to - before[0]))}°` : `rotation ${round(to)}°` },
	ScaleFactor: { of: 'the scale', text: ([ to ]) => `scale ${round(to)}` },
	CellSize: { of: 'the cell size', text: ([ scaleX, scaleY, x, y ], _, isExact) => `cell size changed${isExact ? ` to {${round(scaleX)}, ${x}}, {${round(scaleY)}, ${y}}` : ''}` },
}

/** Units and properties of which the value says nothing to people */
const PLAIN = {
	mesh: [ 'the mesh', 'new mesh' ],
	maps: [ 'the texture', 'new texture' ],
	image: [ 'the picture', 'new picture' ],
	AudioContent: [ 'the sound', 'new sound' ],
	SoundId: [ 'the sound', 'new sound' ],
	PhysicalConfigData: [ 'the collision shape', 'new collision shape' ],
	joint: [ 'the joint', 'joined in another way' ],
	CFrame0: [ 'the joint', 'joined in another way' ],
	State: [ 'the joint', 'joined in another way' ],
	script: [ 'the script', 'changed the script' ],
	package: [ 'the package', 'another version of the package' ],
	position: [ 'moved', 'moved' ],
	Size: [ 'the size', 'resized' ],
	WorldPivotData: [ 'the pivot', 'moved the pivot' ],
	PivotOffset: [ 'the pivot', 'moved the pivot' ],
	Grip: [ 'the grip', 'held in another way' ],
	Tags: [ 'the tags', 'changed the tags' ],
	AttributesSerialize: [ 'the attributes', 'changed the attributes' ],
	Order: [ 'the order inside', 'changed the order of what is inside' ],
	PrimaryPart: [ 'the main part', 'new main part (PrimaryPart)' ],
}

/** What tells two new meshes or pictures apart: the number of the asset. For places in a GUI, the numbers of the value */
function detailsOf(node, properties) {
	const details = properties.map(property => {
		const value = node.values.get(property)
		if (value instanceof Link) return value.target.name + partPlaceText(value.target)
		const type = typeOf(value)
		if (type == TYPE.CONTENT || type == TYPE.STRING) {
			const number = textOf('\x01' + value.substring(1)).match(/\d{6,}/)?.[0]
			return number && `asset ${number}`
		}
		return valueText(node.className, property, value) ?? numbersOf(value)?.slice(0, 3).map(round).join(', ')
	}).filter(Boolean)
	return details.length > 0 ? ` (${details[0]})` : ''
}

const WEIGHTS = { 100: ' Thin', 200: ' ExtraLight', 300: ' Light', 500: ' Medium', 600: ' SemiBold', 700: ' Bold', 800: ' ExtraBold', 900: ' Heavy' }

/** "GothamSSm Bold" */
function fontName(value) {
	const end = 5 + uint32At(value, 1)
	return value.substring(5, end).replace(/^.*\//, '').replace(/\.json$/, '') + (WEIGHTS[value.charCodeAt(end) | value.charCodeAt(end + 1) << 8] ?? '')
}

const decode = (bytes) => Buffer.from(bytes, 'latin1').toString()

/** The names of properties in Studio, where the file has another one */
const STUDIO_NAMES = { shape: 'Shape', MaterialVariantSerialized: 'MaterialVariant' }

/** The value of an attribute as Studio shows it, nothing if it is a long one */
function attributeText(bytes, isExact) {
	const type = bytes.charCodeAt(0)
	if (type == 0x02) return quote(decode(bytes.substring(5)))
	if (type == 0x03) return bytes.charCodeAt(1) ? 'on' : 'off'
	if (type == 0x04) return String(uint32At(bytes, 1) | 0)
	if (type == 0x05) return round(floatAt(bytes, 1))
	if (type == 0x06) return round(doubleAt(bytes, 1))
	if (type == 0x0F) return colorName([ 1, 5, 9 ].map(at => floatAt(bytes, at)), isExact)
	if (type == 0x11) return [ 1, 5, 9 ].map(at => round(floatAt(bytes, at))).join(', ')
}

/** The text of any other value, nothing if people cannot read it */
function valueText(className, property, value, isExact) {
	if (value instanceof Link) return quote(value.target.name) + (isExact ? partPlaceText(value.target) : '')
	const type = typeOf(value)
	const numbers = numbersOf(value)
	if (type == TYPE.STRING) return value.length == 5 ? 'nothing' : /[\0-\x08]/.test(value.substring(5)) ? undefined : quote(textOf(value))
	if (type == TYPE.REFERENT || type == TYPE.CONTENT) return value.length == 1 ? 'nothing' : undefined
	if (type == TYPE.BOOL) return numbers[0] ? 'on' : 'off'
	if (type == TYPE.ENUM) return `{${className}.${STUDIO_NAMES[property] ?? property}:${numbers[0]}}`
	if (type == TYPE.COLOR3) return colorName(numbers, isExact)
	if (type == TYPE.UDIM2) return `{${round(numbers[0])}, ${numbers[2]}}, {${round(numbers[1])}, ${numbers[3]}}`
	if (type == TYPE.COLOR_SEQUENCE || type == TYPE.NUMBER_SEQUENCE || type == TYPE.PHYSICAL_PROPERTIES || type == TYPE.CFRAME) return
	return numbers && numbers.length > 0 ? numbers.map(round).join(', ') : undefined
}

/** What comes first when there is more to say about an object. What is not in it comes after "the texture" */
const ORDER = [ 'renamed', 'the kind', 'moved', 'the size', 'the scale', 'the mesh', 'the color', 'the material', 'the texture' ]
/** Only worth a word if there is nothing else */
const isTrivial = (of) => of == 'the pivot' || of == 'the order inside' || of == 'the noted scale'

/**
 * @param {string} of
 * @returns {number} First what everybody sees at once, then what else has words of its own, then other properties, and last what only scripts read
 */
function classOf(of) {
	if ([ 'deleted', 'ungrouped', 'added', 'replaced', 'renamed', 'the kind', 'moved' ].includes(of)) return 0
	if (of == 'the tags' || of.startsWith('the attribute')) return 3
	return of.startsWith('the ') ? 1 : 2
}

/** The first ones come first. Of the same class, those that are in ORDER, and then as they were @param {string} of @returns {number} */
const rankOf = (of) => classOf(of) * 100 + (ORDER.includes(of) ? ORDER.indexOf(of) : ORDER.length)

const NAMED = new Set(Object.values(WORDS).map(({ of }) => of))
/** @param {string} of @returns {boolean} Whether it is one of the many properties, tags and attributes that artists do not look for one by one */
const isSetting = (of) => classOf(of) >= 2 && !NAMED.has(of)

/**
 * @param {Merge} merge
 * @param {Entity} entity
 * @param {Side} side
 * @returns {number?} How many times as big a side has made what is around an object with the scale tool, if it has
 */
function scaleAround(merge, entity, side) {
	for (let next = merge.parentOf(entity, 'base'); next; next = merge.parentOf(next, 'base')) {
		const factor = next[side] && merge.scaleOf(next, side)
		if (factor) return factor
	}
}

/**
 * @param {Merge} merge
 * @param {Entity} entity
 * @param {Side} side
 * @returns {string[]} All units that a side has changed, but not what happens to everything in a model when somebody scales it
 */
function unitsOf(merge, entity, side) {
	const units = [ ...entity.changes[side].keys() ]
	return scaleAround(merge, entity, side) ? units.filter(unit => ![ 'CFrame', 'Move', 'PhysicalConfigData', 'joint', 'size' ].includes(unit)) : units
}

/**
 * What a side has done to one object
 * @param {Merge} merge
 * @param {Entity} entity
 * @param {Side} side
 * @param {Iterable<string>} units Of all that it has changed
 * @returns {{ of: string, text: string, exact: string }[]} `of` is the thing that was changed, or "moved" or "renamed". `exact` is a text
 * that also tells two similar changes apart
 */
function describe(merge, entity, side, units) {
	const found = []
	for (const unit of units) {
		const properties = entity.changes[side].get(unit) ?? [] // Nothing for a tag that only one of two new objects has
		// The size alone does not make it a new mesh
		const isSmaller = unit == 'mesh' && properties.every(property => property == 'size' || property == 'PhysicalConfigData')
		for (const name of PLAIN[unit] && !isSmaller || !properties.length || /^[@#]/.test(unit) ? [ unit ] : properties) {
			const [ { of, text }, { text: exact } ] = [ false, true ].map(isExact => describeOne(merge, entity, side, name, isExact))
			if (!found.some(other => other.text == text)) found.push({ of, text, exact })
		}
	}
	const important = found.filter(({ of }) => !isTrivial(of))
	return (important.length > 0 ? important : found).sort((a, b) => rankOf(a.of) - rankOf(b.of))
}

/**
 * @param {Merge} merge
 * @param {Entity} entity
 * @param {Side} side
 * @param {string} name Of a unit or a property
 * @param {boolean} isExact
 * @returns {{ of: string, text: string }}
 */
function describeOne(merge, entity, side, name, isExact) {
	const node = entity[side]
	const value = node.values.get(name)
	const before = entity.base?.values.get(name)

	if (name == 'Move') {
		const place = merge.placeOf(entity, side)
		return { of: 'moved', text: entity.base ? moveText(place, combine(merge.ownMove(entity, side), place), isExact) : placeText(place) }
	}
	if (name == 'Nudge' || name == 'CFrame' && isPart(node)) {
		const place = merge.placeIn(entity, side, 'CFrame')
		return { of: 'moved', text: entity.base ? moveText(merge.placeIn(entity, 'base', 'CFrame'), place, isExact) : placeText(place) }
	}
	if (!PLAIN[name] && typeof value == 'string' && typeOf(value) == TYPE.CFRAME) {
		const place = numbersOf(value)
		return { of: 'moved', text: before ? moveText(numbersOf(before), place, isExact) : placeText(place) }
	}
	if (name == 'Parent') {
		const parent = merge.parentOf(entity, side)
		const place = parent ? merge.placeOf(parent, side) : NOWHERE
		const around = place != NOWHERE ? ` (${placeText(place)})` : node.parent.parent?.name ? ` in ${quote(node.parent.parent.name)}` : ''
		return { of: 'moved', text: `${entity.base ? 'moved into' : 'in'} ${quote(node.parent.name)}${isExact ? around : ''}` }
	}
	if (name == 'ClassName') return { of: 'the kind', text: `made into a ${node.className}` }
	if (name == 'Name') return { of: 'renamed', text: `renamed to ${quote(node.name)}` }
	if (name.startsWith('#')) {
		const tag = name.substring(1)
		return { of: 'the tags', text: `tag ${quote(decode(tag))} ${tagsOf(node.values.get('Tags')).includes(tag) ? 'added' : 'removed'}` }
	}
	if (name.startsWith('@')) {
		const attribute = attributesOf(node.values.get('AttributesSerialize')).get(name.substring(1))
		const text = attribute && attributeText(attribute, isExact)
		return { of: `the attribute ${decode(name.substring(1))}`, text: `attribute ${decode(name.substring(1))}${!attribute ? ' removed' : text ? `: ${text} now` : ' changed'}` }
	}
	if ((name == 'maps' || name == 'image') && entity.changes[side].get(name).every(property => node.values.get(property) === NO_CONTENT)) {
		return { of: PLAIN[name][0], text: PLAIN[name][0].replace('the ', '') + ' removed' }
	}
	if (name == 'package' && entity.changes[side].get(name).includes('VersionIdSerialize')) {
		return { of: PLAIN[name][0], text: `version ${numbersOf(node.values.get('VersionIdSerialize'))[0]} of the package${entity.base ? ' now' : ''}` }
	}
	if (PLAIN[name]) {
		// Without a version before, there is only the thing itself to speak of
		const [ of, text ] = PLAIN[name]
		return { of, text: (entity.base ? text : name == 'position' ? 'position' : of.replace('the ', '')) + (isExact ? detailsOf(node, entity.changes[side].get(name) ?? [ name ]) : '') }
	}
	if (name == 'size' && before) return { of: 'the size', text: resizeText(numbersOf(before), numbersOf(value), placementOf(node.values.get('CFrame'))) }
	if (name == 'Text') return { of: 'the text', text: value.length == 5 ? 'without text' : `says ${isExact ? `"${shorten(textOf(value), 200)}"` : quote(textOf(value))}${entity.base ? ' now' : ''}` }
	if (name == 'FontFace') return { of: 'the font', text: `font ${fontName(value)} now` }
	if (name == 'MaterialVariantSerialized') return { of: 'the material', text: value.length == 5 ? 'material without a variant now' : `material ${quote(textOf(value))} now` }
	if (name == 'ScaleFactor' && before) {
		const factor = merge.scaleOf(entity, side)
		return factor ? { of: 'the scale', text: `${growthText(factor)} with the scale tool` } : { of: 'the noted scale', text: 'changed the scale that Studio notes for the model' }
	}
	if (WORDS[name] && typeof value == 'string') return { of: WORDS[name].of, text: WORDS[name].text(numbersOf(value), before && numbersOf(before), isExact) }

	const text = valueText(node.className, name, value, isExact)
	if (name == 'Material') return { of: 'the material', text: `material ${text} now` }
	if (name == 'Value') return { of: 'the value', text: text ? `value ${text} now` : 'value changed' }
	const property = STUDIO_NAMES[name] ?? name.replace(/(Content|Internal|Serialized)$/, '')
	return { of: property, text: entity.base ? `changed ${property}${text ? ` to ${text}` : ''}` : `${property}${text ? ` ${text}` : ''}` }
}

module.exports = { describe, scaleAround, unitsOf, classOf, rankOf, isTrivial, isSetting, count }
