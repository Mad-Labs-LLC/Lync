--!strict
-- The window in which somebody who does not know git sorts out merge conflicts: file by file, with pictures of both versions.
-- The server does the work. What it answers is described at `Conflicts`, `Conflict` and `ConflictPieces` in server.js.

const HttpService = game:GetService("HttpService")

const Interface = require(script.Parent.Interface)
const Pieces = require(script.Parent.Pieces)
const Preview = require(script.Parent.Preview)
const make, text, count, capital, escaped, readable, classIcon = Interface.make, Interface.text, Interface.count, Interface.capital, Interface.escaped, Interface.readable, Interface.classIcon

const TITLE = "Merge conflicts"
const NARROW, SHORT = 820, 520 -- A window smaller than this in pixels gets less space around things
const SEEN_SECONDS = 0.3 -- So long somebody sees what they have chosen before the next question comes
const LIST_SECONDS = 0.5 -- What is only news for the list of files is collected for so long
const PRESS_SECONDS = 5 -- Nobody holds a button for longer than that before letting go
const CLOCK_SECONDS = 5 -- How much the time of a commit can be off, because the server says it as an age
const PICTURE_SECONDS = 5 -- Until a picture that could not be loaded gets another chance
const SIDES = {"mine", "theirs"}
const MAX_CHANGES = 200 -- The server lists no more than that for one side
const SMALL, LINE = 14, 17 -- The size of small text and the height of a line of it
const SIGNS = {added = "+", deleted = "–"}
const CARDS, MIN_CARDS, MAX_CARDS = 0.45, 124, 420 -- How much of a page with rows is for what is above them, and in pixels
const MIN_PICTURE = 56 -- A picture that is not even so high says nothing

type Detail = {
	Answer: any?; -- What the server says about the conflict in this file
	Content: string?; -- The same as it came
	Problem: string?;
	IsOld: boolean; -- The server has to be asked again
	IsUnsure: boolean?; -- Somebody here may just have saved the file, so nobody should decide about the answer before there is a new one
	Pieces: {Pieces.Piece}?; -- Everything that can be decided on its own. The server is asked for it when somebody has to decide something
	Decisions: {[string]: {Pieces.Piece}}?; -- Those without anything inside, by question. "" for what only one side has changed
	PiecesProblem: string?;
	IsAskingForPieces: boolean?;
	IsOther: boolean?; -- The next answer is about other commits
	Former: Former?; -- Until the pieces of this version are there
	News: string?; -- What has become of the choices, until somebody has read it
}
-- What somebody has chosen in a version of the file that is not there any more
type Former = {
	Sides: {[string]: {{Side: string?, Whole: string?}}}; -- For the groups of Pieces.byKey: what it is for a piece, and what it was for the question as a whole
	Count: number;
	IsOwn: boolean; -- There is a new version because somebody here has saved the file
}
type Trouble = {Text: string, Again: () -> ()}
type Pictures = {
	Page: string; -- Where they are
	Key: string; -- What they show there
	Areas: {any};
	Loaded: {[string]: string}; -- By side
	HasMore: boolean; -- One that could not be loaded before is there now
	IsReady: boolean;
	IsHeld: () -> boolean;
	Destroy: () -> ();
}

-- How to talk about one of the two sides: "You", "Max", "2 people", "The online version", "Your other branch"
type Person = {
	Name: string; -- "Max did this"
	IsPerson: boolean; -- Otherwise it is a version or a branch, which does nothing by itself
	Version: string; -- "Max's version"
	Title: string; -- "Max's", above what is theirs
	Short: string; -- "Only Max's"
}
const function personOf(name: string): Person
	if name == "You" then return {Name = "you", IsPerson = true, Version = "your version", Title = "Yours", Short = "yours"} end
	if not Interface.isPerson(name) then
		const words = string.lower(string.sub(name, 1, 1)) .. string.sub(name, 2)
		return {Name = words, IsPerson = false, Version = if string.find(words, "version$") then words else `the version in {words}`, Title = name, Short = words}
	end
	if string.find(name, "^%d") then return {Name = name, IsPerson = true, Version = "their version", Title = "Theirs", Short = "theirs"} end
	return {Name = name, IsPerson = true, Version = `{name}'s version`, Title = `{name}'s`, Short = `{name}'s`}
end

-- Who made "mine" and "theirs" of a file, and both together: "You and Max". Whoever merges what others have done has made neither of them
const function peopleOf(file: any): (Person, Person, string)
	const isSame = file.Mine.Name == file.Theirs.Name
	const me, other = personOf(if isSame then "This branch" else file.Mine.Name), personOf(if isSame then "The other branch" else file.Theirs.Name)
	return me, other, if me.IsPerson and other.IsPerson then `{capital(me.Name)} and {other.Name}` else "Both sides"
end

const function ago(seconds: number?): string?
	if not seconds then return nil end
	if seconds < 90 then return "just now" end
	if seconds < 3600 then return `{math.round(seconds / 60)} minutes ago` end
	if seconds < 86400 then return `{count(math.round(seconds / 3600), "hour")} ago` end
	return `{count(math.round(seconds / 86400), "day")} ago`
end

