/*
	What the merge has to know about single properties: which ones Studio looks after by itself, which ones belong together, and which
	ones have got another name in newer versions of Studio.
*/

const { TYPE, NO_OBJECT, NO_CONTENT, Link, typeOf, textValue, eachNode } = require('./rbxm.js')
const { NOWHERE, placementValue } = require('./values.js')

/** Studio computes them from other properties, or leaves them behind. Nobody changes them on purpose. */
const DERIVED = new Set([
	'AeroMeshData', 'Capabilities', 'CollisionGroupId', 'DefinesCapabilities', 'ExplorerIconContent', 'FlipbookIncompatible', 'FluidFidelityInternal', 'formFactorRaw', 'FormFactor',
	'HasJointOffset', 'HasSkinnedMesh', 'HSRAssetId', 'HSRData', 'HSRMeshIdData', 'InertiaMigrated', 'InitialSize', 'JointOffset', 'LocalizationMatchedSourceText',
	'LocalizationMatchIdentifier', 'ModelMeshCFrame', 'ModelMeshData', 'ModelMeshSize', 'NeedsPivotMigration', 'PhysicsData', 'RotVelocity', 'ScriptGuid',
	'SerializedOverrides', 'SlimHash', 'SlimNormalizationData', 'SolidMeshHolder', 'SourceAssetId', 'TexturePack', 'TexturePackContent', 'TexturePackMetadata',
	'TimePosition', 'TriangleCount', 'UnscaledCofm', 'UnscaledVolInertiaDiags', 'UnscaledVolInertiaOffDiags', 'UnscaledVolume', 'Velocity', 'VertexCount',
])

/** A difference in them counts, but it is never worth a question */
const MINOR = new Set([ 'Locked', 'PivotOffset', 'WorldPivotData', 'State', 'CFrame0', 'Order', 'Nudge' ])

/** Properties that only make sense together, by the name of their unit */
const UNITS = {
	mesh: [
		'MeshContent', 'MeshId', 'Content', 'AssetId', 'ChildData', 'ChildData2', 'MeshData', 'MeshData2', 'SolidMeshHolder', 'InitialSize', 'PhysicsData', 'AeroMeshData',
		'FluidFidelityInternal', 'FormFactor', 'HasJointOffset', 'HasSkinnedMesh', 'InertiaMigrated', 'JointOffset', 'OffCentered', 'TriangleCount', 'UnscaledCofm',
		'UnscaledVolInertiaDiags', 'UnscaledVolInertiaOffDiags', 'UnscaledVolume', 'VertexCount', 'ComponentIndex',
	],
	material: [ 'Material', 'MaterialVariantSerialized' ],
	collisionGroup: [ 'CollisionGroup', 'CollisionGroupId' ],
	joint: [ 'Part0', 'Part1', 'C0', 'C1', 'Attachment0', 'Attachment1', 'Part0Internal', 'Part1Internal' ],
	position: [ 'Position', 'AnchorPoint' ],
	image: [ 'ImageContent', 'Image', 'ImageRectOffset', 'ImageRectSize' ],
	maps: [
		'ColorMapContent', 'ColorMap', 'MetalnessMapContent', 'MetalnessMap', 'NormalMapContent', 'NormalMap', 'RoughnessMapContent', 'RoughnessMap', 'EmissiveMaskContent',
		'TextureContent', 'Texture', 'TextureID', 'TextureId', 'TexturePack', 'TexturePackContent', 'TexturePackMetadata',
	],
	script: [ 'Source', 'LinkedSource', 'ScriptGuid' ],
	package: [ 'PackageContentSerialize', 'PackageIdSerialize', 'VersionIdSerialize' ],
	cage: [ 'CageMeshContent', 'CageMeshId', 'CageOrigin', 'ReferenceMeshContent', 'ReferenceMeshId', 'ReferenceOrigin', 'TemporaryCageMeshId', 'TemporaryReferenceId', 'HSRAssetId', 'HSRData', 'HSRMeshIdData' ],
}
const UNIT_OF = new Map(Object.entries(UNITS).flatMap(([ unit, properties ]) => properties.map(property => [ property, unit ])))

