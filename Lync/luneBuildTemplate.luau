--!nocheck
--[[
	Lync Build Template
	https://github.com/Iron-Stag-Games/Lync
	Copyright (C) 2025  Iron Stag Games

	This library is free software; you can redistribute it and/or
	modify it under the terms of the GNU Lesser General Public
	License as published by the Free Software Foundation; either
	version 2.1 of the License, or (at your option) any later version.

	This library is distributed in the hope that it will be useful,
	but WITHOUT ANY WARRANTY; without even the implied warranty of
	MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
	Lesser General Public License for more details.

	You should have received a copy of the GNU Lesser General Public
	License along with this library; if not, write to the Free Software
	Foundation, Inc., 51 Franklin Street, Fifth Floor, Boston, MA  02110-1301
	USA
]]

-- `lync build` turns this template into a Lune script: the plugin's build functions (everything between the --offline markers in
-- RobloxPluginSource/Plugin.luau) replace the plugin-source marker line in the "Build functions" section below. Lune then runs them
-- against a blank DataModel while the Lync server sends the files over HTTP, so a build walks the same path as a Studio sync,
-- and the result is serialized with the same rbx-dom serializer Rojo uses. Everything above the marker stands in for the Studio APIs
-- those functions expect.

local fs = require("@lune/fs")
local luau = require("@lune/luau")
local net = require("@lune/net")
local process = require("@lune/process")
local roblox = require("@lune/roblox")
local serde = require("@lune/serde")
local stdio = require("@lune/stdio")

local Enum = roblox.Enum
local CLASS_DATA = roblox.getReflectionDatabase()

-- Written by the Lync server: { Port: number, Output: string, Format: "rbxl" | "rbxlx" | "rbxm" | "rbxmx", Map: table }
local BUILD = serde.decode("json", fs.readFile(process.args[1]))
local IS_XML = BUILD.Format == "rbxlx" or BUILD.Format == "rbxmx"
local IS_PLACE = BUILD.Format == "rbxl" or BUILD.Format == "rbxlx"

local game = roblox.Instance.new("DataModel")
local workspace = game:GetService("Workspace")

local TERRAIN_MIN_CORNER = roblox.Vector3int16.new(-32000, -32000, -32000)

local map = BUILD.Map
local scheduledAfterSync = {}
local failures = {} -- [path] = true for what could not be made
local formerStates = {} -- a build has no undo, so this stays empty
local errorCount = 0
local warningCount = 0

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Reporting
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Lune appends a stack trace of this generated script to runtime errors; only the first line means anything to the project author
local function firstLineOf(message: any): string
	return (tostring(message):match("^[^\n]*"):gsub("runtime error: ", "", 1))
end

local function logError(message: any)
	errorCount += 1
	stdio.ewrite(stdio.color("red") .. "Build error: " .. stdio.color("reset") .. firstLineOf(message) .. "\n")
end

local function logWarning(message: any)
	warningCount += 1
	stdio.ewrite(stdio.color("yellow") .. "Build warning: " .. stdio.color("reset") .. firstLineOf(message) .. "\n")
end

local function unsupported(what: string)
	logWarning(what .. " cannot be applied by Lune, so this build skipped it")
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Studio's own functions and services
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

local HttpService = {
	JSONDecode = function(_, json: string): any
		return serde.decode("json", json)
	end;
}

-- Studio keeps collision groups in Workspace.CollisionGroupData: a version byte (1), a group count, then per group its id, the byte 4,
-- a little-endian u32 mask in which bit i means "collides with group id i", a name length and the name. Default is always id 0 and
-- every pair collides until told otherwise. Verified byte for byte against a place Studio saved. The plugin drives this through the
-- same three PhysicsService calls it makes in Studio, and the build writes the encoded property once the tree is done.
local collisionGroupNames = { "Default" } -- index - 1 is the group id
local collisionGroupIds = { Default = 0 }
local collisionGroupMasks = { 0xFFFFFFFF }
local PhysicsService = {
	IsCollisionGroupRegistered = function(_, name: string): boolean
		return collisionGroupIds[name] ~= nil
	end;
	RegisterCollisionGroup = function(_, name: string)
		if collisionGroupIds[name] then return end
		if #collisionGroupNames >= 32 then error("Roblox allows at most 32 collision groups, and Default is one of them", 0) end
		if #name == 0 or #name > 255 then error(`Collision group name "{name}" must be 1 to 255 bytes`, 0) end
		table.insert(collisionGroupNames, name)
		table.insert(collisionGroupMasks, 0xFFFFFFFF)
		collisionGroupIds[name] = #collisionGroupNames - 1
	end;
	CollisionGroupSetCollidable = function(_, nameA: string, nameB: string, collidable: boolean)
		local idA, idB = collisionGroupIds[nameA], collisionGroupIds[nameB]
		if not idA then error(`Collision group "{nameA}" is not registered`, 0) end
		if not idB then error(`Collision group "{nameB}" is not registered`, 0) end
		for id, otherId in { [idA] = idB, [idB] = idA } do
			local bit = bit32.lshift(1, otherId)
			local mask = collisionGroupMasks[id + 1]
			collisionGroupMasks[id + 1] = if collidable then bit32.bor(mask, bit) else bit32.band(mask, bit32.bnot(bit))
		end
	end;
}

