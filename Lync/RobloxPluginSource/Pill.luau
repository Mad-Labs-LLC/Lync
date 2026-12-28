--!strict
-- The pill in the corner of the viewport: which branch this is, whether there is something to pull, and how much is not saved yet.
-- Below it a card tells once that a merge conflict has come up.

const CoreGui = game:GetService("CoreGui")
const TweenService = game:GetService("TweenService")

const Interface = require(script.Parent.Interface)
const make, text = Interface.make, Interface.text

const GUI_NAME = "LyncStatusPill"
const HEIGHT = 24
const MARGIN = 8
const MAX_NAME_WIDTH = 180
const CARD_WIDTH = 300
const HOVER_SECONDS = 0.35 -- Before the pill explains itself
const OLD_SECONDS = 120 -- What the remote said longer ago than this may not be true any more
const PASSING_SECONDS = 5 -- Git needs a moment to finish by itself what it has begun
const LIST_SECONDS = 3 -- So long the card waits for the names that belong into it
const ANSWERS_SETTING = "Lync_ConflictAnswers" -- By project: the conflicts for which somebody has pressed Later
const NOTES = {connecting = "connecting", paused = "paused", waiting = "offline", off = "not connected"}

export type Status = {
	Connection: string; -- "connected" or one of the keys of NOTES
	Project: string?;
	ProjectId: string?;
	Git: any?; -- As the server says it. Nil without a repository
	Unsaved: number;
	UnsavedNoun: string; -- "model" when all of them are models
	Conflicts: any?; -- What the server has said about them, as soon as that is known
	IsSorting: boolean; -- The conflict window is open
}

const function ago(seconds: number): string
	if seconds < 5 then return "just now" end
	if seconds < 60 then return `{math.floor(seconds)} seconds ago` end
	if seconds < 3600 then return `{Interface.count(math.floor(seconds / 60), "minute")} ago` end
	return `{Interface.count(math.floor(seconds / 3600), "hour")} ago`
end

const function isCutOff(git: any): boolean
	return git.Problem ~= nil and (git.CheckedSecondsAgo or math.huge) > OLD_SECONDS
end

-- Git waits for somebody to say that all conflicts are resolved
const function isUnfinished(git: any, since: number?): boolean
	return git.Operation ~= nil and git.Conflicts == 0 and since ~= nil and os.clock() - since > PASSING_SECONDS
end

-- What the pill says when somebody points at it: a title, and a line for each thing worth knowing
const function explain(status: Status, isFinishing: boolean): (string, {string})
	const git, lines = status.Git, {}
	local title = status.Project or "Lync"
	if git then title = if git.Branch then `Branch {git.Branch}` else "No branch is checked out" end

	if status.Connection == "connecting" then
		table.insert(lines, "Connecting to Lync")
	elseif status.Connection == "paused" then
		table.insert(lines, "Lync is paused. Press Resume in its window")
	elseif status.Connection == "waiting" then
		table.insert(lines, "Lync does not answer. It connects again by itself as soon as it can")
	elseif status.Connection == "off" then
		table.insert(lines, "Lync is not connected. Press Sync in its window")
	elseif not git then
		table.insert(lines, "Lync finds no git for this project. If it uses git, the terminal in which Lync runs says what is wrong")
	else
		if git.Conflicts > 0 then
			table.insert(lines, `Git waits for you: {Interface.count(git.Conflicts, "file")} changed on both sides. Click to decide`)
		elseif isFinishing then
			table.insert(lines, "All conflicts are sorted. Click to finish the merge")
		end
		if not git.Branch then
			table.insert(lines, `This is the version {git.Commit}`)
		elseif not git.Upstream then
			table.insert(lines, "This branch is only on your computer")
		elseif (git.Behind or 0) > 0 then
			table.insert(lines, `{Interface.count(git.Behind, "commit")} to pull`)
		elseif git.HasNews then
			table.insert(lines, "There is something new to pull")
		elseif not git.AsksRemote then
			table.insert(lines, "Lync does not look for anything new here. Fetch with GitHub Desktop to see whether there is something to pull")
		elseif git.Behind == nil or git.CheckedSecondsAgo == nil then
			if not git.Problem then table.insert(lines, "Asking whether there is something new to pull") end
		elseif not isCutOff(git) then
			table.insert(lines, "You have the newest version")
		end
		if isCutOff(git) then table.insert(lines, git.Problem) end
		if git.Upstream and git.CheckedSecondsAgo then table.insert(lines, `Checked {ago(git.CheckedSecondsAgo)}`) end
	end
	if status.Unsaved > 0 then table.insert(lines, `{Interface.count(status.Unsaved, status.UnsavedNoun)} not saved to files yet`) end
	return title, lines
