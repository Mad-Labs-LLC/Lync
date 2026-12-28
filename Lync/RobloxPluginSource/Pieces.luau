--!strict
-- What both sides have done to a model, object by object, as rows in which somebody clicks what to keep. What the server says about it is described at
-- `ConflictPieces` in server.js.

const Interface = require(script.Parent.Interface)
const make, text = Interface.make, Interface.text

const NAME_HEIGHT = 24
const LINE_HEIGHT, MAX_LINES = 17, 2 -- Of what a side has done. The rest of a longer text is in the picture of that side
const GAP = 4 -- Between two rows
const RIGHT = 12 -- For the scroll bar
const INDENT, MAX_INDENTS = 14, 6
const FEW_ROWS, MAX_OPENED = 6, 30 -- Groups are open at first until there are so many rows
const MARGIN = 200 -- Rows are made when somebody has to scroll less than this to see them
const POINT_SECONDS = 0.25 -- So long the mouse stays on a row before the pictures show what it is about
const SMALL = 14 -- The size of small texts

-- With pieces inside it is only there to arrange them. Otherwise it is one decision
export type Piece = {
	Id: string, Name: string, ClassName: string, Where: string, Count: number, Mine: string?, Theirs: string?, Default: string?, CanBoth: boolean, Clash: string?, Key: string?, Pieces: {Piece},
}
export type Picks = {[string]: string} -- By piece or question: "mine", "theirs" or "both"
export type Tally = {mine: number, theirs: number, both: number, open: number}
export type Row = {
	Piece: Piece;
	Where: string; -- What is between this row and the one around it
	Above: Row?;
	Inside: {Row};
	Tally: Tally; -- Of the decisions in it
	IsOpen: boolean;
	Depth: number;
	Top: number; -- In pixels, like the next one
	Height: number;
}
-- What somebody has opened and looked at, for when the same rows are there again
export type Look = {Open: {[string]: boolean}, Focus: string?, Place: number}

const Pieces = {}

-- What somebody has decided for it, alone or with its question
function Pieces.pickOf(piece: Piece, picks: Picks): string?
	return picks[piece.Id] or (if piece.Clash then picks[piece.Clash] else nil)
end

-- What the new model takes. Nil when somebody still has to decide
function Pieces.choiceOf(piece: Piece, picks: Picks): string?
	return Pieces.pickOf(piece, picks) or piece.Default
end

function Pieces.decisionsIn(pieces: {Piece}): {Piece}
	const found = {}
	const function visit(inside: {Piece}): ()
		for _, piece in inside do
			if #piece.Pieces == 0 then table.insert(found, piece) else visit(piece.Pieces) end
		end
	end
	visit(pieces)
	return found
end

-- What the new model takes from whom, as a number of decisions, or of objects when `isOfObjects`
function Pieces.tallyOf(decisions: {Piece}, picks: Picks, isOfObjects: boolean?): Tally
	const tally: any = {mine = 0, theirs = 0, both = 0, open = 0}
	for _, piece in decisions do tally[Pieces.choiceOf(piece, picks) or "open"] += if isOfObjects then piece.Count else 1 end
	return tally
end

-- How much of it is from one side: "all", "some" or "none"
function Pieces.shareOf(tally: Tally, side: string): string
	const has = tally.both + (if side == "mine" then tally.mine else tally.theirs)
	return if has == 0 then "none" elseif has == tally.mine + tally.theirs + tally.both + tally.open then "all" else "some"
end

-- The decisions by their keys, because in another version of the file the same ones have other IDs. Those with the same key are in the order of the model
function Pieces.byKey(pieces: {Piece}): {[string]: {Piece}}
	const groups: {[string]: {Piece}} = {}
	for _, piece in Pieces.decisionsIn(pieces) do
		const key = piece.Key or ""
		groups[key] = groups[key] or {}
		table.insert(groups[key], piece)
	end
	return groups
end

function Pieces.titleOf(piece: Piece): string
	return piece.Name .. (if piece.Count > 1 then ` ×{piece.Count}` else "")
end

const function join(outside: string, inside: string): string
	return if outside == "" then inside elseif inside == "" then outside else `{outside} / {inside}`