--[[
	Options:
		Plugin      for the window
		Theme       of Studio
		Ask         function(kind, parameters, body) sends a request and returns the text of the answer. Raises an error that prints as a sentence, with the field Status
		Unsaved     function() returns the files with changes in this place that are in no file yet, by file
		Save        function(file) saves such changes, or raises an error
		OpenLync    function() shows the Lync window
		OnList      function() is called when it is known what is in conflict
]]
return function(options: {Plugin: any, Theme: StudioTheme, Ask: (kind: string, parameters: {[string]: string}, body: any?) -> string, Unsaved: () -> {[string]: any}, Save: (file: string) -> (), OpenLync: () -> (), OnList: () -> ()})
	const widget = options.Plugin:CreateDockWidgetPluginGui("Lync_Conflicts", DockWidgetPluginGuiInfo.new(Enum.InitialDockState.Float, false, true, 960, 640, 560, 400))
	widget.Name = "Lync Conflicts"
	widget.Title = TITLE
	widget.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
	local colors = Interface.colorsOf(options.Theme)

	-- What the server has said
	local isConnected = false
	local id = "" -- Of the conflicts, "" without any
	local list: any? = nil
	local listedAt = 0
	local listProblem: string? = nil
	local isAskingForList = false
	local isLoadingDetails = false
	const details: {[string]: Detail} = {} -- By path

	-- What the user has done
	local selected: string? = nil -- The file on the right. Nil when all of them are sorted
	const picks: {[string]: Pieces.Picks} = {} -- By path: what to keep, for a question or for a single piece of it
	const steps: {[string]: number} = {} -- By path: which question comes, one more than there are for the result, or two more for all rows of the file
	const looks: {[string]: {[string]: Pieces.Look}} = {} -- By path and question, "" for the whole file: how somebody has left the rows
	-- By path: every decision with what was there before, "" for nothing. The page is a question, or "" for the whole file. With a step it was about everything that was still open
	const undos: {[string]: {{Page: string, Before: Pieces.Picks, Step: number?}}} = {}
	const wholes: {[string]: string} = {} -- By path: the side that somebody wants to keep of a file that cannot be put together
	local doubted: string? = nil -- The side whose choice drops the other one, until somebody says that this is all right
	local busy: string? = nil -- What Lync is just doing
	local trouble: Trouble? = nil
	local hint: string? = nil -- Something has happened that nobody here has done
	local ending: {Title: string, Text: string}? = nil -- When the conflicts are gone

	local unsaved: {[string]: any} = {}
	local pictures: Pictures? = nil
	local coming: Pictures? = nil -- These take the place of the others when they are loaded
	local clicks: {(() -> ())?} = {} -- What a click on each picture does: what the words next to it say, also while it is still the picture of the row before
	local rows: {Key: string, List: any}? = nil
	local isKept, areRowsKept = false, false -- They are still needed
	local pressedAt = -math.huge -- When a mouse button went down on something that can be clicked, as long as it is down
	local refresh: () -> ()

	local isListDue = false
	const function refreshList(): ()
		if isListDue then return end
		isListDue = true
		task.delay(LIST_SECONDS, function()
			isListDue = false
			refresh()
		end)
	end

	-- What the server answers, also as it came
	const function ask(kind: string, parameters: {[string]: string}?, body: any?): (any, string)
		const content = options.Ask(kind, parameters or {}, body)
		return HttpService:JSONDecode(content), content
	end

	const function fileAt(path: string?): any
		for _, file in if list then list.Files else {} do
			if file.Path == path then return file end
		end
		return nil
	end

	const function isUnsaved(file: any): boolean
		return file.File ~= nil and unsaved[file.File] ~= nil
	end

	const function detailOf(path: string): any
		const detail = details[path]
		return if detail and not detail.IsUnsure then detail.Answer else nil
	end

	-- A page stays as it is while a mouse button is down, so a click can be about a version that is not there any more
	const function isCurrent(answer: any): boolean
		const now = detailOf(answer.Path)
		return now ~= nil and now.Token == answer.Token
	end

	-- Both sides have changed different things, so nobody has to decide
	const function fits(file: any): boolean
		const answer = detailOf(file.Path)
		return not file.IsResolved and answer ~= nil and answer.Kind ~= "whole" and #answer.Clashes == 0 and not isUnsaved(file) and not details[file.Path].Former -- something may have been left out
	end

	-- With its folder when there is another one with the same name
	const function titleOf(file: any): string
		for _, other in (list :: any).Files do
			if other ~= file and other.Name == file.Name then return `{string.match(file.Path, "([^/]+)/[^/]+$") or "…"} / {file.Name}` end
		end
		return file.Name
	end

	-- Whether somebody has saved from Studio on top of this version since the conflict began. That is their own work, also when the version is by somebody else
	const function hasSaves(answer: any, side: string): boolean
		if side == "theirs" then return answer.IsTheirsKept == false end
		return not answer.IsMineKept and not table.find({"rebase", "stash"}, (list :: any).Operation) -- there, nothing keeps mine anyway
	end

	const function picksOf(path: string): Pieces.Picks
		picks[path] = picks[path] or {}
		return picks[path]
	end

	-- What can be decided on its own in a question, or in "" outside of all questions. Empty as long as that is not known
	const function decisionsOf(path: string, id: string): {Pieces.Piece}
		const detail = details[path]
		return if detail and detail.Decisions then detail.Decisions[id] or {} else {}
	end

	-- How much of a question goes to whom
	const function tallyOf(path: string, clash: any): Pieces.Tally
		const decisions = decisionsOf(path, clash.Id)
		if #decisions > 0 then return Pieces.tallyOf(decisions, picksOf(path)) end
		const tally: any = {mine = 0, theirs = 0, both = 0, open = 0}
		tally[picksOf(path)[clash.Id] or "open"] = 1
		return tally
	end

	-- What only one side has changed: how much of that is in the new model, and how much somebody has left out
	const function amountsOf(path: string): ({[string]: number}, {[string]: number})
		const kept, dropped = {mine = 0, theirs = 0}, {mine = 0, theirs = 0}
		for _, piece in decisionsOf(path, "") do
			const amounts: any = if Pieces.choiceOf(piece, picksOf(path)) == piece.Default then kept else dropped
			amounts[piece.Default] += piece.Count
		end
		return kept, dropped
	end

	-- The first question after this one that somebody still has to answer, or else the result
	const function nextStep(answer: any, step: number): number
		const clashes = answer.Clashes
		for offset = 1, #clashes do
			const index = (step + offset - 1) % #clashes + 1
			if tallyOf(answer.Path, clashes[index]).open > 0 then return index end
		end
		return #clashes + 1
	end

	-- Decides something, by question or piece: "" for what nobody has decided any more. While Lync saves the choices, they stay as they are
	const function pick(answer: any, page: string, sides: Pieces.Picks, step: number?): ()
		if busy or not isCurrent(answer) then return end
		const path = answer.Path
		const chosen, before = picksOf(path), {}
		for id, side in sides do
			const old = chosen[id] or ""
			if old == side then continue end
			before[id] = old
			chosen[id] = if side == "" then nil :: any else side
		end
		if next(before) then
			undos[path] = undos[path] or {}
			table.insert(undos[path], {Page = page, Before = before, Step = step})
		end
		refresh()
	end

	-- Takes the last decision back, on the page where somebody has made it, or on that of the result, to which one about everything has led. Nil when there is none
	const function undoFor(answer: any, page: string?): (() -> ())?
		const done = undos[answer.Path] or {}
		const last = done[#done]
		if not last or (if page then last.Page ~= page else not last.Step) then return nil end
		return function()
			if busy or not isCurrent(answer) or done[#done] ~= last then return end
			table.remove(done)
			if not page then steps[answer.Path] = last.Step :: number end
			for id, side in last.Before do picksOf(answer.Path)[id] = if side == "" then nil :: any else side end
			refresh()
		end
	end

	const function nounOf(file: any): string
		return if file.Kind == "model" then "model" else "file"
	end

	--------------------------------------------------------------------------------------------------------------------------------------------
	-- Asking the server
	--------------------------------------------------------------------------------------------------------------------------------------------

	-- The next file that somebody has to look at. What needs a programmer comes last
	const function nextOpen(after: string?): string?
		const files = if list then list.Files else {}
		local start = 0
		for index, file in files do if file.Path == after then start = index end end
		for _, isText in {false, true} do
			for offset = 1, #files do
				const file = files[(start + offset - 1) % #files + 1]
				if not file.IsResolved and (file.Kind == "text") == isText then return file.Path end
			end
		end
		return nil
	end

	const function select(path: string?): ()
		selected, doubted, trouble, hint = path, nil, nil, nil
		refresh()
	end

	local loadPieces: (path: string) -> ()

	-- There is another version of a file, so what somebody has chosen in it has to be found again
	const function remember(path: string): ()
		const detail, chosen = details[path], picksOf(path)
		const former: Former = {Sides = {}, Count = if wholes[path] then 1 else 0, IsOwn = detail.IsUnsure == true}
		for key, pieces in Pieces.byKey(detail.Pieces or {}) do
			former.Sides[key] = {}
			for index, piece in pieces do
				const side = Pieces.pickOf(piece, chosen)
				former.Sides[key][index] = {Side = side, Whole = if piece.Clash then chosen[piece.Clash] else nil}
				if side then former.Count += 1 end
			end
		end
		for _, clash in (detail.Answer :: any).Clashes do
			if chosen[clash.Id] and #decisionsOf(path, clash.Id) == 0 then former.Count += 1 end -- nobody knows what that was about
		end
		if former.Count > 0 then detail.Former = former end -- otherwise there may be one from before, with choices that nobody has seen again yet
	end

	-- Chooses the same again for what is still the same, and says what is gone
	const function recall(path: string, pieces: {Pieces.Piece}): ()
		const detail, chosen = details[path], picksOf(path)
		const former = detail.Former
		if not former then return end
		local kept = 0
		const wholeOf: {[Pieces.Piece]: string?} = {}
		for key, alike in Pieces.byKey(pieces) do
			const sides = former.Sides[key]
			if not sides or #sides ~= #alike then continue end -- with one more or less of them, nobody knows which is which
			for index, piece in alike do
				const side = sides[index].Side
				if not side then continue end
				kept += 1
				wholeOf[piece] = sides[index].Whole
				if not Pieces.pickOf(piece, chosen) then chosen[piece.Id] = side end
			end
		end
		for _, clash in (detail.Answer :: any).Clashes do -- a side for a whole question is more than that side for each of its pieces, because small things have none
			const decisions = decisionsOf(path, clash.Id)
			const whole = if decisions[1] then wholeOf[decisions[1]] else nil
			local isWhole = whole ~= nil
			for _, piece in decisions do isWhole = isWhole and wholeOf[piece] == whole end
			if not isWhole then continue end
			chosen[clash.Id] = whole :: string
			for _, piece in decisions do
				if chosen[piece.Id] == whole then chosen[piece.Id] = nil :: any end
			end
		end
		const all, gone = former.Count, former.Count - kept
		if gone == 0 then
			if not former.IsOwn and not detail.News then detail.News = "This file has changed in the meantime. This is the new version of it. What you have chosen is still there." end
		elseif kept == 0 then
			detail.News = `This file has changed, so your {if all == 1 then "choice for it is" else "choices for it are"} gone. Please choose again.`
		else
			detail.News = `This file has changed, so {gone} of your {all} choices {if gone == 1 then "is" else "are"} gone. Please look at it again.`
		end
		detail.Former = nil
		steps[path] = steps[path] or nextStep(detail.Answer, 0)
	end

	const function loadDetails(): ()
		if isLoadingDetails then return end
		isLoadingDetails = true
		task.spawn(function()
			while widget.Enabled and isConnected and list do
				local path: string? = nil
				for _, file in {fileAt(selected), table.unpack(list.Files)} do
					const detail = file and details[file.Path]
					if file and not file.IsResolved and file.Kind ~= "text" and (not detail or detail.IsOld) then
						path = file.Path
						break
					end
				end
				if not path then break end
				const detail: Detail = details[path] or {IsOld = true}
				details[path], detail.IsOld = detail, false
				const success, answer, content = pcall(ask, "Conflict", {Path = path})
				const problem, isOther = if success then nil else tostring(answer), detail.IsOther
				if success and not detail.IsOld then detail.IsOther = nil end
				const isNew = success and content ~= detail.Content
				if not isNew and not detail.IsUnsure and detail.Problem == problem then continue end -- a click must not get lost because the same page is made anew
				detail.Problem = problem
				if isNew then
					if detail.Answer and detail.Answer.Token ~= answer.Token then -- otherwise the versions are the same, and only what follows from a choice is not
						if isOther then detail.Former = nil else remember(path) end
						for _, known: any in {picks, steps, wholes, looks, undos} do known[path] = nil end
						detail.Pieces, detail.Decisions, detail.PiecesProblem = nil, nil, nil
						if selected == path then
							doubted = nil
							if not detail.IsUnsure and not detail.Former then hint = "This file has changed in the meantime. This is the new version of it." end
						end
					end
					detail.Answer, detail.Content = answer, content
					if detail.Former then
						if answer.Kind == "whole" then recall(path, {}) else loadPieces(path) end
					end
				end
				if success and not detail.IsOld then detail.IsUnsure = false end
				if selected == path then refresh() else refreshList() end
			end
			isLoadingDetails = false
		end)
	end

	const function dropPictures(): ()
		if pictures then pictures.Destroy() end
		if coming then coming.Destroy() end
		pictures, coming = nil, nil
	end

	const function dropRows(): ()
		if rows then rows.List.destroy() end
		rows = nil
	end

	-- The next conflicts have nothing to do with these, also when they are in the same files
	const function forget(): ()
		selected = nil
		dropRows()
		for _, known: any in {details, picks, steps, wholes, looks, undos} do table.clear(known) end
	end

	-- In a rebase, the next commit can be in conflict about the same file. What somebody has chosen before was not about that
	const function hasSameCommits(old: any, new: any): boolean
		for _, side in {"Mine", "Theirs"} do
			const was, is = old[side], new[side]
			if was.Name ~= is.Name or was.Message ~= is.Message then return false end
			const seconds = (is.SecondsAgo or 0) - (was.SecondsAgo or 0)
			if is.SecondsAgo ~= was.SecondsAgo and math.abs(seconds - (os.time() - listedAt)) > CLOCK_SECONDS then return false end
		end
		return true
	end

	const function takeList(answer: any): ()
		for _, file in answer.Files do
			const old, detail = fileAt(file.Path), details[file.Path]
			if old and detail and not hasSameCommits(old, file) then detail.IsOther = true end
		end
		list, listProblem, id, listedAt = answer, nil, answer.Id, os.time()
		if id == "" then forget() end
		for _, file in answer.Files do
			const detail = details[file.Path]
			if detail then detail.IsOld = true end -- the server answers at once when it is still the same
			if detail and file.IsResolved then detail.News = nil end
		end
		const current = fileAt(selected)
		if not current then selected, hint = nextOpen(nil), nil end
		options.OnList()
		loadDetails()
		refresh()
	end

	const function loadList(): ()
		if isAskingForList then return end
		isAskingForList = true
		task.spawn(function()
			const wanted = id
			const success, answer = pcall(ask, "Conflicts")
			isAskingForList = false
			if id ~= wanted then return if id ~= "" then loadList() else nil end
			if success then
				if #answer.Files > 0 or answer.CanFinish then ending = nil end
				takeList(answer)
				id = wanted -- the next look at the server says when this is not the newest any more
			else
				listProblem = tostring(answer)
				options.OnList()
			end
			refresh()
		end)
	end

	-- Needed as soon as somebody has to decide something in a file
	function loadPieces(path: string): ()
		const detail = details[path]
		if detail.Pieces or detail.PiecesProblem or detail.IsAskingForPieces then return end
		detail.IsAskingForPieces = true
		const token = (detail.Answer :: any).Token
		task.spawn(function()
			const success, answer: any = pcall(ask, "ConflictPieces", {Path = path, Token = token})
			detail.IsAskingForPieces = false
			if details[path] ~= detail then return end
			if (detail.Answer :: any).Token ~= token then return loadPieces(path) end
			if success then
				const decisions: {[string]: {Pieces.Piece}} = {}
				for _, piece in Pieces.decisionsIn(answer.Pieces) do
					const id = piece.Clash or ""
					decisions[id] = decisions[id] or {}
					table.insert(decisions[id], piece)
				end
				detail.Pieces, detail.Decisions = answer.Pieces, decisions
				recall(path, answer.Pieces)
			else
				detail.PiecesProblem = tostring(answer)
				if type(answer) == "table" and (answer.Status == 409 or answer.Status == 404) then loadList() end -- the file is not the same any more
			end
			if selected == path then refresh() else refreshList() end
		end)
	end

	-- Does something in the background, one thing at a time. When it fails, the window says why, and somebody can try again. A decision about a version that
	-- is not there any more is not tried again: somebody has to look at the new one first.
	const function act(what: string, func: () -> (), isDecision: boolean?): ()
		if busy then return end
		busy, trouble, hint = what, nil, nil
		refresh()
		task.spawn(function()
			const success, problem: any = pcall(func)
			busy = nil
			if not success then
				const status = if type(problem) == "table" then problem.Status else nil
				if status == 409 or status == 404 then loadList() end
				if isDecision and (status == 409 or status == 404) then
					hint = tostring(problem)
				else
					trouble = {Text = tostring(problem), Again = function() act(what, func, isDecision) end}
				end
			end
			refresh()
		end)
	end

	const function goOn(from: string?): ()
		selected, doubted = nextOpen(from), nil
		if not selected and list and not list.CanFinish then
			ending = {Title = "All sorted", Text = "Everything is decided. What you have kept of your changes is in no commit yet, so commit it in GitHub Desktop when you are ready."}
		end
	end

	const function resolve(answer: any, choice: string): ()
		const path = answer.Path
		act("Saving…", function()
			takeList(ask("ResolveConflict", {Path = path, Token = answer.Token}, {Choice = choice, Picks = if choice == "combined" then picksOf(path) else {}}).Conflicts)
			goOn(path)
		end, true)
	end

	const function keepAll(): ()
		const all = {}
		for _, file in (list :: any).Files do if fits(file) then table.insert(all, detailOf(file.Path)) end end
		act("Keeping both…", function()
			for index, one in all do
				busy = `Keeping both: {index} of {#all}`
				refresh()
				const success, answer: any = pcall(ask, "ResolveConflict", {Path = one.Path, Token = one.Token}, {Choice = "combined", Picks = picksOf(one.Path)})
				if success then
					takeList(answer.Conflicts)
				elseif type(answer) == "table" and (answer.Status == 409 or answer.Status == 404) then
					loadList() -- it is shown again, as it is now
				else
					error(answer, 0)
				end
			end
			goOn(nil)
		end)
	end

	const function reopen(path: string): ()
		act("Opening it again…", function()
			const answer = ask("ReopenConflict", {Path = path}, {})
			steps[path], wholes[path] = nil :: any, nil :: any
			selected = path
			takeList(answer.Conflicts)
		end)
	end

	const function finish(): ()
		act("Finishing…", function()
			const answer = ask("FinishConflicts", {}, {})
			forget()
			takeList(answer.Conflicts)
			if selected then hint = answer.Message else ending = {Title = "Done", Text = string.gsub(answer.Message, "%w$", "%0.")} end
		end)
	end

	--------------------------------------------------------------------------------------------------------------------------------------------
	-- Pieces of the window
	--------------------------------------------------------------------------------------------------------------------------------------------

	-- Studio only takes it for a click when the mouse button goes down and up on the same object, so nothing is made anew in between
	const function watchPress(object: GuiObject): ()
		const function release(): ()
			pressedAt = -math.huge
		end
		object.InputBegan:Connect(function(input: InputObject) if input.UserInputType == Enum.UserInputType.MouseButton1 then pressedAt = os.clock() end end)
		object.InputEnded:Connect(function(input: InputObject) if input.UserInputType == Enum.UserInputType.MouseButton1 then release() end end)
		object.MouseLeave:Connect(release)
	end

	const function box(properties: {[string]: any}, children: {Instance}?): any
		properties.BackgroundTransparency = properties.BackgroundTransparency or (if properties.BackgroundColor3 then 0 else 1)
		return make("Frame", properties, children)
	end

	-- Pictures stay as they are while the same ones are needed, also when everything around them is made anew. When the same page needs others, the old ones stay until
	-- those are loaded, so that nothing flickers while the mouse goes over the rows.
	const function picturesFor(page: string, shows: string, items: {{Shows: string, Side: string, OnClick: (() -> ())?}}, path: string, clash: string?): {any}
		isKept = true
		clicks = {}
		for index, item in items do clicks[index] = item.OnClick end
		const key = `{page} {shows}`
		const old = pictures
		if old and old.Key == key and not old.HasMore then
			if coming then coming.Destroy() end
			coming = nil
			return old.Areas
		end
		if old and coming and coming.Key == key and not coming.HasMore then return old.Areas end
		const isNext = old ~= nil and old.Page == page and old.IsReady
		const loaded: {[string]: string} = if old and old.Key == key then old.Loaded elseif coming and coming.Key == key then coming.Loaded else {}
		if coming then coming.Destroy() end
		if old and not isNext then old.Destroy() end

		const previews: {any} = {}
		local new: Pictures
		const group = Preview.group(colors, widget, function()
			new.IsReady = true
			while coming == new and pictures and pictures.IsHeld() do task.wait() end
			if coming ~= new then return end
			if pictures then pictures.Destroy() end
			pictures, coming = new, nil
			for _, preview in previews do preview.ZIndex = 1 end
		end)
		new = {Page = page, Key = key, Areas = if old and isNext then old.Areas else {}, Loaded = loaded, HasMore = false, IsReady = false, IsHeld = group.isHeld, Destroy = group.destroy}
		if isNext then coming = new else pictures, coming = new, nil end
		const function load(side: string): string?
			loaded[side] = loaded[side] or options.Ask("ConflictPreview", {Path = path, Side = side, Clash = clash or ""}, {Picks = if side == "combined" then picksOf(path) else {}})
			return if loaded[side] == "" then nil else loaded[side]
		end
		for index, item in items do
			const preview = group.add(item.Shows, function(): string?
				const success, content: any = pcall(load, item.Side)
				if success then return content end
				task.spawn(function() -- the others stay as somebody has turned them until this one is there
					repeat
						task.wait(PICTURE_SECONDS)
						if pictures ~= new and coming ~= new then return end
					until pcall(load, item.Side)
					new.HasMore = true
					refresh()
				end)
				error(content, 0)
			end, if item.OnClick then function()
				const click = clicks[index]
				if click then click() end
			end else nil)
			new.Areas[index] = new.Areas[index] or box({Name = "Area", Size = UDim2.fromScale(1, 1)})
			preview.ZIndex = if isNext then 0 else 1 -- behind the old one
			preview.Parent = new.Areas[index]
			table.insert(previews, preview)
		end
		return new.Areas
	end

	-- The rows of a question, or of the whole file. They stay as well while the same ones are needed
	const function rowsFor(answer: any, clash: any?): any
		areRowsKept = true
		const path, id = answer.Path, if clash then clash.Id else ""
		const key = `{path} {answer.Token} {id}`
		if not rows or rows.Key ~= key then
			dropRows()
			looks[path] = looks[path] or {}
			looks[path][id] = looks[path][id] or {Open = {}, Place = 0}
			looks[path][id].Focus = nil -- the pictures begin with all of it
			rows = {Key = key, List = Pieces.list({
				Colors = colors, Pieces = details[path].Pieces :: any, Question = clash, Picks = picksOf(path), Look = looks[path][id], Watch = watchPress, OnPick = function(sides: Pieces.Picks) pick(answer, id, sides) end, OnChange = refresh,
			})}
		end
		(rows :: any).List.update()
		return (rows :: any).List
	end

	const function fill(): UIFlexItem
		return make("UIFlexItem", {FlexMode = Enum.UIFlexMode.Fill})
	end

	-- A line across the window that says something, with an answer to it
	const function strip(words: string, color: Color3, action: string, onClick: () -> (), order: number): Frame
		return box({Name = "Strip", LayoutOrder = order, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0), BackgroundColor3 = colors.Panel}, {
			Interface.corner(6), Interface.stroke(color), Interface.padding(12, 8),
			Interface.list("Horizontal", 12, {VerticalAlignment = Enum.VerticalAlignment.Center}),
			make("Frame", {BackgroundTransparency = 1, LayoutOrder = 1, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.new()}, {text(words, colors.Text), fill()}),
			Interface.button(colors, "plain", action, onClick, {LayoutOrder = 2, Size = UDim2.fromOffset(0, 28)}),
		})
	end

	-- How much room some buttons next to each other need
	const function widthOf(buttons: {TextButton}): number
		local width = 0
		for _, button in buttons do width += Interface.widthOf(button.Text, button.TextSize) + 40 end
		return width
	end

	const function hasList(): boolean
		return isConnected and list ~= nil and id ~= "" and not ending and not listProblem and #(list :: any).Files > 1
	end

	const function isNarrow(): boolean
		return widget.AbsoluteSize.X > 0 and widget.AbsoluteSize.X <= NARROW
	end

	const function isShort(): boolean
		return widget.AbsoluteSize.Y > 0 and widget.AbsoluteSize.Y < SHORT
	end

	const function listWidth(): number
		return if isNarrow() then 184 else 232
	end

	const function pagePadding(): (number, number)
		if isNarrow() or isShort() then return 16, 14 end
		return 24, 20
	end

	const function pageSize(): Vector2
		if widget.AbsoluteSize.X == 0 then return Vector2.new(912, 600) end -- Studio has not drawn it yet
		const x, y = pagePadding()
		return widget.AbsoluteSize - Vector2.new((if hasList() then listWidth() else 0) + 2 * x, 2 * y)
	end

	-- Why there are no rows for the file on the right
	const function piecesProblem(): string?
		const detail = if selected then details[selected] else nil
		if not detail or not detail.PiecesProblem then return nil end
		const problem = `What has changed could not be read one by one. {detail.PiecesProblem}`
		return if detail.Former then `{(string.gsub(problem, "%w$", "%0."))} What you have chosen comes back as soon as that works.` else problem
	end

	-- What has happened to the file on the right
	const function newsOf(): string?
		const detail = if selected then details[selected] else nil
		return hint or (if detail then detail.News else nil)
	end

	-- For a label with RichText: something less important behind a title
	const function withNote(title: string, note: string?): string
		return escaped(title) .. (if note then ` <font color="#{colors.Muted:ToHex()}" size="14">{escaped(note)}</font>` else "")
	end

	-- A page: a title and a sentence, what it is about, and the buttons below
	const function newPage(over: string?, title: string?, sentence: string?, body: any, left: {TextButton}, right: {TextButton}, middle: string?, hasRows: boolean?): Frame
		const page = box({Name = "Page", Size = UDim2.fromScale(1, 1)}, {Interface.list("Vertical", if isShort() then 10 else 16), fill()})
		const news = newsOf()
		if news and isConnected then
			strip(news, colors.Accent, "OK", function()
				if hint then hint = nil else details[selected :: string].News = nil end
				refresh()
			end, 1).Parent = page
		end
		if title then
			const head = box({Name = "Head", LayoutOrder = 2, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0), Parent = page}, {Interface.list("Vertical", 3)})
			if hasRows and isShort() then -- everything in one line, because the rows need the room
				text(withNote(title, over), colors.Text, "title", {
					Name = "Title", RichText = true, AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, 0, 0, 27), TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd, Parent = head,
				})
			else
				if over then text(over, colors.Muted, "small", {Name = "Over", LayoutOrder = 1, Parent = head}) end
				text(title, colors.Text, "title", {Name = "Title", LayoutOrder = 2, Parent = head})
			end
			if sentence then text(sentence, colors.Muted, nil, {Name = "Sentence", LayoutOrder = 3, Parent = head}) end
		end
		body.LayoutOrder = 3
		if not body:FindFirstChildOfClass("UIFlexItem") then fill().Parent = body end
		body.Parent = page
		if trouble and isConnected then
			const again = trouble.Again
			strip(trouble.Text, colors.Alarm, "Try again", function()
				trouble = nil
				again()
			end, 4).Parent = page
		end
		const problem = piecesProblem()
		if problem and isConnected then
			strip(problem, colors.Alarm, "Try again", function()
				details[selected :: string].PiecesProblem = nil
				refresh()
			end, 4).Parent = page
		end
		if #left + #right > 0 or middle then
			const width, onLeft, onRight = pageSize().X, widthOf(left), widthOf(right)
			const isInOneLine = onLeft + onRight <= width -- otherwise those on the left are one below the other
			const foot = box({Name = "Foot", LayoutOrder = 5, Size = UDim2.new(1, 0, 0, if isInOneLine then 32 else 40 * math.max(1, #left) - 8), Parent = page}, {
				box({Name = "Left", AutomaticSize = Enum.AutomaticSize.XY}, {Interface.list(if isInOneLine then "Horizontal" else "Vertical", 8), table.unpack(left)}),
				box({Name = "Right", AnchorPoint = Vector2.one, Position = UDim2.fromScale(1, 1), AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromOffset(0, 32)}, {Interface.list("Horizontal", 8), table.unpack(right)}),
			})
			const hasRoom = Interface.widthOf(middle or "", 14) / 2 + math.max(onLeft, onRight) <= width / 2
			if middle and (hasRoom or #left + #right == 0) then text(middle, colors.Muted, "small", {Name = "Note", AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.fromScale(1, 1), TextXAlignment = Enum.TextXAlignment.Center, ZIndex = 0, Parent = foot}) end
		end
		return page
	end

	-- A page with nothing but words in its middle
	const function messagePage(title: string, sentence: string, buttons: {TextButton}?, isDone: boolean?): Frame
		const rows: {Instance} = {
			Interface.list("Vertical", 8, {HorizontalAlignment = Enum.HorizontalAlignment.Center, VerticalAlignment = Enum.VerticalAlignment.Center}),
			text(title, colors.Text, "title", {Name = "Title", LayoutOrder = 2, TextXAlignment = Enum.TextXAlignment.Center}),
			text(sentence, colors.Muted, nil, {Name = "Sentence", LayoutOrder = 3, TextXAlignment = Enum.TextXAlignment.Center}),
			make("UISizeConstraint", {MaxSize = Vector2.new(440, math.huge)}),
		}
		if isDone then
			table.insert(rows, box({LayoutOrder = 1, Size = UDim2.fromOffset(44, 44), BackgroundColor3 = colors.Accent}, {
				Interface.corner(22), text("✓", colors.OnAccent, "title", {AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.fromScale(1, 1), TextXAlignment = Enum.TextXAlignment.Center}),
			}))
		end
		if buttons then
			const isInOneLine = widthOf(buttons) <= math.min(440, pageSize().X)
			table.insert(rows, box({Name = "Foot", LayoutOrder = 4, Size = UDim2.new(1, 0, 0, if isInOneLine then 44 else 40 * #buttons + 4)}, {
				Interface.list(if isInOneLine then "Horizontal" else "Vertical", 8, {HorizontalAlignment = Enum.HorizontalAlignment.Center, VerticalAlignment = Enum.VerticalAlignment.Bottom}), table.unpack(buttons),
			}))
		end
		const message = box({Name = "Message", AnchorPoint = Vector2.new(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), Size = UDim2.fromScale(1, 1)}, rows)
		return newPage(nil, nil, nil, box({Size = UDim2.fromScale(1, 0)}, {message}), {}, {})
	end

	const function mainButton(label: string, onClick: () -> (), order: number?): TextButton
		const button = Interface.button(colors, "main", busy or label, onClick, {Name = label, LayoutOrder = order or 9})
		if busy then
			button.Interactable = false
			button.BackgroundTransparency = 0.5
		end
		return button
	end

	const function quietButton(label: string, onClick: () -> (), order: number?): TextButton
		return Interface.button(colors, "quiet", label, onClick, {LayoutOrder = order or 1, Visible = busy == nil})
	end

	-- One of the two versions. Without a picture its words are all there is to see. Above rows, `Lines` is how many lines the words may have
	const function newCard(card: {Side: string, Title: string, SecondsAgo: number?, Text: string, Picture: any, ClassName: string?, Share: string, Lines: number?, OnClick: () -> ()}): TextButton
		const isChosen = card.Share == "all"
		const mark, setMark = Interface.mark(colors, 20, 10, {AnchorPoint = Vector2.new(1, 0.5), Position = UDim2.fromScale(1, 0.5)})
		setMark(card.Share)
		const outline = Interface.stroke(if isChosen then colors.Accent else colors.Line, if isChosen then 2 else 1)
		const inside = if card.Lines then 10 else 12
		const button = make("TextButton", {
			Name = card.Side, AutoButtonColor = false, Text = "", BackgroundColor3 = colors.Panel, LayoutOrder = if card.Side == "mine" then 1 else 2, Size = UDim2.fromScale(0, 1),
		}, {
			Interface.corner(8), outline, Interface.padding(inside, inside), Interface.list("Vertical", if card.Lines then 6 else 10), fill(),
			box({LayoutOrder = 1, Size = UDim2.new(1, 0, 0, 20)}, {
				text(withNote(card.Title, ago(card.SecondsAgo)), colors.Text, "strong", {Name = "Title", RichText = true, TextSize = 17, AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, -28, 1, 0), TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd}),
				mark,
			}),
		})
		local middle = card.Picture
		if not middle and not card.Lines then
			middle = box({}, {
				Interface.list("Vertical", 10, {HorizontalAlignment = Enum.HorizontalAlignment.Center, VerticalAlignment = Enum.VerticalAlignment.Center}),
				text(card.Text, colors.Text, nil, {LayoutOrder = 2, TextSize = 18, TextXAlignment = Enum.TextXAlignment.Center}),
			})
			if card.ClassName then classIcon(card.ClassName, 32, {LayoutOrder = 1, Parent = middle}) end
		end
		if middle then
			middle.Size = UDim2.fromScale(1, 1)
			box({Name = "Middle", LayoutOrder = 2, Size = UDim2.fromScale(1, 0), Parent = button}, {middle, fill()})
		end
		if card.Lines then
			text(card.Text, colors.Text, "small", {
				Name = "Text", LayoutOrder = 3, AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, 0, 0, card.Lines * LINE), TextTruncate = Enum.TextTruncate.AtEnd, TextYAlignment = Enum.TextYAlignment.Top, Parent = button,
			})
		elseif card.Picture then
			text(card.Text, colors.Text, nil, {Name = "Text", LayoutOrder = 3, Parent = button})
		end
		if not isChosen then
			button.MouseEnter:Connect(function() outline.Color = colors.AccentHover end)
			button.MouseLeave:Connect(function() outline.Color = colors.Line end)
		end
		button.Activated:Connect(card.OnClick)
		return button
	end

	const function newCards(mine: TextButton, theirs: TextButton): Frame
		return box({Name = "Cards", Size = UDim2.fromScale(1, 0)}, {Interface.list("Horizontal", 16), mine, theirs})
	end

	-- What one side did, line by line
	const function newChanges(who: Person, file: any, about: any, changes: {any}, isSaved: boolean, order: number): Frame
		const title = capital(who.Name)
		const column = box({Name = title, LayoutOrder = order, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0)}, {
			Interface.list("Vertical", 8),
			text(withNote(title, ago(about.SecondsAgo)), colors.Text, "strong", {LayoutOrder = 0, RichText = true, TextSize = 17}),
		})
		if about.Message then text(`“{about.Message}”`, colors.Muted, "small", {LayoutOrder = 1, TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd, Parent = column}) end
		if isSaved and who.Name ~= "you" then text("and what you have saved since", colors.Muted, "small", {LayoutOrder = 1, Parent = column}) end
		for index, change in changes do
			const words = if change.Text ~= "" then readable(change.Text) else change.Action
			const where = string.gsub(change.Where, "^[^/]+ / ", "") -- the first one is the model itself
			box({Name = "Change", LayoutOrder = index + 1, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0), Parent = column}, {
				text(SIGNS[change.Action] or "•", colors.Link, "strong", {AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.fromOffset(16, 19), TextXAlignment = Enum.TextXAlignment.Left}),
				box({Position = UDim2.fromOffset(16, 0), AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.new(1, -16, 0, 0)}, {
					Interface.list("Vertical", 0),
					text(change.Name .. (if change.Count > 1 then ` ×{change.Count}` else ""), colors.Text, nil, {LayoutOrder = 1}),
					text(words .. (if where ~= "" and where ~= file.Name then `, in {where}` else ""), colors.Muted, "small", {LayoutOrder = 2}),
				}),
			})
		end
		if #changes == 0 then text("saved it again without a real change", colors.Muted, "small", {LayoutOrder = 2, Parent = column}) end
		if #changes == MAX_CHANGES then text("and more", colors.Muted, "small", {LayoutOrder = #changes + 2, Parent = column}) end
		return column
	end

	const function newColumn(name: string, children: {Instance}): ScrollingFrame -- on the right of a picture
		return make("ScrollingFrame", {
			Name = name, LayoutOrder = 2, BackgroundTransparency = 1, AutomaticCanvasSize = Enum.AutomaticSize.Y, CanvasSize = UDim2.new(), ScrollBarThickness = 6, ScrollBarImageColor3 = colors.Muted,
			ScrollingDirection = Enum.ScrollingDirection.Y, Size = UDim2.new(0, if isNarrow() then 200 else 272, 1, 0),
		}, {Interface.list("Vertical", 20), make("UIPadding", {PaddingRight = UDim.new(0, 10)}), table.unpack(children)})
	end

	const function withPicture(picture: any, column: any): Frame
		if not picture then
			column.Size = UDim2.fromScale(1, 1)
			return box({Size = UDim2.fromScale(1, 0)}, {column})
		end
		return box({Size = UDim2.fromScale(1, 0)}, {
			Interface.list("Horizontal", 20),
			box({Name = "Picture", LayoutOrder = 1, Size = UDim2.fromScale(0, 1)}, {fill(), picture}),
			column,
		})
	end

	--------------------------------------------------------------------------------------------------------------------------------------------
	-- Pages
	--------------------------------------------------------------------------------------------------------------------------------------------

	-- Shows a question, or behind the last one the result
	const function goTo(answer: any, step: number): ()
		if not busy and isCurrent(answer) then steps[answer.Path] = step end
		refresh()
	end

	-- Takes a side for a whole question. When that was the only decision in it, the next one comes by itself
	const function choose(answer: any, clash: any, side: string): ()
		if busy then return end
		const path, step = answer.Path, steps[answer.Path] or 1
		const decisions = decisionsOf(path, clash.Id)
		const sides = {[clash.Id] = side}
		local isNew = #decisions < 2
		for _, piece in decisions do
			sides[piece.Id] = ""
			isNew = isNew or Pieces.choiceOf(piece, picksOf(path)) ~= side
		end
		if side == "both" then sides[clash.Id], sides[decisions[1].Id] = "", side end
		if isNew then pick(answer, clash.Id, sides) end
		task.delay(SEEN_SECONDS, function()
			if selected ~= path or (steps[path] or 1) ~= step or not isCurrent(answer) or #decisionsOf(path, clash.Id) > 1 then return end
			goTo(answer, nextStep(answer, step))
		end)
	end

	-- "12 changes of yours, 37 of Max's"
	const function amountOf(amounts: {[string]: number}, me: Person, other: Person): string
		if amounts.mine == 0 then return if amounts.theirs == 0 then "nothing" else `{count(amounts.theirs, "change")} of {other.Short}` end
		return `{count(amounts.mine, "change")} of {me.Short}{if amounts.theirs > 0 then `, {amounts.theirs} of {other.Short}` else ""}`
	end

	-- What the new model has of a question: "Yours", "Both", "12 of yours, 5 of Max's"
	const function choiceOf(path: string, clash: any, me: Person, other: Person): string
		const tally = tallyOf(path, clash)
		const all = tally.mine + tally.theirs + tally.both
		if tally.mine == all then return me.Title elseif tally.theirs == all then return other.Title elseif tally.both == all then return "Both" end
		const amounts, parts = Pieces.tallyOf(decisionsOf(path, clash.Id), picksOf(path), true), {}
		if amounts.mine > 0 then table.insert(parts, `{amounts.mine} of {me.Short}`) end
		if amounts.theirs > 0 then table.insert(parts, `{amounts.theirs} of {other.Short}`) end
		if amounts.both > 0 then table.insert(parts, `{amounts.both} of both`) end
		return table.concat(parts, ", ")
	end

	-- What the picture of a new model depends on
	const function signatureOf(path: string): string
		const parts = {}
		for id, side in picksOf(path) do table.insert(parts, `{id}:{side}`) end
		return table.concat(parts, ",")
	end

	-- What only one side has changed, as a button below a column. It leads to the rows in which somebody can leave some of that out
	const function withRows(answer: any, column: any, title: string, me: Person, other: Person): any
		const path = answer.Path
		loadPieces(path)
		const kept, dropped = amountsOf(path)
		if kept.mine + kept.theirs + dropped.mine + dropped.theirs == 0 then return column end
		const button = make("TextButton", {Name = "Rows of the file", AutoButtonColor = false, LayoutOrder = 2, Text = "", BackgroundColor3 = colors.Raised, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0)}, {
			Interface.corner(6), Interface.stroke(colors.Line), Interface.padding(10, 7), Interface.list("Vertical", 0),
			text(`{title}: {amountOf(kept, me, other)}`, colors.Text, nil, {LayoutOrder = 1}),
			text(if dropped.mine + dropped.theirs == 0 then "Click to leave something out" else `Left out: {amountOf(dropped, me, other)}`, colors.Link, "small", {LayoutOrder = 2}),
		})
		Interface.hover(button, colors.Raised, colors.RaisedHover)
		button.Activated:Connect(function() goTo(answer, #answer.Clashes + 2) end)
		const size = column.Size
		column.LayoutOrder, column.Size = 1, UDim2.fromScale(1, 0)
		fill().Parent = column
		return box({Name = "Column", LayoutOrder = 2, Size = size}, {Interface.list("Vertical", 10), column, button})
	end

	-- How high something between a title with its sentence and the buttons is, or above rows only the part of it that they leave
	const function heightBelow(title: string, sentence: string?, hasRows: boolean): number
		const size = pageSize()
		const isInOneLine = hasRows and isShort()
		local room = size.Y - (if isInOneLine then 27 else 20 + 27 * math.ceil(Interface.widthOf(title, 22) / size.X)) - (if isShort() then 20 else 32) - 32
		if sentence then room -= 3 + 20 * math.ceil(Interface.widthOf(sentence, 16) / size.X) end
		for _, words in {newsOf() or "", if trouble then trouble.Text else "", piecesProblem() or ""} do -- they are in strips above and below
			if words ~= "" then room -= 32 + 20 * math.ceil(Interface.widthOf(words, 16) / (size.X - 150)) end
		end
		return if hasRows then math.clamp(math.floor((room - 36) * CARDS), MIN_CARDS, MAX_CARDS) else room
	end

	-- Adds that the version of the others has something of the user in it. In a rebase, that is what they have decided about their commits before this one
	const function withMyCommits(sentence: string, file: any): string
		if not file.HasMyCommits then return sentence end
		const _, other = peopleOf(file)
		return `{(string.gsub(sentence, "[^%.]$", "%0."))}{if sentence ~= "" then " " else ""}{capital(other.Version)} also has what you have chosen for your commits before this one.`
	end

	-- Where a question is, behind the name of the model: " / Building / Vault". In the terrain ", the area around 64, 0, -320"
	const function placeOf(answer: any, clash: any): string
		if answer.Kind == "terrain" and clash.Where ~= "" then return `, {clash.Where}` end
		return string.match(clash.Where, "^.-( / .+)$") or ""
	end

	const function questionPage(file: any, answer: any, step: number): Frame
		const path, clash = file.Path, answer.Clashes[step]
		const me, other, both = peopleOf(file)
		loadPieces(path)
		const decisions, tally = decisionsOf(path, clash.Id), tallyOf(path, clash)
		const list = if #decisions > 1 then rowsFor(answer, clash) else nil
		const focused: Pieces.Row? = if list then list.focused() else nil
		const canBoth = #decisions == 1 and decisions[1].CanBoth
		const undecided = {}
		local isByRow = false -- somebody can choose only a part of what is still open
		for _, one in answer.Clashes do
			if tallyOf(path, one).open == 0 then continue end
			table.insert(undecided, one)
			isByRow = isByRow or #decisionsOf(path, one.Id) > 1
		end

		const deeds = {}
		for index, side in SIDES do
			deeds[index] = if focused then `{Pieces.nameOf(focused)}: {Pieces.deedOf(focused, side)}` else capital(readable(if side == "mine" then clash.Mine else clash.Theirs))
		end
		local hasPictures, isTooSmall = clash.Shows ~= "none", false
		const function sentenceOf(): string?
			const parts = {}
			if not list then
				table.insert(parts, `{both} changed this in different ways. Click the one to keep{if canBoth then ", or keep both" else ""}.{if hasPictures then " Drag a picture to look around." else ""}`)
			elseif not isShort() then
				table.insert(parts, `Click {if hasPictures then "a picture to keep what it shows" else "one of the two to keep what it says"}, or choose row by row.`)
			end
			if isTooSmall and not isShort() then table.insert(parts, "Make this window larger to see pictures.") end
			for _, side in SIDES do
				const who = if side == "mine" then me else other
				if hasSaves(answer, side) and who.Name ~= "you" then table.insert(parts, `{capital(who.Version)} also has what you have saved since.`) end
			end
			const words = withMyCommits(table.concat(parts, " "), file)
			return if words ~= "" then words else nil
		end
		local sentence = sentenceOf()

		-- Where there is not much room, the words get so many lines that the picture is still worth looking at. The height is the same for all rows, so that none of them
		-- moves away from the mouse.
		const width = (pageSize().X - 16) / 2 - 20
		local height = heightBelow(clash.Name, sentence, list ~= nil)
		local lines: number? = nil
		if list or hasPictures and isShort() then
			const longest = math.max(Interface.widthOf(deeds[1], 14), Interface.widthOf(deeds[2], 14))
			if hasPictures and height - 52 - math.max(2, math.ceil(longest / width)) * LINE < MIN_PICTURE then
				hasPictures, isTooSmall = false, true
				sentence = sentenceOf()
				height = heightBelow(clash.Name, sentence, list ~= nil)
			end
			local most = math.max(2, (height - 46) // LINE)
			if not hasPictures then
				most = math.clamp(math.ceil(1100 / width), 2, most) -- enough for more than 150 characters
				height = 46 + most * LINE
			end
			lines = if hasPictures then math.clamp(math.ceil(longest / width), 2, most) else most
		end
		const function keep(side: string): () -> () -- what the card is about
			return function()
				if list and focused then list.keep(focused, side) else choose(answer, clash, side) end
			end
		end
		local areas = {}
		if hasPictures then
			const items = {}
			for _, side in SIDES do table.insert(items, {Shows = clash.Shows, Side = side, OnClick = keep(side)}) end
			const about = if focused then focused.Piece.Id else clash.Id
			areas = picturesFor(`{path} {answer.Token} {clash.Id}`, about, items, path, about)
		end
		const cards = {}
		for index, side in SIDES do
			cards[index] = newCard({
				Side = side, Title = (if side == "mine" then me else other).Title, Text = deeds[index],
				SecondsAgo = if lines and width < 200 then nil else (if side == "mine" then file.Mine else file.Theirs).SecondsAgo,
				Picture = areas[index], ClassName = clash.ClassName, Share = Pieces.shareOf(if focused then focused.Tally else tally, side), Lines = lines, OnClick = keep(side),
			})
		end
		local body = newCards(cards[1], cards[2])
		if list then
			body.LayoutOrder, body.Size = 1, UDim2.new(1, 0, 0, height)
			const function button(label: string, onClick: () -> (), order: number): TextButton
				return Interface.button(colors, "quiet", label, onClick, {LayoutOrder = order, Size = UDim2.fromOffset(0, 24), TextSize = SMALL})
			end
			local words, room = if tally.open == 0 then `All {#decisions} are decided` else `{tally.open} of {#decisions} still to decide`, pageSize().X - 22
			for _, label in {"Undo", "Show all", "Show next"} do room -= Interface.widthOf(label, SMALL) + 24 end
			if tally.open > 0 and Interface.widthOf(words, SMALL) > room then words = `{tally.open} of {#decisions} left` end
			const state = box({Name = "State", AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromScale(0, 1)}, {
				Interface.list("Horizontal", 8, {VerticalAlignment = Enum.VerticalAlignment.Center}), make("UIPadding", {PaddingLeft = UDim.new(0, 8)}),
				text(words, colors.Muted, "small", {LayoutOrder = 2, AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromScale(0, 1), TextWrapped = false}),
			})
			if tally.open > 0 then box({LayoutOrder = 1, BackgroundColor3 = colors.Warning, Size = UDim2.fromOffset(6, 6), Parent = state}, {Interface.corner(3)}) end
			const undo = undoFor(answer, clash.Id)
			if undo then button("Undo", undo, 3).Parent = state end
			const ways = box({Name = "Ways", AnchorPoint = Vector2.new(1, 0), Position = UDim2.fromScale(1, 0), AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromScale(0, 1)}, {Interface.list("Horizontal", 4)})
			if focused then button("Show all", list.showAll, 1).Parent = ways end
			if tally.open > 0 then button("Show next", list.showOpen, 2).Parent = ways end
			const about = box({Name = "Progress", LayoutOrder = 2, Size = UDim2.new(1, 0, 0, 24)}, {state, ways})
			list.Frame.LayoutOrder = 3
			body = box({Size = UDim2.fromScale(1, 0)}, {Interface.list("Vertical", 6), body, about, list.Frame})
		end

		const left = {}
		local right = {}
		if step > 1 then table.insert(left, quietButton("Back", function() goTo(answer, step - 1) end)) end
		if canBoth then table.insert(right, Interface.button(colors, "plain", "Keep both", function() choose(answer, clash, "both") end, {LayoutOrder = 0, Interactable = busy == nil})) end
		if tally.open == 0 then
			table.insert(right, if list then mainButton("Next", function() goTo(answer, nextStep(answer, step)) end) else quietButton("Next", function() goTo(answer, step + 1) end, 3))
		elseif #undecided > 1 or isByRow and next(picksOf(path)) then
			const all = table.clone(right)
			for index, side in SIDES do
				const who = if side == "mine" then me else other
				table.insert(all, quietButton(`{who.Title} for {if isByRow then "the rest" else `all {#undecided}`}`, function()
					const sides = {}
					for _, one in undecided do
						const inside = decisionsOf(path, one.Id)
						if #inside < 2 then sides[one.Id] = side end
						for _, piece in if #inside < 2 then {} else inside do
							if not Pieces.choiceOf(piece, picksOf(path)) then sides[piece.Id] = side end
						end
					end
					pick(answer, clash.Id, sides, step)
					goTo(answer, #answer.Clashes + 1)
				end, index))
			end
			if widthOf(left) + widthOf(all) <= pageSize().X then right = all end
		end
		const _, dropped = amountsOf(path)
		const note = if dropped.mine + dropped.theirs == 0 then "Everything else is kept from both" else nil
		return newPage(`{step} of {#answer.Clashes} in {file.Name}{placeOf(answer, clash)}`, clash.Name, sentence, body, left, right, note, list ~= nil)
	end

	const function resultPage(file: any, answer: any): Frame
		const path = file.Path
		const me, other = peopleOf(file)
		const answers = {}
		const named: {[string]: number} = {}
		for _, clash in answer.Clashes do named[clash.Name] = (named[clash.Name] or 0) + 1 end
		for index, clash in answer.Clashes do
			const tally, choice = tallyOf(path, clash), choiceOf(path, clash, me, other)
			const isTwin = named[clash.Name] > 1 -- the same name and maybe the same place, so the answer has to tell them apart
			const deed = if Pieces.shareOf(tally, "theirs") == "none" then clash.Mine elseif Pieces.shareOf(tally, "mine") == "none" then clash.Theirs else nil
			const row = make("TextButton", {Name = clash.Name, AutoButtonColor = false, LayoutOrder = index, Text = "", BackgroundColor3 = colors.Panel, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0)}, {
				Interface.corner(6), Interface.padding(10, 7), Interface.list("Vertical", 0),
				text(clash.Name, colors.Text, nil, {LayoutOrder = 1}),
				text(choice .. (if isTwin and deed then `: {readable(deed)}` else ""), colors.Link, "small", {LayoutOrder = 3}),
			})
			if isTwin then text(file.Name .. placeOf(answer, clash), colors.Muted, "small", {LayoutOrder = 2, Parent = row}) end
			Interface.hover(row, colors.Panel, colors.RaisedHover)
			row.Activated:Connect(function() goTo(answer, index) end)
			table.insert(answers, row)
		end
		const hasRows = #(details[path].Pieces or {}) > 0
		const column = withRows(answer, newColumn("Answers", {
			box({LayoutOrder = 1, AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0)}, {
				Interface.list("Vertical", 6),
				text("You chose", colors.Text, "strong", {LayoutOrder = 0, TextSize = 17}),
				table.unpack(answers),
			}),
			text(`{if hasRows then "" else "Everything else is kept from both. "}Click one of these to change it.`, colors.Muted, "small", {LayoutOrder = 2}),
		}), "Also kept", me, other)
		const body = withPicture(if answer.Shows ~= "none" then picturesFor(`{path} {answer.Token}`, signatureOf(path), {{Shows = answer.Shows, Side = "combined"}}, path, nil)[1] else nil, column)
		const left = {quietButton("Back", function() goTo(answer, #answer.Clashes) end)}
		const undo = undoFor(answer)
		if undo then table.insert(left, quietButton("Undo", undo, 2)) end
		return newPage(nil, `This is the new {file.Name}`, nil, body, left, {mainButton("Use this version", function() resolve(answer, "combined") end)})
	end

	-- Everything that is different in the two versions, also what only one side has changed
	const function rowsPage(file: any, answer: any): Frame
		const path = file.Path
		const me, other = peopleOf(file)
		loadPieces(path)
		const title = `What to keep of {file.Name}`
		const right = {mainButton("Done", function() goTo(answer, #answer.Clashes + 1) end)}
		if not details[path].Pieces then
			return newPage(nil, title, nil, box({Size = UDim2.fromScale(1, 0)}, {text(if details[path].PiecesProblem then "" else "Looking at every change…", colors.Muted)}), {}, right, nil, true)
		end
		const list = rowsFor(answer, nil)
		const left = {}
		const undo = undoFor(answer, "")
		if undo then table.insert(left, quietButton("Undo", undo)) end
		const focused: Pieces.Row? = list.focused()
		const sentence = if isShort() then nil else withMyCommits("What only one side has changed is already taken. Click the other side of a row to leave it out.", file)

		const about: {Instance} = {Interface.list("Vertical", 2)}
		if focused then
			const piece = focused.Piece
			table.insert(about, text(Pieces.titleOf(piece), colors.Text, "strong", {LayoutOrder = 1}))
			const place = Pieces.placeOf(focused)
			if place ~= "" then table.insert(about, text(place, colors.Muted, "small", {LayoutOrder = 2})) end
			for index, side in SIDES do
				table.insert(about, text((if side == "mine" then me else other).Title, colors.Muted, "small", {LayoutOrder = 2 * index + 1}))
				table.insert(about, text(capital(Pieces.deedOf(focused, side)), colors.Text, nil, {LayoutOrder = 2 * index + 2}))
			end
		else
			table.insert(about, text("Point at a row to see what it is about.", colors.Muted))
		end
		const column = newColumn("About", {box({AutomaticSize = Enum.AutomaticSize.Y, Size = UDim2.fromScale(1, 0)}, about)})
		const shows = `{signatureOf(path)} {if focused then focused.Piece.Id else ""}`
		-- Terrain is too large to be shown as a whole, but not one area of it
		const isArea = focused ~= nil and focused.Piece.ClassName == "TerrainRegion" and #focused.Piece.Pieces == 0
		const kind = if answer.Shows == "none" and isArea then "3d" else answer.Shows
		const upper = withPicture(if kind ~= "none" then picturesFor(`{path} {answer.Token}`, shows, {{Shows = kind, Side = "combined"}}, path, if focused then focused.Piece.Id else nil)[1] else nil, column)
		upper.LayoutOrder, upper.Size = 1, UDim2.new(1, 0, 0, heightBelow(title, sentence, true))
		list.Frame.LayoutOrder = 3
		return newPage(nil, title, sentence, box({Size = UDim2.fromScale(1, 0)}, {
			Interface.list("Vertical", 6),
			upper,
			box({Name = "Sides", LayoutOrder = 2, Size = UDim2.new(1, 0, 0, 24)}, {
				text(me.Title, colors.Text, "strong", {Position = UDim2.fromOffset(6, 0), AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(0.5, -16, 1, 0), TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd}),
				text(other.Title, colors.Text, "strong", {Position = UDim2.new(0.5, 8, 0, 0), AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(0.5, -20, 1, 0), TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd}),
			}),
			list.Frame,
		}), left, right, nil, true)
	end

	-- For somebody who takes this side, when that drops something for good
	const function warningAbout(side: string, file: any, answer: any): string?
		const isMine = side == "theirs" -- what is dropped
		if not (if isMine then file.Mine else file.Theirs).Exists then return nil end
		if hasSaves(answer, if isMine then "mine" else "theirs") then return "What you have saved since the conflict began is in no commit, so nobody can bring it back later." end
		if not isMine or answer.IsMineKept then return nil end
		const version = peopleOf(file).Version
		if (list :: any).Operation == "stash" then return `{capital(version)} is in no commit, so it may be gone for good.` end -- git may still have the stash, but GitHub Desktop removes it
		return `No commit will have {version}, so nobody can bring it back later.`
	end

	-- Both have changed different things. Whoever takes only one side drops what the other person has done, so that needs a second click
	const function fitsPage(file: any, answer: any): Frame
		const path, name = file.Path, file.Name
		const me, other, both = peopleOf(file)
		const column = newColumn("Changes", {newChanges(me, file, file.Mine, answer.Mine, hasSaves(answer, "mine"), 1), newChanges(other, file, file.Theirs, answer.Theirs, hasSaves(answer, "theirs"), 2)})
		const shows = doubted or signatureOf(path)
		const picture = if answer.Shows ~= "none" then picturesFor(`{path} {answer.Token}`, shows, {{Shows = answer.Shows, Side = doubted or "combined"}}, path, nil)[1] else nil
		if doubted then
			const body = withPicture(picture, column)
			const side = doubted
			const dropped = if side == "mine" then other else me
			const isShared = hasSaves(answer, if side == "mine" then "theirs" else "mine")
			const changes = count(if side == "mine" then answer.TheirsCount else answer.MineCount, "change")
			const _, leftOut = amountsOf(path)
			const warning = warningAbout(side, file, answer)
			const more = {`Everything else in {name} stays.`}
			if (leftOut :: any)[side] > 0 then table.insert(more, `What you have left out of {(if side == "mine" then me else other).Short} comes back.`) end
			if warning then table.insert(more, warning) end
			return newPage(nil, `This drops {changes} {if dropped.Name == "you" then "of yours" elseif isShared then `from {dropped.Name} and you` else `from {dropped.Name}`}`, table.concat(more, " "), body, {}, {
				quietButton("Cancel", function()
					doubted = nil
					refresh()
				end),
				Interface.button(colors, "danger", busy or "Drop these changes", function() resolve(answer, side) end, {Name = "Drop", LayoutOrder = 2}),
			})
		end

		const function doubt(side: string): () -> ()
			return function()
				doubted = side
				refresh()
			end
		end
		local sentence = `{both} changed different things in {name}, so you do not have to choose.`
		if #answer.Mine + #answer.Theirs == 0 then sentence = "Neither of the two versions has a real change."
		elseif #answer.Mine == 0 or #answer.Theirs == 0 then sentence = `Only {(if #answer.Theirs == 0 then me else other).Version} has a real change, so nothing is in the way.` end
		sentence ..= ` Lync has put both together{if answer.Shows ~= "none" then ", and this is how it looks" else ""}. Nothing is saved until you press Keep both.`
		const _, dropped = amountsOf(path)
		const isAll = dropped.mine + dropped.theirs == 0
		if not isAll then sentence = `You have left out {amountOf(dropped, me, other)}.` end
		sentence = withMyCommits(sentence, file)
		const left = {} -- Without a real change on the other side there is nothing to drop
		if #answer.Theirs > 0 then table.insert(left, quietButton(`Only {if me.Name == "you" then "mine" else me.Short}`, doubt("mine"), 1)) end
		if #answer.Mine > 0 then table.insert(left, quietButton(`Only {other.Short}`, doubt("theirs"), 2)) end
		return newPage(nil, if isAll then "Both fit together" else `This is the new {name}`, sentence, withPicture(picture, withRows(answer, column, "Kept", me, other)), left, {
			mainButton(if isAll then "Keep both" else "Use this version", function() resolve(answer, "combined") end),
		})
	end

	-- For somebody who cannot go on here. When stashed changes come back, for example, there is nothing that can be cancelled
	const function wayOut(): string?
		return if table.find({"merge", "rebase", "cherry-pick"}, (list :: any).Operation) then "You can also cancel the merge in GitHub Desktop. Then your own version comes back." else nil
	end

	-- Only one of the two files can be taken
	const function wholePage(file: any, answer: any): Frame
		const path, noun = file.Path, nounOf(file)
		const me, other = peopleOf(file)
		const chosen = wholes[path]
		const isOnBoth = file.Mine.Exists and file.Theirs.Exists
		const has, hasNot = if file.Mine.Exists then me else other, if file.Mine.Exists then other else me
		const function placeWith(who: Person): string
			return if who.IsPerson then who.Version else who.Name
		end
		const function fileOf(who: Person): string -- "yours", but not "this branch", which is more than this file
			return if who.IsPerson then who.Short else who.Version
		end
		const title = if isOnBoth then `Only one version of {file.Name} can be kept`
			elseif not file.HasBase then `{file.Name} is only in {placeWith(has)}` -- nobody has deleted it. It is new, or it has another name on the other side
			else (if hasNot.IsPerson then `{capital(hasNot.Name)} deleted {file.Name}` else `{file.Name} was deleted in {hasNot.Name}`)
				.. (if has.IsPerson then `, and {has.Name} changed it` else `, and changed in {has.Name}`)

		const function pick(side: string): () -> ()
			return function()
				if not busy and isCurrent(answer) then wholes[path] = side end
				refresh()
			end
		end
		const items = {}
		for _, side in SIDES do
			if answer.Shows ~= "none" and (if side == "mine" then file.Mine else file.Theirs).Exists then table.insert(items, {Shows = answer.Shows, Side = side, OnClick = pick(side)}) end
		end
		const areas = if #items > 0 then table.clone(picturesFor(`{path} {answer.Token} whole`, "", items, path, nil)) else {}
		const cards = {}
		for index, side in SIDES do
			const about, who = if side == "mine" then file.Mine else file.Theirs, if side == "mine" then me else other
			local words = `It is not in {placeWith(who)}`
			if about.Exists or file.HasBase then
				const deed, when = if about.Exists then "changed" else "deleted", ago(about.SecondsAgo)
				words = (if who.IsPerson then `{capital(who.Name)} {deed} it` else capital(deed)) .. (if when then ` {when}` else "") .. (if about.Message then `: “{about.Message}”` else "")
				if about.Exists and who.Name ~= "you" and hasSaves(answer, side) then words ..= ". It also has what you have saved since" end
			end
			cards[index] = newCard({
				Side = side, Title = if isOnBoth then who.Title elseif not about.Exists then "Delete it" elseif file.HasBase then `Keep {fileOf(who)}` else "Keep it",
				Text = words, Picture = if about.Exists then table.remove(areas, 1) else nil, Share = if chosen == side then "all" else "none", OnClick = pick(side),
			})
		end

		local sentence, note = withMyCommits(answer.Reason or "Click what you want to do.", file), wayOut()
		const right = {}
		if chosen then
			const about, dropped = if chosen == "mine" then file.Mine else file.Theirs, if chosen == "mine" then file.Theirs else file.Mine
			const who = if chosen == "mine" then me else other
			const warning = warningAbout(chosen, file, answer)
			if warning then sentence = `{(string.gsub(sentence, "[^%.]$", "%0."))} {warning}` end
			note = if dropped.Exists and not warning then "The other version stays in the history of the project" else nil
			table.insert(right, mainButton(if about.Exists then `Use {fileOf(who)}` else `Delete the {noun}`, function() resolve(answer, chosen) end))
		end
		return newPage(nil, title, sentence, newCards(cards[1], cards[2]), {}, right, note)
	end

	const function donePage(file: any): Frame
		const me, other = peopleOf(file)
		const about = if file.Resolution == "mine" then file.Mine elseif file.Resolution == "theirs" then file.Theirs else nil
		const words = if about and not about.Exists then `The {nounOf(file)} is deleted.`
			elseif about then `It has {(if file.Resolution == "mine" then me else other).Version}.`
			elseif file.Resolution == "combined" then "It has what was chosen from both versions." -- maybe in another window, or before Studio was started
			else "It was sorted here or in another program."
		const following = nextOpen(file.Path)
		const buttons = if file.Kind == "text" then {} else {quietButton(busy or "Change my mind", function() reopen(file.Path) end, 1)}
		if following or (list :: any).CanFinish then
			table.insert(buttons, Interface.button(colors, "main", if following then `Next: {fileAt(following).Name}` else "Go on", function() select(following) end, {LayoutOrder = 2}))
		end
		return messagePage(`{file.Name} is sorted`, words, buttons, true)
	end

	const function filePage(file: any): Frame
		const path = file.Path
		const me, other, both = peopleOf(file)
		if file.IsResolved then return donePage(file) end
		if file.Kind == "text" then
			const out = wayOut()
			return messagePage(file.Name, `{both} changed the same lines of this file. Somebody who writes code has to sort this one out in an editor, and then mark it as resolved: with "git add", or with the Continue button of GitHub Desktop when nothing else is open. After that, this window goes on by itself.\n\n{path}{if out then "\n\n" .. out else ""}`)
		end
		if isUnsaved(file) then
			return messagePage(`Your newest changes in {file.Name} are not saved yet`,
				`They are only in this place. Save them first, so that they count when you decide. If you do not need them, hold Revert in the Lync window.`,
				{quietButton("Open the Lync window", options.OpenLync, 1), mainButton("Save my changes first", function()
					act("Saving…", function() options.Save(file.File) end)
				end)})
		end
		const detail = details[path]
		if detail and detail.Problem then
			return messagePage(`{file.Name} could not be read`, detail.Problem, {mainButton("Try again", function()
				detail.Problem, detail.IsOld = nil, true
				loadDetails()
				refresh()
			end)})
		end
		const answer = detailOf(path)
		const comparing = `Comparing {me.Version} with {other.Short}…`
		if not answer then return messagePage(file.Name, comparing) end
		if answer.Kind == "whole" then return wholePage(file, answer) end
		if detail.Former and not detail.PiecesProblem then
			loadPieces(path)
			return messagePage(file.Name, comparing)
		end
		const step = steps[path] or 1
		if step > #answer.Clashes + 1 then return rowsPage(file, answer) end
		if #answer.Clashes == 0 then return fitsPage(file, answer) end
		return if step > #answer.Clashes then resultPage(file, answer) else questionPage(file, answer, step)
	end

	const function currentPage(): Frame
		if not isConnected then
			return messagePage("Lync is not connected", "Press the button in the Lync window. Then you can go on here where you were.", {mainButton("Open the Lync window", options.OpenLync)})
		elseif listProblem then
			return messagePage("The conflicts could not be read", listProblem, {mainButton("Try again", function()
				listProblem = nil
				loadList()
				refresh()
			end)})
		elseif ending then
			return messagePage(ending.Title, ending.Text, {mainButton("Close", function() widget.Enabled = false end)}, true)
		elseif id == "" then
			return messagePage("No merge conflicts", "When you and somebody else change the same model, you can sort it out here.")
		end
		const file = fileAt(selected)
		if file then return filePage(file) end
		if not list or not list.CanFinish then return messagePage("Looking at the conflicts…", "This takes a moment.") end
		const buttons = {mainButton("Finish the merge", finish, 2)}
		if #list.Files == 1 and list.Files[1].Kind ~= "text" then table.insert(buttons, quietButton("Change my mind", function() reopen(list.Files[1].Path) end)) end
		return messagePage("All sorted", `{if #list.Files == 1 then `{list.Files[1].Name} is` else `All {#list.Files} files are`} decided, but git is still waiting. Finish the merge is the last step.`, buttons, true)
	end

	-- The files on the left, when there are several
	const function newList(): Frame
		const files = (list :: any).Files
		local sorted, fitting = 0, 0
		for _, file in files do
			if file.IsResolved then sorted += 1 elseif fits(file) then fitting += 1 end
		end
		const rows = make("ScrollingFrame", {
			Name = "Files", LayoutOrder = 3, BackgroundTransparency = 1, AutomaticCanvasSize = Enum.AutomaticSize.Y, CanvasSize = UDim2.new(), ScrollBarThickness = 6, ScrollBarImageColor3 = colors.Muted,
			ScrollingDirection = Enum.ScrollingDirection.Y, Size = UDim2.fromScale(1, 0),
		}, {Interface.list("Vertical", 2), fill()})
		for index, file in files do
			const detail = details[file.Path]
			local state, color = "Needs a decision", colors.Warning
			if file.IsResolved then state, color = "Done", colors.Muted
			elseif file.Kind == "text" then state, color = "For a programmer", colors.Muted
			elseif isUnsaved(file) then state = "Not saved yet"
			elseif detail and detail.Problem then state, color = "Could not be read", colors.Alarm
			elseif not detail or not detail.Answer then state, color = "Looking at it…", colors.Muted
			elseif fits(file) then state, color = "Ready to keep both", colors.Link end
			const isSelected = file.Path == selected
			const row = make("TextButton", {
				Name = file.Path, AutoButtonColor = false, LayoutOrder = index, Text = "", BackgroundColor3 = if isSelected then colors.RaisedHover else colors.Panel, Size = UDim2.new(1, 0, 0, 46), Parent = rows,
			}, {
				Interface.corner(6), Interface.padding(10, 0),
				text(titleOf(file), colors.Text, if isSelected then "strong" else nil, {Name = "Title", Position = UDim2.fromOffset(0, 5), AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, 0, 0, 20), TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd}),
				if file.IsResolved then text("✓", color, "small", {Position = UDim2.fromOffset(0, 24), AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.fromOffset(14, 16)})
					else box({Position = UDim2.fromOffset(1, 30), Size = UDim2.fromOffset(6, 6), BackgroundColor3 = color}, {Interface.corner(3)}),
				text(state, colors.Muted, "small", {Name = "State", Position = UDim2.fromOffset(14, 24), AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, -14, 0, 16), TextWrapped = false}),
			})
			if not isSelected then Interface.hover(row, colors.Panel, colors.Raised) end
			row.Activated:Connect(function() if not busy then select(file.Path) end end)
		end
		const column = box({Name = "List", BackgroundColor3 = colors.Panel, Size = UDim2.new(0, listWidth(), 1, 0)}, {
			Interface.list("Vertical", 10), Interface.padding(8, 16),
			box({LayoutOrder = 1, Size = UDim2.new(1, 0, 0, 20)}, {
				text("Conflicts", colors.Text, "strong", {Position = UDim2.fromOffset(10, 0)}),
				text(`{sorted} of {#files} done`, colors.Muted, "small", {Name = "Sorted", Position = UDim2.fromOffset(0, 2), Size = UDim2.new(1, -8, 0, 0), TextXAlignment = Enum.TextXAlignment.Right}),
			}),
			rows,
		})
		if fitting > 1 then
			const button = Interface.button(colors, "plain", if busy and string.find(busy, "^Keeping") then busy else `Keep both everywhere ({fitting})`, keepAll, {Name = "Keep both everywhere", LayoutOrder = 2, AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, 0, 0, 32), Parent = column})
			button.Interactable = busy == nil
		end
		return column
	end

	const function render(): ()
		if pictures then
			for _, area in pictures.Areas do area.Parent = nil end
		end
		const rowsFrame = if rows then rows.List.Frame else nil
		const place = if rowsFrame then rowsFrame.CanvasPosition else nil
		if rowsFrame then rowsFrame.Parent = nil end
		isKept, areRowsKept = false, false
		const scrolled: {[string]: Vector2} = {}
		const old = widget:FindFirstChild("Content")
		for _, object: any in if old then old:GetDescendants() else {} do
			if object:IsA("ScrollingFrame") then scrolled[object.Name] = object.CanvasPosition end
		end

		const page = box({Name = "Right", LayoutOrder = 2, Size = UDim2.fromScale(0, 1)}, {fill(), Interface.padding(pagePadding()), currentPage()})
		const content = box({Name = "Content", BackgroundColor3 = colors.Background, Size = UDim2.fromScale(1, 1)}, {Interface.list("Horizontal", 0), page})
		if hasList() then newList().Parent = content end
		for _, object: any in content:GetDescendants() do
			if scrolled[object.Name] and object:IsA("ScrollingFrame") then object.CanvasPosition = scrolled[object.Name] end
			const isInPicture = object.Name == "Preview" or object:FindFirstAncestor("Preview") ~= nil
			const isNew = not isInPicture and not (rows and (object == rows.List.Frame or object:IsDescendantOf(rows.List.Frame))) -- pictures and rows stay the same
			if isNew and (object:IsA("GuiButton") or object:IsA("ScrollingFrame")) then watchPress(object) end
		end
		if old then old:Destroy() end
		content.Parent = widget
		if rowsFrame and rows and rows.List.Frame == rowsFrame then rowsFrame.CanvasPosition = place end
		if not isKept then dropPictures() end
		if not areRowsKept then dropRows() end
	end

	local isDue = false
	function refresh(): ()
		if isDue then return end
		isDue = true
		task.defer(function()
			while os.clock() - pressedAt < PRESS_SECONDS or pictures and pictures.IsHeld() do task.wait() end
			isDue = false
			if widget.Enabled then render() end
		end)
	end

	local layout = ""
	widget:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
		const now = `{isNarrow()} {isShort()} {widget.AbsoluteSize.X // 40} {widget.AbsoluteSize.Y // 40}` -- what fits next to each other, and how high the pictures are
		if now ~= layout then refresh() end
		layout = now
	end)
	widget:GetPropertyChangedSignal("Enabled"):Connect(function()
		if widget.Enabled then
			loadDetails()
			refresh()
			return
		end
		ending, hint, doubted = nil, nil, nil
		dropPictures()
		dropRows()
		const content = widget:FindFirstChild("Content")
		if content then content:Destroy() end
	end)

	const Window = {}

	-- Called with every look at the server. `git` is what it said, nil without a repository
	function Window.update(git: any?, connected: boolean): ()
		const files = options.Unsaved()
		local isSame = connected == isConnected
		if connected and not isSame then -- what went wrong without the server gets another chance
			for _, detail in details do detail.IsOld, detail.PiecesProblem = detail.IsOld or detail.Problem ~= nil, nil end
			if listProblem then id, listProblem = "", nil end
			trouble = nil
		end
		for _, file in if list then list.Files else {} do
			if not file.File or files[file.File] == unsaved[file.File] then continue end
			isSame = false
			const detail = details[file.Path]
			if detail and not files[file.File] then detail.IsOld, detail.IsUnsure = true, true end
		end
		unsaved, isConnected = files, connected
		const now = if git then git.ConflictsId else ""
		if connected and now ~= id and not busy then
			id = now
			if now ~= "" then
				loadList()
			else
				if widget.Enabled and list and not ending then ending = {Title = "The conflict is gone", Text = "Nothing needs a decision any more. Somebody has finished or cancelled the merge outside of this window."} end
				list, listProblem = nil, nil
				forget()
			end
			isSame = false
		end
		if not isSame then
			loadDetails()
			refresh()
		end
	end

	-- What is in conflict, as the server has said it. Nil as long as that is not known
	function Window.list(): any?
		return if id ~= "" then list else nil
	end

	function Window.isOpen(): boolean
		return widget.Enabled
	end

	function Window.open(): ()
		widget.Enabled = true
		pcall(function() widget:RequestRaise() end)
	end

	function Window.setTheme(theme: StudioTheme): ()
		colors = Interface.colorsOf(theme)
		dropPictures()
		dropRows()
		refresh()
	end

	return Window
end