/**
 * @param {string} property
 * @returns {string} The name of its unit, which is its own if it stands for itself
 */
const unitOf = (property) => UNIT_OF.get(property) ?? property

/** The name before and after Studio began to store it as Content instead of as a text. The others got "Content" at the end, instead of "Id" if they had that. */
const RENAMED = { AssetId: 'Content', SoundId: 'AudioContent', TextureID: 'TextureContent', PackageIdSerialize: 'PackageContentSerialize' }

/**
 * @param {string} property
 * @param {Map<string, number>} known All properties of the class
 * @returns {string | undefined} Its new name, if one of the versions has that
 */
const newNameOf = (property, known) => [ RENAMED[property], property + 'Content', property.replace(/Id$/, 'Content') ].find(name => name != property && known.has(name))

const toContent = (value) => value.length == 5 ? NO_CONTENT : String.fromCharCode(TYPE.CONTENT) + value.substring(1)
const toShared = (value) => String.fromCharCode(TYPE.SHARED_STRING) + value.substring(5)

/**
 * The versions of a model can come from different versions of Studio. Brings values into the newest form that one of them has, so that
 * the same property has the same name and type everywhere.
 * @param {import('./rbxm.js').Model[]} models
 */
function alignProperties(models) {
	/** @type {Map<string, Map<string, number>>} The type of every property by class, the newest one if there are several */
	const types = new Map()
	const eachClass = (func) => {
		for (const { root } of models) {
			const seen = new Set()
			eachNode(root, node => {
				if (seen.has(node.className)) return
				seen.add(node.className)
				if (!types.has(node.className)) types.set(node.className, new Map())
				func(node, types.get(node.className))
			})
		}
	}
	eachClass((node, known) => {
		for (const [ property, value ] of node.values) {
			const type = typeof value == 'string' ? typeOf(value) : value.type
			const before = known.get(property)
			if (before != undefined && before != type && !(Math.min(before, type) == TYPE.STRING && Math.max(before, type) == TYPE.SHARED_STRING)) {
				throw new Error(`The versions have different kinds of ${property}`)
			}
			known.set(property, Math.max(before ?? 0, type))
		}
	})

	for (const { root } of models) {
		/** @type {Map<string, [ string, string, function(string): string ][]>} */
		const steps = new Map()
		eachNode(root, node => {
			if (!steps.has(node.className)) {
				const known = types.get(node.className)
				steps.set(node.className, [ ...node.values ].flatMap(([ property, value ]) => {
					if (typeof value != 'string' || typeOf(value) != TYPE.STRING) return []
					if (known.get(property) == TYPE.SHARED_STRING) return [ [ property, property, toShared ] ]
					const newName = newNameOf(property, known)
					return newName && !node.values.has(newName) ? [ [ property, newName, toContent ] ] : []
				}))
			}
			for (const [ property, newProperty, convert ] of steps.get(node.className)) {
				const value = node.values.get(property)
				node.values.delete(property)
				node.values.set(newProperty, convert(value))
			}
		})
	}
}

/** Texts and pictures that are not empty as long as nobody changes them, and what is 0 then. Of some, Studio has changed the value: the newest one comes first */
const USUAL = {
	CollisionGroup: [ textValue('Default') ], Transparency: [ '\x04\0\0\0\0' ], Reflectance: [ '\x04\0\0\0\0' ],
	TopImage: [ textValue('rbxasset://textures/ui/Scroll/scroll-top.png') ], MidImage: [ textValue('rbxasset://textures/ui/Scroll/scroll-middle.png') ],
	BottomImage: [ textValue('rbxasset://textures/ui/Scroll/scroll-bottom.png') ],
	Detail: [ textValue('rbxassetid://114817445425875'), textValue('rbxassetid://122825750317644') ],
	Warp: [ textValue('rbxassetid://136564188360271'), textValue('rbxassetid://109051681185542') ],
	CollisionGroupData: [ '\x01\x10\0\0\0\x01\x01\0\x04\xFF\xFF\xFF\xFF\x07Default' ], AngleAttenuation: [ textValue('\0') ], DistanceAttenuation: [ textValue('\0') ],
	InternalVideoUsageLabel: [ textValue('Default') ],
}
const usualTexts = (property) => (USUAL[property.replace(/Content$/, '')] ?? []).flatMap(value => [ value, toContent(value) ])