end

-- What to say about a conflict, for somebody who does not know the word
const function announce(list: any?, count: number): string
	const files = {}
	local noun, isMine = "model", true -- somebody who merges two branches may have done nothing himself
	for _, file in if list then list.Files else {} do
		if file.IsResolved then continue end
		table.insert(files, file)
		if file.Kind ~= "model" then noun = "file" end
		if file.Mine.Name ~= "You" then isMine = false end
	end
	if #files > 0 then count = #files else noun = "file" end
	const what = if count > 1 then `same {count} {noun}s` else `same {noun}`
	const name = if #files == 1 then `, {files[1].Name},` else ""
	const happened = if list and isMine and Interface.isPerson(list.TheirName) then `You and {list.TheirName} changed the {what}{if name == "" then "," else name}`
		else `The {what}{name} {if count > 1 then "were" else "was"} changed on both sides,`
	return `{happened} so git has stopped and waits until you decide what to keep. Nothing is lost.`
end

-- Two lines of a tree and the three points on them
const function branchIcon(): (Frame, (color: Color3) -> ())
	const strokes: {any} = {}
	const icon = make("Frame", {Name = "Icon", BackgroundTransparency = 1, Size = UDim2.fromOffset(12, 14), LayoutOrder = 1})
	const function line(points: {any})
		const path = make("Path2D", {Thickness = 1.5, Parent = icon})
		path:SetControlPoints(points)
		table.insert(strokes, path)
	end
	const at = UDim2.fromOffset
	line({Path2DControlPoint.new(at(3, 4)), Path2DControlPoint.new(at(3, 10))})
	line({Path2DControlPoint.new(at(9, 5), at(0, 0), at(0, 3)), Path2DControlPoint.new(at(3, 9), at(4, 0), at(0, 0))})
	for _, point in {at(3, 2), at(3, 12), at(9, 3)} do
		const stroke = make("UIStroke", {Thickness = 1.5})
		make("Frame", {AnchorPoint = Vector2.new(0.5, 0.5), Position = point, Size = at(3, 3), BackgroundTransparency = 1, Parent = icon}, {Interface.corner(2), stroke})
		table.insert(strokes, stroke)
	end
	return icon, function(color: Color3)
		for _, stroke in strokes do
			if stroke:IsA("Path2D") then stroke.Color3 = color else stroke.Color = color end
		end
	end
end