local function encodeCollisionGroupData(): string
	local out = { string.char(1, #collisionGroupNames) }
	for index, name in collisionGroupNames do
		table.insert(out, string.char(index - 1, 4) .. string.pack("<I4", collisionGroupMasks[index]) .. string.char(#name) .. name)
	end
	return table.concat(out)
end

-- What the Luau expressions of property values can name. `eval` checks them before they get here.
local VALUE_ENVIRONMENT = {
	game = game;
	Game = game;
	workspace = workspace;
	Workspace = workspace;
	math = math;
	InstanceHandle = {
		new = function()
			unsupported("InstanceHandle")
			return nil
		end;
	};
}
for name, value in roblox do
	if name:match("^%u") then -- the value types and Enum
		VALUE_ENVIRONMENT[name] = value
	end
end

-- Some functions of Lune give other results than those of Studio, refuse what Studio takes, take what it refuses, or are missing
local function lookAlong(position, direction, up)
	local back = -direction.Unit
	local right = (up or roblox.Vector3.yAxis):Cross(back)
	if right.Magnitude < 0.0001 then -- straight up or down
		right = (if math.abs(back.X) > 0.5 then roblox.Vector3.yAxis else roblox.Vector3.xAxis):Cross(back)
	end
	return roblox.CFrame.fromMatrix(position, right.Unit, back:Cross(right).Unit, back)
end

local function withValidKeypoints(sequence)
	local keypoints = sequence.Keypoints
	local isValid = #keypoints >= 2 and #keypoints <= 20 and keypoints[1].Time == 0 and keypoints[#keypoints].Time == 1
	for index = 2, #keypoints do
		isValid = isValid and keypoints[index].Time >= keypoints[index - 1].Time
	end
	if not isValid then error(`A {typeof(sequence)} needs 2 to 20 keypoints in the order of their times, the first at 0 and the last at 1`, 0) end
	return sequence
end

for typeName, functions in {
	BrickColor = {
		new = function(...)
			local color, wanted = roblox.BrickColor.new(...), ...
			local isListed = if type(wanted) == "string" then color.Name == wanted else type(wanted) ~= "number" or select("#", ...) > 1 or color.Number == wanted
			if not isListed then error(`There is no BrickColor {wanted}`, 0) end
			return color
		end;
		palette = function(index)
			return roblox.BrickColor.palette(index + 1)
		end;
	};
	CFrame = {
		new = function(...)
			local position, target = ...
			if typeof(target) == "Vector3" then return lookAlong(position, target - position) end
			if select("#", ...) ~= 7 then return roblox.CFrame.new(...) end
			local x, y, z, qx, qy, qz, qw = ...
			local length = math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw)
			return roblox.CFrame.new(x, y, z, qx / length, qy / length, qz / length, qw / length)
		end;
		lookAt = function(position, target, up)
			return lookAlong(position, target - position, up)
		end;
		lookAlong = lookAlong;
		fromAxisAngle = function(axis, angle)
			return roblox.CFrame.fromAxisAngle(axis.Unit, angle)
		end;
	};
	ColorSequence = {
		new = function(...)
			return withValidKeypoints(roblox.ColorSequence.new(...))
		end;
	};
	Font = {
		fromId = function(id, ...)
			return roblox.Font.new(string.format("rbxassetid://%d", id), ...)
		end;
	};
	NumberRange = {
		new = function(...)
			local range, minimum = roblox.NumberRange.new(...), ...
			local isSwapped = range.Min < roblox.NumberRange.new(minimum).Min
			if isSwapped then error("The first number of a NumberRange must not be larger than the second", 0) end
			return range
		end;
	};
	NumberSequence = {
		new = function(...)
			return withValidKeypoints(roblox.NumberSequence.new(...))
		end;
	};
	Vector3 = { FromAxis = roblox.Vector3.fromAxis, FromNormalId = roblox.Vector3.fromNormalId };
} do
	VALUE_ENVIRONMENT[typeName] = setmetatable(functions, { __index = roblox[typeName] })
end
for _, typeName in { "DateTime", "SecurityCapabilities", "TweenInfo" } do
	if not VALUE_ENVIRONMENT[typeName] then
		VALUE_ENVIRONMENT[typeName] = setmetatable({}, { __index = function() error(`Lune has no {typeName} values`, 0) end })
	end
end

-- Studio has every service from the start, Lune only those that somebody has asked for. In a place, `game.ServerStorage` can be named although the
-- project does not map it. A model file holds only what is mapped.
if IS_PLACE then
	for _, className in CLASS_DATA:GetClassNames() do
		if table.find(CLASS_DATA:GetClass(className).Tags, "Service") then
			roblox.implementProperty("DataModel", className, function() return game:GetService(className) end)
		end
	end
end

local function loadstring(code: string): (any, string?)
	local success, result = pcall(luau.load, code, { debugName = code, environment = VALUE_ENVIRONMENT }) -- named as in Studio
	if success then return result end
	return nil, tostring(result)
end

-- Studio stores a LocalizationTable's entries in its Contents property as JSON; this writes the same shape Rojo writes for csv files
roblox.implementMethod("LocalizationTable", "SetEntries", function(localizationTable, entries)
	local jsonEntries = {}
	for _, entry in entries do
		local jsonValues = {}
		for locale, text in entry.Values or {} do
			table.insert(jsonValues, serde.encode("json", tostring(locale)) .. ":" .. serde.encode("json", tostring(text)))
		end
		table.insert(jsonEntries,
			'{"key":' .. serde.encode("json", tostring(entry.Key or ""))
			.. ',"source":' .. serde.encode("json", tostring(entry.Source or ""))
			.. ',"context":' .. serde.encode("json", tostring(entry.Context or ""))
			.. ',"example":' .. serde.encode("json", tostring(entry.Example or ""))
			.. ',"values":{' .. table.concat(jsonValues, ",") .. "}}"
		)
	end
	localizationTable.Contents = "[" .. table.concat(jsonEntries, ",") .. "]"
end)

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Model files
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- The class data of a class and of those it inherits from, nearest first
local function lineage(className: string): { any }
	local classes = {}
	local class = CLASS_DATA:GetClass(className)
	while class do
		table.insert(classes, class)
		class = class.Superclass and CLASS_DATA:GetClass(class.Superclass)
	end
	return classes
end

-- Decompresses the first bytes of an LZ4 block. Lune's own function wants a frame around it, which the chunks of a model do not have.
local function readLz4(contents: string, position: number, wanted: number): string
	local out, length = buffer.create(wanted), 0

	local function readCount(count: number): number
		if count == 15 then
			repeat
				local more = string.byte(contents, position)
				position += 1
				count += more
			until more ~= 255
		end
		return count
	end

	while length < wanted do
		local token = string.byte(contents, position)
		position += 1

		local literals = readCount(token // 16)
		local taken = math.min(literals, wanted - length)
		buffer.writestring(out, length, string.sub(contents, position, position + taken - 1))
		position += literals
		length += taken
		if length == wanted then break end

		local distance = string.unpack("<I2", contents, position)
		position += 2
		for _ = 1, math.min(readCount(token % 16) + 4, wanted - length) do
			buffer.writeu8(out, length, buffer.readu8(out, length - distance))
			length += 1
		end
	end
	return buffer.tostring(out)
end

-- The chunk of a binary model file that begins at `offset`: its name, the offset of the next one, a function that gives its first bytes, or
-- all of them, and how many there are. INST chunks declare a class, PROP chunks hold one property for all instances of a class. Both begin
-- with the number of the class and a name.
local function readChunk(contents: string, offset: number): (string, number, (wanted: number?) -> string, number)
	local name, compressedLength, length = string.unpack("<c4I4I4", contents, offset)
	local start = offset + 16
	local nextOffset = start + (if compressedLength == 0 then length else compressedLength)
	return name, nextOffset, function(wanted)
		wanted = math.min(wanted or length, length)
		if compressedLength == 0 then
			return string.sub(contents, start, start + wanted - 1)
		elseif string.sub(contents, start, start + 3) == "\x28\xB5\x2F\xFD" then
			return string.sub(serde.decompress("zstd", string.sub(contents, start, nextOffset - 1)), 1, wanted)
		else
			return readLz4(contents, start, wanted)
		end
	end, length
end

-- A model file lacks the properties that Roblox added after it was saved. Studio then uses their defaults. A binary file, though, holds
-- each property for all instances of a class or for none, and for the ones without it Lune makes up a value when its class data does not
-- know the property: 4294967295 for an enum, 0 for a number. So these properties are added to each model before it is loaded, with the
-- value that Studio stores for an instance nobody changed, as found in models that it wrote. An entry can go once Lune knows the property.
-- The values are given in the form of a binary file: a byte for the type, then the value.
local function enum(value: number): string
	return "\x12" .. string.pack(">I4", value)
end
local function int(value: number): string
	return "\x03" .. string.pack(">I4", if value < 0 then -2 * value - 1 else 2 * value)
end
local function float(value: number): string
	return "\x04" .. string.pack(">I4", bit32.lrotate(string.unpack(">I4", string.pack(">f", value)), 1))
end
local function vector(x: number, y: number, z: number): string
	return "\x0E" .. string.sub(float(x), 2) .. string.sub(float(y), 2) .. string.sub(float(z), 2)
end
local function text(value: string): string
	return "\x01" .. string.pack("<s4", value)
end
local function sequence(value: number): string -- a NumberSequence with one value from 0 to 1
	return "\x15" .. string.pack("<I4ffffff", 2, 0, value, 0, 1, value, 0)
end

local STUDIO_DEFAULTS = {
	Camera = { OrthographicMode = enum(0), ProjectionType = enum(0), ViewStretch = float(1) };
	Decal = { ResampleMode = enum(0) };
	GuiButton = { Sink = enum(1) };
	GuiObject = { Sink = enum(0) };
	LayerCollector = { InputSinkEnabled = enum(0) };
	ParticleEmitter = {
		AlphaErosion = sequence(0), BaseWarpStrength = sequence(1),
		DetailScrollSpeedX = sequence(0), DetailScrollSpeedY = sequence(0), DetailSize = sequence(1), DetailSquash = sequence(0), DetailWarpStrength = sequence(1),
		WarpScrollSpeedX = sequence(0), WarpScrollSpeedY = sequence(0), WarpSize = sequence(1), WarpSquash = sequence(0),
	};
	ProximityPrompt = { CollisionGroup = text("Default") };
	SurfaceAppearance = { SurfaceSlot = int(-1) };
	TextBox = { Sink = enum(1) };
	WorldModel = { GravityDirection = vector(0, -1, 0), SimulationRate = float(1) };
}

local function studioDefaultsOf(className: string): { [string]: string }
	local defaults = {}
	for _, class in lineage(className) do
		for property, value in STUDIO_DEFAULTS[class.Name] or {} do
			defaults[property] = defaults[property] or value
		end
	end
	return defaults
end

local function addStudioDefaults(contents: string): string
	local lacking = {} -- [number of the class] = { Count = number of instances, Properties = { [name] = value } }
	local offset = 33 -- behind the header
	repeat
		local chunk, nextOffset, read, length = readChunk(contents, offset)
		if chunk == "INST" or chunk == "PROP" and next(lacking) then
			local class, name, position = string.unpack("<I4s4", read(128))
			if chunk == "INST" then
				local defaults = studioDefaultsOf(name)
				if next(defaults) then
					local count = string.unpack("<I4", read(128), position + 1)
					if count * 4 > length then error("The file is damaged", 0) end -- each instance has a number of four bytes in this chunk
					lacking[class] = { Count = count, Properties = defaults }
				end
			elseif lacking[class] then
				lacking[class].Properties[name] = nil
			end
		end
		if chunk ~= "PRNT" then offset = nextOffset end
	until chunk == "PRNT" -- the parents, after all properties

	local added = {}
	for class, lack in lacking do
		for name, value in lack.Properties do
			local kind, bytes = string.sub(value, 1, 1), string.sub(value, 2)
			if kind == "\x01" or kind == "\x15" then
				bytes = string.rep(bytes, lack.Count)
			else -- all first bytes come first, then all second ones, and so on
				bytes = string.gsub(bytes, ".", function(byte) return string.rep(byte, lack.Count) end)
			end
			local data = string.pack("<I4s4", class, name) .. kind .. bytes
			table.insert(added, string.pack("<c4I4I4I4", "PROP", 0, #data, 0) .. data)
		end
	end
	return string.sub(contents, 1, offset - 1) .. table.concat(added) .. string.sub(contents, offset)
end

local function readModel(contents: string): { any }
	if IS_XML then return roblox.deserializeModel(contents) end -- an XML file holds the properties of each instance by itself
	local success, completed = pcall(function()
		local isBinary = string.sub(contents, 1, 8) == "<roblox!"
		return addStudioDefaults(if isBinary then contents else roblox.serializeModel(roblox.deserializeModel(contents)))
	end)
	return roblox.deserializeModel(if success then completed else contents) -- which says what is wrong with a damaged file
end

-- Roblox gives its properties for images, meshes and sounds new names, such as PantsTemplateContent for PantsTemplate. Models that were saved before that have the old one,
-- later ones the new one. When Lune does not know yet that both are the same, a file made of such models has both for every object of the class, one of them empty, and
-- Studio refuses to open it. So the old one goes, and its values move to the new one. This lists the new names that do not just end in "Content".
local CONTENT_NAMES = {
	Asset = "VideoContent", Graphic = "TextureContent", SoundId = "AudioContent", TemporaryReferenceId = "TemporaryReferenceMeshContent",
	SkyboxBk = "SkyboxBackContent", SkyboxDn = "SkyboxDownContent", SkyboxFt = "SkyboxFrontContent",
	SkyboxLf = "SkyboxLeftContent", SkyboxRt = "SkyboxRightContent",
}
local TEXT, NUMBER, CONTENT = 0x01, 0x1B, 0x22 -- types of properties in a binary file

-- The names that a property for a link may have by now. PantsTemplate is PantsTemplateContent, MeshId is MeshContent
local function newNamesOf(property: string): { string }
	return { CONTENT_NAMES[property] or property .. "Content", string.gsub(string.gsub(property, "I[dD]$", ""), "Asset$", "") .. "Content" }
end

local function mergeContent(contents: string): string
	local chunks, properties = {}, {} -- [number of the class] = { [name] = chunk }
	local offset = 33 -- behind the header
	while offset <= #contents do
		local name, nextOffset, read = readChunk(contents, offset)
		local chunk: any = { First = offset, Last = nextOffset - 1, Read = read }
		table.insert(chunks, chunk)
		if name == "PROP" then
			local start = read(256)
			local class, property, position = string.unpack("<I4s4", start)
			chunk.Type, chunk.Position = string.byte(start, position), position + 1
			properties[class] = properties[class] or {}
			properties[class][property] = chunk
		end
		offset = nextOffset
	end

	for _, ofClass in properties do
		for property, old in ofClass do
			local isNumber = old.Type == NUMBER and property == "OverlayTextureId" -- of a CharacterMesh. Other numbers with such names are no links
			local new
			for _, name in if old.Type == TEXT or isNumber then newNamesOf(property) else {} do new = new or ofClass[name] end
			if not new or new.Type ~= CONTENT then continue end

			-- The old one is a list of texts. The new one says of each object whether it has nothing (0), a link (1) or an object (2), then come the links, then the objects.
			local texts, links, position = old.Read(), new.Read(), old.Position
			local values = {}
			while not isNumber and position <= #texts do
				local value
				value, position = string.unpack("<s4", texts, position)
				table.insert(values, value)
			end
			local count = if isNumber then (#texts - position + 1) // 8 else 0
			for index = 0, count - 1 do -- numbers are twice as large, and all first bytes come first, then all second ones, and so on
				local number = 0
				for byte = 0, 7 do number = number * 256 + string.byte(texts, position + byte * count + index) end
				table.insert(values, if number < 2 then "" else `rbxassetid://{number // 2}`)
			end
			local kinds = string.sub(links, new.Position + 3 * #values, new.Position + 4 * #values - 1) -- the last bytes of these numbers, each times two
			position = new.Position + 4 * #values
			position += 4 -- the number of links
			local mergedKinds, mergedLinks = {}, {}
			for index, value in values do
				local kind = string.byte(kinds, index)
				if kind == 2 then
					local link
					link, position = string.unpack("<s4", links, position)
					table.insert(mergedLinks, string.pack("<s4", link))
				elseif kind == 0 and value ~= "" then
					kind = 2
					table.insert(mergedLinks, string.pack("<s4", value))
				end
				table.insert(mergedKinds, string.char(kind))
			end
			local data = string.sub(links, 1, new.Position - 1) .. string.rep("\0", 3 * #values) .. table.concat(mergedKinds)
				.. string.pack("<I4", #mergedLinks) .. table.concat(mergedLinks) .. string.sub(links, position)
			new.Replacement = string.pack("<c4I4I4I4", "PROP", 0, #data, 0) .. data
			old.Replacement = ""
		end
	end

	local merged, from = {}, 1
	for _, chunk in chunks do
		if chunk.Replacement then
			table.insert(merged, string.sub(contents, from, chunk.First - 1))
			table.insert(merged, chunk.Replacement)
			from = chunk.Last + 1
		end
	end
	table.insert(merged, string.sub(contents, from))
	return table.concat(merged)
end

local hasSubclasses = {} -- [class] = true
for _, className in CLASS_DATA:GetClassNames() do
	hasSubclasses[CLASS_DATA:GetClass(className).Superclass or className] = true
end

local Instance = {
	new = function(className: string): any
		local instance = roblox.Instance.new(className)
		-- In Studio there is no object of a class that only stands for what others have in common, such as Light, and none of a service in another
		-- place. Lune makes them, and Roblox could not load them. Any other class that is not creatable may be one that Studio makes itself.
		local tags = CLASS_DATA:GetClass(className).Tags
		if table.find(tags, "NotCreatable") and (hasSubclasses[className] or table.find(tags, "Service")) and not isBuiltIn(instance) then
			error(`An object of the class "{className}" cannot be created`, 0)
		end
		if IS_XML or not next(studioDefaultsOf(className)) then return instance end
		return readModel(roblox.serializeModel({ instance }))[1]
	end;
}

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Properties and attributes
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

local function setPosition(object, position)
	object.CFrame = roblox.CFrame.new(position) * object.CFrame.Rotation
end

local function setOrientation(object, degrees)
	object.CFrame = roblox.CFrame.new(object.CFrame.Position) * roblox.CFrame.fromOrientation(math.rad(degrees.X), math.rad(degrees.Y), math.rad(degrees.Z))
end

local function setRotation(object, degrees)
	object.CFrame = roblox.CFrame.new(object.CFrame.Position) * roblox.CFrame.fromEulerAnglesXYZ(math.rad(degrees.X), math.rad(degrees.Y), math.rad(degrees.Z))
end

local function setFont(label, font)
	label.FontFace = roblox.Font.fromEnum(font)
end

-- Properties that are only another view of one that files hold. Studio keeps both in step. Lune does not, and leaves the view out of the
-- file, or writes it although Studio does not load it. A string names the property that takes the same value.
local PROPERTY_VIEWS = {
	Attachment = { Position = setPosition, Orientation = setOrientation, Rotation = setRotation };
	BasePart = { Position = setPosition, Orientation = setOrientation, Rotation = setRotation };
	BaseScript = { Enabled = function(script, isEnabled) script.Disabled = not isEnabled end };
	Decal = { ColorMap = "Texture", ColorMapContent = "TextureContent" };
	DoubleConstrainedValue = { Value = "value", ConstrainedValue = "value" };
	GuiObject = { InputSink = "Sink" };
	Humanoid = { Health = "Health_XML" };
	IntConstrainedValue = { Value = "value", ConstrainedValue = "value" };
	Model = { WorldPivot = "WorldPivotData" };
	Sound = { MaxDistance = "RollOffMaxDistance" };
	TextBox = { Font = setFont };
	TextButton = { Font = setFont };
	TextLabel = { Font = setFont };
	TrussPart = { Style = "style" };
}

local storedProperties = {} -- [class.property] = boolean, for both kinds of files

-- Whether the property that was set on `probe` gets into a file. The writer leaves out what is no part of a file, and says nothing. A few it
-- cannot write at all, which would end the build.
local function isStored(probe, name: string, asXml: boolean): boolean
	local key = `{probe.ClassName}.{name} {asXml}`
	if storedProperties[key] == nil then
		local isWritten, contents = pcall(roblox.serializeModel, { probe }, asXml)
		storedProperties[key] = isWritten and contents ~= roblox.serializeModel({ roblox.Instance.new(probe.ClassName) }, asXml)
	end
	return storedProperties[key]
end

-- Lune would store an endless number in a vector as "not a number", so it gets the largest one that a file can hold
local function withoutEndless(vector)
	local function limit(number: number): number
		return math.clamp(number, -3.4028234e38, 3.4028234e38)
	end
	return roblox.Vector3.new(limit(vector.X), limit(vector.Y), limit(vector.Z))
end

local inModels = {} -- [instance] = true when it is the entry of a model file, or an entry inside of one

local function readProperty(instance, name: string): any
	return instance[name]
end

-- The names of all properties that can be read, because the instance has a value or there is a default. Files keep no others. Each failed attempt
-- takes long, so the result should be kept.
local function readableProperties(instance, datatype: string?): { string }
	local names = {}
	for _, class in lineage(instance.ClassName) do
		for name, property in class.Properties do
			if (not datatype or property.Datatype == datatype) and pcall(readProperty, instance, name) then
				table.insert(names, name)
			end
		end
	end
	return names
end

-- Cuts a file with a single object into what comes before its properties, the properties, and what comes after them
local function cutAtProperties(contents: string): (string, string, string)
	if IS_XML then return string.match(contents, "^(.-<Properties>)(.*)(</Properties>.*)$") end
	local first, offset = 33, 33 -- behind the header
	repeat
		local chunk, nextOffset = readChunk(contents, offset)
		if chunk == "INST" then first = nextOffset end
		if chunk ~= "PRNT" then offset = nextOffset end
	until chunk == "PRNT"
	return string.sub(contents, 1, first - 1), string.sub(contents, first, offset - 1), string.sub(contents, offset)
end

local ownNames = {} -- [class.property] = true when files keep it under the name that scripts use
local possibleNames = {} -- [class.property] = the names of the properties that it may change in a file

-- Files keep some values under another name than scripts: SoundId is AudioContent there, BrickColor is Color, and CornerRadius is four radii. An object
-- from a model file has its values under these names, and Lune writes them, whatever is set under the other name. So this adds the setting to a file
-- with only the object. What is different when that is read again is what has to be set. References would lead nowhere in such a file, but none of
-- them needs this.
local function setAsInFiles(instance, name: string, value: any)
	local key = inModels[instance] and typeof(value) ~= "Instance" and `{instance.ClassName}.{name}`
	if not key or ownNames[key] then
		instance[name] = value
		return
	end

	local copy, probe = instance:Clone(), roblox.Instance.new(instance.ClassName)
	copy:ClearAllChildren()
	probe.Name = instance.Name
	probe[name] = value
	local contents = roblox.serializeModel({ copy }, IS_XML)
	local front, properties, rest = cutAtProperties(contents)
	local _, setting = cutAtProperties(roblox.serializeModel({ probe }, IS_XML))
	local before = roblox.deserializeModel(contents)[1]
	local after = roblox.deserializeModel(front .. properties .. setting .. rest)[1] -- of two values with one name, the second one counts

	local isDifferent = false
	possibleNames[key] = possibleNames[key] or readableProperties(after)
	for _, storedName in possibleNames[key] do
		local _, old = pcall(readProperty, before, storedName)
		local isReadable, new = pcall(readProperty, after, storedName)
		if isReadable and new ~= old and typeof(new) ~= "Instance" then -- a reference to itself leads to the other copy here
			instance[storedName] = new
			isDifferent = true
			if storedName == name then ownNames[key] = true end
		end
	end
	if not isDifferent and roblox.serializeModel({ before }, IS_XML) ~= roblox.serializeModel({ after }, IS_XML) then
		instance[name] = value -- it is the default, and the object had no value of its own
	end
end

-- Lune takes no nil for a reference, but it writes a reference to something outside of the file as nil
local NOTHING = roblox.Instance.new("Folder")

-- Studio also takes the name or the number of an enum item, a number for a string, and nil for a reference. It rounds a number for a property that
-- holds whole ones, where Lune cuts it off.
local function convertValue(value: any, datatype: string): any
	local enumName = datatype:match("^Enum%.(.+)")
	if enumName and type(value) == "string" then
		return Enum[enumName][value]
	elseif enumName and type(value) == "number" then
		for _, item in Enum[enumName]:GetEnumItems() do
			if item.Value == value then return item end
		end
		error(`Enum.{enumName} has no item with the number {value}`, 0)
	elseif datatype == "String" and type(value) == "number" then
		return tostring(value)
	elseif (datatype == "Int32" or datatype == "Int64") and type(value) == "number" then
		return math.round(value)
	elseif datatype == "Ref" and value == nil then
		return NOTHING
	end
	return value
end

local function setProperty(instance, name: string, value: any)
	-- A model can have a link under a new name that Lune does not take for the same property. Then the setting goes there, because mergeContent keeps what is under the new name
	local uri = if name == "OverlayTextureId" and type(value) == "number" then if value == 0 then "" else `rbxassetid://{value}` else value
	for _, newName in if type(uri) == "string" and inModels[instance] then newNamesOf(name) else {} do
		local isReadable, link = pcall(readProperty, instance, newName)
		if isReadable and typeof(link) == "Content" and link.SourceType ~= Enum.ContentSourceType.None then
			name, value = newName, if uri == "" then roblox.Content.none else roblox.Content.fromUri(uri)
			break
		end
	end

	local datatype, view
	for _, class in lineage(instance.ClassName) do
		local property = class.Properties[name]
		datatype = datatype or property and property.Datatype
		if PROPERTY_VIEWS[class.Name] and PROPERTY_VIEWS[class.Name][name] then
			view = PROPERTY_VIEWS[class.Name][name]
			if type(view) == "string" and not class.Properties[view] then view = false end -- Lune's class data does not know it
		end
		if property and property.Datatype == "BrickColor" and class.Properties[name .. "3"] then -- which a Color3 has replaced
			view = function(object, brickColor) object[name .. "3"] = brickColor.Color end
		end
	end
	if not datatype then
		error(`{instance.ClassName} has no property "{name}", or this version of Lune does not know it`, 0)
	end
	value = convertValue(value, datatype)
	if typeof(value) == "Vector3" then
		value = withoutEndless(value)
	elseif typeof(value) == "CFrame" then
		value = roblox.CFrame.new(withoutEndless(value.Position)) * value.Rotation
	end

	local probe = roblox.Instance.new(instance.ClassName)
	probe[name] = value -- raises an error when the type is wrong
	if type(view) == "function" then
		view(instance, value)
	elseif type(view) == "string" then
		setAsInFiles(instance, view, value)
	elseif view == nil and (value == nil or isStored(probe, name, IS_XML)) then
		setAsInFiles(instance, name, value)
		if IS_XML and value ~= nil and not isStored(probe, name, false) then -- the XML writer takes everything
			logWarning(`{name} of {instance:GetFullName()} may be missing in Studio, which does not read every property from a .{BUILD.Format} file`)
		end
	else
		logWarning(`{name} of {instance:GetFullName()} is left out, because Lune cannot store it in a .{BUILD.Format} file`)
	end
	probe:Destroy() -- in case it got a parent
end

-- Lune changes three kinds of values that it gets for an attribute: it keeps whole numbers with 32 bits, so that 7212834455 becomes
-- -1377100160, and it rounds vectors and CFrames. It also refuses a text that is not UTF-8, which a model file may bring along. These
-- functions give such a value as a file holds it: a byte for the type, then the value.
local EXACT_VALUES = {
	string = function(text)
		return string.pack("<Bs4", 0x02, text)
	end;
	boolean = function(boolean) -- Lune does not change these, but storeAttributes needs it for markLighting
		return string.pack("<BB", 0x03, if boolean then 1 else 0)
	end;
	number = function(number)
		return string.pack("<Bd", 0x06, number)
	end;
	Vector3 = function(vector)
		return string.pack("<Bfff", 0x11, vector.X, vector.Y, vector.Z)
	end;
	CFrame = function(cframe) -- the position, a zero, and nine numbers for the rotation
		return string.pack("<BfffB", 0x14, cframe.X, cframe.Y, cframe.Z, 0) .. string.pack("<fffffffff", select(4, cframe:GetComponents()))
	end;
}
local exactAttributes = {} -- [instance] = { [attribute] = value }, for storeAttributes

-- A file holds the attributes of an instance as one block: how many there are, then for each its name and its value
local function attributeBlockOf(instance): string
	local copy = instance:Clone()
	copy:ClearAllChildren()
	local contents = roblox.serializeModel({ copy })
	local block = ""
	local offset = 33 -- behind the header
	repeat
		local chunk, nextOffset, read = readChunk(contents, offset)
		if chunk == "PROP" then
			local _, property, position = string.unpack("<I4s4", read())
			if property == "AttributesSerialize" then block = string.unpack("<s4", read(), position + 1) end
		end
		offset = nextOffset
	until chunk == "PRNT"
	return if block == "" then string.pack("<I4", 0) else block
end

-- When Lune does not know the kind of a single attribute, it reads none of the block, and the next one that is set would replace all of them. Only
-- model files bring such blocks.
local function hasUnreadableAttributes(instance): boolean
	if not inModels[instance] or next(instance:GetAttributes()) then return false end
	return string.unpack("<I4", attributeBlockOf(instance)) > 0
end

-- An attribute that only Roblox may set, such as RBX_ReimportId of an imported model
local function reservedAttributeOf(instance): string?
	for name in instance:GetAttributes() do
		if name:upper():find("^RBX") then return name end
	end
	return nil
end

local function setAttribute(instance, name: string, value: any)
	if hasUnreadableAttributes(instance) then
		error("This version of Lune cannot read the attributes that the model has already, and would lose them. Set this one in the model file instead", 0)
	end
	instance:SetAttribute(name, value)

	-- Lune does not take off a reserved attribute, so storeAttributes could not replace the block. What Lune itself stores is right for all but large
	-- whole numbers, and near enough for vectors without endless numbers.
	local reserved = reservedAttributeOf(instance)
	if reserved then
		local stored = instance:GetAttribute(name)
		-- An endless number in a vector has become "not a number", and only that is different from itself
		local isLost = if type(value) == "number" then stored ~= value else stored ~= stored
		if isLost and value == value then
			error(`This version of Lune cannot store the value {value} next to the attribute "{reserved}" of the model. Set it in the model file instead`, 0)
		end
		return
	end
	exactAttributes[instance] = exactAttributes[instance] or {}
	exactAttributes[instance][name] = if type(value) ~= "string" and type(value) ~= "boolean" and EXACT_VALUES[typeof(value)] then value else nil
end

-- Lune can also be given a block of attributes as a whole. So it makes one of those that it does not change, and the exact values are added to that.
local function storeAttributes(instance, exact: { [string]: any })
	local others = roblox.Instance.new("Folder")
	for name, value in instance:GetAttributes() do
		if exact[name] == nil then
			if EXACT_VALUES[typeof(value)] then
				exact[name] = value -- one that a model file brought along
			else
				others:SetAttribute(name, value)
			end
		end
		instance:SetAttribute(name, nil)
	end

	local block = attributeBlockOf(others)
	local count = string.unpack("<I4", block)
	local names = {}
	for name in exact do table.insert(names, name) end
	table.sort(names) -- so that the same project always gives the same file
	for _, name in names do
		count += 1
		block ..= string.pack("<s4", name) .. EXACT_VALUES[typeof(exact[name])](exact[name])
	end
	block = string.pack("<I4", count) .. string.sub(block, 5)

	local copy = roblox.Instance.new("Folder")
	copy.AttributesSerialize = block
	copy = roblox.deserializeModel(roblox.serializeModel({ copy }))[1]
	for name, value in exact do
		if type(value) == "number" and value == value and copy:GetAttribute(name) ~= value then
			error(`This version of Lune cannot store the number {value} in the attribute "{name}"`, 0)
		end
	end
	instance.AttributesSerialize = block
end

-- When these two are not in a place, Studio takes it for one from before the lighting of today and converts it: another style, more brightness, and a filter over
-- everything. That is right only for a project that sets the old Technology and nothing newer. Only Roblox may set the attribute, so it goes into the block.
local function markLighting()
	local lighting = game:FindFirstChildOfClass("Lighting")
	local entry = map.tree["tree/Lighting"]
	local settings = entry and entry.Properties or {}
	if not lighting then return end
	local isNew = settings.LightingStyle ~= nil or settings.PrioritizeLightingQuality ~= nil or lighting.Technology == Enum.Technology.Unified
	if settings.Technology ~= nil and not isNew then return end
	if settings.Technology == nil then lighting.Technology = Enum.Technology.Unified end
	exactAttributes[lighting] = exactAttributes[lighting] or {}
	exactAttributes[lighting].RBX_LightingTechnologyUnifiedMigration = true
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Stand-ins for the plugin's host functions
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- What is only worth a warning in Studio, which may refuse a property of a service, is an error here. It is not printed in a handler of
-- xpcall, because Lune cannot wait there until the text is written, and may end before that.
local function lpcall(context: string, _warning: boolean, func: any, ...): (boolean, any)
	local success, result = pcall(func, ...)
	if success then return true, result end
	logError(context .. ": " .. tostring(result))
	return false
end

-- When something could not be made, everything inside it has no place either (`isConsequence`). The reason has been printed then, and would be hard to
-- find among one line for each of these.
local function fail(path: string, message: string, isConsequence: boolean?)
	failures[path] = true
	if isConsequence and errorCount > 0 then return end
	logError(nameOfEntry(path, map.tree[path]) .. ": " .. message)
end

-- The plugin collects files and asks for many at once, because Studio limits its requests. Here each file is installed right away.
local function requestFile(_path: string, data: any, install: (content: buffer) -> (), _file: any?)
	local success, response = pcall(net.request, {
		url = "http://127.0.0.1:" .. BUILD.Port,
		method = "POST",
		headers = { Key = "BuildScript", Type = "SourceBatch" },
		body = serde.encode("json", { { data.Path, data.Type } }),
	})
	if not success or not response.ok then
		logError(`The server did not send {data.Path}: {if success then response.body else response}`)
		return
	end
	-- The length of the file, its hash and its content, or only a mark for one that cannot be used. The server has printed the reason then
	if #response.body < 12 then
		logError(data.Path .. ": This file cannot be used, see above")
		return
	end
	local content = response.body:sub(13)
	if data.Type == "Lua" and not utf8.len(content) then
		logError(data.Path .. ": The file is not saved as UTF-8, so its accents cannot be read. Save it as UTF-8")
		return
	end
	local installed, message = pcall(install, buffer.fromstring(content))
	if not installed then
		logError(data.Path .. ": " .. tostring(message))
	end
end

local function deserialize(file: string, content: buffer): {Instance}?
	local success, result = lpcall(`Deserialize "{file}"`, false, function()
		local objects = readModel(buffer.tostring(content))
		for _, object in objects do
			local class = CLASS_DATA:GetClass(object.ClassName)
			if class and table.find(class.Tags, "Service") then -- Studio refuses such a file, but Lune would make a second one
				error(`The file holds the service {object.ClassName}, and a place has each service only once. Put what is inside of it into a Folder and save that`, 0)
			end
		end
		return objects
	end)
	return if success then result else nil
end

local function setScriptSourceLive(container, lua: string)
	container.Source = (lua:gsub("\r", ""))
end

local function addTag(instance, tag: string)
	if not instance:HasTag(tag) then instance:AddTag(tag) end -- Lune would store it twice
end

local function setScale(model, scale)
	unsupported(`Model:ScaleTo({scale}) on {model:GetFullName()}`)
end

-- A TerrainRegion saved from Terrain.MaxExtents pastes back exactly by copying its voxel grid; any other corner would need a re-encode
local function pasteTerrain(region, corner)
	if corner ~= TERRAIN_MIN_CORNER then
		logWarning(`Terrain:PasteRegion can only paste at {TERRAIN_MIN_CORNER} in a build; the region was pasted there instead of at {corner}`)
	end
	workspace.Terrain.SmoothGrid = region.SmoothGrid
end

-- In Studio there may be something in the place already, and the user may have changed it. A build starts with nothing, and nothing changes later.
local function expectChange(_instance) end

local function unscaleAbove(_names) end

local function hasSameRegion(_path: string, _data): boolean
	return false
end

local function keepReference(_instance, _context: string, _apply, _works: boolean) end

local installed = {} -- [path] = the instance of an entry. Its name is not enough, because a model can hold others with the same one

local function findInstance(path: string, parent, _data)
	local instance = installed[path]
	if instance and instance.Parent == parent then return instance end
	return parent:FindFirstChild(path:match("[^/]+$"))
end

local function contentState(_path, _instance, _data): (string?, string?)
	return nil
end

local function canBecome(instance, class: string): boolean
	return instance.ClassName == class
end

local function clearUnmapped(_container, _path) end

local function applyAllAgain(_path: string) end

local function makeRoom(former, _new, _path: string, _hash): boolean
	former.Parent = nil
	return true
end

local function replaceInstance(old, class: string)
	local new = Instance.new(class)
	new.Name = old.Name
	new.Parent = old.Parent
	for _, child in old:GetChildren() do
		child.Parent = new
	end
	old.Parent = nil
	return new
end

-- What an entry is inside of is always installed before it, so the mark of a model gets to everything in it
local function onInstalled(path, instance, data, _hash)
	installed[path] = instance
	inModels[instance] = data.Type == "Model" or inModels[instance.Parent]
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Build functions (copied from the plugin by the Lync server)
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

--lync-plugin-source

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Build
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

local function stop(reason: string)
	stdio.ewrite(stdio.color("red") .. reason .. "; no file was written" .. stdio.color("reset") .. "\n")
	process.exit(1)
end

-- Runs a part of the build without which there is no result
local function run(func: () -> ())
	local success, message = pcall(func)
	if not success then
		logError(message)
		stop("Build aborted")
	end
end

-- No program opens an XML file that has a control character other than a tab or a line break in it, or one of the two code points that
-- stand for no character. The writer copies them all the same.
local function reportControlCharacters()
	local textProperties = {} -- [class] = names
	for _, instance in game:GetDescendants() do
		local className = instance.ClassName
		textProperties[className] = textProperties[className] or CLASS_DATA:GetClass(className) and readableProperties(roblox.Instance.new(className), "String") or {}
		for _, name in textProperties[className] do
			local value = instance[name]
			if value:find("[%z\1-\8\11\12\14-\31]") or value:find("\u{FFFE}", 1, true) or value:find("\u{FFFF}", 1, true) then
				logError(`{name} of {instance:GetFullName()} has a control character in it, which a .{BUILD.Format} file cannot hold. Remove it, or build a .{BUILD.Format:sub(1, 4)} file`)
			end
		end
	end
end

run(function()
	if map.info.CollisionGroups then
		local success, message = pcall(setCollisionGroups)
		if not success then error(`{map.info.CollisionGroupsFile}: {message}`, 0) end
	end

	local paths = {}
	for path in map.tree do
		table.insert(paths, path)
	end
	table.sort(paths) -- so that everything comes after what it belongs into
	for _, path in paths do
		local success, message = pcall(buildPath, path)
		if not success then fail(path, tostring(message)) end
	end
end)

for _, scheduled in scheduledAfterSync do
	local success, message = pcall(scheduled.Func, unpack(scheduled.Args))
	if not success then logError(message) end
end
table.clear(scheduledAfterSync)

if IS_PLACE then markLighting() end
for instance, exact in exactAttributes do
	if next(exact) then lpcall(`Set Attribute of {instance:GetFullName()}`, false, storeAttributes, instance, exact) end
end

if map.info.CollisionGroups then
	workspace.CollisionGroupData = encodeCollisionGroupData()
end

-- Studio would otherwise create a second camera next to the one the project built
local camera = workspace:FindFirstChildOfClass("Camera")
if camera then
	pcall(function()
		workspace.CurrentCamera = camera
	end)
end

if IS_XML then
	reportControlCharacters()
end

if errorCount > 0 then stop(`{errorCount} error(s)`) end

run(function()
	local contents
	if IS_PLACE then
		contents = roblox.serializePlace(game, IS_XML)
	else
		-- Model files hold each service the project maps as a root Instance, the same layout Studio writes when saving a service to file
		local roots = {}
		for _, service in game:GetChildren() do
			if map.tree["tree/" .. service.ClassName] then
				table.insert(roots, service)
			end
		end
		contents = roblox.serializeModel(roots, IS_XML)
	end
	fs.writeFile(BUILD.Output, if IS_XML then contents else mergeContent(contents))
end)

if warningCount > 0 then
	stdio.ewrite(stdio.color("yellow") .. `{warningCount} warning(s)` .. stdio.color("reset") .. "\n")
end
