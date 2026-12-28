--!strict
--!optimize 2
--!native
--[[
	Lync Client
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
const VERSION = "Alpha 32"

if not plugin or game:GetService("RunService"):IsRunning() and game:GetService("RunService"):IsClient() then return end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Dependencies
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const ChangeHistoryService = game:GetService("ChangeHistoryService")
const CollectionService = game:GetService("CollectionService")
const HttpService = game:GetService("HttpService")
const PhysicsService = game:GetService("PhysicsService")
const Players = game:GetService("Players")
const RunService = game:GetService("RunService")
const ScriptEditorService = game:GetService("ScriptEditorService")
const Selection = game:GetService("Selection")
const SerializationService = game:GetService("SerializationService")
const TweenService = game:GetService("TweenService")

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Helper Variables
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Constants
const IS_PLAYTEST_SERVER = RunService:IsRunning()
const SDRP_DEV_EXPERIENCE = 10235505216
const SDRP_DEV_PLACE = 118009146607971
const SDRP_DEV_PORT = 34877
const PLUGIN_LOADED_AT = os.clock()

-- Attributes on Workspace
const LANE_ATTRIBUTE = "SDRPLane" -- SDRP Autopilot sets this on the private test Studios ("lanes") it launches and fills itself
const PORT_ATTRIBUTE = "__lync_port" -- Set by the user: this place connects by itself, on this port
const ACTIVE_ATTRIBUTE = "__lync_active" -- While connected
const ACTIVE_PORT_ATTRIBUTE = "__lync_active_port" -- The port in use while connected. A playtest is a copy of the place and finds the server by it
const ACTIVE_STATE_ATTRIBUTE = "__lync_active_state" -- And which version of the project this place has: the session of the server and its revision
const SYNCING_ATTRIBUTE = "__lync_syncing" -- While a first sync is building, so other tools can wait for it
const LAST_SYNC_ATTRIBUTE = "__lync_last_sync" -- What the last first sync did and cost

-- Connection
const POLL_SECONDS = 0.5
const POLLS_UNTIL_LOST = 3 -- One failed request does not mean that the server is gone
const RECONNECT_SECONDS = 5
const TEAM_CREATE_HTTP_REQUESTS_PER_MINUTE = 500 -- Team Create sessions cap plugin HttpService calls at this rate

-- Files
const BATCH_MAX_BYTES = 4 * 1024 * 1024 -- One batch request carries at most this much (a single larger file travels alone)
const BATCH_MAX_FILES = 64
const BATCH_FILE_NOT_SENT = 0xFFFFFFFF -- Stands in a batch response in place of the length of a file that the server could not send
const MAX_BATCH_WORKERS = 3 -- Batches in flight at once, which bounds how many responses and new instances are in memory together
const NO_PROGRESS_SECONDS = 120 -- Longer than a request waits for Studio's budget
const SLICE_SECONDS = 0.05 -- How long Lync works before Studio can draw a frame
const BACKGROUND_SLICE_SECONDS = 0.01 -- The same for work that nobody waits for

-- Records
const QUIET_FRAMES = 2 -- Deferred events of a change have all arrived by then
const SETTLE_SECONDS = 1 -- Objects that move in a row, or are cut and pasted, are looked at when that is over
const REACTION_SECONDS = 0.25 -- Nobody has seen what has appeared later than this before a click
const SYNC_STEP = "Sync" -- What Studio calls a change that Lync has made, in its undo history
const UNDO_PAUSE_SECONDS = 0.3 -- Whoever goes back several steps presses the next time sooner than that
const REDO_SECONDS = 10 -- So long after undo or redo Lync changes nothing by itself, because that could take away the chance to redo
const LOST_TEXT_SECONDS = 120 -- The same when something that somebody has written can only come back with redo
const CHECK_SECONDS = 1 -- Models are looked at when nobody has changed them for so long
const FINGERPRINT_CHECK_SECONDS = 5 -- Studio is done with a new model by then
const SMALL_MODEL_BYTES = 256 * 1024 -- Comparing one of this size with its file takes no time that anybody would notice
const MAX_NESTED_FILES = 10 -- A model in a model, and so on. What is deeper comes with the next look at the server
const MAX_RETRY_SECONDS = 5 -- Between attempts to get files from the server. They all go into one request
const MAX_FORMER = 10 -- So many objects that were in the same place are remembered
const MAX_HISTORY_FRAMES = 100 -- So many steps of undo and redo are remembered. A held key makes thirty in a second
const MAX_FORMER_SIZE = 50000 -- So many objects are in all former models that Lync holds on to
const ANSWER_SECONDS = 60 -- So long the user still means what Lync has asked
const NAMES_SHOWN = 10 -- In one message
const MAX_NAMES_SHOWN = 100 -- When somebody has to go through them. What does not fit comes in the next line
const NOT_ON_DISK = "Removed, because it is not on disk"
const NO_FILE_LEFT = "There is no file for this any more, but it has unsaved changes, so it stays in Studio. It is no longer synced. If you need it, save it when the Lync window lists it as new, and export it otherwise. If not, delete it"
const SET_ASIDE = "Renamed, because the new version of a file takes its place and it holds work that is in no file. It stays in Studio, but it is not synced or listed. Export it if you need it, or else delete it"
const TERRAIN_KEPT = "The terrain was changed in this place, and its file has changed as well, so the terrain of the place stays. To keep yours, export it with Save Terrain over the file. To take the file, clear the terrain in the Terrain Editor"
const FILE_WINS = "Replaced by what the file has. Lync has no notes yet that could tell whether somebody has changed it here. If you still need what was here, stop Lync, close the place without saving it, open it again, and put it into the file before you start Lync. In Team Create, look into Window > Version History"
const DESTROYED = "Destroyed in Studio together with changes that are in no file, so the version of the file takes its place"
const NOT_IN_PLACE = "Moved, renamed or deleted in Studio. The files decide where synced objects are, so the next change of the file puts it back, and the next first sync makes a new one. Move, rename or delete the file instead"
const STILL_UNSAVED = "Changed in this place, but not saved to the file yet. The Lync window lists it"
const GONE_WITH_MODEL = "Taken out of Studio with the former version of the model around it, although it has changes that are in no file. Undo brings it back"
const HAS_TWO_FILES = "Saved as a part of something else now, but its own file is still there, so the next first sync makes another one from that. Delete that file if there should be only one"
const UNDO_REMOVED = "Taken out of Studio by undo or redo, although the file is there. Redo (or undo, if you had pressed redo) or a change of the file brings it back"
const UNDO_REMOVED_ORPHAN = "Taken out of Studio by undo or redo, with changes that are in no file. To get it back, press redo right away (or undo, if you had pressed redo)"
const UNDO_REPLACED = "Undo or redo brought back another version than the one in the file. It counts as an unsaved change now: save it over the file, or Revert to take the file"
const DAMAGED_SAVED = "Saved, but undo or redo had changed this model before you did. Redo loses the PrimaryPart of models, for example. Look at it in Studio, and save it again when you have mended it"
const UNDO_RETURNED = "Brought back by undo or redo, although the file is gone. Delete it if you do not need it"

const SCRIPT_SERVICES = {
	"Workspace", "Lighting", "MaterialService", "ReplicatedFirst", "ReplicatedStorage", "ServerScriptService", "ServerStorage", "StarterGui",
	"StarterPack", "StarterPlayer", "Teams", "SoundService", "Chat", "TextChatService", "LocalizationService", "TestService"
}
const SUPPRESSED_PROPERTIES = {
	AbsoluteCanvasSize = true;
	AbsoluteCellCount = true;
	AbsoluteCellSize = true;
	AbsoluteContentSize = true;
	AbsolutePosition = true;
	AbsoluteRotation = true;
	AbsoluteSize = true;
	AbsoluteWindowSize = true;
	Archivable = true;
	CanvasPosition = true;
	CollisionGroupId = true;
	Connected = true;
	CurrentPhysicalProperties = true;
	GuiState = true;
	HSRAssetId = true;
	HSRContent = true;
	HSRData = true;
	HSRMeshIdData = true;
	OpenTypeFeaturesError = true;
	IsLoaded = true;
	IsPlaying = true;
	IsReady = true;
	Resolution = true;
	TextBounds = true;
	TextFits = true;
	TimeLength = true;
}
const MOVED_BY_STUDIO = {Attachment0 = true, Attachment1 = true, CFrame = true, Orientation = true, Position = true, Rotation = true} -- What it changes in a model that somebody takes to another place
const MADE_BY_STUDIO = {Snap = true, Status = true, TouchTransmitter = true} -- Studio puts these into parts and figures when it opens a place. They are nobody's work
const BUTTON_TWEEN_INFO = TweenInfo.new(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)
const BUTTON_TWEEN_PROPERTIES = {Offset = Vector2.new(0.51, 0)}

-- What the terrain was right after Lync had pasted a region file. Studio does not promise to write the same terrain with the same bytes for ever. Where
-- that is not sure, only the number of cells tells whether somebody has edited it.
type PastedTerrain = {
	Region: string; -- Which version of which file, and where, see regionOf
	Content: string; -- A hash of the bytes
	Cells: number?; -- Nil when the place was saved before this was known
	Engine: string; -- The version of Studio that wrote these bytes. Empty when they were not those of the file, so the next time they may be others again
}

-- What Lync knows about an object it keeps in step with a file. There is one per path in the tree, for everything but services. Only scripts
-- and models are watched for changes of their content.
type Record = {
	Path: string; -- In the tree
	Names: {string}; -- The parts of that
	File: string?; -- On disk
	Type: string; -- Of the entry
	Instance: Instance;
	Connections: {RBXScriptConnection};
	Hash: string?; -- Of the file content that Lync last put there or saved from there
	Clean: any; -- What the user chose to ignore: the hash of a text, the collision groups, or that it is so for a model
	Incoming: string?; -- The hash of the text that is on its way to a script
	CameWith: string?; -- That of the text that a script had when undo or redo brought it back
	Edited: boolean;
	Conflict: boolean; -- The file changed as well, and the next Save overwrites it
	Orphan: boolean; -- The file is gone, but the object stays, and goes on when a file for its place comes. It is not listed until then
	Edits: number; -- Changes seen in a model since it was the same as its file
	EditedIn: number; -- The frame in which the first of them was seen
	ChangedIn: number; -- The frame of the last one
	ChangedAt: number; -- Its time
	Unseen: number; -- How well a fingerprint tells the worst of them, see SEEN
	IsUndone: boolean; -- The last one came with undo or redo
	IsAdjusted: boolean; -- Lync has changed something on it since it came into the place, so undo of a step of Lync can change it, too
	Shared: boolean; -- Other files have put something into this model
	Fingerprint: string?; -- Of a model or JSON model, see fingerprintOf. Nil when it may have changed
	Sum: number?; -- Of exact numbers in the model at that time, see fingerprintOf. Only known when the fingerprint was taken in this session
	Known: {[string]: number}; -- All fingerprints with their sums that it had in this session while nobody had edited it. It can have had other settings, and undo brings these back
	Original: string?; -- The fingerprint it had before it was edited
	OriginalSum: number?;
	Unclear: string?; -- The hash of the file that this model came from, when nobody can tell whether it has changed since
	QuietUntil: number; -- Changes up to this frame are Lync's own
	CameIn: number; -- The frame in which Lync put the object there. Not known for one that was there before, or came back
	HasTexts: boolean; -- One of the changes was the text of a script in the model. That is in no undo step
	IsDamaged: boolean; -- Undo or redo has made it another one, see isDamaged
	Before: any; -- What was known about the edits of a model before the changes of the last moment, see countEdit
	MovedAt: number; -- The one in which it last changed its place
	IsAway: boolean; -- It is not in the game
	CrossedAt: number; -- The frame in which it last left the game or came back
	CameBack: number; -- The frame in which it last came back
	LeftIn: number; -- The one in which it left before that
	WasTouched: boolean; -- Whether something in it had changed just before it left
	TouchedIn: number; -- The frame in which anything in it changed last, also when that did not count
	TouchedBefore: number; -- And the one before that
	SteppedIn: number; -- The last frame in which undo or redo of a step of somebody changed something in it, but did not move it
	LeftUnclear: boolean?; -- It left the game before it was compared, although something in it had changed together with a move, see compareAgain
	IsUnwatched: boolean?; -- It was in the game without a record, and has not been compared since. So whatever is different is somebody's work
	Told: boolean; -- The user knows that the object is not in its place
	NotedAt: string?; -- The key of the line that says where it is instead, see linesAbout
	IsNotedAway: boolean?; -- The notes say that it is not in its place
	SeenAt: string?; -- Where it was when Lync last looked, while it is edited. Empty when it was not in the game
	Destroyed: boolean; -- Nothing is left of the object
	Folder: string?; -- On disk: where a new object will have its file. Nil for everything that has one, see findNewObjects
};

-- Defines. Luau allows 200 locals at once, constants among them, so what only a few functions need is in a block with these
local theme: StudioTheme = settings().Studio.Theme :: StudioTheme
local connected = false
local connecting = false
local autoPaused = false -- Nothing connects by itself until the button is pressed
local lostConnection = false -- The server went away, so Lync connects again by itself
local needsFullSync = false -- The next press begins a first sync, although there is a map. So the button does not say Resume
local serverKey = plugin:GetSetting("Lync_ServerKey")
local map: {
	info: {
		Version: string;
		Name: string;
		Debug: boolean;
		ExperienceId: number?;
		PlaceId: number?;
		SessionId: string; -- Changes whenever the server starts
		ProjectId: string; -- The same for the same project file on this computer
		Revision: number;
		CollisionGroupsFile: string?;
		CollisionGroups: {[string]: {[string]: boolean}}?;
		Git: any?; -- The branch and what there is to pull, see git.js. Nil without a repository
	};
	tree: any;
}
local fullSync = false -- The first sync of a project is running, which also clears what is not on disk
local syncDuringTest = plugin:GetSetting("Lync_SyncDuringTest") or false

const records: {[string]: Record} = {} -- By path
const recordOf: {[Instance]: Record} = {}
const formerStates: {[string]: {any}} = {} -- By path: what Lync knew about objects that have gone, because undo and redo can bring them back
const formerById: {[string]: any} = {} -- The same by the ID of the object
const formerModels: {any} = {} -- Those of models, the oldest first
local formerSize = 0
const displaced: {[Record]: Record} = {} -- Objects that are not in their place, or may not be
const restless: {[Record]: true} = {} -- Edited models that may be again what they were
const taggedModels: {[Record]: number} = {} -- Models in which a tag came or went, with the frame
const leftModels: {[Record]: number} = {} -- Models that something was taken out of, with the time
const carried: {[Record]: true} = {} -- Edited objects on their way from the former version of a model into the next
const removedPaths: {[string]: number} = {} -- What Lync removed because its file is gone, and when it goes again after undo has brought it back
local changeCount: IntValue? = nil -- An object in the notes that has the number of the last change that Lync has made in this place, see changePlace
local lastChange = 0 -- That number, also when undo has taken it back
local changeNow = 0 -- What the object said when Lync last looked
local isNumberUndone = false -- Undo or redo has changed it, so this Studio does that
type Step = {First: number, Last: number, Paths: {[string]: true}}
local ownStep: Step = {First = 1, Last = math.huge, Paths = {}} -- What Lync is just doing: the numbers of its changes, and the entries that these are about
const ownSteps: {Step} = {} -- And what it has done since the first sync, which undo can take back
const droppedSettings: {[string]: any} = {} -- What it has taken off objects in these steps, because their files no longer say it, in the form of an entry
const fileTexts: {[string]: {[string]: true}} = {} -- By path: the hashes of all texts that the file of a script had in this session, see checkReturned
const writtenTexts: {[string]: {Text: string, Hash: string?}} = {} -- By path: what somebody has written in a script that undo or redo has taken away, see takeText
const previousEntries: {[string]: any} = {} -- What the map said about an entry when it was last applied here, while it says something else now
const lostTexts: {[string]: true} = {} -- By path: models that undo has taken away together with something that somebody has written in them, see retryFailures
const failures: {[string]: {At: number, Pause: number, Told: boolean, IsReady: boolean}} = {} -- Entries that are applied again, because that failed or something changed
const incomplete: {[string]: true} = {} -- Models that have to come anew as soon as nobody has edited them: something of their own is missing, because another file had its place, or they have a setting too much
const scheduledAfterSync: {{Func: () -> (), Args: {any}}} = {}
const limitedNumbers: {{Instance: any, Name: string, Value: number}} = {} -- Numbers that others may have limited, such as Health before MaxHealth is set
const scalesToSet: {{Model: Model, Scale: number}} = {} -- They come last, because they also change what is in the models
const references: {[Instance]: {[string]: {Apply: () -> (), Works: boolean}}} = {} -- Settings whose values are other objects, by what an error calls them
const seenProperties: {[string]: {[string]: number}} = {} -- By class: SEEN or ROUNDED for the properties that fingerprints look at
local frame = 0
local placeChanged = false -- Lync has changed something that undo can take back, and has not ended its step yet
local lastMove = 0 -- When a synced object last changed its place
local lastHistoryStep = -math.huge -- When the user last pressed undo or redo, unless there is nothing left to redo
local historyFrame = -math.huge -- The frame of the last undo or redo
const historyFrames: {number} = {} -- Those of the last ones, the newest at the end
local otherStepFrame = -math.huge -- The same for steps that are not Lync's

local isPlaceKnown = false -- From the notes, or since a first sync. Then everything that Lync has no record of is somebody's work
local hasSynced = false -- A first sync has finished in this session
const unchecked: {[Record]: any} = {} -- Records that the notes have brought back, while nobody has looked whether their objects are still the same. With a frame when they changed in this session, see compareAgain
const unnoted: {[string]: true} = {} -- What there is something new to note about
local notedGroups: any = nil -- The collision groups of the file version that those in this place are based on
local pastedTerrain: PastedTerrain? = nil
const formerTerrains: {PastedTerrain} = {} -- What was pasted before, because undo can bring that back
local keptFrom: string? = nil -- The region that was not pasted, because somebody has edited the terrain
local nextTerrainCheck = 0
const newObjects: {[Instance]: Record} = {} -- What somebody has put into folders of the project and what has no file, see findNewObjects. When the user ignores one, it stays in here, but not as edited
local openingTexts: {[Instance]: string}? = nil -- In a place without notes: the scripts as they were when it was opened, until a first sync
local areNotesRead = false

-- The collision groups are listed like a file, but they belong to no instance
const groupRecord: Record = {Type = "CollisionGroups", File = "< collision group data >", Edited = false, Conflict = false} :: any

-- SDRP Autopilot has claimed this Studio as a lane. A lane's contents are written by Autopilot, so nothing in it is an unsaved edit.
local laneClaimed = false
local wasLane = false

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Widget setup
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const mainWidget = plugin:CreateDockWidgetPluginGui("Lync_Main", DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Left, true, false, 360 + 8, 40 + 8, 360 + 8, 40 + 8))
mainWidget.Name = "Lync Client"
mainWidget.Title = mainWidget.Name
mainWidget.ZIndexBehavior = Enum.ZIndexBehavior.Sibling

const widgetFrame = script.WidgetGui.Frame
widgetFrame.Parent = mainWidget
widgetFrame.TopBar.Title.Version.Text = VERSION:lower()

const connect = widgetFrame.TopBar.Actions.Connect
const portTextBox = widgetFrame.TopBar.Actions.Port
portTextBox.Text = plugin:GetSetting("Lync_Port") or ""
local portText = portTextBox.Text -- As Lync knows it. The box says something else after the user has typed

const unsavedFilesFrame = widgetFrame.UnsavedFiles
const fileEntries: {[Record]: Frame} = {}

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Messages
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function printError(message: string): ()
	task.spawn(error, "[Lync] - " .. message, 0)
end

function listNames(names: {string}, limit: number?): string
	const shownCount = math.min(#names, limit or NAMES_SHOWN)
	table.sort(names)
	const shown = table.concat(names, ", ", 1, shownCount)
	return if #names > shownCount then `{shown} and {#names - shownCount} more` else shown
end

-- Keeps a warning about one object until printNotices, so that a thousand objects with the same problem make one line
const notices: {[string]: {string}} = {}
function note(message: string, name: string): ()
	notices[message] = notices[message] or {}
	table.insert(notices[message], name)
end

function printNotices(): ()
	for message, names in notices do
		const isWork = message == NOT_ON_DISK or message == FILE_WINS or message == NO_FILE_LEFT or message == SET_ASIDE -- which is listed nowhere else
		table.sort(names)
		for first = 1, if isWork then #names else 1, MAX_NAMES_SHOWN do
			const shown = if isWork then table.concat(names, ", ", first, math.min(first + MAX_NAMES_SHOWN - 1, #names)) else listNames(names)
			warn(`[Lync] - {if first > 1 then "And" else message}{if first == 1 and #names > 1 then ` ({#names})` else ""}: {shown}`)
		end
	end
	table.clear(notices)
end

function lpcall(context: string, warning: boolean, func: any, ...): (boolean, any)
	const args = {...}
	return xpcall(function()
		return func(unpack(args))
	end, function(err: any): ()
		if warning then
			warn(`[Lync] - {context}: {tostring(err)}`)
		else
			printError(`{context}: {tostring(err)}`)
		end
	end)
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Places
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function matchesPlace(info): boolean
	return info.ExperienceId == game.GameId and info.PlaceId == game.PlaceId
end

function isSdrpDev(): boolean
	return not IS_PLAYTEST_SERVER and game.GameId == SDRP_DEV_EXPERIENCE and game.PlaceId == SDRP_DEV_PLACE
end

-- SDRP Autopilot marks the private test Studios it launches ("lanes") and fills each one itself with the exact commit under test.
-- A lane still connects and follows the server, but it never builds from the served checkout: that would overwrite the code being tested.
function isManagedLane(): boolean
	return isSdrpDev() and workspace:GetAttribute(LANE_ATTRIBUTE) ~= nil
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Requests
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function getPort(): string
	return if portTextBox.Text ~= "" then portTextBox.Text else portTextBox.PlaceholderText
end

function getHost(): string
	return "http://localhost:" .. getPort()
end

do
	const LIMIT_ERROR = "Number of requests exceeded limit" -- What HttpService throws once Studio's rolling per-minute plugin request budget is spent
	const RETRY_SECONDS = 5
	const GIVE_UP_SECONDS = 90 -- Longer than the 60 second window, so a request only fails if the budget never refills
	local httpLimited = false

	-- Studio refuses plugin HttpService calls past its rolling per-minute budget, local edit sessions included. A full sync of a large project
	-- can spend the whole budget in one burst, and the request after it would then be refused and disconnect the session.
	-- Every call to the Lync server goes through these, and a refused request waits for the budget to refill and retries. Other errors propagate.
	function withHttpLimitRetry(func: () -> any): any
		const giveUpAt = os.clock() + GIVE_UP_SECONDS
		while true do
			const success, result = pcall(func)
			if success then
				if httpLimited then
					httpLimited = false
					print("[Lync] - Studio's HTTP request budget refilled, resuming")
				end
				return result
			elseif string.find(tostring(result), LIMIT_ERROR, 1, true) and os.clock() < giveUpAt then
				if not httpLimited then
					httpLimited = true
					warn(`[Lync] - Studio's plugin HTTP request budget is spent for this minute; waiting for it to refill instead of disconnecting`)
				end
				task.wait(RETRY_SECONDS)
			else
				error(result, 0)
			end
		end
	end
end

-- Raises an error for every answer outside 2xx. The error prints as the text of the server, and it has the fields Status, Text
-- and Conflict, which is true when a Save was refused because the file has changed on disk.
function lyncRequest(options: {[string]: any}): any
	const response = withHttpLimitRetry(function()
		return HttpService:RequestAsync(options)
	end)
	if not response.Success then
		local conflict = false
		for name, value in response.Headers do
			if name:lower() == "x-lync-conflict" then conflict = value == "1" end
		end
		error(setmetatable({Status = response.StatusCode, Text = response.Body, Conflict = conflict}, {
			__tostring = function(self: any): string
				-- The server says in a sentence what is wrong. Another program on this port may answer with a whole web page
				return if self.Text ~= "" and #self.Text < 500 then self.Text else `HTTP {self.Status}`
			end;
		}), 0)
	end
	return response
end

-- GetAsync would do as well, but it hides the text of a refusal from the user
function lyncGet(headers: {[string]: any}): any
	const body = lyncRequest({Url = getHost(), Method = "GET", Headers = headers}).Body
	const success, result = pcall(HttpService.JSONDecode, HttpService, body)
	if not success or type(result) ~= "table" then error(`What answers on port {getPort()} is not Lync`, 0) end
	return result
end

-- Asks the server which project it has. Raises an error, in words for the user, when what answers is not Lync, or a Lync that does not fit this plugin.
function getProjectInfo(acceptsNewer: boolean?): any
	const success, result = pcall(lyncGet, {Key = serverKey, Type = "ProjectInfo"})
	if not success and type(result) ~= "table" then error(result, 0) end -- nobody answers

	-- Servers from before Alpha 32 do not say their version, or refuse the request because of its headers
	const refusal = if success then "" else string.lower(result.Text)
	const isOldServer = if success then result.SessionId ~= nil and result.Version == nil
		else (result.Status == 400 or result.Status == 403) and (string.find(refusal, "key", 1, true) or string.find(refusal, "header", 1, true)) ~= nil
	if isOldServer then
		error(`Version mismatch: the Lync server on port {getPort()} is older than this plugin ({VERSION}). Stop it and start the new Lync`, 0)
	elseif not success and (result.Status == 503 or string.find(refusal, "lync", 1, true)) then
		error(result, 0)
	elseif not success or result.Version == nil then
		error(`What answers on port {getPort()} is not Lync{if success then "" else ` (HTTP {result.Status})`}`, 0)
	elseif result.Version ~= VERSION and not acceptsNewer then
		const function numberOf(version: any): number
			return tonumber(string.match(tostring(version), "%d+")) or 0
		end
		const advice = if numberOf(result.Version) < numberOf(VERSION)
			then `Then start the Lync on port {getPort()} again, which installs the plugin that belongs to it, and open Studio`
			else "Then open it again to load the plugin that belongs to the server"
		error(`Version mismatch: the Lync server is {result.Version}, this plugin is {VERSION}. Save your changes to files and close Studio. {advice}`, 0)
	end
	return result
end

-- What Save and Revert do must not reach another project that uses the same port by now
function checkProject(): ()
	if not map then error("Lync has not synced this place yet", 0) end
	if connected then return end
	const info = getProjectInfo(true) -- after an update of Lync the user has to be able to save before Studio is closed
	if info.ProjectId ~= map.info.ProjectId then error(`This Lync server now serves another project ("{info.Name}")`, 0) end
end

-- Sends a synced object to its file and returns the new hash of the file. The server refuses when the file is no longer the one with
-- `baseHash`, unless `force` is set.
function saveFile(localPath: string, baseHash: string?, force: boolean, content: string): string
	-- In the URL and not in headers, because Studio refuses some characters there, "%" among them
	local parameters = "Path=" .. HttpService:UrlEncode(localPath)
	if baseHash then parameters ..= "&BaseHash=" .. HttpService:UrlEncode(baseHash) end
	if force then parameters ..= "&Force=1" end
	return sendFile("ReverseSync", parameters, content)
end

-- The same for an object that has no file yet. The server refuses when there is something with its name already, or when no file can have that name.
function createFile(record: Record, content: string): string
	const name, extension = record.Names[#record.Names], if record.Type == "Lua" then "luau" else "rbxm"
	return sendFile("NewFile", `Folder={HttpService:UrlEncode(record.Folder)}&Name={HttpService:UrlEncode(name)}&Extension={extension}`, content)
end

function sendFile(request: string, parameters: string, content: string): string
	return HttpService:JSONDecode(lyncRequest({
		Url = `{getHost()}/?{parameters}&Project={map.info.ProjectId}`;
		Method = "POST";
		Headers = {Key = serverKey, Type = request};
		Body = content;
		Compress = Enum.HttpCompression.None;
	}).Body).Hash
end

-- Team Create sessions expose the connected editors as Players in the edit DataModel; a local edit session has no LocalPlayer
function isTeamCreateSession(): boolean
	return not RunService:IsRunning() and Players.LocalPlayer ~= nil
end

-- Number of HTTP requests a full sync of this tree makes: the map, the batches of files, and one per terrain region
function countSyncRequests(tree: any): number
	local files, bytes, regions = 0, 0, 0
	for _, data in tree do
		if data.Type ~= "Instance" then files += 1 end
		if data.TerrainRegion then regions += 1 end
		bytes += data.Size or 0
	end
	return 1 + regions + math.ceil(files / BATCH_MAX_FILES) + math.ceil(bytes / BATCH_MAX_BYTES)
end

-- Refuses a project whose full sync does not fit into the request limit of Team Create, because the place would stay half built for minutes
function blocksTeamCreateSync(tree: any): boolean
	if IS_PLAYTEST_SERVER or not isTeamCreateSession() then return false end
	const syncRequests = countSyncRequests(tree)
	if syncRequests > TEAM_CREATE_HTTP_REQUESTS_PER_MINUTE then
		printError(`Refusing to sync into a Team Create place: the first sync of this project makes {syncRequests} HTTP requests, but Team Create sessions allow plugins only {TEAM_CREATE_HTTP_REQUESTS_PER_MINUTE} per minute. Turn off Team Create (in the window of the collaborators at the top right, behind the button with three dots), and press Sync again when the place has opened anew.`)
		return true
	end
	warn(`[Lync] - Team Create is enabled in this place. Team Create sessions allow plugins {TEAM_CREATE_HTTP_REQUESTS_PER_MINUTE} HTTP requests per minute; the first sync of this project makes about {syncRequests}, so it fits.`)
	return false
end

-- Long work calls the function that this returns again and again. It lets Studio draw a frame now and then.
function newPause(seconds: number?): () -> ()
	local started = os.clock()
	return function(): ()
		if os.clock() - started > (seconds or SLICE_SECONDS) then
			task.wait()
			started = os.clock()
		end
	end
end

-- Applying changes, saving and reverting never overlap: a file that is just being saved must not come back as a change in the middle of it
local working = false
function exclusively(func: (...any) -> ...any, ...: any): ...any
	while working do task.wait() end
	working = true
	const results = table.pack(pcall(func, ...))
	working = false
	if not results[1] then error(results[2], 0) end
	return table.unpack(results, 2, results.n)
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Widget
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function connectButtonColors(button: TextButton): ()
	button.MouseEnter:Connect(function()
		if not button.Active then return end
		button.BackgroundColor3 = button:GetAttribute("BackgroundHover") :: Color3
		button.TextColor3 = button:GetAttribute("TextHover") :: Color3
	end)
	button.MouseLeave:Connect(function()
		button.BackgroundColor3 = button:GetAttribute("Background") :: Color3
		button.TextColor3 = button:GetAttribute("Text") :: Color3
	end)
	button.MouseButton1Down:Connect(function()
		if not button.Active then return end
		button.BackgroundColor3 = button:GetAttribute("BackgroundPressed") :: Color3
		button.TextColor3 = button:GetAttribute("TextPressed") :: Color3
	end)
	button.MouseButton1Up:Connect(function()
		if not button.Active then return end
		button.BackgroundColor3 = button:GetAttribute("Background") :: Color3
		button.TextColor3 = button:GetAttribute("Text") :: Color3
	end)
end

-- A button that works when it is held until it is full. `action` returns whether it worked, and the button says so until it is let go.
function connectHoldButton(button: any, action: () -> boolean): ()
	const label = button.TextLabel
	local holdTween: Tween?

	button.MouseButton1Down:Connect(function()
		if not button.Active or holdTween then return end
		const tween = TweenService:Create(label.UIGradient, BUTTON_TWEEN_INFO, BUTTON_TWEEN_PROPERTIES)
		holdTween = tween
		tween.Completed:Connect(function(playbackState: Enum.PlaybackState)
			if playbackState == Enum.PlaybackState.Completed and not action() then label.Text = "Failed" end
		end)
		tween:Play()
	end)

	const function release()
		if holdTween then
			holdTween:Cancel()
			holdTween = nil
		end
		label.Text = button.Text
		label.UIGradient.Offset = Vector2.new(-0.51, 0)
	end
	button.MouseButton1Up:Connect(release)
	button.MouseLeave:Connect(release)

	connectButtonColors(button)
end

-- Colors a button, and keeps the colors of its other states in its attributes
function setButtonColors(button: any, label: any, background: Enum.StudioStyleGuideColor, text: Enum.StudioStyleGuideColor): ()
	for _, state in {"", "Hover", "Pressed", "Selected"} do
		const modifier = (Enum.StudioStyleGuideModifier :: any)[if state == "" then "Default" else state]
		button:SetAttribute("Background" .. state, theme:GetColor(background, modifier))
		button:SetAttribute("Text" .. state, theme:GetColor(text, modifier))
	end
	button.BackgroundColor3 = button:GetAttribute("Background")
	label.TextColor3 = button:GetAttribute("Text")
end

function setConnectTheme(): ()
	if connecting or connected then
		setButtonColors(connect, connect, Enum.StudioStyleGuideColor.DialogButton, Enum.StudioStyleGuideColor.DialogButtonText)
	else
		setButtonColors(connect, connect, Enum.StudioStyleGuideColor.DialogMainButton, Enum.StudioStyleGuideColor.DialogMainButtonText)
	end
	connect.Frame.UIStroke.Color = connect:GetAttribute("Text")
end

function setTheme(): ()
	-- Main Widget
	const actions = widgetFrame.TopBar.Actions
	actions.BackgroundColor3 = theme:GetColor(Enum.StudioStyleGuideColor.InputFieldBackground)
	actions:SetAttribute("Border", theme:GetColor(Enum.StudioStyleGuideColor.InputFieldBorder))
	actions:SetAttribute("BorderHover", theme:GetColor(Enum.StudioStyleGuideColor.InputFieldBorder, Enum.StudioStyleGuideModifier.Hover))
	actions:SetAttribute("BorderSelected", theme:GetColor(Enum.StudioStyleGuideColor.InputFieldBorder, Enum.StudioStyleGuideModifier.Selected))
	actions.UIStroke.Color = actions:GetAttribute("Border")
	portTextBox.PlaceholderColor3 = theme:GetColor(Enum.StudioStyleGuideColor.MainText, Enum.StudioStyleGuideModifier.Disabled)
	portTextBox.TextColor3 = theme:GetColor(Enum.StudioStyleGuideColor.MainText)
	widgetFrame.TopBar.Title.Version.TextColor3 = theme:GetColor(Enum.StudioStyleGuideColor.MainText, Enum.StudioStyleGuideModifier.Disabled)
	connect.UIStroke.Color = theme:GetColor(Enum.StudioStyleGuideColor.DialogButtonBorder)
	setConnectTheme()

	-- Unsaved Files
	const item = script.UnsavedFileListItem
	widgetFrame.TextLabel.TextColor3 = theme:GetColor(Enum.StudioStyleGuideColor.MainText, Enum.StudioStyleGuideModifier.Disabled)
	setButtonColors(item.SelectButton, item.SelectButton.TextLabel, Enum.StudioStyleGuideColor.Item, Enum.StudioStyleGuideColor.ButtonText)
	setButtonColors(item.IgnoreButton, item.IgnoreButton, Enum.StudioStyleGuideColor.DialogButton, Enum.StudioStyleGuideColor.DialogButtonText)
	setButtonColors(item.RevertButton, item.RevertButton, Enum.StudioStyleGuideColor.DialogButton, Enum.StudioStyleGuideColor.DialogButtonText)
	setButtonColors(item.SaveButton, item.SaveButton, Enum.StudioStyleGuideColor.DialogMainButton, Enum.StudioStyleGuideColor.DialogMainButtonText)
	for _, button in {item.IgnoreButton, item.RevertButton, item.SaveButton} do
		button.UIStroke.Color = theme:GetColor(Enum.StudioStyleGuideColor.DialogButtonBorder)
	end

	for _, fileEntry in fileEntries do
		fileEntry:Destroy()
	end
	table.clear(fileEntries)
	updateChangedFilesUI()
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Text of scripts
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Mixes a text into two 32-bit numbers, over little-endian words and then the bytes left at the end. Matches hashWords in hash.js.
function hashWords(source: string): (number, number)
	const length = #source
	const data = buffer.fromstring(source)
	local h1, h2 = 0x811C9DC5, 0x9E3779B1
	const words = length // 4
	for index = 0, length - 1 - (length % 4), 4 do
		const word = buffer.readu32(data, index)
		h1 = bit32.bxor(h1, word)
		h1 = ((h1 % 65536) * 0x01000193 + (((h1 // 65536) * 0x01000193) % 65536) * 65536) % 4294967296
		h2 = bit32.bxor(bit32.lrotate(h2, 5), word)
		h2 = ((h2 % 65536) * 0x85EBCA6B + (((h2 // 65536) * 0x85EBCA6B) % 65536) * 65536) % 4294967296
	end
	for index = words * 4, length - 1 do
		const byte = buffer.readu8(data, index)
		h1 = bit32.bxor(h1, byte)
		h1 = ((h1 % 65536) * 0x01000193 + (((h1 // 65536) * 0x01000193) % 65536) * 65536) % 4294967296
		h2 = bit32.bxor(bit32.lrotate(h2, 5), byte)
		h2 = ((h2 % 65536) * 0x85EBCA6B + (((h2 // 65536) * 0x85EBCA6B) % 65536) * 65536) % 4294967296
	end
	return h1, h2
end

-- Matches sourceHash in hash.js, which makes the hashes in the map
function sourceHash(source: string): string
	return string.format("%d:%08x:%08x", #source, hashWords(source))
end

-- The length is compared first, so most texts that differ are never hashed.
function hasHash(text: string, hash: string?): boolean
	return hash ~= nil and tonumber(string.match(hash, "^(%d+):")) == #text and sourceHash(text) == hash
end

-- The text of a script as the user sees it: an open editor is ahead of the Source property. Without carriage returns, like the files.
function textOf(container: any): string
	const text = if ScriptEditorService:FindScriptDocument(container) then ScriptEditorService:GetEditorSource(container) else container.Source
	return if string.find(text, "\r", 1, true) then (string.gsub(text, "\r", "")) else text
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Records: edits
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- How well a fingerprint tells that something in a model has changed: well, only together with the exact sum, or not at all
const SEEN = 0
const ROUNDED = 1
const UNSEEN = 2
const DERIVED = -1 -- it follows from another change, see sightOf

-- Whether this text holds nothing that would be lost if the script got a new one
function isClean(record: Record, text: string): boolean
	return hasHash(text, record.Hash) or hasHash(text, record.Clean) or hasHash(text, record.Incoming)
end

function setEdited(record: Record, edited: boolean): ()
	if record.Edited == edited then return end
	if edited and map and map.info.Debug then print("[Lync] - Modified synced object:", record.File or record.Path) end
	record.Edited = edited
	if record.Path then
		if edited and record.Hash then record.Hash = string.gsub(record.Hash, "^%-", "") end -- it stays, whoever else has a say in it
		noteSoon(record.Path)
	end
	updateChangedFilesUI()
end

-- Both sides changed. Only the user can say which one is right, so the version in Studio stays.
function addConflict(record: Record): ()
	if record.Conflict then return end
	record.Conflict = true
	note("Changed on disk, but also in Studio, so the version in Studio stays. Overwrite the file with it, or Revert to take the file", record.File :: string)
	updateChangedFilesUI()
end

-- Whether somebody has work in the object of this record that is in no file. An edit of a model is over when the model is again what it was, as far as its
-- fingerprint can tell. That one rounds numbers and only sees the name of an object that a property refers to, so then the exact sum has to agree as well. It is not
-- known when the place was opened after the edit. Then the last change has to come from undo or redo, which bring back exactly what was there.
function isEdited(record: Record, pause: (() -> ())?): boolean
	if next(taggedModels) then checkTags() end -- otherwise that happens twice a second, and not while Lync is busy
	checkRecorded(record, pause)
	if record.Edited and record.Unseen ~= UNSEEN and (record.Original or next(record.Known)) then
		const instance, edits = record.Instance, record.Edits
		const fingerprint, sum = fingerprintOf(instance, record.Type == "JsonModel", pause)
		const isBefore = fingerprint == record.Original and (record.Unseen == SEEN or sum == record.OriginalSum or record.IsUndone and not record.OriginalSum)
		if (isBefore or record.Known[fingerprint] == sum) and record.Instance == instance and record.Edits == edits then forgetEdit(record, fingerprint, sum) end
	end
	return record.Edited
end

-- What a model is like that nobody has edited. Nil when that has to be found out anew
function setFingerprint(record: Record, fingerprint: string?, sum: number?): ()
	record.Fingerprint = fingerprint
	if not fingerprint then return end
	record.Sum = sum
	if sum then record.Known[fingerprint] = sum end
end

-- Takes a model off the list that nobody has edited after all
function forgetEdit(record: Record, fingerprint: string?, sum: number?): ()
	record.Edits = 0
	setFingerprint(record, fingerprint, sum)
	setEdited(record, false)
	if record.Conflict then -- the file that was held back can come, but not while somebody may still want to redo
		record.Conflict = false
		applyAgain(record.Path, if os.clock() - lastHistoryStep < REDO_SECONDS then REDO_SECONDS else nil)
	end
	if incomplete[record.Path] then applyAgain(record.Path, if os.clock() - lastHistoryStep < REDO_SECONDS then REDO_SECONDS else nil) end
	if record.Orphan and removedPaths[record.Path] then removedPaths[record.Path] = os.clock() + REDO_SECONDS end -- it only was still here because of the edit
	if not fingerprint then scheduleCheck() end
end

-- Compares the text of a script instead of counting events, so it does not matter which change an event belongs to or when it comes
function checkScript(record: Record): ()
	if not record.Hash then return end -- its text is still on the way
	const success, text = pcall(textOf, record.Instance)
	if not success then return end
	if unchecked[record] then
		-- The place was opened again. What the user had ignored counts until now, so that the file comes again
		for _, hash in {record.Clean or false, record.Incoming or false} do
			if hash and hasHash(text, hash) then record.Hash = hash end
		end
		record.Clean, record.Incoming, unchecked[record] = nil, nil, nil
	end
	const edited = not timed("hashing", isClean, record, text)
	if edited and not record.Edited then record.EditedIn = frame end
	setEdited(record, edited)
	if not edited and record.Conflict then
		record.Conflict = false
		applyAgain(record.Path, REDO_SECONDS) -- the edit is gone, so the file that was held back can come. The script editor does not tell about its undo
	end
end

function rememberText(path: string, hash: string?): ()
	if not hash then return end
	fileTexts[path] = fileTexts[path] or {}
	fileTexts[path][hash] = true
end

-- When undo or redo brings a script back, it has the text again that it had when it went. That can be the one of an earlier version of its file, and then it is nobody's edit.
-- Save would write it over the present version.
function checkReturned(record: Record): ()
	if record.Type ~= "Lua" or not record.Hash or frame - record.MovedAt > QUIET_FRAMES or not record.Instance:IsDescendantOf(game) then return end
	if record.Edited and frame - record.EditedIn > QUIET_FRAMES then return end -- somebody had gone back to that text before
	const success, text = pcall(textOf, record.Instance)
	local hash: string? = nil
	for former in if success then fileTexts[record.Path] or {} else {} do
		if former ~= record.Hash and hasHash(text, former) then hash = former end -- of most scripts there is no other one, and then nothing has to be hashed
	end
	if not hash or isClean(record, text) then return end
	record.Hash, record.Clean, record.Incoming, record.Conflict = hash, nil, nil, false
	setEdited(record, false)
	noteSoon(record.Path)
	applyAgain(record.Path, REDO_SECONDS)
end

-- Something in a model changed. When a model leaves the game or comes back, for example with undo, Studio itself changes much in it, also what no comparison sees. So all that is only
-- compared. When it moves inside the game, Studio only changes what is in MOVED_BY_STUDIO (`isMoved`). Of that a comparison sees enough. When anything else changes in the same moment that a
-- comparison may not see, somebody has done both in one step.
function touch(record: Record, sight: number, isMoved: boolean?): ()
	const isBlind = sight ~= SEEN and not isMoved
	noteTouch(record)
	if sight == DERIVED or frame <= record.QuietUntil then
		return
	elseif frame - record.MovedAt <= QUIET_FRAMES and record.MovedAt ~= record.CameIn then
		const canCompare = record.Edited or record.Fingerprint ~= nil
		if frame - record.CrossedAt <= QUIET_FRAMES or canCompare and not isBlind then return compareAgain(record) end
	end
	countEdit(record, frame)
	if isBlind and record.Before then record.Before.IsBlind = true end
	if sight > record.Unseen then
		record.Unseen = sight
		noteSoon(record.Path)
	end
end

function noteTouch(record: Record): ()
	if record.TouchedIn ~= frame then record.TouchedBefore, record.TouchedIn = record.TouchedIn, frame end
end

const EDIT_FIELDS = {"Edits", "Original", "OriginalSum", "Unseen", "EditedIn", "ChangedIn", "ChangedAt", "HasTexts", "IsUndone", "Fingerprint", "Sum", "Hash", "Unclear"}

-- `at`: the frame in which the change was seen
function countEdit(record: Record, at: number): ()
	if at - record.ChangedIn > QUIET_FRAMES then
		const before: any = {At = at, Edited = record.Edited}
		for _, field in EDIT_FIELDS do before[field] = (record :: any)[field] end
		record.Before = before
	end
	record.Edits += 1
	if record.Edits == 1 then
		record.Original, record.OriginalSum, record.Unseen, record.EditedIn, record.HasTexts = record.Fingerprint, record.Sum, SEEN, at, false
	end
	record.ChangedIn, record.ChangedAt, record.IsUndone = at, os.clock(), false
	record.Fingerprint = nil
	if record.Unclear then record.Hash, record.Unclear = record.Unclear, nil end -- whatever it was before, now it is edited
	setEdited(record, true)
	if at - historyFrame > QUIET_FRAMES then lastHistoryStep = -math.huge end -- after a new change there is nothing left to redo
	restless[record] = true
	scheduleCheck()
end

-- Whether all changes that were seen on a model came together with it, so that they may be from Studio itself
function isEarly(record: Record): boolean
	return record.Edits > 0 and math.abs(record.ChangedIn - record.CameIn) <= QUIET_FRAMES
end

-- Whether all changes that were seen on a model came with the undo or redo in this frame
function isEditedByHistory(record: Record, stepFrame: number): boolean
	return record.Edits > 0 and math.abs(record.EditedIn - stepFrame) <= QUIET_FRAMES and math.abs(record.ChangedIn - stepFrame) <= QUIET_FRAMES
end

-- Looks at the models that undo or redo has changed, as soon as all of that has been reported, and before anybody can go on working. What they do to a step
-- of Lync is no edit. Any other of these models may be again what it was before somebody edited it.
function checkUndone(step: string): ()
	const stepFrame = historyFrame
	while frame <= stepFrame + QUIET_FRAMES do task.wait() end
	checkTags()
	const isOnlyLync = step == SYNC_STEP and math.abs(otherStepFrame - stepFrame) > 2 * QUIET_FRAMES -- otherwise nobody can tell which step changed what
	for _, record in records do
		if not record.Edited or not isModelFile(record) or math.abs(record.ChangedIn - stepFrame) > QUIET_FRAMES then continue end
		if isOnlyLync and record.IsAdjusted and isEditedByHistory(record, stepFrame) then
			forgetEdit(record, if record.Type == "JsonModel" then fingerprintOf(record.Instance, true) else nil)
		else
			record.IsUndone, record.ChangedAt = true, -math.huge
			restless[record] = true
		end
	end
	-- At once, because the next undo or redo can take the model away or edit it before anybody knows what this one has made of it
	const pause = newPause(BACKGROUND_SLICE_SECONDS)
	for _, record in table.clone(records) do
		const isTouched = math.abs(record.MovedAt - stepFrame) <= QUIET_FRAMES or math.abs(record.ChangedIn - stepFrame) <= QUIET_FRAMES
		const isKnown = record.Sum ~= nil or not unchecked[record] -- the others are compared with patience, because an update of Studio can have changed what a fingerprint is made of
		if isTouched and isKnown and (unchecked[record] or restless[record]) and records[record.Path] == record then isEdited(record, pause) end
	end
	scheduleCheck(UNDO_PAUSE_SECONDS)
end

-- Called before Lync changes something, so that the events of that do not count as an edit of the model the instance is or belongs to, or of one around that: when
-- something leaves an inner model, nobody can tell any more that it was in there
function expectEvents(instance: Instance): ()
	local above: Instance? = instance
	while above do
		if recordOf[above] then expectEventsOf(recordOf[above]) end
		above = above.Parent
	end
end

function expectEventsOf(record: Record): ()
	checkRecorded(record) -- while it still is what somebody may have made of it
	record.QuietUntil, record.IsAdjusted = frame + QUIET_FRAMES, true
	if isModelFile(record) and record.Fingerprint and not record.Edited and not unchecked[record] then -- what is not in the game has not been compared
		record.Fingerprint = nil
		noteSoon(record.Path)
		scheduleCheck()
	end
end

-- The same for everything that undo can take back, which is all but the text of scripts. With `inside` it also does not count as an edit of the
-- models in the instance, for a change that reaches down to them.
function expectChange(instance: Instance, inside: boolean?): ()
	changePlace()
	expectEvents(instance)
	if inside then
		for _, record in records do
			if record.Instance:IsDescendantOf(instance) then expectEventsOf(record) end
		end
	end
end

-- Counts a change before Lync makes it. Somebody else can end an undo step whenever Lync waits for something, and then that one has what Lync has changed so far. The
-- number is a part of the place, so undo and redo take it back and forth together with the changes that it stands for.
function changePlace(): ()
	if ownStep.Last < math.huge then beginStep() end -- a file has come when Lync no longer waited for it
	placeChanged = true
	if not changeCount then return end
	lastChange += 1
	changeNow = lastChange
	changeCount.Value = lastChange
end

function beginStep(): ()
	ownStep.Last = math.min(ownStep.Last, lastChange) -- an error may have ended that one
	placeChanged = false
	ownStep = {First = lastChange + 1, Last = math.huge, Paths = {}}
	table.insert(ownSteps, ownStep)
end

-- What Lync has changed in the place becomes a step for undo
function finishStep(name: string): ()
	ownStep.Last = lastChange
	if not placeChanged then table.remove(ownSteps) end -- there is nothing in it that undo could take back
	if not placeChanged or IS_PLAYTEST_SERVER then return end
	placeChanged = false
	ChangeHistoryService:SetWaypoint(name)
	lastHistoryStep = -math.huge -- there is nothing left to redo
end

-- The entries that Lync had applied in what undo or redo has just taken back or forth, whoever has ended that step. Without the notes, or if undo leaves the number
-- alone, only the name of the step tells.
function pathsInHistoryStep(step: string): {[string]: true}
	const before = changeNow
	if changeCount then changeNow = changeCount.Value end
	const first, last = math.min(before, changeNow) + 1, math.max(before, changeNow)
	isNumberUndone = isNumberUndone or first <= last
	const isCounted = changeCount ~= nil and changeCount:IsDescendantOf(game) and (isNumberUndone or step ~= SYNC_STEP)
	const paths: {[string]: true} = {}
	for _, own in ownSteps do
		const isPart = if isCounted then first <= last and own.First <= last and own.Last >= first else step == SYNC_STEP
		for path in if isPart then own.Paths else {} do paths[path] = true end
	end
	return paths
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Records: connections
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- What Lync knows about an object that another file has put into this model, also when undo or redo has only just brought it back
function otherIn(model: Record, object: Instance): any
	const former = if recordOf[object] then nil else formerById[object:GetDebugId()]
	const isInside = former ~= nil and string.sub(former.Path, 1, #model.Path + 1) == model.Path .. "/"
	return recordOf[object] or (if isInside then former else nil)
end

-- Whether an object in a model belongs to the file of the model, or to nobody, and not to another file that the project puts into the model
function isPartOf(object: Instance, record: Record): boolean
	local above: Instance? = if record.Shared then object else nil
	while above and above ~= record.Instance do
		const other = otherIn(record, above)
		if other then return above ~= object and not isModelFile(other) end -- somebody has built it in a folder or script of the project
		above = above.Parent
	end
	return true
end

function attach(record: Record, instance: any): ()
	record.Instance, record.CameWith, record.IsAway = instance, nil, not instance:IsDescendantOf(game)
	record.Destroyed = false
	recordOf[instance] = record
	const connections = {}
	record.Connections = connections
	const function listen(signal: RBXScriptSignal, handler: (...any) -> ())
		table.insert(connections, signal:Connect(handler))
	end

	const function moved()
		countTag(record) -- it came or went before this move, so that is an edit
		if taggedModels[record] then compareAgain(record) end -- see tagChanged
		const isAway = not instance:IsDescendantOf(game)
		if isAway ~= record.IsAway then
			record.IsAway, record.CrossedAt = isAway, frame
			if isAway then
				record.LeftIn = frame
				if type(unchecked[record]) == "number" and unchecked[record] < frame then record.LeftUnclear = true end
				record.WasTouched = frame - (if record.TouchedIn == frame then record.TouchedBefore else record.TouchedIn) <= QUIET_FRAMES -- in the same frame that can be Studio itself
			else
				record.CameBack = frame
			end
		end
		const before = record.Before
		if before and (before.At == frame or not isAway) and (record.CrossedAt == frame or not before.IsBlind) and frame - before.At <= QUIET_FRAMES and before.At - record.CameIn > QUIET_FRAMES and (before.Fingerprint or before.Edits > 0) then
			-- What Studio changes on it by itself can also come just before this news, see touch
			record.Before = nil
			for _, field in EDIT_FIELDS do (record :: any)[field] = before[field] end
			setEdited(record, before.Edited)
			compareAgain(record)
		end
		record.MovedAt = frame
		displaced[record] = record
		lastMove = os.clock()
		if record.Edited then notePlace(record) end
		if record.IsNotedAway then noteSoon(record.Path) end -- it may be back, and the place can be saved at any moment
		if unchecked[record] then scheduleCheck() end
	end
	listen(instance.AncestryChanged, moved)
	listen(instance:GetPropertyChangedSignal("Name"), function()
		moved()
		for _, inside in recordsInside(record.Path) do -- nobody tells these that what they are in has another name
			if inside.Edited then notePlace(inside) end
			if inside.IsNotedAway then noteSoon(inside.Path) end
		end
	end)

	if record.Type == "Lua" then
		listen(instance:GetPropertyChangedSignal("Source"), function()
			checkScript(record)
		end)

	elseif record.Type == "JsonModel" then
		-- What is changed on the objects of the file belongs into the file, but what somebody builds between them is work
		listen(instance.DescendantAdded, function(descendant: Instance)
			if isPartOf(descendant, record) then touch(record, SEEN) end
		end)

	elseif record.Type == "Model" then
		-- Roblox passes the property name, so all objects of a class can share these closures, unless each has to be asked whose it is
		const function changed()
			touch(record, SEEN)
		end
		const handlers: {[string]: (property: string) -> ()} = {} -- By class
		const function propertyHandler(object: Instance): (property: string) -> ()
			const className = object.ClassName
			fingerprintPropertiesOf(object)
			handlers[className] = handlers[className] or function(property: string)
				if not SUPPRESSED_PROPERTIES[property] then touch(record, sightOf(className, property), MOVED_BY_STUDIO[property]) end
				if property == "Source" and record.Edits > 0 then record.HasTexts = true end
			end
			return handlers[className]
		end
		const function watchAttributes(object: Instance)
			listen(object.AttributeChanged, function(name: string)
				-- A fingerprint knows that an attribute with an object is there, but not which object that is
				if isPartOf(object, record) then touch(record, if typeof(object:GetAttribute(name)) == "InstanceHandle" then UNSEEN else SEEN) end
			end)
		end
		const function watchDescendant(descendant: any)
			if descendant:IsA("PackageLink") or MADE_BY_STUDIO[descendant.ClassName] then return end -- Studio looks up what is new about a package and writes it into its link
			local onChanged, onPropertyChanged = changed, propertyHandler(descendant)
			if record.Shared then
				const onOwnPropertyChanged = onPropertyChanged
				onChanged = function()
					if isPartOf(descendant, record) then changed() end
				end
				onPropertyChanged = function(property: string)
					if isPartOf(descendant, record) then onOwnPropertyChanged(property) end
				end
			end
			if descendant:IsA("ValueBase") then
				-- Not their Changed event: it passes the new value, but in Studio sometimes also the name of another property
				listen(descendant:GetPropertyChangedSignal("Value"), function()
					onPropertyChanged("Value")
				end)
				listen(descendant:GetPropertyChangedSignal("Name"), onChanged)
				listen(descendant:GetPropertyChangedSignal("Parent"), onChanged) -- it can move inside the model
			else
				listen(descendant.Changed, onPropertyChanged)
			end
			watchAttributes(descendant)
		end
		const onRootChanged = propertyHandler(instance)
		if instance:IsA("ValueBase") then
			listen(instance:GetPropertyChangedSignal("Value"), function()
				onRootChanged("Value")
			end)
		else
			listen(instance.Changed, function(property: string)
				-- Where the model is and what it is called is up to its file
				if property ~= "Parent" and property ~= "Name" then onRootChanged(property) end
			end)
		end
		watchAttributes(instance)
		for _, descendant in instance:GetDescendants() do
			watchDescendant(descendant)
		end
		listen(instance.DescendantAdded, function(descendant: Instance)
			if MADE_BY_STUDIO[descendant.ClassName] then return end
			if isPartOf(descendant, record) then touch(record, if record.Sum then ROUNDED else SEEN) end -- it can look like one that has gone, which only the sum tells
			watchDescendant(descendant)
		end)
		listen(instance.DescendantRemoving, function(descendant: Instance)
			if MADE_BY_STUDIO[descendant.ClassName] then return end
			if isPartOf(descendant, record) then touch(record, if record.Sum then ROUNDED else SEEN) end -- also when it was in a model in this one, because it has no parent any more
			leftModels[record] = os.clock()
		end)
		listen(instance.Destroying, function()
			record.Destroyed = true -- what it held goes with it, so there is nothing left to save
			moved()
			updateChangedFilesUI()
		end)
	end
end

function detach(record: Record): ()
	for _, connection in record.Connections do
		connection:Disconnect()
	end
	record.Connections = {}
	if recordOf[record.Instance] == record then recordOf[record.Instance] = nil end
end

function forget(record: Record): ()
	rememberState(record)
	detach(record)
	if records[record.Path] == record then records[record.Path] = nil end
	for _, list: any in {displaced, taggedModels, leftModels, carried, unchecked, restless} do
		list[record] = nil
	end
	if record.Edited then updateChangedFilesUI() end
	noteSoon(record.Path)
	if record.NotedAt then noteSoon(record.NotedAt) end
end

-- Watches a model anew without any other change to what is known about it
function rewatch(model: Record): ()
	detach(model)
	attach(model, model.Instance)
end

-- What was taken out of a model is still being watched. That ends when it has not come back after a moment, for example with undo.
function rewatchModels(): ()
	for record, at in leftModels do
		if os.clock() - at < SETTLE_SECONDS then continue end
		leftModels[record] = nil
		if records[record.Path] == record then rewatch(record) end
	end
end

-- Tells the models around an object that it belongs to another file, so that its changes do not count as theirs
function shareModelsAround(record: Record): ()
	for index = 3, #record.Names - 1 do
		const model = records[table.concat(record.Names, "/", 1, index)]
		if model and isModelFile(model) and not model.Shared then
			model.Shared = true
			if model.Type == "Model" then rewatch(model) end
		end
	end
end

-- Forgets an object that goes, and what is in it. What other files had put into a model comes back with the next version, and what somebody has
-- edited there moves into that. So does what nobody has compared with its file yet.
function forgetAll(instance: Instance): ()
	if recordOf[instance] then forget(recordOf[instance]) end
	for _, object in instance:GetDescendants() do
		const record = recordOf[object]
		if not record then continue end
		const entry = map.tree[record.Path]
		if entry and (isEdited(record) or record.Unclear or entry.Missing) then
			carried[record] = true
		else
			if record.Edited and not instance:IsDescendantOf(game) then note(GONE_WITH_MODEL, nameOf(record)) end
			forget(record)
		end
		applyAgain(record.Path)
	end
end

-- Lync no longer knows what this place holds, now or when it is opened again
function forgetPlace(): ()
	isPlaceKnown, hasSynced, openingTexts = false, false, nil
	notedGroups, pastedTerrain, keptFrom = nil, nil, nil
	table.clear(formerTerrains)
	const object = findManifestObject()
	if object then object:Destroy() end
	changeCount = nil

	for _, record in records do
		forget(record)
	end
	table.clear(unnoted)
	table.clear(formerStates)
	table.clear(formerById)
	table.clear(formerModels)
	table.clear(fileTexts)
	table.clear(lostTexts)
	formerSize = 0
	groupRecord.Edited, groupRecord.Conflict, groupRecord.Clean = false, false, nil
	table.clear(removedPaths)
	table.clear(failures)
	table.clear(references)
	updateChangedFilesUI()
end

-- One listener per tag for the whole session, however often it goes out of use and comes back
const listenedTags: {[string]: true} = {}
function listenTag(tag: string): ()
	if listenedTags[tag] then return end
	listenedTags[tag] = true
	CollectionService:GetInstanceAddedSignal(tag):Connect(tagChanged)
	CollectionService:GetInstanceRemovedSignal(tag):Connect(tagChanged)
end

-- The signals for tags also fire when a model leaves the game or comes into it, before or after the news of that. So then the model is compared, and the others are
-- counted as edits when no such news can come any more.
function tagChanged(instance: Instance): ()
	local above: Instance? = instance
	while above and not recordOf[above] do above = above.Parent end
	const record = if above then recordOf[above] else nil
	if not record or record.Type ~= "Model" then return end
	noteTouch(record)
	if frame <= record.QuietUntil then return end
	countTag(record)
	if frame - record.MovedAt > QUIET_FRAMES then taggedModels[record] = frame else compareAgain(record) end
end

-- Only its fingerprint can tell whether somebody has changed this model as well, or taken a change back
function compareAgain(record: Record): ()
	taggedModels[record] = nil
	if record.Edited then
		restless[record] = true
	elseif record.Fingerprint and type(unchecked[record]) ~= "number" then
		unchecked[record] = frame
	end
	scheduleCheck()
end

function checkTags(): ()
	for record in taggedModels do countTag(record) end
end

function countTag(record: Record): ()
	const at = taggedModels[record]
	if not at or frame - at <= QUIET_FRAMES then return end
	taggedModels[record] = nil
	countEdit(record, at)
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Records: places
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

function nameOf(record: Record): string
	return record.File or table.concat(record.Names, ".", 2)
end

function isInPlace(record: Record): boolean
	const names = record.Names
	local instance: Instance? = record.Instance
	for index = #names, 3, -1 do
		if not instance or instance.Name ~= names[index] then return false end
		instance = instance.Parent
	end
	return instance ~= nil and instance.Parent == game and instance.ClassName == names[2]
end

-- The child that stands for a path. Several can have the same name; then it is the one that Lync knows, now or from before, or else the first.
function childAt(parent: Instance, path: string, name: string): Instance?
	const record = records[path]
	if record and record.Instance.Parent == parent and record.Instance.Name == name then return record.Instance end
	for _, child in if formerStates[path] then parent:GetChildren() else {} do
		if child.Name == name and indexOfState(path, child) then return child end
	end
	return parent:FindFirstChild(name)
end

-- What is at a path in Studio right now
function instanceAt(names: {string}): Instance?
	const isService, service = pcall(game.GetService, game, names[2] :: any) -- somebody may have misspelled it
	local instance: Instance? = if isService then service else nil
	local path = "tree/" .. names[2]
	for index = 3, #names do
		if not instance then return nil end
		path ..= "/" .. names[index]
		instance = childAt(instance, path, names[index])
	end
	return instance
end

function isService(path: string): boolean
	return string.match(path, "^tree/[^/]+$") ~= nil
end

-- The path that an object would have in the tree. A slash in a name would divide that, so there is a \1 in its place
function pathOf(instance: Instance): string
	const names = {}
	local above = instance
	while above.Parent and above.Parent ~= game do
		table.insert(names, 1, (string.gsub(above.Name, "/", "\1")))
		above = above.Parent :: Instance
	end
	return `tree/{above.ClassName}/{table.concat(names, "/")}`
end

-- The names in such a path. What comes after a \0 only tells objects in the same place from each other, see linesAbout
function namesOf(path: string): {string}
	const names = string.split((string.gsub(path, "%z.*$", "")), "/")
	for index, name in names do names[index] = string.gsub(name, "\1", "/") end
	return names
end

function recordsInside(path: string): {Record}
	const found = {}
	const prefix = path .. "/"
	for otherPath, record in records do
		if string.sub(otherPath, 1, #prefix) == prefix then table.insert(found, record) end
	end
	return found
end

-- An object that sits in the place of a recorded one, pasted there or brought back by undo, stands for the file from then on. A model can be of
-- any class, and a script gets the right one when its file is applied.
function canStandFor(record: Record, instance: Instance): boolean
	return record.Type == "Model" or record.Type == "Lua" and instance:IsA("LuaSourceContainer") or instance.ClassName == record.Instance.ClassName
end

-- Keeps what is known about an object that goes, for the case that undo or redo brings it back
function rememberState(record: Record): any
	if not isPlaceKnown then return nil end
	const state: any = table.clone(record)
	state.Connections, state.IsUnchecked, state.Id = nil, unchecked[record], record.Instance:GetDebugId()
	state.WasReplaced = not record.Instance:IsDescendantOf(game) -- otherwise it stays there for another reason, for example as a part of another model
	if isModelFile(record) and frame - historyFrame <= QUIET_FRAMES and record.EditedIn >= record.LeftIn and isEditedByHistory(record, historyFrame) then
		-- Before an object goes with undo or redo, they also take back its settings
		state.Edited, state.Edits, state.Fingerprint, state.Sum = false, 0, record.Original, record.OriginalSum
	end
	const states = formerStates[record.Path] or {}
	formerStates[record.Path] = states
	table.insert(states, state)
	formerById[state.Id] = state
	if #states > MAX_FORMER then
		const oldest = table.remove(states, 1) :: any
		oldest.Instance, formerById[oldest.Id] = nil, nil -- the list of models has it as well
	end
	if not isModelFile(record) then return state end
	state.Size = #record.Instance:GetDescendants()
	formerSize += state.Size
	table.insert(formerModels, state)
	while formerSize > MAX_FORMER_SIZE and #formerModels > 1 do -- otherwise they would fill the memory in the course of a long day. Their IDs are enough to know them again
		const oldest = table.remove(formerModels, 1) :: any
		formerSize -= oldest.Size
		oldest.Instance = nil
	end
	return state
end

-- Where in `formerStates` it says what this object was, when it was in this place before
function indexOfState(path: string, instance: Instance): number?
	const states = formerStates[path] or {}
	const id = if #states > 0 then instance:GetDebugId() else nil
	for index = #states, 1, -1 do
		if states[index].Id == id then return index end
	end
	return nil
end

-- Whether an object that Lync has lost sight of holds nothing but what its file had said
function isAsBefore(instance: Instance, state: any): boolean
	if state.Edited then
		return false
	elseif isModelFile(state) then
		return not state.Fingerprint or fingerprintOf(instance, state.Type == "JsonModel", nil, if state.Shared then state.Path else nil) == state.Fingerprint
	end
	return #instance:GetChildren() == 0 and (state.Type ~= "Lua" or isClean(state, textOf(instance)))
end

-- Gives a record back what was known about its object when that went
function restoreState(record: Record, index: number): ()
	const state = table.remove(formerStates[record.Path], index) :: any
	formerById[state.Id] = nil
	for _, field in {"File", "Hash", "Clean", "Edits", "EditedIn", "Unseen", "HasTexts", "IsDamaged", "LeftIn", "WasTouched", "LeftUnclear", "IsAdjusted", "Fingerprint", "Sum", "Known", "Original", "OriginalSum", "Unclear"} do
		(record :: any)[field] = state[field]
	end
	unchecked[record] = state.IsUnchecked
	record.IsUnwatched = state.IsUnwatched or not state.WasReplaced
	if hasWrittenIn(state) then lostTexts[record.Path] = nil end
	if record.Type == "Lua" then
		checkScript(record)
		if state.Edited then record.EditedIn = state.EditedIn else checkReturned(record) end
		return
	end
	setEdited(record, state.Edited)
	if record.Edited then restless[record] = true else record.IsUndone = true end -- it can have gone before anybody looked whether there is an edit at all
	const entry = if map then map.tree[record.Path] else nil
	if record.Edited and entry and entry.Type == record.Type and entry.Hash ~= record.Hash then
		record.Conflict = true
		updateChangedFilesUI()
	end
	if record.Fingerprint and not record.Edited then unchecked[record] = unchecked[record] or true end -- somebody who goes on quickly may have repeated an edit in the same moment
	-- Redo damages some models, and Lync has not looked at this one before
	if record.Type == "Model" and not record.Edited and not record.Fingerprint and not record.Unclear then record.IsDamaged, record.Clean = true, true end
	if record.IsDamaged and entry and entry.Type == "Model" then incomplete[record.Path] = true end
	scheduleCheck()
end

-- What somebody has written in a script is in no undo step. When undo or redo takes a script away, that goes with it, and no step brings it back alone. So it goes into the
-- next script at this place.
function takeText(record: Record): ()
	const written = writtenTexts[record.Path]
	if not written or record.Type ~= "Lua" then return end
	writtenTexts[record.Path] = nil
	const success = pcall(function(): ()
		(record.Instance :: any).Source = written.Text
	end)
	if not success then return end
	record.Hash, record.Clean, record.Incoming = written.Hash, nil, nil
	checkScript(record)
end

-- Studio takes apart what undo or redo takes out of the game, object by object, and puts it together again when one of them brings it back. Until then nothing can be
-- done with such a model.
function isApart(record: Record): boolean
	return isModelFile(record) and frame - record.MovedAt <= QUIET_FRAMES and #record.Instance:GetChildren() == 0 and not record.Instance:IsDescendantOf(game)
end

-- Whether somebody has written something in a script of this model. When undo or redo takes the model away, only the opposite brings that back
function hasWrittenIn(record: any): boolean
	return record.Edited and record.HasTexts
end

-- Another object sits in the place of a recorded one. When undo or redo has brought it back, Lync knows what it is. So a former version of a model is just
-- that, and the version of the file comes again when nobody goes on with undo or redo.
function adopt(record: Record, instance: Instance, afterHistory: boolean): ()
	local written: {Text: string, Hash: string?}? = nil
	if afterHistory and record.Type == "Lua" then
		checkScript(record)
		const text = textOf(record.Instance)
		if record.Edited and not hasHash(text, record.CameWith) then written = {Text = text, Hash = record.Hash} end
	end
	const left, isWork, former, kind = rememberState(record), isWorkElsewhere(record), record.Instance, record.Type
	const index = indexOfState(record.Path, instance)
	const hasOwnWork = index ~= nil and formerStates[record.Path][index].Edited
	const other = recordOf[instance]
	if other then -- two objects have swapped their names, or this one has got the name of one that is gone
		displaced[other] = other
		updateChangedFilesUI()
	end
	detach(record)
	if index then
		const state = formerStates[record.Path][index]
		record.Type, record.Shared = state.Type, state.Shared -- it can come from a file of another kind
	end
	attach(record, instance)
	if isWork then leaveThere(former, kind, record.Path) end
	record.Told, record.Fingerprint, record.Sum, record.Known, record.EditedIn, record.CameIn = false, nil, nil, {}, -math.huge, -math.huge
	record.SteppedIn, record.LeftUnclear, record.IsUnwatched = -math.huge, nil, nil
	if afterHistory then record.MovedAt, record.CrossedAt, record.CameBack = frame, frame, frame end
	displaced[record], unchecked[record], taggedModels[record] = nil, nil, nil
	if afterHistory then record.ChangedIn = frame end

	if index then
		restoreState(record, index)
		if left and hasWrittenIn(left) then
			if afterHistory then note(UNDO_REMOVED_ORPHAN, nameOf(record)) end
		elseif afterHistory and not record.Edited then
			applyAgain(record.Path, REDO_SECONDS)
		end
	elseif record.Type == "Lua" then
		checkScript(record)
	elseif record.Type == "Model" or record.Type == "JsonModel" and not afterHistory then
		record.Edits += 1 -- nobody knows what it holds
		record.Original = nil
		setEdited(record, true)
	end
	if written and hasOwnWork then
		note(UNDO_REMOVED_ORPHAN, nameOf(record))
	elseif written then
		writtenTexts[record.Path] = written
		if left then left.Edited = false end -- its text goes on in another one
		if record.Type ~= "Lua" then note(UNDO_REMOVED_ORPHAN, nameOf(record)) end -- in ten seconds, if there is still a file for one by then
	elseif record.Type == "Lua" then
		writtenTexts[record.Path] = nil -- it has come back itself
	end
	if record.Type == "Lua" then record.CameWith = sourceHash(textOf(instance)) end
	takeText(record)
	noteSoon(record.Path)
	if not index then previousEntries[record.Path] = {Type = record.Type} end -- it still has none of the settings, so what comes back after Save has to be applied

	if #instance:GetChildren() > 0 then
		for _, inside in recordsInside(record.Path) do
			displaced[inside] = inside -- probably another one as well
		end
	end
end

-- Somebody can give one synced object the name of another one, and take that back. Until then both records have this object. It belongs to the one in whose place it
-- is, so this one takes it, and the other one goes back to what it had before.
function takeBack(record: Record): ()
	if string.find(record.Path, "%z") then return forget(record) end -- it had no file, see leaveThere. Now its object belongs to the file of the place that it is in
	const other = recordOf[record.Instance]
	if other then
		const wasHeldBack = other.Conflict
		detach(other)
		const states = formerStates[other.Path] or {}
		const before = if #states > 0 then states[#states] else nil
		const owner = if before and before.Instance then recordOf[before.Instance] else nil -- by now it can have the place of a third one, which would take it back again
		if before and before.Instance and not (owner and isInPlace(owner)) and not (before.Size and before.Size > 0 and #before.Instance:GetChildren() == 0) then -- see isApart
			adopt(other, before.Instance, false)
			other.Told, displaced[other] = true, other
		else
			forget(other)
		end
		if wasHeldBack and not (records[other.Path] == other and other.Edited) then -- its file changed in the meantime, and now that can come
			other.Conflict = false
			applyAgain(other.Path, if os.clock() - lastHistoryStep < REDO_SECONDS then REDO_SECONDS else nil)
		end
	end
	rewatch(record)
	if record.Type == "Lua" then
		checkScript(record)
	elseif record.Fingerprint and not record.Edited then
		unchecked[record] = true
		scheduleCheck()
	end
	updateChangedFilesUI()
	for _, inside in recordsInside(record.Path) do
		if recordOf[inside.Instance] ~= inside and isInPlace(inside) then takeBack(inside) end
	end
end

-- Somebody has given an object its place back by hand, and its file has changed in the meantime. That comes now, unless he has edited the object or ignored its file
function applyNewer(record: Record): ()
	const entry = if map then map.tree[record.Path] else nil
	if record.Edited or record.Clean or not record.Hash or not entry or entry.Hash == record.Hash then return end
	record.Conflict = false
	applyAgain(record.Path, if os.clock() - lastHistoryStep < REDO_SECONDS then REDO_SECONDS else nil)
end

-- The version that was here before a model that undo has taken away, when that is elsewhere in the game. Somebody had moved it, and undo has put it back there
function formerElsewhere(path: string): Instance?
	const states = formerStates[path] or {}
	for index = #states, 1, -1 do
		const instance = states[index].Instance
		if instance and states[index].WasReplaced and not recordOf[instance] and instance:IsDescendantOf(game) then return instance end
	end
	return nil
end

-- Looks whether the objects of these records are in their places, and warns about the ones that are not. Before the first sync that is nobody's
-- business: somebody may just work without Lync.
function checkPlaces(candidates: {[any]: Record}, afterHistory: boolean): ()
	const function tell(message: string, record: Record): ()
		if map then note(message, nameOf(record)) end
	end
	const list: {Record} = {}
	for _, record in candidates do
		table.insert(list, record)
	end
	table.sort(list, function(a, b) return a.Path < b.Path end) -- parents first
	const cameBack: {[Record]: true} = {}
	for _, record in list do
		if records[record.Path] ~= record or recordOf[record.Instance] == record or not isInPlace(record) then continue end
		cameBack[record] = true
		takeBack(record)
	end

	for _, record in list do
		if records[record.Path] ~= record then continue end
		if afterHistory then checkReturned(record) end -- also when the folder around it still is elsewhere, or has another name
		if record.Orphan and recordOf[record.Instance] ~= record then
			forget(record) -- its object has the place of a file again
			continue
		elseif isInPlace(record) then
			const wasAway = displaced[record] or cameBack[record]
			if record.IsNotedAway then noteSoon(record.Path) end
			displaced[record] = nil
			record.Told = false
			if wasAway then applyNewer(record) end
			continue
		elseif record.Orphan then
			displaced[record] = nil
			const isGone = not record.Instance:IsDescendantOf(game)
			if isGone and afterHistory and record.Edited then tell(UNDO_REMOVED_ORPHAN, record) end
			if isGone then forget(record) end
			continue
		end
		const other = instanceAt(record.Names)
		if other and (canStandFor(record, other) or indexOfState(record.Path, other)) then
			adopt(record, other, afterHistory)
			if afterHistory and record.Edited then tell(UNDO_REPLACED, record) end
			if not afterHistory then applyNewer(record) end
		elseif record.Destroyed then
			tell(NOT_IN_PLACE, record)
			forget(record)
		else
			const isLost = afterHistory and isApart(record)
			const former = if isLost then formerElsewhere(record.Path) else nil
			const hasLostText = isLost and hasWrittenIn(record)
			if former then adopt(record, former, true) elseif isLost then forget(record) end
			if former or not isLost then displaced[record] = record end
			if not record.Told or isLost then
				noteSoon(record.Path)
				record.Told = true
				const above = records[table.concat(record.Names, "/", 1, #record.Names - 1)]
				const isDue = afterHistory and failures[record.Path] ~= nil and not next(lostTexts) -- it comes back by itself in a moment
				if hasLostText then
					if not former then tell(UNDO_REMOVED_ORPHAN, record) end -- otherwise adopt has said it
				elseif not isDue and not (above and displaced[above]) then -- a folder stands for what is in it
					tell(if afterHistory then UNDO_REMOVED else NOT_IN_PLACE, record)
				end
			end
		end
	end
end

-- An object is back in its place that Lync has no record of any more, because its file is gone, because Lync was about to make it anew, or because it was away
-- with a folder around it when undo took away the version after it. Then everything that was known about it holds again.
function recognize(path: string): Record?
	if not formerStates[path] then return nil end
	const instance = instanceAt(namesOf(path))
	const index = if instance and not recordOf[instance] then indexOfState(path, instance) else nil
	if not index then return nil end
	const state = formerStates[path][index]
	const record = newRecord(path, {Type = state.Type, Path = state.File}, instance :: Instance, nil)
	record.Shared, record.MovedAt, record.CrossedAt, record.CameBack = state.Shared, frame, frame, frame
	watch(record)
	restoreState(record, index)
	noteSoon(path)
	return record
end

-- Undo and redo also take back what Lync did: they swap models, and remove or bring back whole files. Script text is not part of them. What the files say
-- comes back when nobody goes on with undo or redo for a while.
function afterHistoryStep(step: string): ()
	const goesAgainAt = os.clock() + REDO_SECONDS
	const paths = pathsInHistoryStep(step)
	lastHistoryStep, historyFrame = os.clock(), frame
	table.insert(historyFrames, frame)
	if #historyFrames > MAX_HISTORY_FRAMES then table.remove(historyFrames, 1) end
	if step ~= SYNC_STEP then
		otherStepFrame = frame
		for _, record in records do
			if record.TouchedIn == frame and record.MovedAt ~= frame then record.SteppedIn = frame end
		end
	end
	for _, failure in failures do
		if failure.At < math.huge then failure.At = math.max(failure.At, goesAgainAt) end
	end
	for path in if map then paths else {} do
		const record, entry = records[path], map.tree[path]
		-- What the files no longer say goes again, unless a model has come anew then and never had it
		if droppedSettings[path] and not previousEntries[path] and (entry or isService(path)) and not (record and isModelFile(record) and isInPlace(record)) then
			previousEntries[path] = withDropped(path)
			if not entry then removedPaths[path] = goesAgainAt end
		end
		if record and hasWrittenIn(record) and isApart(record) then lostTexts[path] = true end
		if entry and not (record and record.Edited and record.Type == "JsonModel") then applyAgain(path, REDO_SECONDS) end
	end
	checkPlaces(records, true)
	for path in formerStates do
		const record = if records[path] then nil else recognize(path)
		if record and map and map.tree[path] then
			applyAgain(path, REDO_SECONDS)
		elseif record and map then
			makeOrphan(record)
			removedPaths[path] = goesAgainAt
		end
	end
	for path in removedPaths do
		const instance = instanceAt(namesOf(path))
		const record = if instance then recordOf[instance] else nil
		if record and record.Orphan and not record.Edited then removedPaths[path] = goesAgainAt end -- it had only stayed because somebody had moved it
		if not instance or isService(path) or record then continue end
		note(UNDO_RETURNED, instance:GetFullName())
		removedPaths[path] = nil
	end
	printNotices()
	task.spawn(checkUndone, step)
	if step == SYNC_STEP then findFormerTerrain() end -- last, because it takes a moment
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Notes that Lync leaves in the place
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- A first sync may replace what Lync has put into this place before, but not what somebody has changed since. So Lync writes its records down in the
-- place, below a StringValue in ServerStorage, and makes them anew from that when the place is opened again. "Files" has a line for each of them, see lineOf.
-- What is new comes into "Recent", in the same moment in which it happens, because the place can be saved at any time. The last line about something counts.
-- The lines are comments in ModuleScripts. Undo takes back every other change in a place, but no text of a script.
-- Delete the StringValue, save and open the place again to have everything imported again.
const MANIFEST_NAME = "__lync_manifest"
const FILES_NAME = "Files" -- The next ones are "Files 2" and so on
const RECENT_NAME = "Recent"
const COUNTER_NAME = "Changes" -- See changePlace
const NOTES_TITLE = "return nil -- What Lync knows about this place. In rot13, so that a search through all scripts does not find these names.\n"
const SCRIPT_MAX_CHARS = 190000 -- Studio takes no longer text for a script than 200,000
const RECENT_MAX_CHARS = 20000

-- What lines are about, apart from paths
const GROUPS = "Groups" -- The collision groups of the file that those of this place are based on
const TERRAIN = "Terrain" -- Which region file was pasted last, and what the terrain was right after that, see PastedTerrain
const SCHEME = "Scheme" -- How the fingerprints were made

-- What a line says about a model, unless it has the fingerprint
const EDITED = "edited"
const UNCLEAR = "?" -- Nobody has taken the fingerprint yet
const UNKNOWN_HASH = "unknown" -- Of the file version that an edit began with
const SIGHT_MARKS = {[SEEN] = "", [ROUNDED] = "~", [UNSEEN] = "!"} -- In front of a fingerprint

function findManifestObject(): StringValue?
	const object = game:GetService("ServerStorage"):FindFirstChild(MANIFEST_NAME)
	return if object and object:IsA("StringValue") then object else nil
end

const ROT13: {[string]: string} = {}
for index = 0, 25 do
	for _, first in {string.byte("A"), string.byte("a")} do
		ROT13[string.char(first + index)] = string.char(first + (index + 13) % 26)
	end
end

-- Tabs and line breaks separate the parts of the notes, so in a name they look like \09
function escaped(name: string): string
	return (string.gsub(name, "[%c\\]", function(character: string): string
		return string.format("\\%02x", string.byte(character))
	end))
end

function unescaped(name: string): string
	return (string.gsub(name, "\\(%x%x)", function(code: string): string
		return string.char(tonumber(code, 16) :: number)
	end))
end

-- What a fingerprint looks at in objects of these classes. That of parts is read as numbers, see below, because there are so many of them. Everything that
-- people often set belongs in here: Lync cannot tell that somebody has changed something else without it.
const TEXT_PROPERTIES = {
	"FontFace", "LineHeight", "MaxVisibleGraphemes", "RichText", "Text", "TextColor3", "TextDirection", "TextScaled", "TextSize", "TextStrokeColor3",
	"TextStrokeTransparency", "TextTransparency", "TextTruncate", "TextWrapped", "TextXAlignment", "TextYAlignment"
}
const IMAGE_PROPERTIES = {
	"Image", "ImageColor3", "ImageRectOffset", "ImageRectSize", "ImageTransparency", "ResampleMode", "ScaleType", "SliceCenter", "SliceScale", "TileSize"
}
const FINGERPRINT_PROPERTIES = {
	Accessory = {"AccessoryType"};
	Accoutrement = {"AttachmentPoint"};
	AlignOrientation = {
		"AlignType", "CFrame", "MaxAngularVelocity", "MaxTorque", "Mode", "PrimaryAxisOnly", "ReactionTorqueEnabled", "Responsiveness", "RigidityEnabled"
	};
	AlignPosition = {
		"ApplyAtCenterOfMass", "ForceLimitMode", "ForceRelativeTo", "MaxAxesForce", "MaxForce", "MaxVelocity", "Mode", "Position", "ReactionForceEnabled",
		"Responsiveness", "RigidityEnabled"
	};
	AngularVelocity = {"AngularVelocity", "MaxTorque", "ReactionTorqueEnabled", "RelativeTo"};
	Animation = {"AnimationId"};
	AnimationConstraint = {"AngularDamping", "AngularStrength", "IsKinematic", "LinearDamping", "LinearStrength", "MaxForce", "MaxTorque"};
	Atmosphere = {"Color", "Decay", "Density", "Glare", "Haze", "Offset"};
	Attachment = {"CFrame", "Visible"};
	BallSocketConstraint = {
		"LimitsEnabled", "MaxFrictionTorque", "Radius", "Restitution", "TwistLimitsEnabled", "TwistLowerAngle", "TwistUpperAngle", "UpperAngle"
	};
	BackpackItem = {"TextureId"};
	BasePart = {"AudioCanCollide", "CollisionGroup", "CustomPhysicalProperties", "EnableFluidForces", "Locked", "MaterialVariant", "PivotOffset"};
	BaseScript = {"Enabled"};
	Beam = {
		"Attachment0", "Attachment1", "Brightness", "Color", "CurveSize0", "CurveSize1", "Enabled", "FaceCamera", "LightEmission", "LightInfluence", "Segments",
		"Texture", "TextureLength", "TextureMode", "TextureSpeed", "Transparency", "Width0", "Width1", "ZOffset"
	};
	BillboardGui = {
		"Active", "Adornee", "AlwaysOnTop", "Brightness", "ClipsDescendants", "DistanceLowerLimit", "DistanceUpperLimit", "ExtentsOffset", "ExtentsOffsetWorldSpace",
		"LightInfluence", "MaxDistance", "Size", "SizeOffset", "StudsOffset", "StudsOffsetWorldSpace"
	};
	BloomEffect = {"Intensity", "Size", "Threshold"};
	BlurEffect = {"Size"};
	BodyColors = {"HeadColor3", "LeftArmColor3", "LeftLegColor3", "RightArmColor3", "RightLegColor3", "TorsoColor3"};
	BodyPartDescription = {"AssetId", "BodyPart", "Color", "HeadShape"};
	Camera = {"CFrame", "FieldOfView"};
	CanvasGroup = {"GroupColor3", "GroupTransparency"};
	ClickDetector = {"CursorIcon", "MaxActivationDistance"};
	Clothing = {"Color3"};
	Clouds = {"Color", "Cover", "Density", "Enabled"};
	ColorCorrectionEffect = {"Brightness", "Contrast", "Saturation", "TintColor"};
	Constraint = {"Attachment0", "Attachment1", "Color", "Enabled", "Visible"};
	CylindricalConstraint = {
		"AngularActuatorType", "AngularLimitsEnabled", "AngularResponsiveness", "AngularRestitution", "AngularSpeed", "AngularVelocity", "InclinationAngle",
		"LowerAngle", "MotorMaxAngularAcceleration", "MotorMaxTorque", "RotationAxisVisible", "ServoMaxTorque", "SoftlockAngularServoUponReachingTarget",
		"TargetAngle", "UpperAngle"
	};
	DataModelMesh = {"Offset", "Scale", "VertexColor"};
	Decal = {
		"Color3", "Face", "MetalnessMapContent", "NormalMapContent", "ResampleMode", "Rotation", "RoughnessMapContent", "Texture", "Transparency", "UVOffset",
		"UVScale", "ZIndex"
	};
	DepthOfFieldEffect = {"FarIntensity", "FocusDistance", "InFocusRadius", "NearIntensity"};
	DragDetector = {
		"ApplyAtCenterOfMass", "DragFrame", "DragStyle", "Enabled", "MaxDragAngle", "MaxDragTranslation", "MaxForce", "MaxTorque", "MinDragAngle",
		"MinDragTranslation", "PermissionPolicy", "ReferenceInstance", "ResponseStyle", "Responsiveness", "RunLocally", "TrackballRadialPullFactor",
		"TrackballRollFactor"
	};
	FileMesh = {"MeshId", "TextureId"};
	Fire = {"Color", "Enabled", "Heat", "SecondaryColor", "Size", "TimeScale"};
	ForceField = {"Visible"};
	Frame = {"Style"};
	GuiButton = {"AutoButtonColor", "Modal", "Style"};
	GuiObject = {
		"Active", "AnchorPoint", "AutomaticSize", "BackgroundColor3", "BackgroundTransparency", "BorderColor3", "BorderMode", "BorderSizePixel", "ClipsDescendants",
		"Interactable", "LayoutOrder", "Position", "Rotation", "Selectable", "SelectionOrder", "Size", "SizeConstraint", "Visible", "ZIndex"
	};
	Highlight = {"Adornee", "DepthMode", "Enabled", "FillColor", "FillTransparency", "OutlineColor", "OutlineTransparency"};
	HingeConstraint = {
		"ActuatorType", "AngularResponsiveness", "AngularSpeed", "AngularVelocity", "LimitsEnabled", "LowerAngle", "MotorMaxAcceleration", "MotorMaxTorque", "Radius",
		"Restitution", "ServoMaxTorque", "SoftlockServoUponReachingTarget", "TargetAngle", "UpperAngle"
	};
	Humanoid = {
		"AutoRotate", "AutomaticScalingEnabled", "BreakJointsOnDeath", "DisplayDistanceType", "DisplayName", "EvaluateStateMachine", "HealthDisplayDistance",
		"HealthDisplayType", "HipHeight", "JumpHeight", "JumpPower", "MaxHealth", "MaxSlopeAngle", "NameDisplayDistance", "NameOcclusion", "RequiresNeck", "RigType",
		"UseJumpPower", "WalkSpeed"
	};
	HumanoidDescription = {
		"BodyTypeScale", "DepthScale", "Face", "GraphicTShirt", "Head", "HeadColor", "HeadScale", "HeightScale", "LeftArm", "LeftArmColor", "LeftLeg", "LeftLegColor",
		"Pants", "ProportionScale", "RightArm", "RightArmColor", "RightLeg", "RightLegColor", "Shirt", "Torso", "TorsoColor", "WidthScale"
	};
	ImageButton = {"HoverImage", "PressedImage", table.unpack(IMAGE_PROPERTIES)};
	ImageLabel = IMAGE_PROPERTIES;
	InputAction = {"DisplayName", "Enabled", "Type"};
	InputBinding = {
		"Backward", "ClampMagnitudeToOne", "Deadzone", "DisplayImage", "DisplayName", "Down", "Forward", "KeyCode", "Left", "PointerIndex", "PressedThreshold",
		"PrimaryModifier", "ReleasedThreshold", "ResponseCurve", "Right", "Scale", "SecondaryModifier", "Type", "UIButton", "UIModifier", "Up", "Vector2Scale",
		"Vector3Scale"
	};
	InputContext = {"Enabled", "Priority", "Sink"};
	JointInstance = {"C0", "C1", "Enabled", "Part0", "Part1"};
	Keyframe = {"Time"};
	KeyframeMarker = {"Value"};
	LayerCollector = {"Enabled", "ResetOnSpawn", "ZIndexBehavior"};
	Light = {"Brightness", "Color", "Enabled", "Shadows"};
	LineForce = {"ApplyAtCenterOfMass", "InverseSquareLaw", "Magnitude", "MaxForce", "ReactionForceEnabled"};
	LinearVelocity = {
		"ForceLimitMode", "ForceLimitsEnabled", "LineDirection", "LineVelocity", "MaxAxesForce", "MaxForce", "MaxPlanarAxesForce", "PlaneVelocity",
		"PrimaryTangentAxis", "ReactionForceEnabled", "RelativeTo", "SecondaryTangentAxis", "VectorVelocity", "VelocityConstraintMode"
	};
	LuaSourceContainer = {"Source"};
	MaterialVariant = {
		"AlphaMode", "BaseMaterial", "ColorMap", "CustomPhysicalProperties", "EmissiveStrength", "EmissiveTint", "MaterialPattern", "MetalnessMap", "NormalMap",
		"RoughnessMap", "StudsPerTile"
	};
	MeshPart = {"DoubleSided", "MeshId", "RenderFidelity", "TextureID"};
	Model = {"ModelStreamingMode", "PrimaryPart"};
	Motor = {"DesiredAngle", "MaxVelocity"};
	NoCollisionConstraint = {"Enabled", "Part0", "Part1"};
	NumberPose = {"Value"};
	Pants = {"PantsTemplate"};
	Part = {"Shape"};
	PartOperation = {"RenderFidelity", "SmoothingAngle", "UsePartColor"};
	ParticleEmitter = {
		"Acceleration", "Brightness", "Color", "Drag", "EmissionDirection", "Enabled", "FlipbookFramerate", "FlipbookLayout", "FlipbookMode",
		"FlipbookStartRandom", "Lifetime", "LightEmission", "LightInfluence", "LockedToPart", "Orientation", "Rate", "RotSpeed", "Rotation", "Shape",
		"ShapeInOut", "ShapePartial", "ShapeStyle", "Size", "Speed", "SpreadAngle", "Squash", "Texture", "TimeScale", "Transparency",
		"VelocityInheritance", "WindAffectsDrag", "ZOffset"
	};
	PathfindingLink = {"Attachment0", "Attachment1", "IsBidirectional", "Label"};
	PathfindingModifier = {"Label", "PassThrough"};
	PointLight = {"Range"};
	Pose = {"CFrame"};
	PoseBase = {"EasingDirection", "EasingStyle", "Weight"};
	PostEffect = {"Enabled"};
	ProximityPrompt = {
		"ActionText", "ClickablePrompt", "Enabled", "Exclusivity", "GamepadKeyCode", "HoldDuration", "KeyboardKeyCode", "MaxActivationDistance", "MaxIndicatorDistance",
		"ObjectText", "RequiresLineOfSight", "Style", "UIOffset"
	};
	RodConstraint = {"Length", "LimitAngle0", "LimitAngle1", "LimitsEnabled", "Thickness"};
	RopeConstraint = {
		"Length", "Restitution", "Thickness", "WinchEnabled", "WinchForce", "WinchResponsiveness", "WinchSpeed", "WinchTarget"
	};
	ScreenGui = {"ClipToDeviceSafeArea", "DisplayOrder", "IgnoreGuiInset", "ScreenInsets"};
	Script = {"RunContext"};
	ScrollingFrame = {
		"AutomaticCanvasSize", "BottomImage", "CanvasSize", "ElasticBehavior", "HorizontalScrollBarInset", "MidImage", "ScrollBarImageColor3",
		"ScrollBarImageTransparency", "ScrollBarThickness", "ScrollingDirection", "ScrollingEnabled", "TopImage", "VerticalScrollBarInset", "VerticalScrollBarPosition"
	};
	Seat = {"Disabled"};
	Shirt = {"ShirtTemplate"};
	ShirtGraphic = {"Color3", "Graphic"};
	Sky = {
		"CelestialBodiesShown", "MoonAngularSize", "MoonTextureId", "SkyboxBk", "SkyboxDn", "SkyboxFt", "SkyboxLf", "SkyboxOrientation", "SkyboxRt", "SkyboxUp",
		"StarCount", "SunAngularSize", "SunTextureId"
	};
	SlidingBallConstraint = {
		"ActuatorType", "LimitsEnabled", "LinearResponsiveness", "LowerLimit", "MotorMaxAcceleration", "MotorMaxForce", "Restitution", "ServoMaxForce", "Size",
		"SoftlockServoUponReachingTarget", "Speed", "TargetPosition", "UpperLimit", "Velocity"
	};
	Smoke = {"Color", "Enabled", "Opacity", "RiseVelocity", "Size", "TimeScale"};
	Sound = {
		"LoopRegion", "Looped", "PlayOnRemove", "PlaybackRegion", "PlaybackRegionsEnabled", "PlaybackSpeed", "Playing", "RollOffMaxDistance", "RollOffMinDistance",
		"RollOffMode", "SoundGroup", "SoundId", "Volume"
	};
	SoundGroup = {"Volume"};
	Sparkles = {"Enabled", "SparkleColor", "TimeScale"};
	SpawnLocation = {"AllowTeamChangeOnTouch", "Duration", "Enabled", "Neutral", "TeamColor"};
	SpecialMesh = {"MeshType"};
	SpotLight = {"Angle", "Face", "Range"};
	SpringConstraint = {
		"Coils", "Damping", "FreeLength", "LimitsEnabled", "MaxForce", "MaxLength", "MinLength", "Radius", "Stiffness", "Thickness"
	};
	SunRaysEffect = {"Intensity", "Spread"};
	SurfaceAppearance = {
		"AlphaMode", "Color", "ColorMap", "EmissiveMaskContent", "EmissiveStrength", "EmissiveTint", "MetalnessMap", "NormalMap", "ResampleMode", "RoughnessMap"
	};
	SurfaceGui = {
		"Active", "Adornee", "AlwaysOnTop", "Brightness", "CanvasSize", "ClipsDescendants", "Face", "LightInfluence", "MaxDistance", "PixelsPerStud", "SizingMode",
		"ToolPunchThroughDistance", "ZOffset"
	};
	SurfaceLight = {"Angle", "Face", "Range"};
	Team = {"AutoAssignable", "TeamColor"};
	TextBox = {"ClearTextOnFocus", "MultiLine", "PlaceholderColor3", "PlaceholderText", "TextEditable", table.unpack(TEXT_PROPERTIES)};
	TextButton = TEXT_PROPERTIES;
	TextLabel = TEXT_PROPERTIES;
	Texture = {"OffsetStudsU", "OffsetStudsV", "StudsPerTileU", "StudsPerTileV"};
	Tool = {"CanBeDropped", "Enabled", "Grip", "ManualActivationOnly", "RequiresHandle", "ToolTip"};
	Torque = {"RelativeTo", "Torque"};
	Trail = {
		"Attachment0", "Attachment1", "Brightness", "Color", "Enabled", "FaceCamera", "Lifetime", "LightEmission", "LightInfluence", "MaxLength", "MinLength", "Texture",
		"TextureLength", "TextureMode", "Transparency", "WidthScale"
	};
	TriangleMeshPart = {"CollisionFidelity", "FluidFidelity"};
	UIAspectRatioConstraint = {"AspectRatio", "AspectType", "DominantAxis"};
	UICorner = {"BottomLeftRadius", "BottomRightRadius", "CornerRadius", "TopLeftRadius", "TopRightRadius"};
	UIFlexItem = {"FlexMode", "GrowRatio", "ItemLineAlignment", "ShrinkRatio"};
	UIGradient = {"Color", "Enabled", "Offset", "Rotation", "Scale", "TileMode", "Transparency", "Type"};
	UIGridLayout = {"CellPadding", "CellSize", "FillDirectionMaxCells", "StartCorner"};
	UIGridStyleLayout = {"FillDirection", "HorizontalAlignment", "SortOrder", "VerticalAlignment"};
	UIListLayout = {"HorizontalFlex", "ItemLineAlignment", "Padding", "VerticalFlex", "Wraps"};
	UIPadding = {"PaddingBottom", "PaddingLeft", "PaddingRight", "PaddingTop"};
	UIPageLayout = {
		"Animated", "Circular", "EasingDirection", "EasingStyle", "GamepadInputEnabled", "Padding", "ScrollWheelInputEnabled", "TouchInputEnabled", "TweenTime"
	};
	UIScale = {"Scale"};
	UIShadow = {"BlurRadius", "Color", "Enabled", "Inset", "Mode", "Offset", "ShowBehindParent", "Spread", "Transparency", "ZIndex"};
	UISizeConstraint = {"MaxSize", "MinSize"};
	UIStroke = {
		"ApplyStrokeMode", "BorderOffset", "BorderStrokePosition", "Color", "Enabled", "LineJoinMode", "StrokeSizingMode", "Thickness", "Transparency", "ZIndex"
	};
	UITableLayout = {"FillEmptySpaceColumns", "FillEmptySpaceRows", "MajorAxis", "Padding"};
	UITextSizeConstraint = {"MaxTextSize", "MinTextSize"};
	UniversalConstraint = {"LimitsEnabled", "MaxAngle", "Radius", "Restitution"};
	ValueBase = {"Value"};
	VectorForce = {"ApplyAtCenterOfMass", "Force", "RelativeTo"};
	VehicleSeat = {"Disabled", "HeadsUpDisplay", "MaxSpeed", "Torque", "TurnSpeed"};
	ViewportFrame = {"Ambient", "ImageColor3", "ImageTransparency", "LightColor", "LightDirection"};
	WeldConstraint = {"Enabled", "Part0", "Part1"};
	WrapLayer = {"AutoSkin", "Enabled", "Order", "Puffiness"};
	WrapTarget = {"Stiffness"};
}
-- Other names of these settings, and what follows from them. Studio signals these as well when one of them changes
const SECOND_NAMES = {
	Active = {"Attachment0", "Part0"}, AnimationContent = {"AnimationId"}, AudioContent = {"SoundId"}, Axis = {"CFrame"},
	BackgroundColor = {"BackgroundColor3"}, BorderColor = {"BorderColor3"}, BottomImageContent = {"BottomImage"}, CollisionGroupReplicate = {"CollisionGroup"},
	Color3uint16 = {"Color"}, Color3uint8 = {"Color"}, ColorMap = {"Texture"}, ColorMapContent = {"ColorMap", "Texture"}, CoordinateFrame = {"CFrame"},
	CurrentAngle = {"DesiredAngle"}, CursorIconContent = {"CursorIcon"}, DiagonalFieldOfView = {"FieldOfView"}, Disabled = {"Enabled"}, Font = {"FontFace"},
	FontSize = {"TextSize"}, HeadColor = {"HeadColor3"}, HoverImageContent = {"HoverImage"}, ImageContent = {"Image"}, LeftArmColor = {"LeftArmColor3"},
	LeftLegColor = {"LeftLegColor3"}, LookAtPosition = {"CFrame"}, MaterialVariantSerialized = {"MaterialVariant"}, MaxAxisFieldOfView = {"FieldOfView"},
	MaxDistance = {"RollOffMaxDistance"}, MeshContent = {"MeshId"}, MetalnessMap = {"MetalnessMapContent"}, MetalnessMapContent = {"MetalnessMap"},
	MidImageContent = {"MidImage"}, MinDistance = {"RollOffMinDistance"}, MoonTextureContent = {"MoonTextureId"}, NormalMap = {"NormalMapContent"},
	NormalMapContent = {"NormalMap"}, PantsTemplateContent = {"PantsTemplate"}, Part0Internal = {"Part0"}, Part1Internal = {"Part1"}, Pitch = {"PlaybackSpeed"},
	PressedImageContent = {"PressedImage"}, PrimaryAxis = {"CFrame"}, RightArmColor = {"RightArmColor3"}, RightLegColor = {"RightLegColor3"},
	RoughnessMap = {"RoughnessMapContent"}, RoughnessMapContent = {"RoughnessMap"}, ScaleFactor = {"Scale"}, SecondaryAxis = {"CFrame"},
	ShirtTemplateContent = {"ShirtTemplate"}, SkyboxBackContent = {"SkyboxBk"}, SkyboxDownContent = {"SkyboxDn"}, SkyboxFrontContent = {"SkyboxFt"},
	SkyboxLeftContent = {"SkyboxLf"}, SkyboxRightContent = {"SkyboxRt"}, SkyboxUpContent = {"SkyboxUp"}, SunTextureContent = {"SunTextureId"},
	TextColor = {"TextColor3"}, TextWrap = {"TextWrapped"}, TextureContent = {"Graphic", "Texture", "TextureID", "TextureId"}, TopImageContent = {"TopImage"},
	TorsoColor = {"TorsoColor3"}, Transparency = {"BackgroundTransparency"}, WorldAxis = {"CFrame"}, WorldCFrame = {"CFrame"}, WorldOrientation = {"CFrame"},
	WorldPivotData = {"WorldPivot"}, WorldPosition = {"CFrame"}, WorldSecondaryAxis = {"CFrame"}, shape = {"Shape"}, size = {"Size"},
}
const PART_SWITCHES = {"Anchored", "CanCollide", "CanQuery", "CanTouch", "CastShadow", "Massless"}
const PART_SETTINGS = {"BrickColor", "Color", "Material", "Reflectance", "Transparency", table.unpack(PART_SWITCHES)}
const knownFingerprintProperties: {[string]: {string}} = {} -- By class, with inherited ones, and without what plugins cannot read

-- Tells the fingerprints of this version of Lync from those that another one has noted. The table above is part of it. Raise the number when fingerprintOf works
-- in another way.
function schemeOf(): string
	const parts = {"2"}
	for className, properties in FINGERPRINT_PROPERTIES do
		table.insert(parts, `{className} {table.concat(properties, " ")}`)
	end
	table.sort(parts)
	return sourceHash(table.concat(parts, "\n"))
end
const FINGERPRINT_SCHEME = schemeOf()

function readProperty(object: any, name: string): any
	return object[name]
end

function fingerprintPropertiesOf(object: any): {string}
	const known = knownFingerprintProperties[object.ClassName]
	if known then return known end
	const names = {}
	const seen: {[string]: number} = {Name = SEEN, Parent = SEEN}
	for className, properties in FINGERPRINT_PROPERTIES do
		if not object:IsA(className) then continue end
		for _, name in properties do
			const isReadable, value = pcall(readProperty, object, name)
			if not isReadable then continue end
			table.insert(names, name)
			seen[name] = if typeof(value) == "CFrame" or value == nil or typeof(value) == "Instance" then ROUNDED else SEEN
		end
	end
	if object:IsA("BasePart") then
		for _, name in PART_SETTINGS do seen[name] = SEEN end
	end
	if object:IsA("BasePart") or object:IsA("Attachment") then
		for _, name in {"CFrame", "Orientation", "Position", "Rotation", "Size"} do seen[name] = ROUNDED end
	elseif object:IsA("Model") then
		seen.WorldPivot, seen.Scale = ROUNDED, ROUNDED -- only the exact sum has them
	end
	for second, firsts in SECOND_NAMES do
		for _, first in firsts do seen[second] = seen[second] or seen[first] end
	end
	table.sort(names)
	knownFingerprintProperties[object.ClassName], seenProperties[object.ClassName] = names, seen
	return names
end

-- How well a fingerprint tells that this property has changed. Studio also signals properties that nobody can set, because they follow from something else. When a part
-- moves, for example, so does its AssemblyCenterOfMass, and that even when the part that has moved is in another model. So these are no edits.
function sightOf(className: string, property: string): number
	const seen = seenProperties[className]
	if not seen[property] then
		const _, message = pcall(function(): ()
			const new: any = Instance.new(className :: any)
			new[property] = new[property]
		end)
		seen[property] = if string.find(tostring(message), "read only", 1, true) then DERIVED else UNSEEN
	end
	return seen[property]
end

-- A rotation is rounded, because a build writes one that is almost straight as a straight one
function attributeTextOf(value: any): string
	if typeof(value) == "InstanceHandle" then return "" end
	if typeof(value) ~= "CFrame" then return tostring(value) end
	const look, up = value.LookVector * 1e5, value.UpVector * 1e5
	return string.format("%s %d %d %d %d %d %d", tostring(value.Position), math.round(look.X), math.round(look.Y), math.round(look.Z), math.round(up.X), math.round(up.Y), math.round(up.Z))
end

-- Without this, two changes could make up for each other in a sum of such numbers
function scattered(hash: number): number
	return (hashWords(tostring(hash)))
end

-- A number that becomes another one when somebody changes a model. It is made of the names, classes, attributes and tags of everything in it, of how
-- parts look and where they are, and of the properties above. That is not everything, but this runs over every model whenever a place is opened.
-- Numbers are rounded, because their last digits may change while a place is saved and opened. So may the order of objects, which does not matter. The second
-- result is made of the same numbers as they are and of which objects there are, to compare a model with itself.
-- With `onlyTree` it is just the tree of names and classes. With `path`, the place that the model has or gets, it is what the file of the model says about that: without
-- the settings that the project has for the model, and what the map puts into it counts as the work of other files even when it is not there yet.
-- The model can change during a `pause`, and then the result is worth nothing.
function fingerprintOf(model: Instance, onlyTree: boolean?, pause: (() -> ())?, path: string?): (string, number)
	const words: {[string]: number} = {}
	const function wordOf(text: string): number
		words[text] = words[text] or hashWords(text)
		return words[text]
	end
	local hash = 0
	const function mix(number: number): ()
		hash = bit32.lrotate(bit32.bxor(hash, math.round(number) % 4294967296), 5) * 5 % 4294967296
	end
	local exact, exactSum = 0, 0 -- of one object, and of all of them
	const function addExactly(vector: Vector3): ()
		exact = (exact * 3 + math.round((vector.X * 1.1 + vector.Y * 1.3 + vector.Z * 1.7) * 2 ^ 20)) % 2 ^ 50
	end
	const function mixVector(vector: Vector3): ()
		addExactly(vector)
		mix(vector.X * 64)
		mix(vector.Y * 64)
		mix(vector.Z * 64)
	end
	const function mixFrame(frame: CFrame): ()
		mixVector(frame.Position)
		mixVector(frame.LookVector)
		mixVector(frame.UpVector)
	end

	const itsRecord = recordOf[model]
	const ownPath = path or (if itsRecord then itsRecord.Path else nil)
	const ownName = if ownPath then string.match(ownPath, "[^/]+$") :: string else model.Name -- what the model is called is up to its file, also when somebody has renamed it

	-- `inside` is the sum for what is in the object, so that it matters where something is
	const settings: any = if path then settingsOf(path) else nil
	const function hashOf(object: any, childCount: number, inside: number): number
		local properties: any, attributes: any, tags: any = nil, nil, nil -- to leave out
		if settings and object == model then properties, attributes, tags = settings.Properties, settings.Attributes, settings.Tags end
		hash, exact = wordOf(object.ClassName), 0
		mix(wordOf(if object == model then ownName else object.Name))
		mix(childCount)
		mix(inside)
		if onlyTree then return scattered(hash) end

		for _, property in fingerprintPropertiesOf(object) do
			if properties and properties[property] ~= nil then continue end
			const value = object[property]
			if typeof(value) == "CFrame" then mixFrame(value) else mix(wordOf(tostring(if typeof(value) == "Content" then value.Uri else value))) end
			if typeof(value) == "Instance" then exact = (exact * 3 + hashWords(value:GetDebugId())) % 2 ^ 50 end -- another one can have the same name
		end
		if seenProperties[object.ClassName].CastShadow and not (properties and next(properties)) then -- a part
			const color = object.Color
			mixFrame(object.CFrame)
			mixVector(object.Size)
			mix(color.R * 255)
			mix(color.G * 255)
			mix(color.B * 255)
			mix(object.Transparency * 1024)
			mix(object.Reflectance * 1024)
			mix(object.Material.Value)
			local switches = 0
			for index, name in PART_SWITCHES do
				if object[name] then switches += 2 ^ index end
			end
			mix(switches)
		elseif object:IsA("Model") then
			-- Not in the hash: a pivot that nobody has set is in the center of all that is in the model, also of what other files have put there
			const pivot = object.WorldPivot
			addExactly(pivot.Position)
			addExactly(pivot.LookVector)
			addExactly(pivot.UpVector)
			addExactly(Vector3.new(object:GetScale()))
		end

		local labels = 0 -- they come in any order
		for name, value in object:GetAttributes() do
			if attributes and attributes[name] ~= nil then continue end
			labels += scattered(wordOf(`{name}={attributeTextOf(value)}`))
		end
		for _, tag in object:GetTags() do
			if not (tags and table.find(tags, tag)) then labels += scattered(wordOf(tag)) end
		end
		mix(labels)
		exactSum += hashWords(`{object:GetDebugId()} {exact}`) -- another object can look the same to this function
		return scattered(hash)
	end

	-- Without the objects that other files have made or taken over, but with what the model has inside of these
	const record = recordOf[model]
	const hasOthers = path ~= nil or record ~= nil and record.Shared
	const function sumOf(object: Instance, itsPath: string?, isOther: boolean): number
		local count, inside = 0, 0
		for _, child in object:GetChildren() do
			if MADE_BY_STUDIO[child.ClassName] then continue end
			const childPath = if itsPath then `{itsPath}/{child.Name}` else nil
			local other: any = if not hasOthers then nil elseif record then otherIn(record, child) else recordOf[child]
			if not other and childPath and map.tree[childPath] and childAt(object, childPath, child.Name) == child then other = map.tree[childPath] end
			if not other then count += 1 end
			if not other or not isModelFile(other) then inside += sumOf(child, childPath, other ~= nil) end
		end
		if pause then pause() end
		return if isOther then inside else hashOf(object, count, inside)
	end
	return string.format("%08x", sumOf(model, path, false) % 4294967296), exactSum
end

-- Whether the project says something about an object besides its file
function hasSettings(entry: any): boolean
	return (next(entry.Properties or {}) or next(entry.Attributes or {}) or next(entry.Tags or {})) ~= nil
end

-- What there is to note about an object, in one line with tabs: where it is, the type of its entry, its class and then
-- - for a script the hashes of the texts that are nobody's work: that of its file, one that the user chose to ignore, and one that is on its way
-- - for a model the hash of the file it has or was edited from. With a "-" in front it comes anew every time, because other files have a say in it
-- - for both and for JSON models "edited", or for the models a fingerprint, and the one before the edit, with a mark in front when that cannot tell whether the edit is gone
function lineOf(record: Record, path: string): string
	const line = `{escaped(path)}\t{record.Type}\t{record.Instance.ClassName}`
	const before = if record.Edited and record.Original then SIGHT_MARKS[record.Unseen] .. record.Original else ""
	if record.Type == "Lua" then
		const texts = {record.Hash or UNKNOWN_HASH}
		if record.Clean then table.insert(texts, record.Clean) end
		if record.Incoming then table.insert(texts, record.Incoming) end
		return `{line}\t{table.concat(texts, " ")}\t{if record.Edited then EDITED else ""}`
	elseif record.Type == "JsonModel" then
		return `{line}\t\t{if record.Edited then EDITED else record.Fingerprint or (fingerprintOf(record.Instance, true))}\t{before}`
	elseif record.Type == "Model" then
		const entry = if map then map.tree[record.Path] else nil
		local hash = if record.Clean and not record.Edited then UNKNOWN_HASH else record.Hash or record.Unclear or UNKNOWN_HASH -- an ignored one gives way in the next session
		if not record.Edited and (record.Shared or entry and hasSettings(entry)) and string.sub(hash, 1, 1) ~= "-" then hash = "-" .. hash end
		return `{line}\t{hash}\t{if record.Edited then EDITED else record.Fingerprint or UNCLEAR}\t{before}`
	end
	return line
end

-- The key for an object that is not in the place of its file. Several of them can be in one place, also from the same file, so it says which one it is as well.
function keyOf(instance: Instance, path: string): string
	local key = `{pathOf(instance)}\0{path}`
	while records[key] do key ..= "\0" end
	return key
end

-- The notes about a path, or one of the other keys. A line with nothing but the key says that there is nothing. When somebody has changed an object and also moved or
-- renamed it, a second line says where it is, because the next session has to know that it is somebody's work.
function linesAbout(key: string): {string}
	if key == GROUPS then
		return {if notedGroups then `{key}\t{HttpService:JSONEncode(notedGroups)}` else key}
	elseif key == TERRAIN then
		return {if pastedTerrain then `{key}\t{HttpService:JSONEncode(pastedTerrain)}` else key}
	elseif key == SCHEME then
		return {`{key}\t{FINGERPRINT_SCHEME}`}
	end
	const record = records[key]
	if not record then return {escaped(key)} end
	record.IsNotedAway = not isInPlace(record)
	if not record.IsNotedAway then
		record.NotedAt = nil
		return {lineOf(record, key)}
	end
	record.NotedAt = if isWorkElsewhere(record) then keyOf(record.Instance, key) else nil
	return if record.NotedAt then {escaped(key), lineOf(record, record.NotedAt)} else {escaped(key)}
end

-- Where notes go, if Lync keeps any here. In Team Create they belong to the person who syncs: to the Lync of the others, what that one changes in the place
-- they share looks like somebody's edit.
function notesObject(): StringValue?
	if not isPlaceKnown or IS_PLAYTEST_SERVER or isManagedLane() or isTeamCreateSession() and not (hasSynced or fullSync) then return nil end
	return findManifestObject()
end

function commentOf(line: string): string
	return `--{string.gsub(line, "%a", ROT13)}\n`
end

-- Notes how something is now, together with everything else that changes in this moment
function noteSoon(key: string): ()
	const isScheduled = next(unnoted) ~= nil
	unnoted[key] = true
	if records[key] and records[key].NotedAt then unnoted[records[key].NotedAt :: string] = true end -- it may be somewhere else now
	if isScheduled then return end
	task.defer(function(): ()
		const success, message = pcall(writeRecent)
		if not success then sayProblem(`Write the notes in this place: {tostring(message)}`, true) end
	end)
end

function writeRecent(): ()
	const keys = table.clone(unnoted)
	table.clear(unnoted)
	const object = notesObject()
	const recent: any = if object then object:FindFirstChild(RECENT_NAME) else nil
	if not recent then return end
	const former, present = {}, {}
	for key in keys do
		for _, line in linesAbout(key) do
			table.insert(if records[key] then present else former, commentOf(line)) -- the last line counts, so what is there comes after what is not
		end
	end
	const text = `{recent.Source}{table.concat(former)}{table.concat(present)}`
	if #text <= RECENT_MAX_CHARS or not areNotesRead then recent.Source = text else writeManifest(object :: StringValue) end -- not before all of them are read
end

-- After a first sync. When somebody deletes the notes later, they stay away until the next one.
function makeManifest(): ()
	const serverStorage = game:GetService("ServerStorage")
	local object = findManifestObject()
	if not object then
		if serverStorage:FindFirstChild(MANIFEST_NAME) then return end -- something else has the name
		const created = Instance.new("StringValue")
		created.Name = MANIFEST_NAME
		created.Parent = serverStorage
		object = created
	end
	lpcall("Write the notes in this place", true, writeManifest, object)

	const counter: any = object:FindFirstChild(COUNTER_NAME) or Instance.new("IntValue")
	counter.Name = COUNTER_NAME
	counter.Parent = object
	changeCount, lastChange, changeNow = counter, counter.Value, counter.Value
end

-- Writes all notes anew
function writeManifest(object: StringValue): ()
	const keys, comments = {GROUPS, TERRAIN, SCHEME}, {}
	for path in records do table.insert(keys, path) end
	for _, key in keys do
		for _, line in linesAbout(key) do
			if string.find(line, "\t", 1, true) then table.insert(comments, commentOf(line)) end -- otherwise there is nothing to say
		end
	end
	table.sort(comments) -- so that the same notes are the same text

	const function write(name: string, text: string): ()
		const part: any = object:FindFirstChild(name) or Instance.new("ModuleScript")
		if part.Parent and part.Source == text then return end
		part.Name = name
		part.Source = text
		part.Parent = object
	end
	local index, texts, size = 1, {NOTES_TITLE}, #NOTES_TITLE
	const function finishPart(): ()
		write(if index == 1 then FILES_NAME else `{FILES_NAME} {index}`, table.concat(texts))
		index, texts, size = index + 1, {NOTES_TITLE}, #NOTES_TITLE
	end
	for _, comment in comments do
		if size + #comment > SCRIPT_MAX_CHARS then finishPart() end
		table.insert(texts, comment)
		size += #comment
	end
	finishPart()
	-- One more is there before it is needed, because undo can take back that an object was made. For the same reason none of them goes
	repeat finishPart() until not object:FindFirstChild(`{FILES_NAME} {index}`)
	write(RECENT_NAME, NOTES_TITLE)
	object.Value = "" -- an earlier version had its list there
end

-- The next session has to know where an edited object is, or it would take it for one that has no file
function notePlace(record: Record): ()
	const place = if record.Instance:IsDescendantOf(game) then pathOf(record.Instance) else ""
	if place == (record.SeenAt or record.Path) then return end
	record.SeenAt = place
	noteSoon(record.Path)
end

-- Notes which texts are about to come to scripts. What the user has changed is not replaced, so it is left out.
function noteIncoming(paths: {string}): ()
	const pause = newPause()
	for _, path in paths do
		const entry, record = map.tree[path], records[path]
		if not entry or not record or record.Edited or record.Hash == entry.Hash then continue end
		if record.Type == "Lua" and entry.Type == "Lua" then
			record.Incoming = entry.Hash
			noteSoon(path)
		elseif record.Type == "Model" then
			checkRecorded(record, pause) -- here, because it takes long
		end
		pause()
	end
end

-- Reads the notes when the place is opened, and makes the records from them. So Lync sees what changes from then on. Whether the objects are still what
-- the notes say is looked at when that matters, see checkRecorded.
function readNotes(): ()
	const object = findManifestObject()
	if not object or object.Value ~= "" then return end -- text in it comes from an older version, which has changed things here since and left these notes alone
	const noted: {[string]: {string}} = {}
	const function read(name: string): boolean
		const part: any = object:FindFirstChild(name)
		if not part or not part:IsA("ModuleScript") then return false end
		for comment in string.gmatch(part.Source, "%-%-(%a[^\n]*)") do -- the title begins with a space
			const fields = string.split((string.gsub(comment, "%a", ROT13)), "\t")
			fields[1] = unescaped(fields[1])
			noted[fields[1]] = fields
		end
		return true
	end
	isPlaceKnown = read(FILES_NAME)
	if not isPlaceKnown then return end
	local index = 2
	while read(`{FILES_NAME} {index}`) do index += 1 end
	read(RECENT_NAME)

	const function valueOf(key: string): any
		const isGood, value = pcall(HttpService.JSONDecode, HttpService, if noted[key] then noted[key][2] else "null")
		noted[key] = nil
		return if isGood then value else nil
	end
	notedGroups, pastedTerrain = valueOf(GROUPS), valueOf(TERRAIN)
	const isSameScheme = noted[SCHEME] ~= nil and noted[SCHEME][2] == FINGERPRINT_SCHEME
	noted[SCHEME] = nil

	const paths = {}
	for path in noted do table.insert(paths, path) end
	table.sort(paths) -- a model before what other files have put into it
	const pause = newPause()
	const childrenOf: {[Instance]: {[string]: {Instance}}} = {} -- By their names
	for _, path in paths do
		if isManagedLane() then return end
		pcall(restoreRecord, noted[path], noted, isSameScheme, childrenOf) -- a line that makes no sense must not hide the others
		pause()
	end
end

-- Everything that is in a place, because several objects can have the same name
function allAt(names: {string}): {Instance}
	local found: {Instance} = {game:GetService(names[2] :: any)}
	for index = 3, #names do
		const inside = {}
		for _, object in found do
			for _, child in object:GetChildren() do
				if child.Name == names[index] then table.insert(inside, child) end
			end
		end
		found = inside
	end
	return found
end

-- Makes a record from a line of the notes, if the object is there
function restoreRecord(fields: {string}, noted: {[string]: {string}}, isSameScheme: boolean, childrenOf: {[Instance]: {[string]: {Instance}}}): ()
	const path, kind, class, hash, state, original = table.unpack(fields)
	const names = namesOf(path)
	const name = table.remove(names) :: string
	if not kind or records[path] or #names < 2 then return end
	const candidates = {}
	for _, parent in if string.find(path, "%z") then allAt(names) else {instanceAt(names)} do -- where somebody has put it, there can be several folders with one name
		if not childrenOf[parent] then
			const byName = {}
			for _, child in parent:GetChildren() do
				byName[child.Name] = byName[child.Name] or {}
				table.insert(byName[child.Name], child)
			end
			childrenOf[parent] = byName
		end
		for _, child in childrenOf[parent][name] or {} do
			if child.ClassName == class and not recordOf[child] then table.insert(candidates, child) end
		end
	end
	if #candidates == 0 then return end

	const record = newRecord(path, {Type = kind}, candidates[1])
	record.Edited = state == EDITED
	if kind == "Lua" then
		record.Hash, record.Clean, record.Incoming = table.unpack(string.split(hash, " "))
	elseif state == EDITED then
		record.Edits = 1
		const mark, before = string.match(original or "", "^([~!]?)(%x+)$")
		record.Original = if isSameScheme then before else nil
		record.Unseen = if not record.Original or mark == "!" then UNSEEN elseif mark == "~" then ROUNDED else SEEN
		record.OriginalSum = -1 -- nobody knows it, and no undo of this session can take back what was edited in an earlier one
		if record.Unseen == SEEN then restless[record] = true end -- the place may have been saved just when somebody had taken the edit back
		if kind == "Model" then record.Hash = hash end
	elseif kind == "Model" and (state == UNCLEAR or not isSameScheme) then
		record.Unclear = string.gsub(hash, "^%-", "")
	elseif isModelFile(record) then
		setFingerprint(record, state)
		if kind == "Model" then record.Hash = hash end
	end
	if #candidates > 1 then record.Instance = theRightOne(record, candidates, noted) end
	watch(record)
	if kind == "Lua" or record.Fingerprint then unchecked[record] = true end
end

-- Several objects have the name that the notes say. When the one that is meant was edited, it is one that is not what it was before that. Otherwise it still is. A folder
-- is known by what is in it.
function theRightOne(record: Record, candidates: {Instance}, noted: {[string]: {string}}): Instance
	const known = if record.Edited then record.Original else record.Fingerprint
	for _, object in candidates do
		const isUnedited = if record.Type == "Lua" then isClean(record, textOf(object)) elseif known then fingerprintOf(object, record.Type == "JsonModel") == known else false
		if isUnedited ~= record.Edited then return object end
	end
	local best, most = candidates[1], -1
	for _, object in candidates do
		local count = 0
		for _, child in object:GetChildren() do
			if noted[`{record.Path}/{child.Name}`] then count += 1 end
		end
		if count > most then best, most = object, count end
	end
	return best
end

-- Whether only Studio can have made this model another one than it was before undo or redo brought it back. Redo loses the PrimaryPart of a model, for example, and gives
-- figures a second joint. When there was another step in the next moment, and something in the model changed after it had come back, that may be an edit of the user. Without a sum nobody
-- has looked at the model in this session, so somebody may have edited it without Lync.
function isDamaged(record: Record): boolean
	const entry = if map then map.tree[record.Path] else nil
	if not entry or record.Type ~= "Model" or record.Orphan or not record.Sum or record.LeftUnclear or record.IsUnwatched then return false end
	if math.max(record.MovedAt, record.TouchedIn) - record.CameBack > QUIET_FRAMES then return false end -- since then it has moved, or something in it has changed
	local steps, stepsInFrame, stepsBefore, stepsLeaving = 0, 0, 0, 0
	for _, at in historyFrames do
		if math.abs(at - record.CameBack) <= QUIET_FRAMES then steps += 1 end
		if at == record.CameBack then stepsInFrame += 1 end
		if at == record.LeftIn then
			stepsLeaving += 1
		elseif math.abs(at - record.LeftIn) <= QUIET_FRAMES then
			stepsBefore += 1
		end
	end
	if stepsLeaving > 1 or stepsBefore > 0 and record.WasTouched then return false end -- one of them may have brought back an edit just before the model went
	return steps == 1 or stepsInFrame == 1 and record.TouchedIn <= record.CameBack
end

-- Compares the object of a record with what the notes say about it, if that has not been done yet. What is something else was changed when Lync was not
-- there. Models take long, so a `pause` is welcome. With `isPatient` a file has to agree as well, because an update of Studio can change what a
-- fingerprint is made of.
function checkRecorded(record: Record, pause: (() -> ())?, isPatient: boolean?): ()
	if not unchecked[record] then return end
	if record.Type == "Lua" then
		checkScript(record)
		unchecked[record] = nil
		return
	end

	const instance = record.Instance
	if not instance:IsDescendantOf(game) then return end -- there figures have no joints, for example. It is compared when it comes back
	const recorded = if record.Edits == 0 then record.Fingerprint else nil
	local present: string?, sum: number? = nil, nil
	if recorded then present, sum = fingerprintOf(instance, record.Type == "JsonModel", pause) end
	const isKnown = present ~= nil and present ~= recorded and record.Known[present] == sum -- undo has brought it back with other settings
	-- Studio itself changes last digits in a model that moves or comes back, but only in the frame of that step. When they change in another step right before or after it, that is an edit
	const isNextToMove = record.SteppedIn ~= record.MovedAt and math.abs(record.SteppedIn - record.MovedAt) <= QUIET_FRAMES
	const isInSum = present ~= nil and present == recorded and record.Type == "Model" and record.Sum ~= nil and sum ~= record.Sum and (record.IsUnwatched or isNextToMove)
	local isOther = present ~= recorded and not isKnown
	if isOther and recorded and record.Instance == instance and record.Edits == 0 and isDamaged(record) then
		unchecked[record] = nil
		record.Clean, record.IsDamaged, incomplete[record.Path] = true, true, true -- nobody's work, but not what the file has either
		setFingerprint(record, present, sum)
		noteSoon(record.Path)
		applyAgain(record.Path, REDO_SECONDS)
		return
	end
	if isOther and isPatient and record.Type == "Model" then
		if not connected then return end -- the next time, because nobody can ask the file now
		const entry = map.tree[record.Path]
		const isExport = if entry and entry.Hash == record.Hash then isExportOf(record.Path, record.Instance, nil, entry, true) else false
		if isExport == nil then return end
		if isExport then
			isOther = false
			record.Fingerprint = nil -- a new one is due
			scheduleCheck()
		end
	end
	if not unchecked[record] or record.Instance ~= instance then return end -- it has been compared during a pause, or undo has brought another one
	unchecked[record], record.LeftUnclear, record.IsUnwatched = nil, nil, nil
	if record.Edits > 0 then return end
	if isKnown then
		setFingerprint(record, present, sum)
		noteSoon(record.Path)
	elseif not isOther and not isInSum and record.Fingerprint then
		setFingerprint(record, present, sum)
	end
	if not isOther and not isInSum then return end
	record.Edits, record.Original, record.OriginalSum, record.Unseen, record.Fingerprint = 1, recorded, record.Sum, if isInSum then ROUNDED else SEEN, nil
	setEdited(record, true)
	if record.IsUndone then restless[record] = true end -- undo has brought it back, maybe with other settings
	if connected and (record.Orphan or isListed(record)) then note(if record.Orphan then NO_FILE_LEFT else STILL_UNSAVED, nameOf(record)) end
end

-- Whether a model is exactly what its file has
function isUntouched(record: Record): boolean
	return records[record.Path] == record and record.Type == "Model" and record.Hash ~= nil and record.Edits == 0 and not record.Orphan and isInPlace(record)
end

function takeFingerprints(models: {Record}): ()
	const pause = newPause(BACKGROUND_SLICE_SECONDS)
	for _, record in models do
		if not isUntouched(record) or unchecked[record] then continue end
		const instance, before, changedIn = record.Instance, record.QuietUntil, record.ChangedIn
		const fingerprint, sum = fingerprintOf(instance, false, pause)
		if record.Instance ~= instance or record.QuietUntil ~= before or record.ChangedIn ~= changedIn or taggedModels[record] then
			scheduleCheck() -- undo has brought another one, somebody or Lync has changed it, or a tag came or went and nobody has looked yet whose that is
		elseif isUntouched(record) then
			if record.Fingerprint ~= fingerprint then noteSoon(record.Path) end
			setFingerprint(record, fingerprint, sum)
		end
		checkRestless()
		pause()
	end
end

-- Compares models with what they were before somebody edited them, when nobody goes on with that
function checkRestless(): ()
	for record in table.clone(restless) do
		if os.clock() - record.ChangedAt < CHECK_SECONDS then
			scheduleCheck()
		else
			restless[record] = nil
			if records[record.Path] ~= record or not isEdited(record, newPause(BACKGROUND_SLICE_SECONDS)) then continue end
			const entry = if map then map.tree[record.Path] else nil
			if not entry or record.Type ~= "Model" or record.Hash ~= entry.Hash then continue end
			-- When it was edited before its fingerprint was taken, only the file can tell whether undo has brought back what was there, or whether there is an edit at all. Of a small
			-- one it can do so every time, because Lync may have taken the fingerprint too late
			const isUndoneAsFarAsSeen = record.IsUndone and (if record.Original then record.Unseen == SEEN and (entry.Size or math.huge) < SMALL_MODEL_BYTES else record.Unseen ~= UNSEEN)
			if not (isEarly(record) or isUndoneAsFarAsSeen or incomplete[record.Path] and record.Unseen == SEEN) then continue end
			const isExport = if connected then isExportOf(record.Path, record.Instance, record, entry, true) else nil
			if isExport then
				forgetEdit(record)
			elseif isExport == nil then
				restless[record] = true -- nobody can ask the file now
				if connected then scheduleCheck() end
			end
		end
	end
end

-- What Lync has to know about models takes long, so it is found out in the background
function checkModels(): ()
	if fullSync then return end -- it calls for this itself when it is done
	checkRestless()
	const new, rest = {}, {}
	for _, record in records do
		if not record.Fingerprint and isUntouched(record) then table.insert(new, record) end
	end
	takeFingerprints(new)
	-- Studio may change a model a little after it has come into the place, for example move parts that are joined, and no event tells. Such a model would look
	-- changed when the place is opened again
	if #new > 0 then task.delay(FINGERPRINT_CHECK_SECONDS, takeFingerprints, new) end

	if not hasSynced then return end
	for record in unchecked do table.insert(rest, record) end
	const pause = newPause(BACKGROUND_SLICE_SECONDS)
	for _, record in rest do
		checkRecorded(record, pause, true)
		checkRestless()
		pause()
	end
end

do
	local checkDue = math.huge
	local isChecking = false
	function scheduleCheck(seconds: number?): ()
		const due = os.clock() + (seconds or CHECK_SECONDS)
		if due >= checkDue then return end
		checkDue = due
		task.delay(due - os.clock(), function(): ()
			while isChecking do task.wait(UNDO_PAUSE_SECONDS) end
			if checkDue ~= due then return end -- another call wanted it sooner
			checkDue = math.huge
			isChecking = true
			lpcall("Look for changes in models", true, checkModels)
			isChecking = false
		end)
	end
end

-- Reads all scripts of a place without notes as soon as it is open, so that Lync knows which ones somebody works on before the first sync
function readScripts(): {[Instance]: string}
	const texts = {}
	const pause = newPause()
	for _, name in SCRIPT_SERVICES do
		const service = game:FindService(name)
		for _, object in if service then service:GetDescendants() else {} do
			if not object:IsA("LuaSourceContainer") then continue end
			const success, text = pcall(textOf, object)
			if success then texts[object] = text end
			pause()
		end
	end
	return texts
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Files from the server
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- What the current first sync has done so far, and the seconds it took
const syncStats: {[string]: number} = {}
function count(key: string, amount: number?): ()
	syncStats[key] = (syncStats[key] or 0) + (amount or 1)
end

const SCRIPT_TYPES = {Lua = true, JSON = true, YAML = true, TOML = true, Excel = true} -- What becomes the text of a script

-- Files waiting to be fetched together. Studio completes only a few dozen HttpService calls a second however small they are, so one
-- request per file made a first sync spend most of its time waiting on requests.
local sourceQueue: {any} = {}

-- The batches on their way. When one of them never ends, Lync goes on with a new table and leaves the old one to it.
type Transfer = {Workers: number, Running: number, Progress: number, Installing: {[string]: true}}
const function newTransfer(): Transfer
	return {Workers = 0, Running = 0, Progress = 0, Installing = {}}
end
local transfer = newTransfer()

-- One request for a list of files, each given as {path, data type}. Returns for each, in the same order, its Content and the Hash of that,
-- or false when the server could not send it. The response holds per file its length and both numbers of its hash (4 bytes each,
-- little-endian), then the contents. Raises an error when the request fails or its response ends early.
function fetchFiles(files: {{string}}): {any}
	const response = lyncRequest({Url = getHost(), Method = "POST", Headers = {Key = serverKey, Type = "SourceBatch"}, Body = HttpService:JSONEncode(files)})
	const body = buffer.fromstring(response.Body)
	const received: {any} = table.create(#files, false)
	local offset = 0
	const isComplete = pcall(function(): ()
		for index in files do
			const length = buffer.readu32(body, offset)
			offset += 4
			if length ~= BATCH_FILE_NOT_SENT then
				const content = buffer.create(length)
				buffer.copy(content, 0, body, offset + 8, length)
				received[index] = {
					Content = content;
					Hash = string.format("%d:%08x:%08x", length, buffer.readu32(body, offset), buffer.readu32(body, offset + 4));
				}
				offset += 8 + length
			end
		end
	end)
	if not isComplete then error("The answer of the Lync server is damaged", 0) end
	return received
end

-- Applies an entry again: in the same step, as soon as the files that are on their way have arrived, or with a `pause` after a later look at the server
function applyAgain(path: string, pause: number?): ()
	failures[path] = {At = os.clock() + (pause or 0), Pause = 1, Told = false, IsReady = pause == nil}
end

-- The same with everything that belongs into it
function applyAllAgain(path: string): ()
	const prefix = path .. "/"
	applyAgain(path)
	for inside in map.tree do
		if string.sub(inside, 1, #prefix) == prefix then applyAgain(inside) end
	end
end

-- The same for one that could not be applied. The pauses between the attempts grow, so that a file that is no good costs nothing.
-- Returns false when the user has heard of it.
function tryLater(path: string, maxPause: number?): boolean
	const failure = failures[path]
	const pause = if failure then math.min(failure.Pause * 2, maxPause or math.huge) else 1
	failures[path] = {At = os.clock() + pause, Pause = pause, Told = true, IsReady = false}
	return not (failure and failure.Told)
end

function installFile(item: any, file: any): ()
	if isManagedLane() then return end -- claimed while the file was on its way
	count(item.Data.Type .. " fetched")
	const current = transfer
	current.Installing[item.Data.Path] = true
	const success, message = pcall(item.Install, file.Content, file.Hash)
	current.Installing[item.Data.Path] = nil
	current.Progress += 1
	if not success and tryLater(item.Path) then printError(`{item.Data.Path}: {tostring(message)}`) end
	-- A file that has changed since the map comes again with the next look at the server, which knows what it has sent
end

-- Holds its slot through deserialization and installation, when both the response and the new instances are in memory. Returns the files that did
-- not come, also at a second attempt, and why. After the first one nobody has to hear of it, because the file may be gone already.
function processBatch(batch: {any}): ({string}, string?)
	const files = table.create(#batch)
	for index, item in batch do
		files[index] = {item.Data.Path, item.Data.Type}
	end
	local success, received: any = true, {batch[1].File}
	if not batch[1].File then
		const fetchStarted = os.clock()
		success, received = pcall(fetchFiles, files)
		count("fetch", os.clock() - fetchStarted)
		count("batches")
	end

	-- A refusal may be about one file only, so then each file is asked for alone. Without an answer that would not help.
	const isRefusal = not success and type(received) == "table"
	const missing: {string} = {}
	local reason: string? = if success then nil else tostring(received)
	local installing = 0
	for index, item in batch do
		const file = if success then received[index] else nil
		if file and SCRIPT_TYPES[item.Data.Type] then
			-- Studio takes a moment for each script, and may never finish one
			installing += 1
			task.spawn(function(): ()
				installFile(item, file)
				installing -= 1
			end)
		elseif file then
			installFile(item, file)
		elseif isRefusal and #batch > 1 then
			const others, itsReason = processBatch({item})
			table.move(others, 1, #others, #missing + 1, missing)
			reason = reason or itsReason
		elseif not failures[item.Path] then
			applyAgain(item.Path, 1)
		elseif tryLater(item.Path, MAX_RETRY_SECONDS) then
			table.insert(missing, item.Data.Path)
		end
	end
	while installing > 0 do task.wait() end
	return missing, reason
end

function flushSourceQueue(): ()
	const queued = sourceQueue
	sourceQueue = {}
	const function send(items: {any}): ()
		local current = transfer
		current.Workers += 1 -- counted at once, so the sync is never seen as idle while files are still waiting
		task.spawn(function(): ()
			while current.Running >= MAX_BATCH_WORKERS do
				task.wait()
				if current ~= transfer then -- Lync no longer waits for those before
					current = transfer
					current.Workers += 1
				end
			end
			current.Running += 1
			const success, missing: any, reason = pcall(processBatch, items)
			current.Running -= 1
			current.Workers -= 1
			if not success then
				printError(tostring(missing))
			elseif #missing > 0 then
				printError(`The server did not send {listNames(missing)}{if reason then ": " .. reason else ". The terminal in which Lync runs says why"}. Lync will ask again`)
			end
		end)
	end
	local batch, batchBytes = {}, 0
	for _, item in queued do
		const size = if item.File then math.huge else item.Data.Size or 0
		if #batch > 0 and (#batch >= BATCH_MAX_FILES or batchBytes + size > BATCH_MAX_BYTES) then
			send(batch)
			batch, batchBytes = {}, 0
		end
		table.insert(batch, item)
		batchBytes += size
	end
	if #batch > 0 then send(batch) end
end

-- Waits until every requested file is in place, or until nothing has happened for a long time
function waitForFiles(): ()
	task.wait() -- the queue is sent when the running code yields
	const current = transfer
	local progress, since = current.Progress, os.clock()
	while current.Workers > 0 do
		task.wait()
		if current.Progress ~= progress then
			progress, since = current.Progress, os.clock()
		elseif os.clock() - since > NO_PROGRESS_SECONDS then
			const stuck = {}
			for file in current.Installing do
				table.insert(stuck, file)
			end
			printError(`Studio does not finish {if #stuck > 0 then listNames(stuck) else "a request"}. Lync goes on without waiting for it`)
			transfer = newTransfer()
			waitForFiles() -- those that were waiting behind these move over
			return
		end
	end
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Host functions for the build functions
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Fetches a file for the map entry at `path` and calls `install` with its content and the hash of that. `data` names the file: its Path, its
-- Type, and its Size where that is known. Returns at once; everything requested before the running code next yields goes out together.
-- A file that does not arrive is reported here, and `install` is not called. `file` is what fetchFiles gave for it, when that is here already.
function requestFile(path: string, data: any, install: (content: buffer, hash: string?) -> (), file: any?): ()
	table.insert(sourceQueue, {Path = path, Data = data, Install = install, File = file})
	if #sourceQueue == 1 then task.defer(flushSourceQueue) end
end

function deserialize(file: string, content: buffer): {Instance}?
	const success, result = timed("loading", lpcall, `Deserialize "{file}"`, false, SerializationService.DeserializeInstancesAsync, SerializationService, content)
	return if success then result else nil
end

-- Gives a script a new text. `hash` is the one of that text when it is what the file holds. A recorded script that has been edited in the
-- meantime keeps its text, even when only the open editor knows about the edit.
function setScriptSourceLive(container: LuaSourceContainer, lua: string, hash: string?): ()
	const newContent = string.gsub(lua, "\r", "")
	local record: Record? = recordOf[container]
	if record and record.Type ~= "Lua" then record = nil end -- what comes from a data file cannot be saved, so there the file always wins
	const document = ScriptEditorService:FindScriptDocument(container)
	local cursorLine: number, cursorChar: number, anchorLine: number, anchorChar: number
	if document then
		cursorLine, cursorChar, anchorLine, anchorChar = document:GetSelection()
	end

	local edited = false
	ScriptEditorService:UpdateSourceAsync(container, function(oldContent: string): string?
		edited = record ~= nil and record.Hash ~= nil and oldContent ~= "" and not isClean(record, (string.gsub(oldContent, "\r", "")))
		return if edited then nil else newContent
	end)
	if record and record.Instance ~= container then return end -- that took a moment, and undo has brought back another one
	if record and edited then
		setEdited(record, true)
		if hash and record.Hash ~= hash then addConflict(record) end -- without a hash it is only the text that was here before
		return
	end

	if record then
		if hash then
			const text = textOf(container)
			record.Hash, record.Incoming, record.Conflict = hash, nil, false
			rememberText(record.Path, hash)
			record.Clean = if text == newContent then nil else sourceHash(text) -- in case Studio changes something about a text
			setEdited(record, false)
			noteSoon(record.Path)
		else
			checkScript(record)
		end
	end

	if document then
		pcall(function(): () -- the editor may have been closed
			const maxLine = document:GetLineCount()
			const maxCursorChar = document:GetLine(math.min(cursorLine, maxLine)):len() + 1
			const maxAnchorChar = document:GetLine(math.min(anchorLine, maxLine)):len() + 1
			document:ForceSetSelectionAsync(
				math.min(cursorLine, maxLine),
				math.min(cursorChar, maxCursorChar),
				math.min(anchorLine, maxLine),
				math.min(anchorChar, maxAnchorChar)
			)
		end)
	end
end

-- The build functions set everything the project defines through these, because `lync build` has to translate some of it. What is as it should
-- be already is left alone, so that a sync makes no undo step for nothing.
function setProperty(instance: any, name: string, value: any): ()
	const isReadable, current = pcall(function(): any
		return instance[name]
	end)
	const isRounded = type(value) == "number" and type(current) == "number" and current % 1 ~= 0 and current == Vector3.new(value).X -- most properties have 32 bits
	if isReadable and (current == value or isRounded) then return end
	expectChange(instance)
	instance[name] = value
	if isReadable and type(value) == "number" and instance[name] ~= value then
		table.insert(limitedNumbers, {Instance = instance, Name = name, Value = value})
	end
end

function setAttribute(instance: Instance, name: string, value: any): ()
	if instance:GetAttribute(name) == value then return end
	expectChange(instance)
	instance:SetAttribute(name, value)
end

function addTag(instance: Instance, tag: string): ()
	if instance:HasTag(tag) then return end
	expectChange(instance)
	instance:AddTag(tag)
end

function removeTag(instance: Instance, tag: string): ()
	if not instance:HasTag(tag) then return end
	expectChange(instance)
	instance:RemoveTag(tag)
end

-- Scales a model with everything in it. That happens after all other settings, because those are meant for the original size.
function setScale(model: Model, scale: any): ()
	if type(scale) ~= "number" or scale <= 0 then error("The scale has to be a number above 0", 0) end
	table.insert(scalesToSet, {Model = model, Scale = scale})
end

function scaleNow(model: Model, scale: number): ()
	if math.abs(model:GetScale() - scale) < 0.00001 then return end
	expectChange(model, true)
	model:ScaleTo(scale)
end

-- What comes from a file has its original size. So before something is put into models that the project scales, or changed in them, those get
-- their original size back, and are scaled again at the end.
function unscaleAbove(names: {string}): ()
	for index = 3, #names - 1 do
		const path = table.concat(names, "/", 1, index)
		const properties = map.tree[path] and map.tree[path].Properties
		if not properties or properties.Scale == nil then continue end
		const model: any = instanceAt(path:split("/"))
		if model and model:IsA("Model") and model:GetScale() ~= 1 then
			const before = model:GetScale()
			scaleNow(model, 1)
			const success, scale = pcall(eval, properties.Scale)
			setScale(model, if success then scale else before)
		end
	end
end

-- What makes a region of the project another one: its file, and how it is pasted
function regionOf(data: any): string
	return `{data.Stamp} {HttpService:JSONEncode(data.TerrainRegion)}`
end

-- Whoever clears the terrain after TERRAIN_KEPT wants the one of the file. Counting the cells of a large terrain can take a moment.
function checkTerrain(): ()
	if not keptFrom or os.clock() < nextTerrainCheck then return end
	const started = os.clock()
	if workspace.Terrain:CountCells() == 0 then
		keptFrom = nil
		applyAgain("tree/Workspace/Terrain")
	end
	nextTerrainCheck = os.clock() + math.max(1, 100 * (os.clock() - started))
end

-- Whether this region was pasted into the place before, now or in an earlier session, or has to stay out because somebody has edited the terrain
function hasSameRegion(path: string, data: any): boolean
	const before = previousEntries[path]
	if before and before.Stamp == data.Stamp and sameValue(before.TerrainRegion, data.TerrainRegion) then return true end
	return pastedTerrain ~= nil and pastedTerrain.Region == regionOf(data) or keptFrom == regionOf(data) and workspace.Terrain:CountCells() > 0
end

-- A hash of the voxels in a region. In its file they are by far the largest chunk. The others also hold IDs, which are new in every copy
function hashOfRegion(region: Instance): string
	const content = buffer.tostring(SerializationService:SerializeInstancesAsync({region}))
	local largest, offset = "", 33 -- behind the header
	while offset + 16 <= #content do
		const compressed, length = string.unpack("<I4I4", content, offset + 4)
		const size = if compressed == 0 then length else compressed
		if size > #largest then largest = string.sub(content, offset + 16, offset + 15 + size) end
		offset += 16 + size
	end
	return sourceHash(largest)
end

function hashOfTerrain(): string
	return hashOfRegion(workspace.Terrain:CopyRegion(workspace.Terrain.MaxExtents))
end

-- Notes that the terrain now is what the region file of this entry has. What it is like in this place is only known a moment later.
function setPastedTerrain(data: any, region: Instance): ()
	if pastedTerrain then table.insert(formerTerrains, pastedTerrain) end
	if #formerTerrains > MAX_FORMER then table.remove(formerTerrains, 1) end
	const pasted: PastedTerrain = {Region = regionOf(data), Content = "", Engine = ""}
	pastedTerrain, keptFrom = pasted, nil
	noteSoon(TERRAIN)
	pasted.Content, pasted.Cells = hashOfTerrain(), workspace.Terrain:CountCells()
	if pasted.Content == hashOfRegion(region) then pasted.Engine = version() end
	noteSoon(TERRAIN)
end

-- Undo can bring back a terrain that was here before. That is nobody's work, so the one of the project can come again.
function findFormerTerrain(): ()
	if #formerTerrains == 0 or workspace.Terrain:CountCells() == 0 then return end
	const content = hashOfTerrain()
	for index, former in formerTerrains do
		if former.Content ~= content or pastedTerrain and pastedTerrain.Content == content then continue end
		table.remove(formerTerrains, index)
		table.insert(formerTerrains, pastedTerrain :: PastedTerrain)
		pastedTerrain = former
		noteSoon(TERRAIN)
		return
	end
end

-- Puts a region of the project in the place of the terrain, unless somebody has edited that. Studio has no event for this, so it is compared with
-- what it was when Lync had pasted it.
function pasteTerrain(region: TerrainRegion, corner: Vector3int16, pasteEmptyCells: boolean, data: any): ()
	const file = data.TerrainRegion[1]
	if not IS_PLAYTEST_SERVER and workspace.Terrain:CountCells() > 0 then
		const present = hashOfTerrain()
		const isSame = present == hashOfRegion(region)
		local isEdited = isPlaceKnown
		if pastedTerrain and pastedTerrain.Engine == version() then
			isEdited = present ~= pastedTerrain.Content
		elseif pastedTerrain then
			isEdited = pastedTerrain.Cells ~= nil and workspace.Terrain:CountCells() ~= pastedTerrain.Cells
		end
		if isEdited and isSame then
			setPastedTerrain(data, region) -- it was exported to the file
			return
		elseif isEdited then
			keptFrom = regionOf(data)
			note(TERRAIN_KEPT, file)
			return
		elseif not pastedTerrain and not isSame then
			note(FILE_WINS, file)
		end
	end
	expectChange(workspace.Terrain)
	timed("terrain", function(): ()
		workspace.Terrain:Clear()
		workspace.Terrain:PasteRegion(region, corner, pasteEmptyCells)
	end)
	if not IS_PLAYTEST_SERVER then setPastedTerrain(data, region) end
end

-- Remembers a setting whose value is another object, or comes from one. `apply` sets it again, because that object may be replaced by the next
-- version of its file. `works` says whether it could be set.
function keepReference(instance: Instance, context: string, apply: () -> (), works: boolean): ()
	references[instance] = references[instance] or {}
	references[instance][context] = {Apply = apply, Works = works}
end

-- Sets what only works when everything else is set
function finishDetails(): ()
	for _, number in limitedNumbers do
		pcall(function(): ()
			number.Instance[number.Name] = number.Value
		end)
	end
	table.clear(limitedNumbers)

	for _, item in scalesToSet do
		lpcall(`Scale {item.Model:GetFullName()}`, false, scaleNow, item.Model, item.Scale)
	end
	table.clear(scalesToSet)

	for instance, itsReferences in references do
		if not instance:IsDescendantOf(game) then
			references[instance] = nil
			continue
		end
		for context, reference in itsReferences do
			-- When the other object goes, that is said once
			reference.Works = if reference.Works then lpcall(context, false, reference.Apply) else pcall(reference.Apply)
		end
	end
end

-- What the former version of an entry said about its instance, and this one does not: names of properties and attributes, and tags
function droppedDetails(path: string, data: any): ({string}, {string}, {string})
	const before = previousEntries[path] or {}
	const function namesLeftOut(old: any, new: any): {string}
		const names = {}
		for name in old or {} do
			if name ~= "Name" and name ~= "Parent" and (not new or new[name] == nil) then table.insert(names, name) end -- those two are never set
		end
		return names
	end
	const tags = {}
	for _, tag in before.Tags or {} do
		if not table.find(data.Tags or {}, tag) then table.insert(tags, tag) end
	end
	return namesLeftOut(before.Properties, data.Properties), namesLeftOut(before.Attributes, data.Attributes), tags
end

-- Remembers which settings an object loses now, because undo can bring them back. Returns whether there are any.
function rememberDropped(path: string, data: any): boolean
	const properties, attributes, tags = droppedDetails(path, data)
	if #properties + #attributes + #tags == 0 then return false end
	const dropped = droppedSettings[path] or {Properties = {}, Attributes = {}, Tags = {}}
	droppedSettings[path] = dropped
	for _, name in properties do dropped.Properties[name] = true end
	for _, name in attributes do dropped.Attributes[name] = true end
	for _, tag in tags do
		if not table.find(dropped.Tags, tag) then table.insert(dropped.Tags, tag) end
	end
	return true
end

-- An entry as it could have been before: with all settings that the object at its place has lost
function withDropped(path: string): any
	const entry = table.clone(map.tree[path] or {Type = "Instance"})
	const dropped = droppedSettings[path]
	entry.Stamp = nil -- the terrain can be another one as well
	entry.Tags = table.clone(entry.Tags or {})
	table.move(dropped.Tags, 1, #dropped.Tags, #entry.Tags + 1, entry.Tags)
	for _, kind in {"Properties", "Attributes"} do
		entry[kind] = table.clone(entry[kind] or {})
		for name in dropped[kind] do entry[kind][name] = true end
	end
	return entry
end

-- What a model may have from other files than its own. Somebody can have edited it when these lost a setting. Then it has that until it comes anew.
function settingsOf(path: string): any
	return if incomplete[path] and droppedSettings[path] then withDropped(path) else map.tree[path]
end

-- Takes that away again. A property gets the value that it has in a new instance.
function takeAwayDropped(path: string, instance: any, data: any): ()
	const properties, attributes, tags = droppedDetails(path, data)
	for _, name in properties do
		const isScale = name == "Scale" and instance:IsA("Model")
		if not isScale and not pcall(readProperty, instance, name) then continue end -- it was a mistake, or meant for another class
		lpcall(`Reset Property "{name}" of {instance:GetFullName()} ({settingsFile(data)})`, true, function(): ()
			if isScale then
				scaleNow(instance, 1)
			else
				expectChange(instance)
				instance:ResetPropertyToDefault(name)
			end
		end)
	end
	for _, name in attributes do
		setAttribute(instance, name, nil)
	end
	for _, tag in tags do
		removeTag(instance, tag)
	end
end

-- Reports an entry that could not be applied. It is tried again, because the reason may go away. With `isEarly` it probably will in a moment,
-- and the user hears of it only if it does not.
function fail(path: string, message: string, isEarly: boolean?): ()
	const failure = failures[path]
	if isEarly and (not failure or failure.At < math.huge) then -- otherwise this was the second attempt already
		applyAgain(path)
	elseif tryLater(path) then
		note(message, nameOfEntry(path, map.tree[path]))
	end
end

-- Runs a function and adds its time to the statistics of the first sync
function timed(key: string, func: (...any) -> ...any, ...: any): ...any
	const started = os.clock()
	const results = table.pack(func(...))
	count(key, os.clock() - started)
	return table.unpack(results, 1, results.n)
end

-- An object that was moved, renamed or deleted in Studio goes back to its place. When something else of its kind is there by now, that one
-- stands for the file.
function putBack(record: Record, parent: Instance): ()
	const instance, name = record.Instance, record.Names[#record.Names]
	const other = parent:FindFirstChild(name)
	const isCarried = carried[record]
	carried[record] = nil
	if other and isCarried then
		removeInstance(other) -- the new version of the model has something with this name, too
	elseif other then
		if canStandFor(record, other) then adopt(record, other, false) end
		return
	end
	shareModelsAround(record)
	expectChange(parent)
	expectChange(instance)
	const isBack = pcall(function(): ()
		instance.Name = name
		instance.Parent = parent
	end)
	const inside = recordsInside(record.Path)
	if not isBack then
		-- A destroyed object cannot come back, and neither can what was in it. All of that is made anew
		table.insert(inside, record)
		for _, gone in inside do
			if gone.Edited then note(DESTROYED, nameOf(gone)) end
			forget(gone)
			applyAgain(gone.Path)
		end
		return
	end
	for _, inner in inside do
		if not isInPlace(inner) then
			applyAgain(inner.Path) -- undo takes a folder apart
		elseif inner.Orphan and not inner.Edited then
			removeInstance(inner.Instance) -- its file was deleted while the folder was away
		end
	end
	for path in map.tree do
		const isInside = string.sub(path, 1, #record.Path + 1) == record.Path .. "/"
		if isInside and not records[path] and not failures[path] then applyAgain(path) end -- a model that redo has taken out has no record any more
	end
	noteSoon(record.Path)
end

-- Whether an object could be saved to the file of an entry
function canBeSavedTo(instance: Instance, data: any): boolean
	return data.Type == "Model" or data.Type == "Lua" and instance:IsA("LuaSourceContainer")
end

-- Whether somebody made this object, or put it in the place of an entry. Lync has a record of everything else, except what came with a model, and what is in a
-- place that it has never synced. There the files win, but not over what somebody has typed since the place was opened. A script without text is nobody's work.
function isHandMade(instance: Instance): boolean
	if IS_PLAYTEST_SERVER or recordOf[instance] then return false end
	local isTyped = false
	if instance:IsA("LuaSourceContainer") then
		const success, text = pcall(textOf, instance)
		if success and text == "" then return false end
		isTyped = not success or openingTexts ~= nil and openingTexts[instance] ~= text
	end
	local above: Instance? = instance.Parent
	while above do
		if recordOf[above] and isModelFile(recordOf[above]) then return isEdited(recordOf[above]) end
		above = above.Parent
	end
	return isPlaceKnown or isTyped
end

-- Whether the entry would take work away for good if it got this place, because its file cannot take that over: only a script or model can be
-- saved, undo does not know script text, and a model takes nothing over from the object before it.
function isInTheWay(instance: Instance, data: any): boolean
	if data.Missing then return false end -- nobody knows yet what gets this place
	const record = recordOf[instance]
	if record and record.Type ~= data.Type and record.Type == "Lua" then checkScript(record) end -- somebody may be typing in it right now
	if record then return record.Type ~= data.Type and isEdited(record) end
	const isTaken = data.Type == "JsonModel" or instance:IsA("LuaSourceContainer")
		or data.Type == "PlainText" and instance:IsA("StringValue") or data.Type == "Localization" and instance:IsA("LocalizationTable")
	return isTaken and not canBeSavedTo(instance, data) and isHandMade(instance)
end

-- Gives an object with work that no file can take over another name, so that its place is free. It stays until somebody deletes it.
function setAside(instance: Instance): ()
	forgetAll(instance)
	expectChange(instance)
	const parent, name = instance.Parent :: Instance, instance.Name
	local number = 1
	repeat
		instance.Name = `{name} (unsaved{if number > 1 then " " .. number else ""})`
		number += 1
	until parent:FindFirstChild(instance.Name) == instance
	note(SET_ASIDE, instance:GetFullName())

	const record = addRecord(pathOf(instance), {Type = if instance:IsA("LuaSourceContainer") then "Lua" else "Model"}, instance, UNKNOWN_HASH)
	record.Edits = 1
	setEdited(record, true)
	makeOrphan(record)
end

-- Whether somebody has changed the object of a file and taken it elsewhere
function isWorkElsewhere(record: Record): boolean
	return record.Edited and recordOf[record.Instance] == record and record.Instance:IsDescendantOf(game) and not isInPlace(record)
end

-- Something else gets the place of such an object, or its file. It stays where it is, as work that has no file
function leaveThere(instance: Instance, kind: string, path: string): ()
	const record = addRecord(keyOf(instance, path), {Type = kind}, instance, UNKNOWN_HASH)
	record.Edits = 1
	setEdited(record, true)
	makeOrphan(record)
end

-- Finds the object that stands for an entry, and brings what Lync knows in line with that: the path decides which file an object belongs to
function findInstance(path: string, parent: Instance, data: any): Instance?
	const name = path:match("[^/]+$") :: string
	const record = records[path]
	if record and not isInPlace(record) then
		const isTaken = recordOf[record.Instance] ~= record -- it has the place of another file now, and belongs to that
		if record.Orphan or isTaken or record.Type ~= data.Type and not data.Missing then
			-- Another kind of file has its place now. Where it was moved to in Studio, there it can stay
			if record.Edited and not record.Orphan and not isTaken then note(NO_FILE_LEFT, nameOf(record)) end
			const isWork, former, kind = isWorkElsewhere(record), record.Instance, record.Type
			forget(record)
			if isWork then leaveThere(former, kind, path) end
			if isTaken then applyAllAgain(path) end
		else
			putBack(record, parent)
		end
	end
	if not records[path] then recognize(path) end

	local instance = childAt(parent, path, name)
	while instance and isInTheWay(instance, data) do
		setAside(instance)
		instance = childAt(parent, path, name)
	end

	const owner = if instance then recordOf[instance] else nil
	if owner and owner.Path ~= path then
		-- It was moved or renamed in Studio to where this file belongs. What is known about it goes along, and its old file gets a new object
		const before = owner.Path
		if records[path] then forget(records[path]) end
		records[before] = nil
		owner.Path, owner.Names = path, path:split("/")
		records[path] = owner
		displaced[owner] = nil
		noteSoon(before)
		noteSoon(path)
		if map.tree[before] then applyAllAgain(before) end
	end
	for _, former in if formerStates[path] then parent:GetChildren() else {} do
		const index = if former ~= instance and former.Name == name and not recordOf[former] then indexOfState(path, former) else nil
		if not index then continue end
		const state = formerStates[path][index]
		-- Redo has brought it back when Lync had just put this one there. Or somebody has, and nobody has watched what he has done to it since then
		if instance and not isModelFile(state) and not isModelFile(data) then moveChildren(former, instance, true) end
		if isAsBefore(former, state) then removeInstance(former) else setAside(former) end
	end
	return instance
end

-- Whether a file holds a model as it is here. That is so when somebody exported it to the file without Lync. Studio may have written the same model
-- in another way, and then the fingerprints tell. `isVisible` says that they see what was changed on the model. Otherwise they would take any other
-- version of the file for an export. Nil when the server does not answer.
function isExportOf(path: string, instance: Instance, record: Record?, data: any, isVisible: boolean): boolean?
	const edits = if record then record.Edits else 0
	const success, content = pcall(SerializationService.SerializeInstancesAsync, SerializationService, {instance})
	local isSame = success and hasHash(buffer.tostring(content), data.Hash)
	if not isSame and isVisible then
		const isHere, files = pcall(fetchFiles, {{data.Path, data.Type}})
		if not isHere then return nil end
		const objects = if files[1] then deserialize(data.Path, files[1].Content) else nil
		if objects and #objects == 1 then
			objects[1].Name = instance.Name
			isSame = fingerprintOf(objects[1], false, nil, path) == fingerprintOf(instance, false, nil, path)
		end
	end
	return isSame and (not record or record.Edits == edits and record.Instance == instance) -- it may have changed again in the meantime
end

-- Whether an instance holds what its file has now
function isCurrent(path: string, instance: Instance, data: any, record: Record?, text: string?): boolean
	if not data.Hash then return false end
	if data.Type == "Lua" then
		if record and record.Hash == data.Hash then return true end
		return text ~= nil and timed("hashing", hasHash, text, data.Hash)
	end
	const known: any = if IS_PLAYTEST_SERVER then previousEntries[path] else record
	const isSameFile = known ~= nil and known.Type == data.Type and known.Hash == data.Hash
	if isSameFile then
		-- When the project takes back a setting of a model, or another file its place in it, the model gets what its file says about that
		const properties, attributes, tags = droppedDetails(path, data)
		return record ~= nil and record.Edited or not incomplete[path] and #properties + #attributes + #tags == 0
	end
	if IS_PLAYTEST_SERVER or (if record then not record.Edited else not isHandMade(instance)) then return false end
	const isVisible = not record or record.Original ~= nil and record.Unseen ~= UNSEEN and fingerprintOf(instance) ~= record.Original
	return isExportOf(path, instance, record, data, isVisible) == true
end

-- What an instance holds compared with its file: "current", "edited" when the file has to stay out, or nil when the file has to come. The
-- second result is the text of a script.
function contentState(path: string, instance: Instance, data: any): (string?, string?)
	const record = recordOf[instance]
	if record then
		record.File, record.Orphan = data.Path, false
		if record.Type == "Lua" and ScriptEditorService:FindScriptDocument(instance :: any) then checkScript(record) end -- an open editor is ahead of the events
		if record.Type == "Model" and record.Hash ~= data.Hash and isEarly(record) then forgetEdit(record) end -- the file is a newer one, and nobody works that fast
		if record.Type ~= "Model" or record.Hash ~= data.Hash then isEdited(record) end -- the other models have time
		if record.Edited then updateChangedFilesUI() end -- it may be listed under another name now
	end

	local text: string? = nil
	if data.Type == "Lua" and instance:IsA("LuaSourceContainer") then
		const success, result = pcall(textOf, instance)
		if success then text = result end
	end

	const parent = instance.Parent
	const isUpToDate = isCurrent(path, instance, data, record, text)
	if instance.Parent ~= parent or not instance:IsDescendantOf(game) then -- what it is in was replaced while it was compared with the file
		applyAgain(path)
		return "edited"
	end
	if isUpToDate then
		if record and record.Conflict then -- the file is back to what it was
			record.Conflict = false
			updateChangedFilesUI()
		end
		count(data.Type .. " unchanged")
		return "current", text
	end
	if not canBeSavedTo(instance, data) then return nil end
	if isHandMade(instance) then
		onInstalled(path, instance, data, UNKNOWN_HASH)
		const made = records[path]
		made.Edits = 1 -- so it is never taken for a copy of the file
		setEdited(made, true)
		previousEntries[path] = {Type = data.Type} -- it still has none of its settings, so also what comes back after Save has to be applied
	end
	const known = recordOf[instance]
	if known and known.Edited then
		if isModelFile(data) and rememberDropped(path, data) then incomplete[path] = true end
		addConflict(known)
		return "edited"
	end
	if not known and text and text ~= "" and not IS_PLAYTEST_SERVER then
		if not isPlaceKnown then note(FILE_WINS, data.Path) end
		addRecord(path, data, instance, sourceHash(text)) -- the new text can take long to arrive, and what somebody types until then is work
	end
	return nil
end

-- Goes through everything below a "clear on sync" container, except for models, which are compared and replaced as a whole, and for packages that could
-- not be downloaded. Calls `visitUnmapped` for what is not on disk: what the map does not know, and what only has the name of something in the map.
-- Calls `visitMapped` for the rest, after what is inside. What Studio makes itself is left out.
function searchContainer(container: Instance, path: string, tree: any, visitUnmapped: (Instance, path: string) -> (), visitMapped: (Instance, entry: any) -> ()): ()
	for _, child in container:GetChildren() do
		if MADE_BY_STUDIO[child.ClassName] then continue end
		const childPath = path .. "/" .. child.Name
		const entry = if childAt(container, childPath, child.Name) == child then tree[childPath] else nil
		if entry and (isModelFile(entry) or entry.Missing) then continue end
		const isMapped = entry ~= nil and (child.ClassName == classOf(childPath, entry) or child:IsA("Folder") or child:IsA("LuaSourceContainer"))
		const isMade = isBuiltIn(child)
		if isMapped or isMade then searchContainer(child, childPath, tree, visitUnmapped, visitMapped) end
		if isMade or child == workspace.CurrentCamera or child.Name == MANIFEST_NAME then
			continue
		elseif isMapped then
			visitMapped(child, entry)
		elseif child.Archivable then -- otherwise a plugin has made it for itself: it is not saved with the place
			visitUnmapped(child, childPath)
		end
	end
end

-- Leaves of a mapped object only what the project says about it. Folders stay, and so does what has a file, because that brings its content. Of
-- everything else a new one is made, because nobody can say what was changed on it.
function resetInstance(instance: Instance, entry: any): ()
	if entry.Type == "Instance" and not instance:IsA("Folder") then
		if instance.ClassName == entry.ClassName then pcall(replaceInstance, instance, instance.ClassName) end -- otherwise its entry replaces it anyway
		return
	end
	local isChanged = false
	for name in instance:GetAttributes() do
		if not entry.Attributes or entry.Attributes[name] == nil then
			isChanged = pcall(setAttribute, instance, name, nil) or isChanged
		end
	end
	for _, tag in instance:GetTags() do
		if not table.find(entry.Tags or {}, tag) then
			removeTag(instance, tag)
			isChanged = true
		end
	end
	if isChanged then note("Attributes and tags that the project does not have were taken off", instance:GetFullName()) end
end

function clearUnmapped(container: Instance, path: string): ()
	if fullSync then timed("clearing", searchContainer, container, path, map.tree, clearAway, resetInstance) end
end

-- Whether somebody has changed something in there. That stays in a first sync, and so does what is around it
function holdsEdited(instance: Instance): boolean
	for _, object in instance:GetDescendants() do
		if recordOf[object] and isEdited(recordOf[object]) then return true end
	end
	return false
end

-- Removes an object that is not on disk, and names what no file could bring back. What somebody has changed stays: when its file is gone, or when it has only
-- been moved or renamed in Studio. In that case its file takes it back to its place.
function clearAway(instance: Instance): ()
	if recordOf[instance] and isEdited(recordOf[instance]) then return end
	if holdsEdited(instance) then
		for _, child in instance:GetChildren() do clearAway(child) end
		return
	end
	const names: {string} = {}
	collectUnexported(instance, names, {}, true)
	forgetAll(instance)
	if pcall(instance.Destroy, instance) then
		for _, name in names do note(NOT_ON_DISK, name) end
	end
end

-- Some plugins put a folder into every place that they find open. That is no reason to ask somebody anything
function isEmptyFolder(instance: Instance): boolean
	if not instance:IsA("Folder") or next(instance:GetAttributes()) ~= nil or #instance:GetTags() > 0 then return false end
	for _, child in instance:GetChildren() do
		if not isEmptyFolder(child) then return false end
	end
	return true
end

-- Adds the names of what a first sync would remove, of this object and what is in it, although no file could bring it back
function collectUnexported(instance: Instance, names: {string}, seen: {[Instance]: true}, withEmpty: boolean?): ()
	if seen[instance] or not withEmpty and isEmptyFolder(instance) then return end
	seen[instance] = true
	const record = recordOf[instance]
	if record and (isModelFile(record) or isEdited(record)) then
		return -- all of it came from a file, or it stays
	elseif record or holdsEdited(instance) then
		for _, child in instance:GetChildren() do collectUnexported(child, names, seen, withEmpty) end
		return
	end
	local above = instance.Parent
	while above and not recordOf[above] do above = above.Parent end
	const around = if above then recordOf[above] else nil
	if around and isModelFile(around) and not isEdited(around) then return end -- it came with a model that has become a folder of files
	table.insert(names, instance:GetFullName())
end

-- Takes an instance out of the game. Returns false when Studio does not let go of it.
function removeInstance(instance: Instance): boolean
	if instance:IsDescendantOf(game) then expectChange(instance.Parent :: Instance) end
	const success = pcall(function(): ()
		instance.Parent = nil -- and not Destroy, which undo cannot take back
	end)
	forgetAll(instance)
	return success
end

-- Names what an object holds that the new version of its file does not have, each name once and without what is inside
function noteRemoved(former: Instance, new: Instance, path: string): ()
	const left: {[string]: number} = {}
	for _, object in new:GetDescendants() do
		const kind = `{object.ClassName} {object.Name}`
		left[kind] = (left[kind] or 0) + 1
	end
	const gone: {[Instance]: true}, named: {[string]: true} = {}, {}
	for _, object in former:GetDescendants() do
		if MADE_BY_STUDIO[object.ClassName] then continue end
		const kind = `{object.ClassName} {object.Name}`
		left[kind] = (left[kind] or 0) - 1
		const name = object:GetFullName()
		if left[kind] >= 0 and not gone[object.Parent :: Instance] then continue end
		gone[object] = true
		if gone[object.Parent :: Instance] or named[name] then continue end
		local itsPath, above = object.Name, object.Parent :: Instance
		while above ~= former do
			itsPath = above.Name .. "/" .. itsPath
			above = above.Parent :: Instance
		end
		if map.tree[path .. "/" .. itsPath] then continue end
		named[name] = true
		note(NOT_ON_DISK, name)
	end
end

-- Whether an entry goes into a model that nobody has edited, so there is no work in there apart from other files
function isInUneditedModel(record: Record): boolean
	for index = #record.Names - 1, 3, -1 do
		const around = records[table.concat(record.Names, "/", 1, index)]
		if around and isModelFile(around) then return not isEdited(around) end
	end
	return false
end

-- Whether an object that a model file is about to replace holds something that no file could bring back
function holdsWork(former: Instance, path: string): boolean
	const record = recordOf[former]
	if record and map.tree[path].Type == "JsonModel" and isEdited(record) then return true end
	for _, inside in recordsInside(path) do
		if not map.tree[inside.Path] and inside.Instance:IsDescendantOf(former) and isEdited(inside) then return true end
	end
	if not record or isModelFile(record) or isInUneditedModel(record) then return false end
	for _, object in former:GetDescendants() do -- of a folder or script that becomes a model
		const around = recordOf[object.Parent :: Instance]
		if not recordOf[object] and around and not isModelFile(around) and not isInUneditedModel(around) then return true end
	end
	return false
end

-- Moves edited objects of other files from the former version of a model into the new one, while both are in the game. What leaves the game and comes back in the same step
-- counts as new for Studio, so undo would take it away. What the new version has no place for goes with the former one.
function moveOver(former: Instance, new: Instance, path: string): ()
	const inside = recordsInside(path)
	table.sort(inside, function(a, b) return a.Path < b.Path end) -- what is in one of them moves along
	for _, record in inside do
		const object, entry, names = record.Instance, map.tree[record.Path], record.Names
		if not entry or recordOf[object] ~= record or not object:IsDescendantOf(former) or not (isEdited(record) or record.Unclear or entry.Missing) then continue end
		if not new.Parent then
			expectChange(former.Parent :: Instance)
			new.Parent = former.Parent
		end
		while object:IsDescendantOf(former) do
			local place: Instance, moving: Instance?, name = new, object, names[#names]
			for index = #namesOf(path) + 1, #names - 1 do
				local child = place:FindFirstChild(names[index])
				if not child then
					const around = records[table.concat(names, "/", 1, index)] -- a folder that the project puts there, for example
					if not around or recordOf[around.Instance] ~= around or not around.Instance:IsDescendantOf(former) then
						moving = nil
						break
					elseif isModelFile(around) then
						moving, name = around.Instance, names[index]
						break
					end
					child = Instance.new(around.Instance.ClassName :: any) -- a new one, because the former one can hold what only the former version of the model had
					child.Name = names[index]
					child.Parent = place
				end
				place = child :: Instance
			end
			if not moving then break end
			const own = place:FindFirstChild(name) -- the new version has something with this name, too
			if own then own.Parent = nil end
			expectChange(moving)
			const isMoved = pcall(function(): ()
				moving.Name = name
				moving.Parent = place
			end)
			if not isMoved then break end
			for _, moved in inside do
				if moved.Instance == moving or moved.Instance:IsDescendantOf(moving) then applyAgain(moved.Path) end
			end
		end
	end
end

-- Makes room for the next version of a model. Returns false when the former one can stay: it came from the same version of the file.
function makeRoom(former: Instance, new: Instance, path: string, hash: string?): boolean
	const record, entry = recordOf[former], map.tree[path]
	const isUnknown = fullSync and not record and not isPlaceKnown -- it may be somebody's work with the name of a file
	if holdsWork(former, path) then
		setAside(former)
		return true
	elseif isUnknown or record and record.Unclear then
		const fingerprint = fingerprintOf(new, false, nil, path)
		const isChanged = fingerprintOf(former, false, nil, path) ~= fingerprint
		if record and record.Unclear == hash then
			record.Hash, record.Unclear = hash, nil
			if isChanged then
				record.Edits, record.Original = 1, if hasSettings(entry) then nil else fingerprint
				setEdited(record, true)
				note(STILL_UNSAVED, nameOf(record))
			end
			return false
		elseif isChanged then
			note(FILE_WINS, entry.Path)
		end
	end
	if isUnknown then noteRemoved(former, new, path) end
	moveOver(former, new, path)
	removeInstance(former)
	if IS_PLAYTEST_SERVER then applyAllAgain(path) end -- without records nobody else knows what other files had put into the former one
	return true
end

-- Whether an object, with what is inside, came from the file of a model. A playtest has no records, but the entry that was there before.
function isFromModelFile(instance: Instance, path: string?): boolean
	const known: any = if IS_PLAYTEST_SERVER then previousEntries[path or ""] else recordOf[instance]
	return known ~= nil and isModelFile(known)
end

-- Whether an instance can be used for an entry that is no model file. What a model file has made cannot, because nobody would remove the rest of it.
function canBecome(instance: Instance, class: string, path: string): boolean
	return instance.ClassName == class and not isFromModelFile(instance, path)
end

-- With `isAddition` without those that have a namesake there
function moveChildren(from: Instance, to: Instance, isAddition: boolean?): ()
	for _, child in from:GetChildren() do
		if isAddition and to:FindFirstChild(child.Name) then continue end
		expectChange(to)
		pcall(function(): ()
			child.Parent = to
		end)
	end
end

-- Puts an instance of another class in the place of `old`. What is inside moves along, unless it came with a model.
function replaceInstance(old: Instance, class: string, path: string?): Instance
	const new = Instance.new(class :: any)
	new.Name = old.Name
	const fullName = old:GetFullName()
	const record = recordOf[old]
	const isModel = isFromModelFile(old, path)
	if old:IsA("LuaSourceContainer") and new:IsA("LuaSourceContainer") then
		pcall(function(): () -- fails for very long texts
			(new :: any).Source = textOf(old) -- the script must not be empty if Studio does not take the text of the file
		end)
	end

	-- Everything happens inside the game, because undo knows nothing about the rest: it would bring back the old one without its children
	expectChange(old)
	new.Parent = old.Parent
	if not isModel then
		if old:IsA("Model") and (record or old.ClassName == class) then scaleNow(old, 1) end -- the project had scaled it, and does that again if it still wants to
		moveChildren(old, new)
	elseif record then
		moveOver(old, new, record.Path)
	end
	if not removeInstance(old) then
		moveChildren(new, old)
		new.Parent = nil
		return old
	end

	if record and record.Type == "Lua" and new:IsA("LuaSourceContainer") then
		records[record.Path] = record -- it stays the same script when only its class changes
		attach(record, new)
		noteSoon(record.Path)
	elseif not record and class == "ModuleScript" and old:IsA("BaseScript") and textOf(old) ~= "" then
		note("Is a ModuleScript now and does not run by itself, because its file does not begin with a line such as --@script:server or --@script:client", fullName)
	elseif not record and old.ClassName ~= class and not old:IsA("Folder") and not (old:IsA("LuaSourceContainer") and (new:IsA("LuaSourceContainer") or textOf(old) == "")) then
		note("Replaced by what the project has under the same name. What was inside is still there", fullName)
	end
	return new
end

function newRecord(path: string, data: any, instance: Instance, hash: string?): Record
	return {
		Path = path, Names = namesOf(path), File = data.Path, Type = data.Type, Instance = instance, Connections = {}, Hash = hash,
		Edited = false, Conflict = false, Orphan = false, Edits = 0, EditedIn = -math.huge, ChangedIn = -math.huge, ChangedAt = -math.huge, Unseen = SEEN, IsUndone = false,
		Known = {}, IsAdjusted = false, Shared = false, QuietUntil = -1, CameIn = -math.huge, HasTexts = false, IsDamaged = false, MovedAt = 0, IsAway = false, CrossedAt = -math.huge, CameBack = -math.huge, LeftIn = -math.huge, WasTouched = false, TouchedIn = -math.huge, TouchedBefore = -math.huge, SteppedIn = -math.huge, Told = false, Destroyed = false,
	}
end

function watch(record: Record): ()
	if records[record.Path] then forget(records[record.Path]) end -- of an object that was set aside, came back with undo, and is set aside again
	records[record.Path] = record
	if record.Type == "Lua" then rememberText(record.Path, record.Hash) end
	timed("watching", attach, record, record.Instance)
	shareModelsAround(record)
end

-- Makes the record of an object that Lync has just put into its place, or found there. What is changed on it from now on is work, but its tags are signaled only
-- now. In a first sync hundreds of objects come at once, and nobody can work, so there everything is left out.
function addRecord(path: string, data: any, instance: Instance, hash: string?): Record
	const record = newRecord(path, data, instance, hash)
	record.CameIn, record.MovedAt = frame, frame
	if fullSync then record.QuietUntil = frame + QUIET_FRAMES end
	watch(record)
	return record
end

-- Edited objects of other files move from the former version of a model into the next one at once, and not only when all other files have arrived, because the
-- place can be saved at any moment
function bringBack(path: string): ()
	const inside = {}
	for other in failures do
		const entry, record = map.tree[other], records[other]
		if not entry or string.sub(other, 1, #path + 1) ~= path .. "/" then continue end
		if record then shareModelsAround(record) end -- it is in the new version already, see moveOver
		if entry.Type == "Instance" or record and carried[record] then table.insert(inside, other) end
	end
	table.sort(inside)
	for _, other in inside do pcall(buildPath, other) end
end

-- An entry is in place. `hash` is the one of the content that was put there or found there, for scripts and models.
function onInstalled(path: string, instance: Instance, data: any, hash: string?): ()
	ownStep.Paths[path] = true
	failures[path] = nil
	removedPaths[path] = nil
	references[instance] = nil -- the settings are applied anew
	const before = previousEntries[path]
	if before then
		const hasLost = rememberDropped(path, data)
		if not isModelFile(data) then
			takeAwayDropped(path, instance, data)
		elseif hasLost and records[path] and records[path].Instance == instance then
			incomplete[path] = true -- somebody has edited it, so it has not come anew
		end
	end
	previousEntries[path] = nil
	if IS_PLAYTEST_SERVER or instance.Parent == game or instance == workspace.CurrentCamera or isManagedLane() then return end
	if hash and hash ~= UNKNOWN_HASH then data.Hash = hash end -- the file can be newer than the map

	local record: Record? = records[path]
	if record and (record.Instance ~= instance or record.Type ~= data.Type) then
		forget(record)
		record = nil
	end
	if not record then
		const isEmpty = data.Type == "Lua" and not hash and textOf(instance) == ""
		const new = addRecord(path, data, instance, if isEmpty then sourceHash("") else hash) -- what somebody writes until the text of the file is here is work
		if isEmpty then new.Incoming = data.Hash end
		takeText(new)
		for index = 3, #new.Names - 1 do -- until now, this object could have been one of a JSON model
			const around = records[table.concat(new.Names, "/", 1, index)]
			if around and around.Type == "JsonModel" and not around.Edited then around.Fingerprint = nil end
		end
		incomplete[path] = nil
		noteSoon(path)
		if data.Type == "Model" then scheduleCheck() end
		if isModelFile(data) then bringBack(path) end
		return
	end
	record.File, record.Orphan = data.Path, false
	if hash and record.Hash ~= hash then
		record.Hash, record.Clean, record.Incoming, record.Unclear, record.Edits, record.Conflict, record.Known = hash, nil, nil, nil, 0, false, {}
		setEdited(record, false)
		noteSoon(path)
		if data.Type == "Model" then scheduleCheck() end
	end
end

-- Everything between the offline markers is also run by `lync build` inside Lune (see luneBuildTemplate.luau). Keep Studio-only APIs
-- (signals, plugin, UI, other services) outside of it. It may only use Instances, the map, HttpService:JSONDecode, PhysicsService, `loadstring`,
-- the tables scheduledAfterSync, failures and formerStates, and these functions, for which the template has its own versions: requestFile,
-- deserialize, setScriptSourceLive, setProperty, setAttribute, addTag, setScale, unscaleAbove, hasSameRegion, pasteTerrain, keepReference,
-- expectChange, findInstance, contentState, canBecome, clearUnmapped, makeRoom, replaceInstance, onInstalled, applyAllAgain, fail, lpcall.
--offline-start

-- What Studio makes itself, once per place. The map calls these "Folder" unless the project says otherwise.
const ENGINE_CLASSES = {
	["tree/Workspace/Camera"] = "Camera";
	["tree/Workspace/Terrain"] = "Terrain";
	["tree/StarterPlayer/StarterCharacterScripts"] = "StarterCharacterScripts";
	["tree/StarterPlayer/StarterPlayerScripts"] = "StarterPlayerScripts";
	["tree/TextChatService/ChatWindowConfiguration"] = "ChatWindowConfiguration";
	["tree/TextChatService/ChatInputBarConfiguration"] = "ChatInputBarConfiguration";
	["tree/TextChatService/BubbleChatConfiguration"] = "BubbleChatConfiguration";
	["tree/TextChatService/ChannelTabsConfiguration"] = "ChannelTabsConfiguration";
}

-- Whether an object is one of those that only Studio can make. Anybody can make another camera.
function isBuiltIn(instance: Instance): boolean
	for _, class in ENGINE_CLASSES do
		if instance.ClassName == class and class ~= "Camera" then return true end
	end
	return false
end

function scheduleAfterSync(func: () -> (), ...: any): ()
	table.insert(scheduledAfterSync, {Func = func, Args = {...}})
end

function setCollisionGroups(): ()
	for collisionGroup, canCollideWith in map.info.CollisionGroups do
		if not PhysicsService:IsCollisionGroupRegistered(collisionGroup) then
			PhysicsService:RegisterCollisionGroup(collisionGroup)
		end
		for otherCollisionGroup, canCollide in canCollideWith do
			if not PhysicsService:IsCollisionGroupRegistered(otherCollisionGroup) then
				PhysicsService:RegisterCollisionGroup(otherCollisionGroup)
			end
			PhysicsService:CollisionGroupSetCollidable(collisionGroup, otherCollisionGroup, canCollide)
		end
	end
end

-- JSON has no form for most values, so they are written as Luau expressions. Only those that just describe a value are allowed: numbers,
-- strings, true, false and nil; Enum items; constants and functions of the value types, such as Vector3.zero and
-- Color3.fromRGB(255, 0, 0); math.huge, math.pi and math.rad(90); objects, such as workspace.Map["Red Door"]; and tables, brackets and
-- arithmetic with all of these. Returns whether `lua` is one, the rest of it from where it could not be read on, and whether it names an object.
function validateLuaProperty(lua: string): (boolean, string, boolean)
	const valueTypes = {
		"Axes", "BrickColor", "CFrame", "Color3", "ColorSequence", "ColorSequenceKeypoint", "Content", "DateTime", "Faces", "Font",
		"InstanceHandle", "NumberRange", "NumberSequence", "NumberSequenceKeypoint", "PhysicalProperties", "Ray", "Rect", "Region3",
		"Region3int16", "SecurityCapabilities", "TweenInfo", "UDim", "UDim2", "Vector2", "Vector2int16", "Vector3", "Vector3int16"
	}
	const source = string.gsub(lua, "\\.", "__") -- without escaped characters, a string ends at the next quote
	local position = 1
	local namesObject = false

	-- Steps over what fits the pattern, and over the space behind it
	const function take(pattern: string): string?
		const text = string.match(source, "^" .. pattern, position)
		if text then
			position = string.find(source, "%S", position + #text) or #source + 1
		end
		return text
	end

	local readExpression: () -> boolean

	const function takeText(): string?
		return take('"[^"\n]*"') or take("'[^'\n]*'")
	end

	const function readList(closingBracket: string): boolean
		local isAfterComma = false
		repeat
			if (closingBracket == "}" or not isAfterComma) and take(closingBracket) then return true end
			if not readExpression() then return false end
			isAfterComma = true
		until not take(",")
		return take(closingBracket) ~= nil
	end

	const function readOperand(): boolean
		if take("%-%f[^%-]") then -- two of them in a row begin a comment
			return readOperand()
		elseif take("%(") then
			return readExpression() and take("%)") ~= nil
		elseif take("{") then
			return readList("}")
		elseif take("%.?%d[%w_.]*") or takeText() then
			return true
		elseif take("Enum%.[%a_][%w_]*%.[%a_][%w_]*") or take("math%.huge") or take("math%.pi") then
			return true
		elseif take("math%.rad%s*%(") then
			return readList("%)")
		end

		const start = position
		const name = take("[%a_][%w_]*")
		if name == "true" or name == "false" or name == "nil" then
			return true
		elseif name == "game" or name == "Game" or name == "workspace" or name == "Workspace" then
			namesObject = true
			while take("%.[%a_][%w_]*") or take('%[%s*"[^"\n]*"%s*%]') or take("%[%s*'[^'\n]*'%s*%]") do end
			return true
		elseif name and table.find(valueTypes, name) and take("%.%a%w*") then
			if take("%(") then return readList("%)") end
			-- Luau needs no round brackets around a single table or text, and the reference of Roblox often leaves them out
			if take("{") then return readList("}") end
			takeText()
			return true
		end
		position = start
		return false
	end

	readExpression = function(): boolean
		repeat
			if not readOperand() then return false end
		until not (take("[%+%*/%^%%]") or take("%-%f[^%-]"))
		return true
	end

	take("") -- space in front
	const isValue = readExpression() and position > #source
	return isValue, string.sub(lua, position), namesObject
end

-- The value for a property or attribute from a JSON, YAML or TOML file: as it is, or what the Luau expression in a list gives.
function eval(value: any): any
	if type(value) ~= "table" then return value end
	const lua = value[1]
	if #value ~= 1 or type(lua) ~= "string" then
		error('Write this value as a list with one Luau expression, such as [ "Vector3.new(1, 2, 3)" ]', 0)
	end
	const isValue, rest = validateLuaProperty(lua)
	if not isValue then
		error(if rest == "" then `The value [ "{lua}" ] ends too early` else `Lync cannot read "{rest}" in the value [ "{lua}" ]`, 0)
	end
	return (assert(loadstring("return " .. lua)) :: any)()
end

-- The file that has the settings of an entry, for messages
function settingsFile(data: any): string
	if data.Meta and data.ProjectJson then return `{data.Meta} or {data.ProjectJson}` end
	return data.Meta or data.ProjectJson or data.Path or ""
end

-- What messages call an entry: its file, or for one without a file its place and what has its settings
function nameOfEntry(path: string, data: any): string
	if data.Type ~= "Instance" then return data.Path end
	return `{table.concat(path:split("/"), ".", 2)} ({settingsFile(data)})`
end

-- Whether a value is looked up in the place
function isReference(value: any): boolean
	if type(value) ~= "table" or type(value[1]) ~= "string" then return false end
	const _, _, namesObject = validateLuaProperty(value[1])
	return namesObject
end

function applyProperty(target: any, name: string, value: any): ()
	if name == "Name" or name == "Parent" then
		error('Lync finds objects by their names and places, so these come from the files, the project file, or "name" in a JSON model', 0)
	elseif name == "Scale" and target:IsA("Model") then
		setScale(target, value)
	else
		setProperty(target, name, value)
	end
end

-- Sets what the files say about an instance. `file` is the one that says it. The values can name anything in the place, so they are set when all of
-- it is there.
function setDetails(target: any, data: any, file: string): ()
	const function set(what: string, name: string, value: any, warning: boolean, func: (any, string, any) -> ()): ()
		scheduleAfterSync(function(): ()
			const context = `Set {what} "{name}" of {target:GetFullName()} ({file})`
			const function apply(): ()
				func(target, name, eval(value))
			end
			const works = lpcall(context, warning, apply)
			if isReference(value) then keepReference(target, context, apply, works) end
		end)
	end

	if data.Context == "Legacy" or data.Context == "Client" or data.Context == "Server" then
		lpcall("Set Context " .. data.Context, false, setProperty, target, "RunContext", (Enum.RunContext :: any)[data.Context])
	end
	const mayRefuse = target.Parent == game or isBuiltIn(target)
	for name, value in data.Properties or {} do
		set("Property", name, value, mayRefuse, applyProperty)
	end
	for name, value in data.Attributes or {} do
		set("Attribute", name, value, false, setAttribute)
	end
	for _, tag in data.Tags or {} do
		lpcall(`Set Tag "{tag}" of {target:GetFullName()} ({file})`, false, addTag, target, tag)
	end
end

-- Fills an instance with what a JSON model says. A mistake in one object does not keep the others away.
function buildJsonModel(target: any, data: any, file: string): ()
	for _, childData in data.children or {} do
		const className = childData.className or "Folder"
		lpcall(`Create "{childData.name or className}" in {target.Name} ({file})`, false, function(): ()
			const child = Instance.new(className)
			if childData.name then child.Name = childData.name end
			buildJsonModel(child, childData, file)
			child.Parent = target
		end)
	end
	setDetails(target, {Properties = data.properties, Attributes = data.attributes, Tags = data.tags}, file)
end

function finishBuild(path: string, target: any, data: any, hash: string?): ()
	onInstalled(path, target, data, hash)
	setDetails(target, data, settingsFile(data))
end

-- Whether an entry is a file with a whole tree of objects
function isModelFile(entry: any): boolean
	return entry.Type == "Model" or entry.Type == "JsonModel"
end

-- The class an entry has in Studio, or nil when only its file knows
function classOf(path: string, data: any): string?
	if data.Type == "Instance" then
		return ENGINE_CLASSES[path] or data.ClassName
	elseif data.Type == "Lua" then
		return if data.Context == "ModuleScript" or data.Context == "LocalScript" then data.Context else "Script"
	elseif data.Type == "PlainText" then
		return "StringValue"
	elseif data.Type == "Localization" then
		return "LocalizationTable"
	elseif isModelFile(data) then
		return nil
	end
	return "ModuleScript" -- JSON, YAML, TOML, Excel
end

-- What the entry at a path goes into. Nil, after saying so, when a folder on the way is missing: anything one level up would be the wrong one.
function findParent(names: {string}): any
	local parent: any = game:GetService(names[2] :: any)
	local path = "tree/" .. names[2]
	local isEarly = false
	for index = 3, #names - 1 do
		path ..= "/" .. names[index]
		const entry = map.tree[path]
		if entry and entry.Type ~= "Instance" and entry.Type ~= "Lua" then isEarly = true end -- all others are made when their file is here
		const child = if entry then findInstance(path, parent, entry) else parent:FindFirstChild(names[index])
		if not child then
			const wasHere = entry and (entry.Type == "Instance" or entry.Type == "Lua" or #(formerStates[path] or {}) > 0)
			if wasHere and not failures[path] then applyAllAgain(path) end
			fail(table.concat(names, "/"), `Could not be synced, because {parent:GetFullName()} has no "{names[index]}"`, isEarly or failures[path] ~= nil)
			return nil
		end
		parent = child
	end
	return parent
end

-- Brings what is at a path in line with its map entry. `file` is what fetchFiles gave for its file, to put that there whatever the state is.
function buildPath(path: string, file: any?): ()
	const data = map.tree[path]
	const names = path:split("/")
	const name = names[#names]
	const class = classOf(path, data)
	local parent: any = nil
	local target: any = nil

	const function find(): boolean
		if #names == 2 then
			target = game:GetService(name :: any)
			return true
		end
		parent = findParent(names)
		if not parent then return false end
		target = findInstance(path, parent, data)
		return true
	end
	if not find() then return end

	const function ensureClass(): ()
		if not target then
			target = Instance.new(class :: any)
			target.Name = name
			expectChange(parent)
			target.Parent = parent
		elseif parent and not canBecome(target, class :: string, path) then
			target = replaceInstance(target, class :: string, path)
		end
	end
	-- A model takes its place only when it is loaded, so a file that fails to come or to load leaves the old one alone
	const function swapIn(model: any, hash: string?): boolean
		if not find() then return false end -- loading it took a while as well
		if target and not file then
			const state = contentState(path, target, data)
			if state == "current" then finishBuild(path, target, data, data.Hash) end -- somebody has edited or saved it in the meantime
			if state then return false end
		end
		unscaleAbove(names) -- while everything is still there, because the center of a model depends on what is in it
		if target and not makeRoom(target, model, path, hash) then
			finishBuild(path, target, data, hash)
			return false
		end
		expectChange(parent)
		model.Parent = parent
		return true
	end
	-- A lot can happen while a file is on its way, so everything is looked up again when it is here
	const function request(install: (content: buffer, hash: string?) -> ()): ()
		requestFile(path, data, function(content: buffer, hash: string?): ()
			if find() then install(content, hash) end
		end, file)
	end

	if data.Missing and target then
		fail(path, "This could not be downloaded or read, so what this place has of it stays. The terminal in which Lync runs says why")
		return
	end
	if data.ClearOnSync and target and not isModelFile(data) then clearUnmapped(target, path) end
	const needsRegion = data.TerrainRegion ~= nil and not hasSameRegion(path, data)

	if data.Type == "Instance" then
		if class ~= "Folder" then unscaleAbove(names) end
		ensureClass()
		finishBuild(path, target, data)

	elseif data.Type == "Model" or data.Type == "Lua" then
		if target and not file then
			const state, text = contentState(path, target, data)
			if state == "edited" then return end
			if state == "current" then
				if class and target.ClassName ~= class then
					ensureClass()
					setScriptSourceLive(target, text :: string)
				end
				finishBuild(path, target, data, data.Hash)
				return
			end
		end
		if data.Type == "Model" then
			request(function(content: buffer, hash: string?): ()
				const objects = deserialize(data.Path, content)
				if not objects then return end
				if #objects ~= 1 then error(`The file holds {#objects} objects side by side, but Lync needs exactly one. Save each object to a file of its own, or put them into a Folder and save that`, 0) end
				objects[1].Name = name
				if swapIn(objects[1], hash) then finishBuild(path, objects[1], data, hash) end
			end)
		else
			if not target then -- at once, because there may be something to go into it
				ensureClass()
				onInstalled(path, target, data)
			end
			request(function(content: buffer, hash: string?): ()
				if target and not file and contentState(path, target, data) == "edited" then return end
				ensureClass()
				finishBuild(path, target, data)
				setScriptSourceLive(target, buffer.tostring(content), hash)
			end)
		end

	elseif data.Type == "JsonModel" then
		request(function(content: buffer): ()
			const json = HttpService:JSONDecode(buffer.tostring(content))
			const model = Instance.new(json.className or "Folder")
			model.Name = name
			buildJsonModel(model, json, data.Path)
			if swapIn(model) then finishBuild(path, model, data) end
		end)

	elseif data.Type == "PlainText" then
		request(function(content: buffer): ()
			ensureClass()
			if target.Value ~= buffer.tostring(content) then
				expectChange(target)
				target.Value = buffer.tostring(content)
			end
			finishBuild(path, target, data)
		end)

	elseif data.Type == "Localization" then
		request(function(content: buffer): ()
			ensureClass()
			expectChange(target)
			target:SetEntries(HttpService:JSONDecode(buffer.tostring(content)))
			finishBuild(path, target, data)
		end)

	else
		request(function(content: buffer): ()
			ensureClass()
			finishBuild(path, target, data)
			setScriptSourceLive(target, buffer.tostring(content))
		end)
	end

	if (data.TerrainRegion or data.TerrainMaterialColors) and target ~= workspace.Terrain then
		error("Only the Terrain of Workspace can have a $terrainRegion or $terrainMaterialColors", 0)
	end
	if needsRegion then
		const regionFile = data.TerrainRegion[1]
		-- A region can be large, so it travels alone
		requestFile(path, {Path = regionFile, Type = "TerrainRegion", Size = math.huge}, function(content: buffer): ()
			const objects = deserialize(regionFile, content)
			if not objects then return end
			-- Everything is checked first, because pasting begins with removing the old terrain
			if #objects ~= 1 or not objects[1]:IsA("TerrainRegion") then error("This file has to hold one TerrainRegion and nothing else", 0) end
			const corner = eval(data.TerrainRegion[2])
			if typeof(corner) ~= "Vector3int16" then
				error(`The corner of the terrain region in {settingsFile(data)} has to be a Vector3int16. For a file from Save Terrain that is [ "Vector3int16.new(-32000, -32000, -32000)" ]`, 0)
			end
			pasteTerrain(objects[1] :: TerrainRegion, corner, data.TerrainRegion[3] == true, data)
		end)
	end
	for materialName, value in data.TerrainMaterialColors or {} do
		lpcall(`Set the color of the terrain material "{materialName}" ({settingsFile(data)})`, false, function(): ()
			const material, color = (Enum.Material :: any)[materialName], eval(value)
			if workspace.Terrain:GetMaterialColor(material) == color then return end
			expectChange(workspace.Terrain)
			workspace.Terrain:SetMaterialColor(material, color)
		end)
	end
end

--offline-end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Collision groups
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

type CollisionGroups = {[string]: {[string]: boolean}}

function getCurrentCollisionGroups(): CollisionGroups
	const currentCollisionGroups = {}
	const groups = PhysicsService:GetRegisteredCollisionGroups()
	for _, collisionGroup in groups do
		currentCollisionGroups[collisionGroup.name] = {}
		for _, otherCollisionGroup in groups do
			if not currentCollisionGroups[otherCollisionGroup.name] or currentCollisionGroups[otherCollisionGroup.name][collisionGroup.name] == nil then
				currentCollisionGroups[collisionGroup.name][otherCollisionGroup.name] = PhysicsService:CollisionGroupsAreCollidable(collisionGroup.name, otherCollisionGroup.name)
			end
		end
	end
	return currentCollisionGroups
end

-- With every group as a key and every pair under both of its names. A file may leave out groups and pairs, and what it leaves out collides.
function completeCollisionGroups(groups: CollisionGroups): CollisionGroups
	const complete: CollisionGroups = {Default = {}}
	for name, others in groups do
		complete[name] = {}
		for other in others do
			complete[other] = {}
		end
	end
	for name, collidesWith in complete do
		for other in complete do
			collidesWith[other] = not ((groups[name] or {})[other] == false or (groups[other] or {})[name] == false)
		end
	end
	return complete
end

-- For complete groups
function sameCollisionGroups(a: CollisionGroups, b: CollisionGroups): boolean
	for name in b do
		if not a[name] then return false end
	end
	for name, collidesWith in a do
		if not b[name] then return false end
		for other, collides in collidesWith do
			if b[name][other] ~= collides then return false end
		end
	end
	return true
end

local groupsAtFailure: number? = nil -- How many groups there were when those of the file could not all be made. Then those of the place must not go into the file

-- Makes the groups in this place those of the file. Groups that neither this nor the former version of the file has are left alone.
function applyCollisionGroups(): ()
	for name in notedGroups or {} do
		if map.info.CollisionGroups[name] == nil then pcall(PhysicsService.UnregisterCollisionGroup, PhysicsService, name) end
	end
	const success, message = pcall(setCollisionGroups)
	groupsAtFailure = if success then nil else #PhysicsService:GetRegisteredCollisionGroups()
	if success then
		notedGroups = map.info.CollisionGroups
		return
	end
	const others = {}
	for name in getCurrentCollisionGroups() do
		if map.info.CollisionGroups[name] == nil then table.insert(others, name) end
	end
	printError(`Set collision groups: {tostring(message)}. Groups in this place that the file does not have: {if #others > 0 then listNames(others) else "none"}`)
end

function collisionGroupsAreEdited(current: CollisionGroups, base: CollisionGroups): boolean
	return not sameCollisionGroups(current, base) and not (groupRecord.Clean and sameCollisionGroups(current, groupRecord.Clean))
end

function checkCollisionGroups(): ()
	const groups = map and map.info.CollisionGroups
	if groups and groupsAtFailure and #PhysicsService:GetRegisteredCollisionGroups() ~= groupsAtFailure then applyCollisionGroups() end -- maybe there is room now
	const edited = groups ~= nil and not groupsAtFailure and not isManagedLane() and collisionGroupsAreEdited(completeCollisionGroups(getCurrentCollisionGroups()), groups)
	if not edited then groupRecord.Conflict = false end
	setEdited(groupRecord, edited)
end

-- Brings the groups in line with the file, unless somebody has changed what an earlier version of the file had said about them. Groups that this
-- version did not have do not count, because other plugins make their own.
function syncCollisionGroups(): ()
	const groups = map.info.CollisionGroups :: CollisionGroups
	const current = completeCollisionGroups(getCurrentCollisionGroups())
	const isIgnored = groupRecord.Clean ~= nil and sameCollisionGroups(current, groupRecord.Clean)
	local isEdited = false
	for name, collidesWith in if isIgnored then {} else notedGroups or {} do
		for other, collides in collidesWith do
			if not current[name] or current[name][other] ~= collides then isEdited = true end
		end
	end
	const isBlank = sameCollisionGroups(groups, completeCollisionGroups({})) -- a file for the groups that the place has already
	for name, collidesWith in if notedGroups or not isPlaceKnown and not isBlank then {} else current do
		for other, collides in collidesWith do
			if not collides and groups[name] and groups[name][other] then isEdited = true end -- somebody has switched this off
		end
	end
	if sameCollisionGroups(current, groups) then
		notedGroups = groups -- saved from here, or the same in both
	elseif not isEdited then
		applyCollisionGroups()
	elseif notedGroups and sameCollisionGroups(groups, notedGroups) then
		groupRecord.Conflict = false -- the file still is, or is again, what the edit began with
		if fullSync then note(STILL_UNSAVED, groupRecord.File :: string) end
		updateChangedFilesUI()
	else
		groupRecord.Edited = true
		addConflict(groupRecord)
	end
end

-- The file has other collision groups than before
function receiveCollisionGroups(groups: CollisionGroups): ()
	const before = map.info.CollisionGroups
	map.info.CollisionGroups = groups
	if before and sameCollisionGroups(groups, before) or isManagedLane() then return end
	syncCollisionGroups()
	noteSoon(GROUPS)
end

-- The groups in the file right now, and the hash of the file
function fetchCollisionGroups(): (CollisionGroups, string)
	const file = fetchFiles({{map.info.CollisionGroupsFile :: string, "CollisionGroups"}})[1]
	if not file then error("The server could not send the file", 0) end
	const text = string.gsub(buffer.tostring(file.Content), "^\239\187\191", "") -- some editors begin a file with a mark
	return completeCollisionGroups(HttpService:JSONDecode(text)), file.Hash
end

function saveCollisionGroups(force: boolean): ()
	if groupsAtFailure then error("Not all groups of the file fit into this place, so saving would remove them from the file", 0) end
	local hash: string? = nil
	if not force then
		local groups
		groups, hash = fetchCollisionGroups()
		if not sameCollisionGroups(groups, map.info.CollisionGroups :: CollisionGroups) then
			map.info.CollisionGroups = groups
			groupRecord.Conflict = true
			error("The file has changed on disk since this Studio got it. Hold Overwrite to replace it, or Revert to take it", 0)
		end
	end
	const current = getCurrentCollisionGroups()
	saveFile(map.info.CollisionGroupsFile :: string, hash, force, HttpService:JSONEncode(current))
	map.info.CollisionGroups = completeCollisionGroups(current)
	notedGroups = map.info.CollisionGroups
end

function revertCollisionGroups(): ()
	const groups = fetchCollisionGroups()
	for name in getCurrentCollisionGroups() do
		if groups[name] == nil then PhysicsService:UnregisterCollisionGroup(name) end
	end
	map.info.CollisionGroups = groups
	setCollisionGroups()
	notedGroups, groupsAtFailure = groups, nil
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Unsaved files
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Only what can be saved is listed. A model that Lync knows from the record in the place gets its file with the first sync.
function isListed(record: Record): boolean
	const isItsOwn = record == groupRecord or (if record.Folder then newObjects else recordOf)[record.Instance] == record -- otherwise it is listed under the name that it has now
	return record.Edited and isItsOwn and not record.Orphan and not record.Destroyed and record.Type ~= "JsonModel" and record.File ~= nil
end

function listUnsaved(): {string}
	const names = {}
	for _, record in records do
		if isListed(record) then table.insert(names, record.File :: string) end
	end
	for _, record in newObjects do
		if isListed(record) then table.insert(names, record.File :: string) end
	end
	if isListed(groupRecord) then table.insert(names, "collision group data") end
	return names
end

-- A model without what other files have added to it: scripts, models and data with files of their own, and the attributes, tags and scale of its
-- settings. In its file they would stay for good, also when the project no longer has them.
function withoutOthers(record: Record): Instance
	const model, entry = record.Instance, settingsOf(record.Path) or {}
	const others: {Instance} = {}
	for _, inside in recordsInside(record.Path) do
		const object = inside.Instance
		if inside.Type == "Instance" or inside.Orphan or not object.Archivable or not object:IsDescendantOf(model) then continue end
		table.insert(others, object)
		for _, child in if isModelFile(inside) then {} else object:GetChildren() do
			if recordOf[child] then continue end
			error(`{child:GetFullName()} is in something that has a file of its own, so it would not get into the file of this model. Save it to a file, or move it to another place in the model`, 0)
		end
	end
	const isScaled = entry.Properties and entry.Properties.Scale ~= nil and model:IsA("Model")
	if #others == 0 and not entry.Attributes and not entry.Tags and not isScaled or not model.Archivable then return model end

	for _, object in others do object.Archivable = false end -- a copy leaves these out
	const copy = model:Clone()
	for _, object in others do object.Archivable = true end
	for name in entry.Attributes or {} do copy:SetAttribute(name, nil) end
	for _, tag in entry.Tags or {} do copy:RemoveTag(tag) end
	if isScaled then copy:ScaleTo(1) end
	return copy
end

-- What a script or model has to be in its file
function contentOf(record: Record): string
	if record.Type == "Lua" then return textOf(record.Instance) end
	const entry = map.tree[record.Path]
	if entry and type(entry.Missing) == "string" then -- its settings would get into the file of the model
		error(`{entry.Missing} cannot be read, so Lync cannot tell which settings of this model come from there. Nothing was saved`, 0)
	end
	unscaleAbove(record.Names) -- files have the original size
	const success, content: any = pcall(function(): buffer
		return SerializationService:SerializeInstancesAsync({withoutOthers(record)})
	end)
	finishDetails()
	placeChanged = false -- everything is what it was before
	if not success then error(content, 0) end
	return buffer.tostring(content)
end

function saveRecord(record: Record, force: boolean): ()
	checkProject()
	if record == groupRecord then
		saveCollisionGroups(force)
		groupRecord.Conflict, groupRecord.Clean = false, nil
		checkCollisionGroups()
		noteSoon(GROUPS)
		return
	elseif newObjects[record.Instance] == record then
		return saveNew(record)
	end

	if records[record.Path] ~= record then error("Another version has taken its place", 0) end
	-- What changes from here on may not be in the file
	const instance, edits, changedIn = record.Instance, record.Edits, record.ChangedIn
	local saved: string?, savedSum: number? = nil, nil
	if record.Type == "Model" then saved, savedSum = fingerprintOf(instance) end
	const content = contentOf(record)
	const success, result = pcall(function(): string
		return if record.Folder then createFile(record, content) else saveFile(record.File :: string, record.Hash, force, content)
	end)
	if not success then
		if type(result) == "table" and result.Conflict then
			record.Conflict = true
			error(`{result.Text}. Hold Overwrite in the Lync window to replace it, or Revert to take it`, 0)
		end
		error(result, 0)
	end
	if map.tree[record.Path] then map.tree[record.Path].Hash = result end -- the server may go away before it says so itself
	if record.Instance ~= instance then return applyAgain(record.Path, REDO_SECONDS) end -- undo has brought back another one in the meantime
	record.Hash, record.Clean, record.Conflict, record.Known = result, nil, false, {}
	if record.IsDamaged then note(DAMAGED_SAVED, nameOf(record)) end
	record.IsDamaged = false
	if record.Type == "Lua" then rememberText(record.Path, result) end
	local hasTakenOver = false
	for _, other in if record.Type == "Model" then records else {} do
		const isFromElsewhere = string.sub(other.Path, 1, #record.Path + 1) ~= record.Path .. "/"
		-- Somebody has moved it in there, or its file is gone. Now it belongs to this file
		if (isFromElsewhere or other.Orphan) and other.Instance:IsDescendantOf(record.Instance) then
			if map.tree[other.Path] then note(HAS_TWO_FILES, nameOf(other)) end
			forget(other)
			const index = indexOfState(other.Path, other.Instance)
			if index then
				formerById[formerStates[other.Path][index].Id] = nil -- it is a part of this model
				if other.Orphan then table.remove(formerStates[other.Path], index) end -- any other can go back to its own place with undo
			end
			hasTakenOver = true
		end
	end
	if record.Type == "Lua" then
		checkScript(record)
	elseif record.Edits == edits and record.ChangedIn == changedIn then
		record.Edits = 0
		if hasTakenOver then saved, savedSum = fingerprintOf(instance) end
		setFingerprint(record, saved, savedSum)
		setEdited(record, false)
		unchecked[record] = true -- not every change on the way was counted, see touch
		scheduleCheck()
	else
		if not record.Edited then record.Edits, record.Unseen, record.Fingerprint = 1, ROUNDED, nil end -- undo has taken the edit back in the meantime, but the file has it
		record.Original, record.OriginalSum, restless[record] = saved, savedSum, true -- that is in the file now
		setEdited(record, true)
		scheduleCheck()
	end
	noteSoon(record.Path)
end

function ignoreRecord(record: Record): ()
	if newObjects[record.Instance] == record then
		record.Edited = false
		return
	elseif record == groupRecord then
		record.Clean = completeCollisionGroups(getCurrentCollisionGroups())
	elseif record.Type == "Lua" then
		record.Clean = sourceHash(textOf(record.Instance))
	else
		record.Edits, record.Clean = 0, true
		setFingerprint(record, fingerprintOf(record.Instance))
	end
	record.Conflict = false
	setEdited(record, false)
end

function revertRecord(record: Record): ()
	checkProject()
	if record == groupRecord then
		revertCollisionGroups()
		groupRecord.Conflict, groupRecord.Clean = false, nil
		checkCollisionGroups()
		noteSoon(GROUPS)
		return
	end

	const path = record.Path
	const data = map.tree[path]
	if data and data.Missing then error("Something that belongs to it cannot be read, so it stays as it is. The terminal in which Lync runs says what", 0) end
	const file = data and fetchFiles({{data.Path, data.Type}})[1]
	if not file then error("The server could not send the file", 0) end

	-- The object changes only now that the content of the file is here, and everything stays as it was when that is no good
	const hash, former = record.Hash, record.Instance
	if record.Type == "Lua" then record.Hash, record.Edited = nil, false end -- a model with an edit goes, and undo can bring it back as such
	beginStep()
	ownStep.Paths[path] = true
	const success, message = pcall(buildPath, path, file)
	finishApplying()
	finishStep("Revert")
	const now = records[path]
	if not now or now.Hash ~= file.Hash or now.Edited then
		record.Hash, record.Edited = hash, true
		error(if success then "The file could not be loaded" else message, 0)
	end
	const index = if record.Type == "Lua" then indexOfState(path, former) else nil
	if index then formerStates[path][index].Hash, formerStates[path][index].Edited = hash, true end -- so can a script of another class
	noteSoon(path)
end

do
	const MAX_NEW_LISTED = 100 -- So many new objects are in the window at once. When there are more, they belong together, and not into a file each

	-- By path: the folders on disk whose objects the next first sync clears away when they are in no file. Only there somebody can lose new objects, and only there Lync can
	-- make files for them.
	local clearedFolders: {[string]: string} = {}
	local clearedFoldersOf = ""
	function getClearedFolders(): {[string]: string}
		const version = `{map.info.SessionId} {map.info.Revision}`
		if version == clearedFoldersOf then return clearedFolders end
		clearedFolders, clearedFoldersOf = {}, version
		for path, entry in map.tree do
			if entry.Type ~= "Instance" or not entry.Path then continue end
			local above: string? = path
			while above do
				const around = map.tree[above]
				if around and (isModelFile(around) or around.Missing) then break end -- see searchContainer
				if around and around.ClearOnSync then
					clearedFolders[path] = entry.Path
					break
				end
				above = string.match(above, "^(.*)/")
			end
		end
		return clearedFolders
	end

	-- Whether an object belongs to a file. What had to stay where it is because something else has the place of its file, see leaveThere, is like a new one
	function hasFile(instance: Instance): boolean
		const record = recordOf[instance]
		return record ~= nil and not (record.Orphan and string.find(record.Path, "%z") ~= nil)
	end

	-- Whether somebody has made this object in a folder of the project, so that the next first sync would remove it. What has a record came from a file, or it stays
	function isNew(instance: Instance, folder: Instance, path: string): boolean
		if hasFile(instance) or not instance.Archivable or MADE_BY_STUDIO[instance.ClassName] or isBuiltIn(instance) or isEmptyFolder(instance) then return false end
		if instance == workspace.CurrentCamera or instance.Name == MANIFEST_NAME then return false end
		const itsPath = `{path}/{instance.Name}`
		const entry, around = map.tree[itsPath], recordOf[folder]
		if not entry or around and not isInPlace(around) or childAt(folder, itsPath, instance.Name) ~= instance then return true end
		-- It is in the place of a file. The next sync takes it for the object of that, but not when it can become no such thing
		return not (isModelFile(entry) or entry.Missing or instance.ClassName == classOf(itsPath, entry) or instance:IsA("Folder") or instance:IsA("LuaSourceContainer"))
	end

	-- Whether what is new in this folder gets files of its own. When somebody has moved the folder into a new object or a model, all of it belongs to that
	function isOpenFolder(folder: Instance): boolean
		local above: Instance? = folder.Parent
		while above and above ~= game do
			if above.Parent ~= game and (not recordOf[above] or isModelFile(recordOf[above])) then return false end
			above = above.Parent
		end
		return above == game
	end

	const SCRIPT_CONTEXTS = {Legacy = "--@script\n", Server = "--@script:server\n", Client = "--@script:client\n"}

	-- The lines that a script needs at its beginning to be the same in a file of its own, see readDirectives in mapper.js. Nil for everything that only a model file can hold
	function directivesOf(instance: any): string?
		if not instance:IsA("LuaSourceContainer") or #instance:GetChildren() > 0 or next(instance:GetAttributes()) ~= nil or #instance:GetTags() > 0 then return nil end
		const isReadable, text = pcall(textOf, instance)
		local lines: string? = nil
		if instance.ClassName == "ModuleScript" then
			lines = ""
		elseif instance.ClassName == "Script" then
			lines = SCRIPT_CONTEXTS[instance.RunContext.Name]
		elseif instance.ClassName == "LocalScript" and instance.RunContext == Enum.RunContext.Legacy then
			lines = "--@localscript\n"
		end
		if not isReadable or not lines then return nil end
		if lines ~= "" and not instance.Enabled then lines ..= "--@disabled\n" end
		for line in string.gmatch(if string.sub(text, 1, #lines) == lines then string.sub(text, #lines + 1) else text, "[^\n]+") do
			const word = string.match(line, "^%s*(.-)%s*$") :: string
			if string.sub(word, 1, 3) == "--@" then return nil end -- it would make another script of it
			if word ~= "" and string.sub(word, 1, 3) ~= "--!" then break end
		end
		return lines
	end

	-- Which file a new object would have. That changes with its name, for example
	function describeNew(record: Record, path: string, folder: string): ()
		const instance, file = record.Instance, record.File
		record.Type = if directivesOf(instance) then "Lua" else "Model"
		record.Path = `{path}/{(string.gsub(instance.Name, "/", "\1"))}`
		record.Names = namesOf(record.Path)
		record.File, record.Folder = `{folder}/{instance.Name}.{if record.Type == "Lua" then "luau" else "rbxm"}`, folder
		if record.File ~= file then updateChangedFilesUI() end
	end

	-- Lists what somebody has put into folders of the project and what is in no file. This looks only at what is directly in these folders, twice a second, so nothing has to be
	-- listened to, and whatever undo, other plugins or Lync itself do to the place, the list is right a moment later.
	local hasToldOfMore = false
	function findNewObjects(): ()
		const folders = if hasSynced and map and not isManagedLane() then getClearedFolders() else {}
		const pause = newPause(BACKGROUND_SLICE_SECONDS)
		const there: {[Instance]: true} = {}
		local listed, hasMore = 0, false
		for _, record in newObjects do
			if record.Edited then listed += 1 end
		end
		for path, folder in folders do
			const around = records[path]
			const container = if isService(path) then instanceAt(path:split("/")) elseif around and recordOf[around.Instance] == around then around.Instance else nil
			if not container or not isOpenFolder(container) then continue end
			for _, child in container:GetChildren() do
				pause()
				if connecting or working then return end -- what is new now may be the object of a file in a moment
				if hasFile(child) or child.Parent ~= container then continue end
				local record = newObjects[child]
				if not record and listed >= MAX_NEW_LISTED then
					hasMore = hasMore or isNew(child, container, path)
					continue
				end
				if not isNew(child, container, path) then
					const itsPath = `{path}/{child.Name}`
					const entry = map.tree[itsPath]
					if entry and not entry.Missing and not records[itsPath] and not failures[itsPath] and child ~= workspace.CurrentCamera then applyAgain(itsPath) end -- redo had taken away what was there before
					continue
				end
				if not record then
					record = newRecord(path, {Type = "Model"}, child, nil)
					record.Edited = true
					newObjects[child] = record
					listed += 1
				end
				there[child] = true
				describeNew(record, path, folder)
			end
		end
		for instance, record in newObjects do
			if there[instance] or not record.Edited then continue end
			newObjects[instance] = nil
			updateChangedFilesUI()
		end
		if hasMore and not hasToldOfMore then
			warn(`[Lync] - There are more than {MAX_NEW_LISTED} new objects that are in no file, so the Lync window does not list all of them. Put those that belong together into one Model or Folder, which becomes one file`)
		end
		hasToldOfMore = hasMore
	end

	-- Makes the file for a new object. From the moment in which Lync reads what is in it, it is like any other object with a file. So what somebody changes on it before the
	-- server has answered is an edit, and when the entry of the file comes, the object is already there.
	function saveNew(new: Record): ()
		const instance = new.Instance
		const container: any = instance.Parent
		const path = if recordOf[container] then recordOf[container].Path elseif container and container.Parent == game then "tree/" .. container.ClassName else ""
		const folder = getClearedFolders()[path]
		if not folder or not isOpenFolder(container) or not isNew(instance, container, path) then error("This is not a new object in a folder of the project any more", 0) end
		if instance.Name == "" then error("It has no name, so nobody knows what to call the file. Rename it first", 0) end
		for _, other in container:GetChildren() do
			if other == instance or string.lower(other.Name) ~= string.lower(instance.Name) then continue end
			error(`Something else in {container:GetFullName()} is called "{other.Name}" as well, and every file needs a name of its own. Rename one of them first, or put those that belong together into one Model or Folder`, 0)
		end
		describeNew(new, path, folder)
		const entry = map.tree[new.Path]
		if entry then error(`The project already has something called "{instance.Name}" in this place{if entry.Path then ` ({entry.Path})` else ""}. Rename the new object first`, 0) end

		const lines = directivesOf(instance)
		if lines and string.sub(textOf(instance), 1, #lines) ~= lines then
			ScriptEditorService:UpdateSourceAsync(instance :: any, function(text: string): string
				return lines .. text
			end)
		end
		const data = {Type = new.Type, Path = new.File}
		if recordOf[instance] then forget(recordOf[instance]) end
		findInstance(new.Path, container, data) -- the path can have the record of an object that is elsewhere
		const record = newRecord(new.Path, data, instance, nil)
		record.Folder = folder
		watch(record)
		const success, message = pcall(saveRecord, record, false)
		record.Folder = nil
		if success then
			newObjects[instance] = nil
			return
		end
		-- It goes on as a new one. Undo and redo must not take it for an object whose file is gone, also when somebody has pressed them in the meantime
		if recordOf[instance] then forget(recordOf[instance]) end
		removedPaths[record.Path] = nil
		const index = indexOfState(record.Path, instance)
		if index then
			formerById[formerStates[record.Path][index].Id] = nil
			table.remove(formerStates[record.Path], index)
		end
		error(message, 0)
	end
end

function addChangedFileEntry(record: Record): ()
	const fileEntry = script.UnsavedFileListItem:Clone()
	const selectButton = fileEntry.SelectButton
	fileEntries[record] = fileEntry
	fileEntry.AutomaticSize = Enum.AutomaticSize.Y
	selectButton.Size = UDim2.new(selectButton.Size.X, UDim.new(0, 28)) -- and not as high as the entry, which grows when there is something to say below
	fileEntry.Parent = unsavedFilesFrame
	selectButton.TextLabel:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
		showName(record)
	end)

	if record.Folder then -- There is no file to go back to
		fileEntry.RevertButton.Visible = false
		fileEntry.IgnoreButton.Position = fileEntry.RevertButton.Position
		selectButton.Size += UDim2.fromOffset(74, 0)
	end

	-- Select
	if record ~= groupRecord then
		selectButton.Activated:Connect(function()
			if record.Type == "Lua" and fileEntry:GetAttribute("Selected") then
				ScriptEditorService:OpenScriptDocumentAsync(record.Instance :: LuaSourceContainer)
			end
			Selection:Set({record.Instance})
		end)
		fileEntry:GetAttributeChangedSignal("Selected"):Connect(function()
			if fileEntry:GetAttribute("Selected") then
				selectButton.BackgroundColor3 = selectButton:GetAttribute("BackgroundSelected")
				selectButton.TextLabel.TextColor3 = selectButton:GetAttribute("TextSelected")
			else
				selectButton.BackgroundColor3 = selectButton:GetAttribute("Background")
				selectButton.TextLabel.TextColor3 = selectButton:GetAttribute("Text")
			end
		end)
		fileEntry:SetAttribute("Selected", table.find(Selection:Get(), record.Instance))
	end
	selectButton.MouseEnter:Connect(function()
		if not fileEntry:GetAttribute("Selected") then
			selectButton.BackgroundColor3 = selectButton:GetAttribute("BackgroundHover")
			selectButton.TextLabel.TextColor3 = selectButton:GetAttribute("TextHover")
		end
	end)
	selectButton.MouseLeave:Connect(function()
		if not fileEntry:GetAttribute("Selected") then
			selectButton.BackgroundColor3 = selectButton:GetAttribute("Background")
			selectButton.TextLabel.TextColor3 = selectButton:GetAttribute("Text")
		end
	end)

	-- Ignore, Revert, Save
	local problem: TextLabel? = nil -- Why the last attempt has failed, because not everybody has the Output window open
	const function attempt(func: (Record, ...any) -> (), done: string, verb: string, ...: any): boolean
		const what = if record == groupRecord then "collision group data" else `file: {record.File}`
		if problem then problem:Destroy() end
		const success, result = pcall(exclusively, func, record, ...)
		if success then
			if done ~= "" then print(`[Lync] - {done} {what}`) end
		else
			local reason = tostring(result)
			if string.find(reason, "^HttpError") then reason = `No Lync server answers on port {getPort()} ({reason}). Start Lync and try again. Your version stays in Studio` end
			printError(`Failed to {verb} {what}\n{reason}`)
			problem = require(script.Interface).text(reason, theme:GetColor(Enum.StudioStyleGuideColor.ErrorText), "small", {
				Name = "Problem", Position = UDim2.fromOffset(5, 28), Size = UDim2.new(1, -10, 0, 0), Parent = fileEntry,
			})
		end
		updateChangedFilesUI()
		return success
	end
	connectHoldButton(fileEntry.IgnoreButton, function(): boolean
		return attempt(ignoreRecord, "", "ignore")
	end)
	connectHoldButton(fileEntry.RevertButton, function(): boolean
		return attempt(revertRecord, "Reverted", "revert")
	end)
	local wasMarked = false
	fileEntry.SaveButton.MouseButton1Down:Connect(function()
		const markedAt = fileEntry:GetAttribute("MarkedAt")
		wasMarked = markedAt ~= nil and os.clock() - markedAt > REACTION_SECONDS -- otherwise the user has decided without the mark
	end)
	connectHoldButton(fileEntry.SaveButton, function(): boolean
		return attempt(saveRecord, "Saved", "save", wasMarked)
	end)
end

-- The window can be narrow. Then the folders in front go first, because the end of the path tells which file it is
function showName(record: Record): ()
	const fileEntry: any = fileEntries[record]
	if not fileEntry then return end
	const label, file, mark = fileEntry.SelectButton.TextLabel, record.File :: string, if record.Folder then "New: " else ""
	label.Text = mark .. file .. (if record.Conflict then " (also changed on disk)" else "")
	local rest: string? = file
	while rest and not label.TextFits do
		label.Text = mark .. (if rest == file then file else "…/" .. rest)
		rest = string.match(rest, "^[^/]*/(.+)$")
	end
	if not label.TextFits then label.Text = string.match(file, "[^/]+$") :: string end
end

-- When both sides have changed, Save replaces something that nobody here has seen. So the button says that, and the name has another color, also where there is no room for more
function showConflict(record: Record): ()
	const fileEntry: any = fileEntries[record]
	const selectButton, saveButton = fileEntry.SelectButton, fileEntry.SaveButton
	for _, state in {"Text", "TextHover"} do
		selectButton:SetAttribute(state, if record.Conflict then theme:GetColor(Enum.StudioStyleGuideColor.WarningText) else script.UnsavedFileListItem.SelectButton:GetAttribute(state))
	end
	if not fileEntry:GetAttribute("Selected") then selectButton.TextLabel.TextColor3 = selectButton:GetAttribute("Text") end
	saveButton.Text = if record.Conflict then "Overwrite" else "Save"
	if saveButton.TextLabel.Text ~= "Failed" then saveButton.TextLabel.Text = saveButton.Text end
end

do
	-- Any number of changes in one burst cost one refresh. (Refreshing on every change, with a scan of every entry and of the whole
	-- map each time, locked Studio up when a few thousand scripts changed at once.)
	local changedFilesUpdateScheduled = false
	function updateChangedFilesUI(): ()
		if changedFilesUpdateScheduled then return end
		changedFilesUpdateScheduled = true
		task.defer(function(): ()
			changedFilesUpdateScheduled = false
			updateChangedFilesUINow()
		end)
	end
end

function updateChangedFilesUINow(): ()
	for record, fileEntry in fileEntries do
		if not isListed(record) or records[record.Path] ~= record and newObjects[record.Instance] ~= record and record ~= groupRecord then
			fileEntry:Destroy()
			fileEntries[record] = nil
		end
	end

	const function show(record: Record): ()
		if not isListed(record) then return end
		if not fileEntries[record] then addChangedFileEntry(record) end
		const fileEntry: any = fileEntries[record]
		const isMarked = fileEntry:GetAttribute("MarkedAt") ~= nil
		const isSame = fileEntry.Name == record.File and record.Conflict == isMarked
		fileEntry.Name = record.File
		fileEntry.Instance.Value = record.Instance
		if record.Conflict ~= isMarked then
			fileEntry:SetAttribute("MarkedAt", if record.Conflict then os.clock() else nil)
			showConflict(record)
		end
		if not isSame then showName(record) end -- Studio has to lay out the text for that, and there can be thousands
	end
	for _, record in records do
		show(record)
	end
	for _, record in newObjects do
		show(record)
	end
	show(groupRecord)
	widgetFrame.TextLabel.Visible = next(fileEntries) == nil
	showStatus()
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Applying the map
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Compares what came from JSON
function sameValue(a: any, b: any): boolean
	if a == b then return true end
	if type(a) ~= "table" or type(b) ~= "table" then return false end
	for key, value in a do
		if not sameValue(value, b[key]) then return false end
	end
	for key in b do
		if a[key] == nil then return false end
	end
	return true
end

-- What leads from one tree to another, in the form in which the server sends changes: the new entry, or false for one that is gone. What is
-- in an instance that has to be made anew counts as changed, too.
function changesBetween(old: any, new: any): {[string]: any}
	const changes: {[string]: any} = {}
	const remade: {[string]: true} = {}
	for path, entry in new do
		if not sameValue(old[path], entry) then
			changes[path] = entry
			if old[path] and (old[path].Type ~= entry.Type or classOf(path, old[path]) ~= classOf(path, entry)) then remade[path] = true end
		end
	end
	for path in old do
		if new[path] == nil then changes[path] = false end
	end
	if next(remade) then
		for path, entry in new do
			local above = path:match("^(.*)/")
			while above and not changes[path] do
				if remade[above] then changes[path] = entry end
				above = above:match("^(.*)/")
			end
		end
	end
	return changes
end

-- A file that was saved from this Studio comes back as a change of its entry. Then there is nothing to do.
function isEcho(path: string, entry: any): boolean
	const record = records[path]
	const before = previousEntries[path]
	if not (entry and before and record and record.Hash and record.Hash == entry.Hash and isInPlace(record)) or record.Conflict or incomplete[path] then return false end
	const same = table.clone(before)
	same.Hash, same.Size = entry.Hash, entry.Size
	return sameValue(same, entry)
end

-- The file is gone, but what Studio has of it stays
function makeOrphan(record: Record): ()
	record.Orphan, record.Conflict = true, false
	updateChangedFilesUI()
end

function nameOrphans(paths: {string}): ()
	for _, path in paths do
		const record = records[path]
		if record and record.Orphan and record.Edited then
			note(NO_FILE_LEFT, nameOf(record))
		end
	end
end

-- The entry of the model file that the project puts this entry into, if there is one
function modelAround(path: string): string?
	local above = path:match("^(.*)/")
	while above and not (map.tree[above] and isModelFile(map.tree[above])) do above = above:match("^(.*)/") end
	return above
end

-- Has the model around an entry come anew, because its file may have something of its own in this place. Returns false when there is none, or somebody has
-- edited it.
function renewModelAround(path: string): boolean
	const model = modelAround(path)
	const record = if model then records[model] else nil
	if not model or not IS_PLAYTEST_SERVER and not (record and isModelFile(record) and not isEdited(record)) then return false end -- it may still be a folder
	incomplete[model] = true
	applyAgain(model)
	return true
end

-- Whether an entry belongs to a package that cannot be downloaded right now. What the place has of it stays until it can.
function isInMissingPackage(path: string): boolean
	local above = path:match("^(.*)/")
	while above and not map.tree[above] do above = above:match("^(.*)/") end
	return above ~= nil and map.tree[above].Missing ~= nil
end

-- The file or folder of an entry is gone, so what it made in Studio goes as well, but nothing that exists only there. What is below the entry
-- has been removed before.
function removePath(path: string): ()
	const record = records[path]
	if isInMissingPackage(path) then return end
	ownStep.Paths[path] = true
	rememberDropped(path, {})
	if isService(path) then
		const service = instanceAt(path:split("/")) -- somebody may have misspelled it
		if service then takeAwayDropped(path, service, {}) end -- it stays itself, but not what the project had set on it
		return
	end
	removedPaths[path] = math.huge
	if record and recordOf[record.Instance] ~= record then
		if not isInPlace(record) then return forget(record) end -- its object belongs to another file now
		takeBack(record)
	end
	if record and record.Type == "Lua" then checkScript(record) end -- somebody may be typing in it right now
	if record and (isEdited(record) or not isInPlace(record)) then
		const isGone = not record.Edited and not record.Instance:IsDescendantOf(game)
		if isGone and (record.Type == "Model" or #record.Instance:GetChildren() == 0) then
			removeInstance(record.Instance) -- gone on both sides, so it must not come back with the folder it was in
		else
			makeOrphan(record) -- where it was moved to in Studio, there it can stay
		end
		return
	end
	local instance = if record then record.Instance else nil
	if IS_PLAYTEST_SERVER then instance = instanceAt(path:split("/")) end -- there are no records
	if not instance then return end

	const isInModel = renewModelAround(path)
	const former: any = record or previousEntries[path]
	local hasWorkInside = false
	if isInModel or former and isModelFile(former) then
		for _, inside in recordsInside(path) do
			if isEdited(inside) then hasWorkInside = true end
		end
	else
		for _, child in instance:GetChildren() do
			if not map.tree[path .. "/" .. child.Name] then hasWorkInside = true end
		end
	end
	if hasWorkInside then
		if not (record and record.Orphan) then note("Deleted on disk, but it holds something that exists only in Studio, so it stays there and is no longer synced", instance:GetFullName()) end
		if record then makeOrphan(record) end
		return
	end
	unscaleAbove(path:split("/"))
	if not removeInstance(instance) then takeAwayDropped(path, instance, {}) end -- Studio does not let go of it, for example of the terrain
end

-- Applies map entries, parents first. Returns false when the Studio was claimed as a lane part-way; the lane owner then replaces everything.
function applyPaths(paths: {string}): boolean
	table.sort(paths)
	for _, record in table.clone(displaced) do
		if records[record.Path] == record and recordOf[record.Instance] ~= record and isInPlace(record) then takeBack(record) end
	end
	const pause = newPause()
	const errors: {[string]: {string}} = {}
	for _, path in paths do
		if isManagedLane() then return false end
		ownStep.Paths[path] = true
		const success, message = pcall(buildPath, path)
		if not success and tryLater(path) then
			const text = tostring(message)
			errors[text] = errors[text] or {}
			table.insert(errors[text], nameOfEntry(path, map.tree[path]))
		end
		pause()
	end
	for message, names in errors do
		printError(`{listNames(names)}: {message}`)
	end
	return true
end

-- The entries whose time to be applied again has come. In the middle of a step only those that need nothing new from the server. What belongs into
-- another one of them is not among them: that one has to be there first.
function takeFailures(isInStep: boolean): {string}
	const due: {[string]: true}, ready: {string} = {}, {}
	for path, failure in failures do
		if not map.tree[path] then
			failures[path] = nil
		elseif os.clock() >= failure.At and (failure.IsReady or not isInStep) then
			due[path] = true
		end
	end
	for path in due do
		local above = path:match("^(.*)/")
		while above and not due[above] do above = above:match("^(.*)/") end
		if above then continue end
		failures[path].At = math.huge -- only another failure that may go away sets a new time
		table.insert(ready, path)
	end
	return ready
end

-- Waits for the files, then sets the properties and attributes, whose values may name anything else in the place
function finishApplying(): ()
	waitForFiles()
	for _ = 1, MAX_NESTED_FILES do
		const inside = takeFailures(true) -- what other files put into a model can go there now, and after that what they put into these
		if #inside == 0 then break end
		applyPaths(inside)
		waitForFiles()
	end
	if not isManagedLane() then
		for _, scheduled in scheduledAfterSync do
			task.spawn(scheduled.Func, unpack(scheduled.Args))
		end
		finishDetails()
	end
	table.clear(scheduledAfterSync)
	for _, record in records do -- only now everything is there that other files put into these
		if record.Type ~= "JsonModel" or record.Fingerprint or record.Edited then continue end
		setFingerprint(record, fingerprintOf(record.Instance, true))
		noteSoon(record.Path)
	end
	printNotices()
end

-- Brings the map and this Studio to a later state of the project
function applyChanges(changes: {[string]: any}): ()
	const changed, removed, arrived = {}, {}, {}
	beginStep()
	for path, entry in changes do
		if not (entry and entry.Missing) and map.tree[path] and map.tree[path].Missing then table.insert(arrived, path) end
		if previousEntries[path] == nil then previousEntries[path] = map.tree[path] end
		map.tree[path] = entry or nil
		const failure = failures[path]
		failures[path] = nil
		if not entry then
			incomplete[path] = nil
			table.insert(removed, path)
		elseif isEcho(path, entry) then
			if failure then failures[path] = failure else previousEntries[path] = nil end -- undo may have taken back one of its settings, and that comes again
		else
			-- An object that has stayed without a file still has what its file had said about it
			if not previousEntries[path] and droppedSettings[path] and records[path] then previousEntries[path] = withDropped(path) end
			table.insert(changed, path)
		end
	end
	if isManagedLane() then return end -- it keeps its map current but applies nothing

	noteIncoming(changed)
	for _, path in arrived do -- it could not be downloaded or read until now. What only the version from before that had goes with it
		for _, inside in recordsInside(path) do
			if not map.tree[inside.Path] then table.insert(removed, inside.Path) end
		end
	end
	table.sort(removed, function(a, b) return a > b end) -- what is in a folder before the folder
	for _, path in removed do
		const success, message = pcall(removePath, path)
		if not success then printError(`{path}: {tostring(message)}`) end
		previousEntries[path] = nil
	end
	for _, path in changed do
		const entry, before = map.tree[path], previousEntries[path]
		if before and (before.Type ~= entry.Type or classOf(path, before) ~= classOf(path, entry)) then renewModelAround(path) end
	end
	applyPaths(changed)
	nameOrphans(removed) -- only now, because one may have found its file under another name
	finishApplying()
	finishStep(SYNC_STEP)
end

-- Does what has to be done again, or later: entries that could not be applied, and what Lync had removed when undo has brought it back
function retryFailures(): ()
	-- Whatever Lync changes now ends the chance to redo
	if next(lostTexts) and os.clock() - lastHistoryStep < LOST_TEXT_SECONDS and ChangeHistoryService:GetCanRedo() then return end
	table.clear(lostTexts)
	const due = if isManagedLane() then {} else takeFailures(false)
	const gone = {}
	for path, at in removedPaths do
		if os.clock() >= at then table.insert(gone, path) end
	end
	if #due + #gone == 0 then return end
	beginStep()
	noteIncoming(due)
	table.sort(gone, function(a, b) return a > b end)
	for _, path in gone do
		removedPaths[path] = nil
		if not map.tree[path] then removePath(path) end
		if isService(path) then previousEntries[path] = nil end
	end
	applyPaths(due)
	finishApplying()
	finishStep(SYNC_STEP)
	for _, record in records do
		if record.Edited and record.IsUndone then restless[record] = true end -- with its settings it may be what it was
	end
	scheduleCheck()
end

-- The objects that a first sync would remove although no file could bring them back, by their names in Studio
function findUnexported(tree: any): {string}
	const names: {string} = {}
	const seen: {[Instance]: true} = {} -- One such container can be in another
	for path, entry in tree do
		const container = if entry.ClearOnSync and not isModelFile(entry) then instanceAt(path:split("/")) else nil
		if not container then continue end
		searchContainer(container, path, tree, function(instance: Instance): ()
			collectUnexported(instance, names, seen)
		end, function() end)
	end
	return names
end

-- Whether a place without notes holds something in the places of these entries that somebody may have worked on
function mayHoldWork(tree: any): boolean
	const pause = newPause()
	for path, entry in tree do
		if entry.TerrainRegion and workspace.Terrain:CountCells() > 0 then return true end
		const names = path:split("/")
		const instance = if #names > 2 then instanceAt(names) else nil
		if instance and isModelFile(entry) then return true end
		if instance and instance:IsA("LuaSourceContainer") then
			const success, text = pcall(textOf, instance)
			if not success or text ~= "" and not (entry.Type == "Lua" and timed("hashing", hasHash, text, entry.Hash)) then return true end
		end
		pause()
	end
	return false
end

-- The first sync of a project in this Studio. It takes the files, except where somebody has changed something in this place, and removes what "clear on
-- sync" containers have beyond them.
function runFullSync(newMap: any): ()
	const started = os.clock()
	const isOtherProject = map ~= nil and not isSameGame(newMap.info)
	table.clear(previousEntries)
	map = newMap
	fullSync = true
	workspace:SetAttribute(SYNCING_ATTRIBUTE, true)

	const success, finished = pcall(function(): boolean
		(Instance.new("ModuleScript") :: any).Source = "--" -- an error at once, and not for each script, as long as the user has not allowed Lync to change scripts
		const paths = {}
		for path in map.tree do
			table.insert(paths, path)
		end
		const gone, inModels = {}, {}
		for path, record in records do
			if map.tree[path] then
				record.File = map.tree[path].Path -- also when the entry has to wait, because without a file it is not listed
				if isOtherProject and record.Edited then record.Hash, record.Clean, record.Edits, record.Edited, record.Conflict = nil, nil, 0, false, false end
			elseif not isInMissingPackage(path) then
				if isEdited(record) then
					table.insert(gone, path)
				elseif modelAround(path) then
					table.insert(inModels, path)
				end
				makeOrphan(record)
			end
		end
		table.sort(inModels, function(a, b) return a > b end)
		noteIncoming(paths)

		if map.info.CollisionGroups and not isManagedLane() then
			syncCollisionGroups()
			noteSoon(GROUPS)
		end
		for _, path in inModels do removePath(path) end -- otherwise it stays in a model that somebody has edited, and Save makes it a part of that
		const isWhole = applyPaths(paths)
		nameOrphans(gone)
		for _, record in records do
			if isListed(record) and not record.Conflict and not table.find(notices[STILL_UNSAVED] or {}, nameOf(record)) then note(STILL_UNSAVED, nameOf(record)) end
		end
		finishApplying()
		return isWhole and not isManagedLane() -- it may have become one while the files were on their way
	end)
	fullSync, placeChanged = false, false
	workspace:SetAttribute(SYNCING_ATTRIBUTE, nil)

	for _, record in records do
		if record.Orphan and not record.Instance:IsDescendantOf(game) then forget(record) end
	end
	for path, entry in if IS_PLAYTEST_SERVER or isManagedLane() then {} else map.tree do
		const names = path:split("/")
		const instance = if #names > 2 and not records[path] then instanceAt(names) else nil
		if not instance or recordOf[instance] or instance == workspace.CurrentCamera then continue end
		-- Its file has not arrived, but what somebody does to it is work
		if entry.Type == "Lua" then
			if instance:IsA("LuaSourceContainer") then addRecord(path, entry, instance, sourceHash(textOf(instance))) end
		else
			addRecord(path, entry, instance, nil).Unclear = if entry.Type == "Model" then UNKNOWN_HASH else nil -- it is compared before it is replaced
		end
	end
	local missing = 0
	for _ in failures do missing += 1 end
	const function amount(key: string): number
		return syncStats[key] or 0
	end
	const function seconds(key: string): string
		return string.format("%.1f", amount(key))
	end
	const summary = `{amount("Lua unchanged")} scripts unchanged, {amount("Lua fetched")} fetched, {math.round(os.clock() - started)} s`
		.. (if not success then ", failed" elseif not finished then ", stopped: became a lane" elseif missing > 0 then `, {missing} not in place yet` else "")
		.. ` | connect began {string.format("%.1f", started - amount("map") - amount("looking") - PLUGIN_LOADED_AT)}s after the plugin loaded, map {seconds("map")}s, looking for changes {seconds("looking")}s, clear {seconds("clearing")}s, hashing {seconds("hashing")}s`
		.. `, {amount("Model fetched")} models imported and {amount("Model unchanged")} kept (worker seconds: load {seconds("loading")}, watch {seconds("watching")})`
		.. `, terrain paste {seconds("terrain")}s`
		.. `, {amount("batches")} batch requests ({seconds("fetch")} worker seconds waiting)`
	print("[Lync] - First sync: " .. summary)
	workspace:SetAttribute(LAST_SYNC_ATTRIBUTE, summary)

	if not success then
		map = nil :: any
		autoPaused = true
		error(`Initial sync failed: {tostring(finished)}`, 0)
	end
	openingTexts = nil
	if finished then
		isPlaceKnown, hasSynced = true, true
		makeManifest() -- before the history begins, because undo could take back that it was made
		ownStep.Last = lastChange
		scheduleCheck(0)
		for _, list: any in {removedPaths, ownSteps, droppedSettings, writtenTexts, lostTexts, formerStates, formerById, formerModels, formerTerrains} do
			table.clear(list)
		end
		formerSize = 0
		ChangeHistoryService:ResetWaypoints()
		ChangeHistoryService:SetWaypoint("Initial Sync")
	else
		print("[Lync] - This Studio became an SDRP Autopilot lane during the first sync: stopped syncing.")
	end
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Connection
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

const isPlaytestSync = IS_PLAYTEST_SERVER and syncDuringTest and workspace:GetAttribute(ACTIVE_ATTRIBUTE) ~= nil
	and workspace:GetAttribute(LANE_ATTRIBUTE) == nil -- Autopilot tests one certain state of the files there
const acceptedProjects: {[string]: true} = {} -- Projects for another place that the user wants to sync here anyway
local portIsFixed = false -- The place says which port it is
local failedPolls = 0
local nextAttempt = 0
local asked: string? = nil -- What Lync has asked before a first sync
local askedAt = -math.huge
local askedState = "" -- See placeState
local lastProblem: string? = nil -- So that attempts every few seconds say the same thing once

-- Places that connect without a click
function connectsByItself(): boolean
	if IS_PLAYTEST_SERVER then return isPlaytestSync end
	return isSdrpDev() or portIsFixed
end

-- Whether Lync connects by itself as soon as there is a server
function isWaiting(): boolean
	return not connected and not connecting and not autoPaused and (lostConnection or connectsByItself())
end

-- Tells other tools, and a playtest of this place, that this Studio is connected
function markActive(): ()
	if IS_PLAYTEST_SERVER then return end
	const function mark(attribute: string, value: any): ()
		if workspace:GetAttribute(attribute) ~= value then workspace:SetAttribute(attribute, value) end
	end
	mark(ACTIVE_ATTRIBUTE, if connected then true else nil)
	mark(ACTIVE_PORT_ATTRIBUTE, if connected then tonumber(getPort()) else nil)
	mark(ACTIVE_STATE_ATTRIBUTE, if connected then `{map.info.SessionId} {map.info.Revision}` else nil)
end

function showConnection(): ()
	showStatus()
	const text = if connecting then "" elseif connected then "Pause" elseif isWaiting() then "Waiting" elseif map and not needsFullSync then "Resume" else "Sync"
	if connect.Text == text then return end
	connect.Text = text
	portTextBox.TextEditable = not connected and not connecting and not portIsFixed
	setConnectTheme()
	if connecting and not connect.Frame.Visible then
		connect.Frame.Visible = true
		-- Not RenderStepped, because a playtest runs the plugin on its server, where that is not allowed
		local spin: RBXScriptConnection; spin = RunService.Heartbeat:Connect(function(): ()
			if not connecting then
				spin:Disconnect()
				connect.Frame.Visible = false
				return
			end
			connect.Frame.UIStroke.UIGradient.Rotation = (tick() % 1) * 360
		end)
	end
end

function disconnect(): ()
	connected = false
	markActive()
	showConnection()
end

-- Whether a server has the project that is in this place already, maybe from another folder
function isSameGame(info: any): boolean
	return map.info.Name == info.Name and map.info.ExperienceId == info.ExperienceId and map.info.PlaceId == info.PlaceId
end

-- Whether the project says that it is for another place. An ID of 0 on either side says nothing.
function belongsElsewhere(info: any): boolean
	if isSdrpDev() then return not matchesPlace(info) end
	const function differs(ours: number, theirs: number?): boolean
		return ours ~= 0 and theirs ~= nil and theirs ~= 0 and ours ~= theirs
	end
	-- Whoever gives a place its own port means the project there, also in a second place of the game, for example for tests
	return differs(game.GameId, info.ExperienceId) or not portIsFixed and differs(game.PlaceId, info.PlaceId)
end

-- Whether the project belongs into this place, as far as Lync can tell. Says so when only the user can decide that.
function mayOpen(info: any, automatic: boolean): boolean
	if IS_PLAYTEST_SERVER or map and map.info.ProjectId == info.ProjectId or acceptedProjects[info.ProjectId] then return true end
	const unsaved = if map and not isSameGame(info) and not automatic then listUnsaved() else {}
	if #unsaved > 0 then
		acceptedProjects[info.ProjectId] = true
		autoPaused = true
		sayProblem(`This place has unsaved changes for the project "{map.info.Name}": {listNames(unsaved)}. The server on port {getPort()} has another one, "{info.Name}". Start Lync with the first one to save them, or press Sync again to give them up`, automatic)
		return false
	elseif belongsElsewhere(info) then
		if not automatic then
			acceptedProjects[info.ProjectId] = true
			autoPaused = true
		end
		sayProblem(`The project "{info.Name}" on port {getPort()} belongs to another place (experience {info.ExperienceId or 0}, place {info.PlaceId or 0}). {if automatic then "Lync does not sync it here by itself" else "Press Sync again to sync it into this one anyway"}`, automatic)
		return false
	elseif automatic and map and not connectsByItself() then
		autoPaused, needsFullSync = true, true
		sayProblem(`The Lync server on port {getPort()} now serves another project, "{info.Name}". Press Sync to load that one into this place`, automatic)
		return false
	end
	return true
end

-- What tells one version of a place from another, together with the project
function placeState(info: any): string
	local textLength, objectCount = 0, 0
	for _, text in openingTexts or {} do textLength += #text end
	for _, name in SCRIPT_SERVICES do
		const service = game:FindService(name)
		if service then objectCount += #service:GetDescendants() end
	end
	return `{info.ProjectId} {game.PlaceVersion} {textLength} {objectCount}`
end

-- Whoever has pressed Sync is not asked again when the same version of the place is opened the next time, because nobody has saved it since. If more of it is not on
-- disk by now, that was there when the user gave the answer. All of that only counts as long as nobody has done anything since the place was opened.
function wasAnswered(state: string): boolean
	return (plugin:GetSetting("Lync_Answers") or {})[tostring(game.PlaceId)] == state and not ChangeHistoryService:GetCanUndo()
end

function rememberAnswer(state: string): ()
	if game.PlaceVersion == 0 or isTeamCreateSession() then return end -- without a version, or it can change without a new one
	const answers = plugin:GetSetting("Lync_Answers") or {}
	answers[tostring(game.PlaceId)] = state
	plugin:SetSetting("Lync_Answers", answers)
end

-- Follows the server, after this Studio was brought up to date with it. Returns false, after saying why, when something would be lost that
-- nobody asked for.
function openSession(info: any, automatic: boolean): boolean
	const isSameProject = map ~= nil and map.info.ProjectId == info.ProjectId
	if isSameProject and map.info.SessionId == info.SessionId then return true end -- the next look at the server brings what has changed

	table.clear(syncStats)
	const newMap = timed("map", lyncGet, {Key = serverKey, Type = "Map"})
	if newMap.info.SessionId ~= info.SessionId then error("The Lync server was restarted at this moment. Try again", 0) end
	if newMap.info.CollisionGroups then newMap.info.CollisionGroups = completeCollisionGroups(newMap.info.CollisionGroups) end
	if newMap.info.Debug then warn("[Lync] - Map:", newMap) end

	if IS_PLAYTEST_SERVER and not isSameProject then
		map = newMap
		-- A playtest is a copy of the place, so it holds everything already but what has changed since it was copied. That comes with the next poll
		const state = tostring(workspace:GetAttribute(ACTIVE_STATE_ATTRIBUTE)):split(" ")
		if state[1] == newMap.info.SessionId then
			map.info.Revision = tonumber(state[2]) or newMap.info.Revision
			for path in askForChanges().Changes do map.tree[path] = nil end
		end
	elseif isManagedLane() then
		map = newMap
		print("[Lync] - This Studio is an SDRP Autopilot lane: connected without syncing.")
		workspace:SetAttribute(LAST_SYNC_ATTRIBUTE, "lane: connected without syncing")
	elseif isSameProject then
		-- The server was restarted. To this Studio that is a longer pause
		exclusively(function(): ()
			const changes = changesBetween(map.tree, newMap.tree)
			const groups = newMap.info.CollisionGroups
			newMap.info.CollisionGroups = if groups then map.info.CollisionGroups else nil
			map.info = newMap.info
			if groups then receiveCollisionGroups(groups) end
			applyChanges(changes)
		end)
	else
		if blocksTeamCreateSync(newMap.tree) then
			autoPaused = true
			return false
		end
		while not areNotesRead do task.wait() end
		if not isPlaceKnown or isTeamCreateSession() then readNotes() end -- in Team Create the place, or a part of it, may have arrived after the plugins had started
		if not isPlaceKnown and not openingTexts then openingTexts = readScripts() end
		-- Nobody has asked for an automatic sync, and where Lync connects by itself, the first press is only meant to make it connect. A later one is the answer.
		-- What somebody has done since the place was opened is in no saved version of it, so then Lync always asks. Whoever goes on working after the question
		-- is asked again, because what it said is not all any more.
		const hasWorked = ChangeHistoryService:GetCanUndo()
		if automatic or hasWorked or connectsByItself() and not asked then
			const isUnclear = not isPlaceKnown and timed("looking", mayHoldWork, newMap.tree)
			const objects = timed("looking", findUnexported, newMap.tree)
			table.sort(objects)
			const state = placeState(newMap.info)
			const question = `{state} {isUnclear} {table.concat(objects, "\n")}`
			const isAnswered = wasAnswered(state) or question == asked and os.clock() - askedAt < ANSWER_SECONDS
			if not isAnswered and (#objects > 0 or isUnclear) then
				autoPaused, needsFullSync, asked, askedAt, askedState = true, true, question, os.clock(), state
				warn(`[Lync] - Lync did not sync {if automatic then "by itself" else "yet"}, because work in this place could be lost.`
					.. (if map then " The server has the project from another folder now." else "")
					.. (if #objects > 0 then ` Not on disk ({#objects}): {listNames(objects, MAX_NAMES_SHOWN)}. A sync removes these objects, so export what you need to the project folder first. While Lync is connected, its window lists new objects, and Save makes their files.` else "")
					.. (if isUnclear then `{if wasLane then " Autopilot has worked in this place" else " There are no notes of this version of Lync in this place"}, so Lync cannot tell whether somebody has changed scripts, models or terrain in it. A sync replaces them with the files{if hasWorked then ", also models that you have changed since you opened the place" else ""}. When you save or publish the place after that, Lync can tell.` else "")
					.. " Press Sync to go on")
				return false
			end
		end
		exclusively(runFullSync, newMap)
		if asked then rememberAnswer(askedState) end
	end
	return true
end

function sayProblem(problem: string, automatic: boolean): ()
	if automatic and problem == lastProblem then return end
	lastProblem = problem
	printError(problem)
end

-- Automatic attempts keep quiet about a server that does not answer, and show no spinner until there is one
function connectToServer(automatic: boolean): ()
	if connected or connecting then return end
	const function begin()
		connecting = true
		showConnection()
	end
	if not automatic then begin() end

	const hasServer, info = pcall(getProjectInfo)
	if automatic and (connected or connecting or autoPaused) then return end -- the user was faster

	local opened = false
	local problem: any = nil
	if not hasServer then
		problem = info
	elseif mayOpen(info, automatic) then
		if automatic then begin() end
		const success, result = pcall(openSession, info, automatic)
		if success then opened = result else problem = result end
	end

	connecting = false
	if opened then
		if lostConnection then print("[Lync] - Connected again") end
		connected, lostConnection, needsFullSync, asked = true, false, false, nil
		failedPolls, lastProblem = 0, nil
		table.clear(acceptedProjects) -- the next time it may be a mistake
		markActive()
		if next(unchecked) or next(restless) then scheduleCheck() end -- the comparison of the models needs the server, so it goes on now
	elseif problem ~= nil then
		const text = tostring(problem)
		const isSilence = string.find(text, "^HttpError") ~= nil
		const isStarting = type(problem) == "table" and problem.Status == 503
		if not automatic and isSilence then
			sayProblem(`No Lync server answers on port {getPort()} ({text}). Start Lync, or set the port of its project`, automatic)
		elseif not automatic or not isSilence and not isStarting then
			sayProblem(text, automatic)
		end
	end
	showConnection()
end

-- What has changed on disk since the version of the project that this place has
function askForChanges(): any
	return lyncGet({Key = serverKey, Type = "ModifiedSince", Session = map.info.SessionId, Revision = tostring(map.info.Revision)})
end

function poll(): ()
	const success, result = pcall(askForChanges)
	if not connected then return end -- paused in the meantime
	if success then
		failedPolls = 0
		exclusively(function(): ()
			if not connected then return end
			map.info.Revision = result.Revision
			map.info.CollisionGroupsFile = result.CollisionGroupsFile
			map.info.Git = result.Git
			if result.CollisionGroups then receiveCollisionGroups(completeCollisionGroups(result.CollisionGroups)) end
			if next(result.Changes) then
				if map.info.Debug then warn("[Lync] - Modified:", result.Changes) end
				applyChanges(result.Changes)
			else
				retryFailures() -- only when nothing has changed, because a file that did not arrive may just have gone again
			end
			printNotices()
		end)
		return
	end

	failedPolls += 1
	const status = if type(result) == "table" then result.Status else nil
	if failedPolls < POLLS_UNTIL_LOST and status ~= 409 and status ~= 403 then return end
	lostConnection = true
	nextAttempt = if status == 409 then 0 else os.clock() + RECONNECT_SECONDS
	disconnect()
	warn(`[Lync] - {if status == 409 then "The Lync server was restarted. Connecting again" else `Lost the Lync server ({tostring(result)}). Lync connects again as soon as it can, and keeps track of your changes until then. Press the button to stop that`}`)
end

-- A lane that starts, and one that ends: neither is what Lync has put into this place
function checkLane(): ()
	const claimed = isManagedLane()
	if claimed == laneClaimed then return end
	laneClaimed, wasLane = claimed, not claimed
	forgetPlace()
	if not claimed then
		map = nil :: any
		if connected then disconnect() end
		print("[Lync] - This Studio is no longer an SDRP Autopilot lane and needs a fresh sync.")
		showConnection()
	end
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Status pill and merge conflicts
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Calls a function for the conflict window, which shows people what goes wrong. When nobody answers, Studio only says something like "HttpError: ConnectFail".
function inWords(func: (...any) -> ...any, ...: any): any
	const success, result: any = pcall(func, ...)
	if success then return result end
	error(if string.find(tostring(result), "^HttpError") then "Lync does not answer at the moment. Try again when it is connected" else result, 0)
end

-- Asks the server about conflicts, and returns the text of its answer. With a body it is an order.
function askAboutConflicts(kind: string, parameters: {[string]: string}, body: any?): string
	const query = {}
	for name, value in parameters do table.insert(query, `{name}={HttpService:UrlEncode(value)}`) end
	return inWords(lyncRequest, {
		Url = `{getHost()}/?{table.concat(query, "&")}`;
		Method = if body then "POST" else "GET";
		Headers = {Key = serverKey, Type = kind};
		Body = if body then HttpService:JSONEncode(body) else nil;
	}).Body
end

function listedFiles(): {[string]: Record}
	const files = {}
	for record in fileEntries do
		if not record.Folder then files[record.File :: string] = record end -- a new object can have the name of a file, but it is no version of that
	end
	return files
end

-- Never by force: what somebody else has saved in the meantime is only replaced with Overwrite in the Lync window
function saveListed(file: string): ()
	const record = listedFiles()[file]
	if not record then return end
	const success, result = pcall(inWords, exclusively, saveRecord, record, false)
	updateChangedFilesUINow()
	if not success then error(result, 0) end
end

do
	local pill: any, conflictWindow: any, notice: any = nil, nil, nil

	const function openWindow(): ()
		mainWidget.Enabled = true
		pcall(function() (mainWidget :: any):RequestRaise() end)
	end

	function makeStatus(): ()
		const options = {
			Plugin = plugin;
			Theme = theme;
			Ask = askAboutConflicts;
			Unsaved = listedFiles;
			Save = saveListed;
			OpenLync = openWindow;
			OnList = function() showStatus() end;
		}
		conflictWindow = require(script.Conflicts)(options)
		pill = require(script.Pill)({
			Plugin = plugin;
			Theme = theme;
			OnFix = conflictWindow.open;
			OnClick = function()
				const git = if connected then map.info.Git else nil
				if git and git.ConflictsId ~= "" then conflictWindow.open() else openWindow() end
			end;
		})
		pill.setVisible(plugin:GetSetting("Lync_StatusPill") ~= false)
		plugin.Unloading:Connect(pill.destroy)

		-- The same in the Lync window, for whoever looks there first
		const Interface = require(script.Interface)
		const colors = Interface.colorsOf(theme)
		notice = Interface.make("TextButton", {
			Name = "Conflicts", AutoButtonColor = false, Text = "", BackgroundColor3 = colors.Warning, Position = UDim2.fromOffset(5, 40), Size = UDim2.new(1, -10, 0, 28), Visible = false, Parent = widgetFrame,
		}, {
			Interface.corner(4), Interface.padding(10, 0),
			Interface.text("", colors.OnWarning, "strong", {Name = "Label", AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, -30, 1, 0)}),
			Interface.text("Fix", colors.OnWarning, "strong", {AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.fromScale(1, 1), TextXAlignment = Enum.TextXAlignment.Right}),
		})
		Interface.hover(notice, colors.Warning, colors.WarningHover)
		notice.Activated:Connect(conflictWindow.open)
	end

	function setStatusTheme(): ()
		pill.setTheme(theme)
		conflictWindow.setTheme(theme)
	end

	function toggleStatusPill(): boolean
		const isVisible = plugin:GetSetting("Lync_StatusPill") == false
		plugin:SetSetting("Lync_StatusPill", isVisible)
		pill.setVisible(isVisible)
		return isVisible
	end

	-- Called with every look at the server, and when the list of unsaved files has changed
	function showStatus(): ()
		if not pill then return end -- a playtest has none
		const git = if map then map.info.Git else nil
		local unsaved, models = 0, 0
		for record in fileEntries do
			unsaved += 1
			if record.Type == "Model" then models += 1 end
		end
		conflictWindow.update(git, connected)
		const isWarning = pill.update({
			Connection = if connecting then "connecting" elseif connected then "connected" elseif isWaiting() then "waiting" elseif map and not needsFullSync then "paused" else "off";
			Project = if map then map.info.Name else nil;
			ProjectId = if map then map.info.ProjectId else nil;
			Git = git;
			Unsaved = unsaved;
			UnsavedNoun = if models == unsaved then "model" else "change";
			Conflicts = conflictWindow.list();
			IsSorting = conflictWindow.isOpen();
		})

		if isWarning then notice.Label.Text = if git.Conflicts == 0 then "The merge is not finished yet" elseif git.Conflicts == 1 then "1 merge conflict" else `{git.Conflicts} merge conflicts` end
		if notice.Visible == isWarning then return end
		notice.Visible = isWarning
		for _, below in {unsavedFilesFrame, widgetFrame.TextLabel} do
			below.Position = UDim2.fromOffset(0, if isWarning then 72 else 40)
			below.Size = UDim2.new(1, 0, 1, if isWarning then -72 else -40)
		end
	end
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Toolbar
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

if not IS_PLAYTEST_SERVER then

	-- Lync Client

	const toolbar = plugin:CreateToolbar("Lync " .. VERSION)
	const widgetButton = toolbar:CreateButton("Lync Client", "Toggle Lync Client widget", "rbxassetid://11619251438")

	widgetButton.ClickableWhenViewportHidden = true
	widgetButton:SetActive(mainWidget.Enabled)

	widgetButton.Click:Connect(function()
		mainWidget.Enabled = not mainWidget.Enabled
	end)

	mainWidget:GetPropertyChangedSignal("Enabled"):Connect(function()
		widgetButton:SetActive(mainWidget.Enabled)
	end)

	-- Connect
	do
		connect.Activated:Connect(function()
			if connecting then return end
			if connected then
				autoPaused = true
				disconnect()
			elseif isWaiting() then
				autoPaused = true -- somebody who presses now wants Lync to stay away
				showConnection()
			else
				autoPaused = false
				connectToServer(false)
			end
		end)

		connectButtonColors(connect)
	end

	-- Port
	do
		portTextBox.MouseEnter:Connect(function()
			if not portTextBox.Active or portTextBox:IsFocused() then return end
			widgetFrame.TopBar.Actions.UIStroke.Color = widgetFrame.TopBar.Actions:GetAttribute("BorderHover")
		end)

		portTextBox.MouseLeave:Connect(function()
			if portTextBox:IsFocused() then return end
			widgetFrame.TopBar.Actions.UIStroke.Color = widgetFrame.TopBar.Actions:GetAttribute("Border")
		end)

		portTextBox.Focused:Connect(function()
			if not portTextBox.Active then return end
			widgetFrame.TopBar.Actions.UIStroke.Color = widgetFrame.TopBar.Actions:GetAttribute("BorderSelected")
		end)

		portTextBox.FocusLost:Connect(function(_enterPressed)
			const entry = math.clamp(math.floor(tonumber(portTextBox.Text) or 0), 0, 65535)
			portTextBox.Text = if entry > 0 then tostring(entry) else ""
			widgetFrame.TopBar.Actions.UIStroke.Color = widgetFrame.TopBar.Actions:GetAttribute("Border")
			-- Every place starts with the saved port, so a port that nobody typed, or that was typed in SDRP Dev, must not become that
			if portTextBox.Text ~= portText and not isSdrpDev() then
				plugin:SetSetting("Lync_Port", if entry > 0 then entry else nil)
			end
			portText = portTextBox.Text
		end)
	end

	-- Playtest Sync
	do
		const toggleSyncDuringTest = toolbar:CreateButton("Playtest Sync", "Apply changes to files during solo playtests", "rbxassetid://13771245795") :: PluginToolbarButton
		toggleSyncDuringTest.ClickableWhenViewportHidden = true
		toggleSyncDuringTest:SetActive(syncDuringTest)

		toggleSyncDuringTest.Click:Connect(function()
			syncDuringTest = not syncDuringTest
			plugin:SetSetting("Lync_SyncDuringTest", syncDuringTest)
			toggleSyncDuringTest:SetActive(syncDuringTest)
		end)
	end

	-- Status Pill
	do
		const toggleStatus = toolbar:CreateButton("Status Pill", "Show the branch, commits to pull and unsaved files in the corner of the viewport", "rbxasset://studio_svg_textures/Shared/Ribbon/Dark/Medium/RibbonWatch.png") :: PluginToolbarButton
		toggleStatus.ClickableWhenViewportHidden = true
		makeStatus()
		toggleStatus:SetActive(plugin:GetSetting("Lync_StatusPill") ~= false)

		toggleStatus.Click:Connect(function()
			toggleStatus:SetActive(toggleStatusPill())
		end)
	end

	-- Save Terrain
	do
		const saveTerrain = toolbar:CreateButton("Save Terrain", "Save a copy of this place's Terrain as a TerrainRegion", "rbxassetid://13771218804") :: PluginToolbarButton
		saveTerrain.ClickableWhenViewportHidden = true

		saveTerrain.Click:Connect(function()
			const terrainRegion = workspace.Terrain:CopyRegion(workspace.Terrain.MaxExtents)
			terrainRegion.Parent = workspace
			Selection:Set({terrainRegion})
			plugin:PromptSaveSelectionAsync(terrainRegion.Name)
			terrainRegion:Destroy()
		end)
	end

	-- Selection Changed
	Selection.SelectionChanged:Connect(function()
		const selection = Selection:Get()
		for record, fileEntry in fileEntries do
			if record ~= groupRecord then fileEntry:SetAttribute("Selected", table.find(selection, record.Instance)) end
		end
	end)

	-- Tags
	do
		for _, tag in CollectionService:GetAllTags() do
			listenTag(tag)
		end
		CollectionService.TagAdded:Connect(function(tag: string): ()
			if listenedTags[tag] then return end
			listenTag(tag)
			for _, instance in CollectionService:GetTagged(tag) do
				tagChanged(instance)
			end
		end)
	end

	-- What the user does
	ChangeHistoryService.OnUndo:Connect(afterHistoryStep)
	ChangeHistoryService.OnRedo:Connect(afterHistoryStep)
	ChangeHistoryService.OnRecordingFinished:Connect(function(name: string, _displayName: string?, _identifier: string?, operation: Enum.FinishRecordingOperation): ()
		-- Whoever gives up takes back everything since the beginning, also what Lync has changed
		if operation == Enum.FinishRecordingOperation.Cancel and changeCount and changeCount.Value ~= changeNow then afterHistoryStep(name) end
	end)

	-- Theme
	setTheme()
	settings().Studio.ThemeChanged:Connect(function()
		theme = settings().Studio.Theme :: StudioTheme
		setTheme()
		setStatusTheme()
	end)
end

--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
-- Main Loop
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

-- Reading a setting can fail without a word while another Studio writes its own. A new key would lock this Studio out of the server of the others
if not serverKey then
	task.wait(0.5)
	serverKey = plugin:GetSetting("Lync_ServerKey")
end
if not serverKey then
	serverKey = HttpService:GenerateGUID(false)
	plugin:SetSetting("Lync_ServerKey", serverKey)
end

-- Which port it is, when the place knows
function choosePort(): ()
	const port = workspace:GetAttribute(PORT_ATTRIBUTE)
	if isPlaytestSync then
		portTextBox.Text = tostring(workspace:GetAttribute(ACTIVE_PORT_ATTRIBUTE) or port or portTextBox.Text)
	elseif isSdrpDev() then
		portTextBox.Text = tostring(SDRP_DEV_PORT)
	elseif type(port) == "number" then
		portIsFixed = true
		portTextBox.Text = ""
		portTextBox.PlaceholderText = tostring(port)
		portTextBox.TextEditable = false
		portTextBox.Active = false
	elseif port ~= nil then
		warn(`[Lync] - The attribute "{PORT_ATTRIBUTE}" of Workspace must be a number`)
	end
	portText = portTextBox.Text
end
choosePort()
local knowsSdrpDev = isSdrpDev()

if IS_PLAYTEST_SERVER then
	if not isPlaytestSync then return end
	warn("[Lync] - Playtest Sync is active.")
else
	-- What a session left that was closed, or saved the place, in the middle of something
	workspace:SetAttribute(SYNCING_ATTRIBUTE, nil)
	markActive()

	task.spawn(function(): ()
		lpcall("Read the notes in this place", true, readNotes)
		if not isPlaceKnown then openingTexts = readScripts() end
		areNotesRead = true
	end)

	workspace:GetAttributeChangedSignal(LANE_ATTRIBUTE):Connect(function()
		if isManagedLane() then checkLane() end -- at once, because Autopilot begins to write now; the main loop sees the end of it
	end)
end

RunService.Heartbeat:Connect(function()
	frame += 1
end)

function step(): ()
	if isSdrpDev() and not knowsSdrpDev then
		knowsSdrpDev = true -- the IDs of a published place can arrive after the plugins have started
		choosePort()
	end
	if not connecting then checkLane() end

	if connected then
		poll()
	elseif isWaiting() and os.clock() >= nextAttempt and not portTextBox:IsFocused() then
		nextAttempt = os.clock() + RECONNECT_SECONDS
		connectToServer(true)
	end

	if not IS_PLAYTEST_SERVER and not connecting and not working then
		checkCollisionGroups()
		checkTags()
		checkTerrain()
		rewatchModels()
		for _, record in records do
			if record.Edited then notePlace(record) end -- something around it that Lync does not watch can have got another name
		end
		if connected and os.clock() - lastHistoryStep > REDO_SECONDS then markActive() end -- undo can take that back
		if os.clock() - lastMove > SETTLE_SECONDS then checkPlaces(displaced, false) end
		printNotices()
		findNewObjects()
	end
	showConnection()
end

showConnection()
while true do
	-- Whatever goes wrong in here, the next round has to come
	const success, message = pcall(step)
	if not success then sayProblem(tostring(message), true) end
	task.wait(POLL_SECONDS)
end