--[[
	Options:
		Plugin      for what somebody has answered
		Theme       of Studio
		OnClick     when somebody clicks the pill
		OnFix       when somebody wants to see the conflicts
]]
return function(options: {Plugin: any, Theme: StudioTheme, OnClick: () -> (), OnFix: () -> ()})
	const former = CoreGui:FindFirstChild(GUI_NAME)
	if former then former:Destroy() end

	local colors = Interface.colorsOf(options.Theme)
	local status: Status = {Connection = "off", Unsaved = 0, UnsavedNoun = "change", IsSorting = false}
	local shown = "" -- What the pill looks like now, so that nothing is set twice
	local isHovered = false
	local unfinishedSince: number? = nil

	const gui = make("ScreenGui", {
		Name = GUI_NAME;
		Archivable = false;
		DisplayOrder = 1000;
		IgnoreGuiInset = true;
		ResetOnSpawn = false;
		ZIndexBehavior = Enum.ZIndexBehavior.Sibling;
	})
	const icon, colorIcon = branchIcon()
	const outline = Interface.stroke(colors.Line)
	const name = text("", colors.Text, "strong", {
		Name = "Branch", LayoutOrder = 2, TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd, AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromScale(0, 1), TextSize = 15,
	})
	make("UISizeConstraint", {MaxSize = Vector2.new(MAX_NAME_WIDTH, math.huge), Parent = name})
	const note = text("", colors.Muted, nil, {Name = "Note", LayoutOrder = 3, TextWrapped = false, AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromScale(0, 1), TextSize = 15})
	const news = text("", colors.Link, "strong", {Name = "News", LayoutOrder = 4, TextWrapped = false, AutomaticSize = Enum.AutomaticSize.X, Size = UDim2.fromScale(0, 1), TextSize = 15})
	const unsaved = make("TextLabel", {
		Name = "Unsaved";
		LayoutOrder = 5;
		AutomaticSize = Enum.AutomaticSize.X;
		Size = UDim2.fromOffset(16, 16);
		BackgroundColor3 = Color3.fromRGB(226, 48, 41);
		TextColor3 = Color3.new(1, 1, 1);
		FontFace = Font.fromEnum(Enum.Font.BuilderSansBold);
		TextSize = 13;
	}, {Interface.corner(8), Interface.padding(4, 0)})
	const pill = make("TextButton", {
		Name = "Pill";
		AnchorPoint = Vector2.new(1, 0);
		AutoButtonColor = false;
		AutomaticSize = Enum.AutomaticSize.X;
		Position = UDim2.new(1, -MARGIN, 0, MARGIN);
		Size = UDim2.fromOffset(0, HEIGHT);
		Text = "";
		Parent = gui;
	}, {
		Interface.corner(HEIGHT / 2), outline, icon, name, note, news, unsaved,
		make("UIPadding", {PaddingLeft = UDim.new(0, 9), PaddingRight = UDim.new(0, 9)}),
		Interface.list("Horizontal", 6, {VerticalAlignment = Enum.VerticalAlignment.Center}),
	})

	-- What it says to somebody who points at it

	local tooltip: Frame? = nil
	local explained = ""
	const function hideTooltip(): ()
		if tooltip then tooltip:Destroy() end
		tooltip, explained = nil, ""
	end
	const function showTooltip(): ()
		const title, lines = explain(status, status.Git ~= nil and isUnfinished(status.Git, unfinishedSince))
		const words = `{title}\n{table.concat(lines, "\n")}`
		if words == explained then return end
		hideTooltip()
		explained = words
		const box = make("Frame", {
			Name = "Tooltip";
			AnchorPoint = Vector2.new(1, 0);
			AutomaticSize = Enum.AutomaticSize.XY;
			BackgroundColor3 = colors.Background;
			Position = UDim2.new(1, -MARGIN, 0, MARGIN * 2 + HEIGHT);
			Size = UDim2.new();
		}, {
			Interface.corner(8), Interface.stroke(colors.Line), Interface.padding(12, 9), Interface.list("Vertical", 3),
			make("UISizeConstraint", {MaxSize = Vector2.new(CARD_WIDTH, math.huge)}),
		})
		for index, line in {title, table.unpack(lines)} do
			text(line, if index == 1 then colors.Text else colors.Muted, if index == 1 then "strong" else "small", {LayoutOrder = index, AutomaticSize = Enum.AutomaticSize.XY, Size = UDim2.new(), Parent = box})
		end
		box.Parent = gui
		tooltip = box
	end

	-- The card about a conflict. Whoever has answered it sees it again only when there is another one

	local card: Frame? = nil
	local answer = "?" -- "" without a conflict, then "open" until somebody has answered, then "given". "?" before Lync has looked
	local project: string? = nil
	local conflictSince = 0

	const function answers(): {[string]: string}
		return options.Plugin:GetSetting(ANSWERS_SETTING) or {}
	end
	const function remember(id: string?): ()
		const all, key = answers(), status.ProjectId or ""
		if all[key] == id then return end
		all[key] = id :: any
		options.Plugin:SetSetting(ANSWERS_SETTING, all)
	end
	const function hideCard(): ()
		if card then card:Destroy() end
		card = nil
	end
	const function giveAnswer(): ()
		answer = "given"
		hideCard()
		if status.Git then remember(status.Git.ConflictsId) end
	end
	const function showCard(): ()
		hideTooltip()
		hideCard()
		const box = make("Frame", {
			Name = "Card";
			Active = true;
			AnchorPoint = Vector2.new(1, 0);
			AutomaticSize = Enum.AutomaticSize.Y;
			BackgroundColor3 = colors.Background;
			Position = UDim2.new(1, CARD_WIDTH + MARGIN, 0, MARGIN * 2 + HEIGHT);
			Size = UDim2.fromOffset(CARD_WIDTH, 0);
		}, {
			Interface.corner(10), Interface.stroke(colors.Line), Interface.padding(16, 14), Interface.list("Vertical", 6),
			text("Merge conflict", colors.Text, "strong", {LayoutOrder = 1, TextSize = 17}),
			text(announce(status.Conflicts, status.Git.Conflicts), colors.Muted, nil, {Name = "Message", LayoutOrder = 2}),
			make("Frame", {BackgroundTransparency = 1, LayoutOrder = 3, Size = UDim2.new(1, 0, 0, 40)}, {
				Interface.list("Horizontal", 8, {HorizontalAlignment = Enum.HorizontalAlignment.Right, VerticalAlignment = Enum.VerticalAlignment.Bottom}),
				Interface.button(colors, "quiet", "Later", giveAnswer, {LayoutOrder = 1}),
				Interface.button(colors, "main", "Fix now", function()
					giveAnswer()
					options.OnFix()
				end, {LayoutOrder = 2}),
			}),
		})
		box.Parent = gui
		card = box
		TweenService:Create(box, TweenInfo.new(0.35, Enum.EasingStyle.Quint, Enum.EasingDirection.Out), {Position = UDim2.new(1, -MARGIN, 0, MARGIN * 2 + HEIGHT)}):Play()
	end
	const function checkCard(): ()
		if status.Connection ~= "connected" then return end
		if status.ProjectId ~= project then
			project, answer = status.ProjectId, "?"
			hideCard()
		end
		const git = status.Git
		if not git or git.ConflictsId == "" then
			if answer ~= "" then remember(nil) end
			answer = ""
			hideCard()
		elseif git.Conflicts == 0 then
			hideCard()
		elseif answer == "" or answer == "?" then
			if status.IsSorting or answers()[status.ProjectId or ""] == git.ConflictsId then
				giveAnswer()
				return
			end
			if conflictSince == 0 then conflictSince = os.clock() end
			if not status.Conflicts and os.clock() - conflictSince < LIST_SECONDS then return end
			answer = "open"
			showCard()
		elseif answer == "given" or status.IsSorting then
			giveAnswer() -- the same conflicts, of which somebody has resolved some
		end
		conflictSince = 0
	end

	-- The pill itself

	const function show(): boolean
		const git = status.Git
		const isConnected = status.Connection == "connected"
		const isFinishing = isConnected and git ~= nil and isUnfinished(git, unfinishedSince)
		const isWarning = isConnected and git ~= nil and git.Conflicts > 0 or isFinishing

		local label = if git then git.Branch or "No branch" else status.Project or "Lync"
		if isFinishing then label = "Finish the merge" elseif isWarning then label = Interface.count((git :: any).Conflicts, "conflict") end
		local arrow, isSure = "", true
		if isConnected and git and git.Branch and git.Upstream and not isWarning then
			if (git.Behind or 0) > 0 then arrow = "↓" .. git.Behind
			elseif git.HasNews then arrow = "↓"
			elseif isCutOff(git) then arrow, isSure = "↓?", false end
		end
		const badge = if status.Unsaved > 99 then "99+" elseif status.Unsaved > 0 then tostring(status.Unsaved) else ""

		const look = table.concat({label, tostring(isWarning), status.Connection, arrow, badge, tostring(git ~= nil), tostring(isHovered)}, "\n")
		if look == shown then return isWarning end
		shown = look
		pill.BackgroundColor3 = if isWarning then (if isHovered then colors.WarningHover else colors.Warning) else (if isHovered then colors.RaisedHover else colors.Background)
		outline.Color = if isWarning then colors.WarningHover else colors.Line
		const color = if isWarning then colors.OnWarning elseif isConnected then colors.Text else colors.Muted
		name.Text, name.TextColor3 = label, color
		icon.Visible = git ~= nil
		colorIcon(if isWarning or not isConnected then color else colors.Muted)
		note.Text = (NOTES :: any)[status.Connection] or ""
		note.TextColor3 = colors.Muted
		note.Visible = note.Text ~= ""
		news.Text = arrow
		news.TextColor3 = if isSure then colors.Link else colors.Muted
		news.Visible = arrow ~= ""
		unsaved.Text = badge
		unsaved.Visible = badge ~= ""
		return isWarning
	end

	pill.MouseEnter:Connect(function()
		isHovered = true
		show()
		task.delay(HOVER_SECONDS, function()
			if isHovered and not card and gui.Parent then showTooltip() end
		end)
	end)
	pill.MouseLeave:Connect(function()
		isHovered = false
		hideTooltip()
		show()
	end)
	pill.Activated:Connect(function()
		hideTooltip()
		if card then giveAnswer() end
		options.OnClick()
	end)

	show()
	gui.Parent = CoreGui

	const Pill = {}

	-- Called with every look at the server, and when something else has changed. Returns whether there is a conflict, or a merge that has to be finished
	function Pill.update(new: Status): boolean
		status = new
		const git = new.Git
		if git and git.Operation and git.Conflicts == 0 then unfinishedSince = unfinishedSince or os.clock() else unfinishedSince = nil end
		const isWarning = show()
		checkCard()
		if tooltip then showTooltip() end
		return isWarning
	end

	function Pill.setVisible(value: boolean): ()
		pill.Visible = value
		if not value then
			isHovered = false
			hideTooltip()
		end
	end

	function Pill.setTheme(theme: StudioTheme): ()
		colors = Interface.colorsOf(theme)
		shown = ""
		hideTooltip()
		show()
		if card then showCard() end
	end

	function Pill.destroy(): ()
		gui:Destroy()
	end

	return Pill
end