end

-- "TextLabel / Place": with what is directly around it, because a row can be about a single property, and then its own name does not say of what
function Pieces.nameOf(row: Row): string
	const around = if row.Where ~= "" then string.match(row.Where, ".* / (.+)$") or row.Where elseif row.Above then Pieces.titleOf(row.Above.Piece) else ""
	return join(around, Pieces.titleOf(row.Piece))
end

-- Everything that is around it
function Pieces.placeOf(row: Row): string
	local place, above = row.Where, row.Above
	while above do
		place = join(join(above.Where, above.Piece.Name), place)
		above = above.Above
	end
	return place
end

const function decisionsOf(row: Row): {Piece}
	if #row.Inside == 0 then return {row.Piece} end
	const found = {}
	for _, inside in row.Inside do
		for _, piece in decisionsOf(inside) do table.insert(found, piece) end
	end
	return found
end

-- What one side has done
function Pieces.deedOf(row: Row, side: string): string
	const words = if side == "mine" then row.Piece.Mine else row.Piece.Theirs
	if words then return Interface.readable(words) end
	local changes = 0
	for _, piece in if #row.Inside > 0 then decisionsOf(row) else {} do
		if (if side == "mine" then piece.Mine else piece.Theirs) then changes += piece.Count end
	end
	return if changes > 0 then `{Interface.count(changes, "change")} inside` else "left as it was"
end