/**
 * Whether Studio has written two different values and nobody else
 * @param {string} property
 * @param {string | Link} a
 * @param {string | Link} b
 */
const areUsual = (property, a, b) => {
	const usual = usualTexts(property)
	return usual.includes(a) && usual.includes(b)
}

/**
 * The value that objects have which do not say it. Most references and texts are empty then. Everything else is what it is almost everywhere.
 * @param {string} property
 * @param {(string | Link)[]} values All that there are, at least one
 * @returns {{ value: string, isCertain: boolean }}
 */
function usualValue(property, values) {
	const type = values[0] instanceof Link ? values[0].type : typeOf(values[0])
	const usual = usualTexts(property).find(value => typeOf(value) == type)
	if (usual) return { value: usual, isCertain: true }
	const fixed = { [TYPE.REFERENT]: NO_OBJECT, [TYPE.CONTENT]: NO_CONTENT, [TYPE.STRING]: '\x01\0\0\0\0', [TYPE.SHARED_STRING]: '\x1C' }[type]
	if (fixed) return { value: fixed, isCertain: true }
	if (property == 'CFrame') return { value: placementValue(type, NOWHERE), isCertain: true }
	const counts = new Map()
	for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
	const [ [ value, count ] ] = [ ...counts ].sort((a, b) => b[1] - a[1])
	return { value, isCertain: count >= 0.75 * values.length && values.length > 2 }
}

/**
 * A file lacks the properties that Studio did not know yet when it wrote the file. The files of other programs lack every property that has its
 * default value everywhere. So what the others have there can be a change. Adds the properties as far as it is clear what they were.
 * @param {{ base: import('./rbxm.js').Model?, mine: import('./rbxm.js').Model, theirs: import('./rbxm.js').Model }} models Aligned
 * @returns {Set<string>} The sides, 'mine' or 'theirs', whose file has something that no other one has
 */
function addMissing(models) {
	const richer = new Set()
	/** @type {Map<string, { [side: string]: import('./rbxm.js').Node[] }>} */
	const classes = new Map()
	for (const side of [ 'base', 'mine', 'theirs' ]) {
		if (!models[side]) continue
		eachNode(models[side].root, node => {
			if (!classes.has(node.className)) classes.set(node.className, {})
			const lists = classes.get(node.className)
			lists[side] ??= []
			lists[side].push(node)
		})
	}
	for (const lists of classes.values()) {
		const sides = Object.keys(lists)
		const has = (side, property) => lists[side]?.[0].values.has(property)
		const properties = new Set(sides.flatMap(side => [ ...lists[side][0].values.keys() ]))
		const isByOtherProgram = Object.fromEntries(sides.map(side => [ side, lists[side][0].values.size < 0.75 * properties.size ]))
		for (const property of properties) {
			const [ having, lacking ] = [ true, false ].map(wanted => sides.filter(side => has(side, property) == wanted))
			if (DERIVED.has(property) || lacking.length == 0) continue
			if (having.length == 1 && having[0] != 'base' && lists.mine && lists.theirs) richer.add(having[0])
			const { value, isCertain } = usualValue(property, having.flatMap(side => lists[side].map(node => node.values.get(property))))
			if (!isCertain) continue
			for (const side of lacking) {
				// An older Studio drops what it does not know. That is no change
				if (has('base', property) && !isByOtherProgram[side]) continue
				for (const node of lists[side]) node.values.set(property, value)
			}
		}
	}
	return richer
}

module.exports = { DERIVED, MINOR, unitOf, usualValue, areUsual, alignProperties, addMissing }