-- The rest of a place that is in another one. Nil when it is somewhere else
const function placeIn(place: string, around: string): string?
	if place == around then return "" end
	return if string.sub(place, 1, #around + 3) == around .. " / " then string.sub(place, #around + 4) else nil
end

const function newRows(pieces: {Piece}, clash: string?, above: Row?): {Row}
	const rows: {Row} = {}
	for _, piece in pieces do
		const isDecision = #piece.Pieces == 0
		if isDecision and clash and piece.Clash ~= clash then continue end
		const row: Row = {Piece = piece, Where = piece.Where, Above = above, Inside = {}, Tally = {mine = 0, theirs = 0, both = 0, open = 0}, IsOpen = false, Depth = 0, Top = 0, Height = 0}
		row.Inside = newRows(piece.Pieces, clash, row)
		if isDecision or #row.Inside > 0 then table.insert(rows, row) end
	end
	return rows
end

-- The rows of one question. What is around the object that it is about needs no rows, because the title of the page says that already
const function rowsOfQuestion(pieces: {Piece}, question: any): {Row}
	local rows = newRows(pieces, question.Id, nil)
	const about = join(question.Where, question.Name)
	local path = ""
	while #rows == 1 and #rows[1].Inside > 0 do
		path = join(join(path, rows[1].Piece.Where), rows[1].Piece.Name)
		if not placeIn(about, path) then break end
		rows = rows[1].Inside
	end
	for _, row in rows do
		row.Above = nil
		row.Where = placeIn(row.Where, about) or row.Where
	end
	return rows
end

const function openSome(top: {Row}, chosen: {[string]: boolean}): ()
	local count, level = #top, top
	while #level > 0 do
		const following: {Row} = {}
		for _, row in level do
			const id = row.Piece.Id
			if chosen[id] ~= nil then row.IsOpen = chosen[id] else row.IsOpen = #row.Inside > 0 and (count < FEW_ROWS or count + #row.Inside <= MAX_OPENED) end
			if not row.IsOpen then continue end
			count += #row.Inside
			table.move(row.Inside, 1, #row.Inside, #following + 1, following)
		end
		level = following
	end
end

--[[
	The rows as an object for the interface, which stays the same while everything around it is made anew. Only those that can be seen are there.
	Options:
		Colors
		Pieces      of the whole file
		Question    to show only what belongs to it
		Picks
		Look
		Watch       function(object) is called for everything that can be clicked
		OnPick      function(sides) has to put a decision into Picks, if it still counts: the sides by piece
		OnChange    function() is called when the pictures have to show another row
	Its functions:
		update()         shows what is in Picks
		focused()        the row that the pictures show, nil for all of it
		showAll()        lets them show all of it again
		showOpen()       goes to the next row that needs a decision
		keep(row, side)  takes a side for everything in a row
		destroy()
]]
function Pieces.list(options: {Colors: Interface.Colors, Pieces: {Piece}, Question: any?, Picks: Picks, Look: Look, Watch: (object: GuiObject) -> (), OnPick: (sides: Picks) -> (), OnChange: () -> ()})
	const colors, picks, look = options.Colors, options.Picks, options.Look
	const top = if options.Question then rowsOfQuestion(options.Pieces, options.Question) else newRows(options.Pieces, nil, nil)
	local hasGroups = false
	for _, row in top do hasGroups = hasGroups or #row.Inside > 0 end
	const visible: {Row} = {} -- those in open groups, from top to bottom
	const items: {[Row]: {Frame: Frame, Paint: () -> ()}} = {}
	const deeds: {[Row]: {mine: string, theirs: string}} = {}
	local pointed: Row? = nil
	local width = 0

	const frame = make("ScrollingFrame", {
		Name = "Rows", BackgroundTransparency = 1, CanvasSize = UDim2.new(), ScrollBarThickness = 6, ScrollBarImageColor3 = colors.Muted, ScrollingDirection = Enum.ScrollingDirection.Y, Size = UDim2.fromScale(1, 0),
	}, {make("UIFlexItem", {FlexMode = Enum.UIFlexMode.Fill})})
	options.Watch(frame)

	const function weigh(rows: {Row}): Tally
		const all = {mine = 0, theirs = 0, both = 0, open = 0}
		for _, row in rows do
			const tally = if #row.Inside > 0 then weigh(row.Inside) else Pieces.tallyOf({row.Piece}, picks)
			row.Tally = tally
			all.mine += tally.mine
			all.theirs += tally.theirs
			all.both += tally.both
			all.open += tally.open
		end
		return all
	end

	const function arrange(): ()
		table.clear(visible)
		width = if frame.AbsoluteSize.X > 0 then frame.AbsoluteSize.X else 600
		const room = width / 2 - 66 -- for the words in the narrower one of the two cells
		local place = 0
		const function add(rows: {Row}, depth: number): ()
			for _, row in rows do
				const deed = deeds[row] or {mine = Interface.capital(Pieces.deedOf(row, "mine")), theirs = Interface.capital(Pieces.deedOf(row, "theirs"))}
				deeds[row] = deed
				const lines = math.ceil(math.max(Interface.widthOf(deed.mine, SMALL), Interface.widthOf(deed.theirs, SMALL)) / room)
				row.Depth, row.Top, row.Height = depth, place, NAME_HEIGHT + math.clamp(lines, 1, MAX_LINES) * LINE_HEIGHT + 17
				place += row.Height + GAP
				table.insert(visible, row)
				if row.IsOpen then add(row.Inside, depth + 1) end
			end
		end
		add(top, 0)
		frame.CanvasSize = UDim2.fromOffset(0, place)
	end

	local focus: (row: Row) -> ()
	local toggle: (row: Row) -> ()
	local take: (row: Row, side: string) -> ()

	const function newCell(row: Row, side: string): (TextButton, () -> ())
		const isMine = side == "mine"
		const mark, setMark = Interface.mark(colors, 18, if row.Piece.CanBoth then 4 else 9, {AnchorPoint = Vector2.new(0, 0.5), Position = UDim2.new(0, 8, 0.5, 0)})
		const label = text(if isMine then deeds[row].mine else deeds[row].theirs, colors.Text, "small", {AutomaticSize = Enum.AutomaticSize.None, Position = UDim2.fromOffset(34, 0), Size = UDim2.new(1, -40, 1, 0), TextTruncate = Enum.TextTruncate.AtEnd})
		const outline = Interface.stroke(colors.Line)
		const cell = make("TextButton", {
			Name = if isMine then "Mine" else "Theirs", LayoutOrder = if isMine then 2 else 3, AutoButtonColor = false, Text = "", BackgroundColor3 = colors.Panel,
			Position = if isMine then UDim2.fromOffset(6, NAME_HEIGHT) else UDim2.new(0.5, 14, 0, NAME_HEIGHT), Size = UDim2.new(0.5, if isMine then -8 else -20, 1, -NAME_HEIGHT - 6),
		}, {Interface.corner(6), outline, mark, label})
		Interface.hover(cell, colors.Panel, colors.Raised)
		cell.Activated:Connect(function() take(row, side) end)
		options.Watch(cell)
		return cell, function(): ()
			const share = Pieces.shareOf(row.Tally, side)
			const isOut = share == "none" and row.Tally.open == 0
			setMark(share)
			outline.Color = if share == "all" then colors.Accent else colors.Line
			label.TextColor3 = if isOut then colors.Muted else colors.Text
			label.TextTransparency = if isOut then 0.35 else 0
		end
	end

	const function newItem(row: Row): {Frame: Frame, Paint: () -> ()}
		const piece = row.Piece
		const isGroup = #row.Inside > 0
		const left = (if hasGroups then 18 else 0) + math.min(row.Depth, MAX_INDENTS) * INDENT
		const function nameWith(place: string): string
			const notes = {}
			if place ~= "" then table.insert(notes, Interface.escaped(place)) end
			if piece.CanBoth and not isGroup then table.insert(notes, "you can keep both") end
			return Interface.escaped(Pieces.titleOf(piece)) .. (if #notes > 0 then `  <font color="#{colors.Muted:ToHex()}" size="{SMALL}">{table.concat(notes, " · ")}</font>` else "")
		end
		const name = text(nameWith(row.Where), colors.Text, "strong", {Name = "Name", RichText = true, AutomaticSize = Enum.AutomaticSize.None, Position = UDim2.fromOffset(left + 40, 0), Size = UDim2.new(1, -left - 46, 1, 0), TextWrapped = false, TextTruncate = Enum.TextTruncate.AtEnd})
		local isAlone = false
		const dot = make("Frame", {Name = "Open", BackgroundColor3 = colors.Warning, Position = UDim2.fromOffset(8, 9), Size = UDim2.fromOffset(6, 6)}, {Interface.corner(3)})
		const arrow = text(">", colors.Muted, "strong", {Name = "Arrow", AutomaticSize = Enum.AutomaticSize.None, Position = UDim2.fromOffset(left, 4), Size = UDim2.fromOffset(16, 16), TextXAlignment = Enum.TextXAlignment.Center, Visible = isGroup})
		const title = make("TextButton", {Name = "Title", LayoutOrder = 1, AutoButtonColor = false, BackgroundTransparency = 1, Text = "", Size = UDim2.new(1, 0, 0, NAME_HEIGHT)}, {
			dot, arrow, Interface.classIcon(piece.ClassName, 16, {Position = UDim2.fromOffset(left + 18, 4)}), name,
		})
		title.Activated:Connect(function() if isGroup then toggle(row) else focus(row) end end)
		options.Watch(title)
		const mine, paintMine = newCell(row, "mine")
		const theirs, paintTheirs = newCell(row, "theirs")
		const item = make("Frame", {Name = piece.Id, BackgroundColor3 = colors.RaisedHover}, {Interface.corner(8), title, mine, theirs})
		item.MouseEnter:Connect(function()
			pointed = row
			task.delay(POINT_SECONDS, function() if pointed == row and items[row] and items[row].Frame == item then focus(row) end end)
		end)
		item.MouseLeave:Connect(function() if pointed == row then pointed = nil end end)
		return {Frame = item, Paint = function(): ()
			item.Position, item.Size = UDim2.fromOffset(0, row.Top), UDim2.new(1, -RIGHT, 0, row.Height)
			item.BackgroundTransparency = if look.Focus == piece.Id then 0 else 1
			arrow.Rotation = if row.IsOpen then 90 else 0
			dot.Visible = row.Tally.open > 0
			const above = row.Above
			const isAloneNow = above ~= nil and above.Top < frame.CanvasPosition.Y -- the row that says what it belongs to is not in sight
			if above and isAloneNow ~= isAlone then name.Text = nameWith(if isAloneNow then join(above.Piece.Name, row.Where) else row.Where) end
			isAlone = isAloneNow
			paintMine()
			paintTheirs()
		end}
	end

	const function show(): ()
		const from = frame.CanvasPosition.Y
		const to = from + (if frame.AbsoluteWindowSize.Y > 0 then frame.AbsoluteWindowSize.Y else 600)
		local first, last = 1, #visible -- finds the first one that is not above all this
		while first < last do
			const middle = (first + last) // 2
			if visible[middle].Top + visible[middle].Height < from - MARGIN then first = middle + 1 else last = middle end
		end
		const isNear: {[Row]: boolean} = {}
		for index = first, #visible do
			const row = visible[index]
			if row.Top > to + MARGIN then break end
			isNear[row] = true
			const item = items[row] or newItem(row)
			items[row] = item
			item.Paint()
			item.Frame.LayoutOrder = index
			if not item.Frame.Parent then item.Frame.Parent = frame end
		end
		for row, item in items do
			if isNear[row] then continue end
			item.Frame:Destroy()
			items[row] = nil
		end
	end

	const List = {Frame = frame}

	function List.update(): ()
		weigh(top)
		show()
	end

	function List.focused(): Row?
		const function find(rows: {Row}): Row?
			for _, row in rows do
				const found = if row.Piece.Id == look.Focus then row else find(row.Inside)
				if found then return found end
			end
			return nil
		end
		return if look.Focus then find(top) else nil
	end

	function List.showAll(): ()
		look.Focus = nil
		show()
		options.OnChange()
	end

	function List.showOpen(): ()
		local first: Row?, following: Row? = nil, nil
		local isBehind = false
		const function visit(rows: {Row}): ()
			for _, row in rows do
				if #row.Inside == 0 and row.Tally.open > 0 then
					first = first or row
					if isBehind then following = following or row end
				end
				if row.Piece.Id == look.Focus then isBehind = true end
				visit(row.Inside)
			end
		end
		visit(top)
		const row = following or first
		if not row then return end
		local above = row.Above
		while above do
			above.IsOpen, look.Open[above.Piece.Id] = true, true
			above = above.Above
		end
		arrange()
		const around = row.Above -- in sight as well, if there is room for all of that
		const from = if around and row.Top + row.Height - around.Top <= frame.AbsoluteWindowSize.Y then around.Top else row.Top - NAME_HEIGHT
		frame.CanvasPosition = Vector2.new(0, math.max(0, from))
		look.Focus = nil
		focus(row)
	end

	function List.destroy(): ()
		pointed = nil
		frame:Destroy()
	end

	function focus(row: Row): ()
		if look.Focus == row.Piece.Id then return end
		look.Focus = row.Piece.Id
		show()
		options.OnChange()
	end

	function toggle(row: Row): ()
		row.IsOpen = not row.IsOpen
		look.Open[row.Piece.Id] = row.IsOpen
		arrange()
		show()
		focus(row)
	end

	const function pick(row: Row, sides: Picks): ()
		look.Focus = row.Piece.Id
		options.OnPick(sides)
		List.update()
		options.OnChange()
	end

	function List.keep(row: Row, side: string): ()
		const sides = {}
		for _, piece in decisionsOf(row) do
			if Pieces.choiceOf(piece, picks) ~= side then sides[piece.Id] = side end
		end
		pick(row, sides)
	end

	function take(row: Row, side: string): ()
		const piece = row.Piece
		const now = Pieces.choiceOf(piece, picks)
		if #row.Inside > 0 or not piece.CanBoth or not now then return List.keep(row, side) end
		const other = if side == "mine" then "theirs" else "mine"
		pick(row, if now == side then {} else {[piece.Id] = if now == other then "both" else other}) -- one of them stays in any case
	end

	weigh(top)
	openSome(top, look.Open)
	arrange()
	frame.CanvasPosition = Vector2.new(0, look.Place)
	show()
	frame:GetPropertyChangedSignal("CanvasPosition"):Connect(function()
		look.Place = frame.CanvasPosition.Y
		show()
	end)
	frame:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
		if frame.AbsoluteSize.X > 0 and frame.AbsoluteSize.X ~= width then arrange() end
		show()
	end)
	return List
end

return Pieces
