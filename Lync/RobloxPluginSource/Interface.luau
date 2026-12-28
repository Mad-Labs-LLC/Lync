--!strict
-- What the pill and the conflict window share: the colors of Studio's theme, texts and buttons

export type Colors = {
	Background: Color3; -- Of a window
	Panel: Color3; -- Something that is set apart from it
	Raised: Color3; -- Something that can be clicked
	RaisedHover: Color3;
	Line: Color3;
	Text: Color3;
	Muted: Color3;
	Accent: Color3; -- What is chosen, and what comes next
	AccentHover: Color3;
	OnAccent: Color3;
	Link: Color3; -- The accent for texts
	Warning: Color3;
	WarningHover: Color3;
	OnWarning: Color3;
	Alarm: Color3;
	AlarmHover: Color3;
	Scene: Color3; -- Behind a model
}

const StudioService = game:GetService("StudioService")

const FONT = Font.fromEnum(Enum.Font.BuilderSans)
const FONT_MEDIUM = Font.fromEnum(Enum.Font.BuilderSansMedium)
const FONT_BOLD = Font.fromEnum(Enum.Font.BuilderSansBold)

const Interface = {}

function Interface.colorsOf(theme: StudioTheme): Colors
	const Style, Modifier = Enum.StudioStyleGuideColor, Enum.StudioStyleGuideModifier
	const muted = theme:GetColor(Style.SubText):Lerp(theme:GetColor(Style.DimmedText), 0.35)
	return {
		Background = theme:GetColor(Style.MainBackground),
		Panel = theme:GetColor(Style.Mid),
		Raised = theme:GetColor(Style.TableItem),
		RaisedHover = theme:GetColor(Style.TableItem, Modifier.Hover),
		Line = theme:GetColor(Style.DialogButtonBorder),
		Text = theme:GetColor(Style.BrightText),
		Muted = muted,
		Accent = theme:GetColor(Style.DialogMainButton),
		AccentHover = theme:GetColor(Style.DialogMainButton, Modifier.Hover),
		OnAccent = theme:GetColor(Style.DialogMainButtonText),
		Link = theme:GetColor(Style.InfoText),
		Warning = Color3.fromRGB(250, 140, 50),
		WarningHover = Color3.fromRGB(255, 160, 82),
		OnWarning = Color3.fromRGB(28, 18, 8),
		Alarm = Color3.fromRGB(217, 45, 38),
		AlarmHover = Color3.fromRGB(233, 73, 64),
		Scene = theme:GetColor(Style.ViewPortBackground),
	}
end

-- An object with these properties and children. Its parent comes last, so that it appears as a whole.
function Interface.make(className: string, properties: {[string]: any}?, children: {Instance}?): any
	const object: any = (Instance.new :: any)(className)
	if object:IsA("GuiObject") then object.BorderSizePixel = 0 end
	local parent: Instance? = nil
	for name, value in properties or {} do
		if name == "Parent" then parent = value else object[name] = value end
	end
	for _, child in children or {} do child.Parent = object end
	if parent then object.Parent = parent end
	return object
end
const make = Interface.make

-- Styles: "title", "strong", "small" or nil
function Interface.text(text: string, color: Color3, style: string?, properties: {[string]: any}?): TextLabel
	const label = make("TextLabel", {
		BackgroundTransparency = 1;
		Text = text;
		TextColor3 = color;
		FontFace = if style == "title" then FONT_BOLD elseif style == "strong" then FONT_MEDIUM else FONT;
		TextSize = if style == "title" then 22 elseif style == "small" then 14 else 16;
		TextXAlignment = Enum.TextXAlignment.Left;
		AutomaticSize = Enum.AutomaticSize.Y;
		Size = UDim2.fromScale(1, 0);
		TextWrapped = true;
	})
	for name, value in properties or {} do label[name] = value end
	return label
end

function Interface.corner(radius: number): UICorner
	return make("UICorner", {CornerRadius = UDim.new(0, radius)})
end

function Interface.stroke(color: Color3, thickness: number?): UIStroke
	return make("UIStroke", {ApplyStrokeMode = Enum.ApplyStrokeMode.Border, Color = color, Thickness = thickness or 1})
end

function Interface.padding(x: number, y: number): UIPadding
	return make("UIPadding", {PaddingLeft = UDim.new(0, x), PaddingRight = UDim.new(0, x), PaddingTop = UDim.new(0, y), PaddingBottom = UDim.new(0, y)})
end

function Interface.list(direction: string, gap: number, properties: {[string]: any}?): UIListLayout
	const layout = make("UIListLayout", {FillDirection = (Enum.FillDirection :: any)[direction], Padding = UDim.new(0, gap), SortOrder = Enum.SortOrder.LayoutOrder})
	for name, value in properties or {} do layout[name] = value end
	return layout
end

function Interface.hover(button: GuiButton, normal: Color3, hovered: Color3): ()
	button.MouseEnter:Connect(function() button.BackgroundColor3 = hovered end)
	button.MouseLeave:Connect(function() button.BackgroundColor3 = normal end)
end

-- Shows whether something is taken: "all" of it, "some" or "none". The second result changes that
function Interface.mark(colors: Colors, size: number, radius: number, properties: {[string]: any}?): (Frame, (state: string) -> ())
	const outline = Interface.stroke(colors.Muted, 1.5)
	const sign = Interface.text("", colors.OnAccent, "strong", {TextSize = size - 4, AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.fromScale(1, 1), TextXAlignment = Enum.TextXAlignment.Center})
	const mark = make("Frame", {Name = "Mark", Size = UDim2.fromOffset(size, size)}, {Interface.corner(radius), outline, sign})
	for name, value in properties or {} do mark[name] = value end
	return mark, function(state: string): ()
		mark.BackgroundColor3 = if state == "none" then colors.Panel else colors.Accent
		outline.Enabled = state == "none"
		sign.Text = if state == "all" then "✓" elseif state == "some" then "–" else ""
	end
end

-- Kinds: "main" for what most people want, "danger" for what throws something away, "plain", and "quiet" without a background
function Interface.button(colors: Colors, kind: string, text: string, onClick: () -> (), properties: {[string]: any}?): TextButton
	const normal = if kind == "main" then colors.Accent elseif kind == "danger" then colors.Alarm else colors.Raised
	const button = make("TextButton", {
		Name = text;
		AutoButtonColor = false;
		AutomaticSize = Enum.AutomaticSize.X;
		Size = UDim2.fromOffset(0, 32);
		BackgroundColor3 = normal;
		BackgroundTransparency = if kind == "quiet" then 1 else 0;
		Text = text;
		TextColor3 = if kind == "main" then colors.OnAccent elseif kind == "danger" then Color3.new(1, 1, 1) elseif kind == "quiet" then colors.Muted else colors.Text;
		FontFace = if kind == "main" or kind == "danger" then FONT_BOLD else FONT_MEDIUM;
		TextSize = 16;
	}, {Interface.corner(6), Interface.padding(if kind == "quiet" then 10 else 16, 0)})
	if kind == "plain" then Interface.stroke(colors.Line).Parent = button end
	for name, value in properties or {} do button[name] = value end
	if kind == "quiet" then
		button.MouseEnter:Connect(function() button.TextColor3 = colors.Text end)
		button.MouseLeave:Connect(function() button.TextColor3 = colors.Muted end)
	else
		Interface.hover(button, normal, if kind == "main" then colors.AccentHover elseif kind == "danger" then colors.AlarmHover else colors.RaisedHover)
	end
	button.Activated:Connect(onClick)
	return button
end

-- Where nobody else has worked on the other version, the server says what it is, such as "The online version" or "Your other branch". The conflict window says "This branch"
-- and "The other branch" when both are by the same person.
function Interface.isPerson(name: string): boolean
	return string.find(name, "^The .*version$") == nil and string.find(name, "^Your ") == nil and string.find(name, "^Th.* branch$") == nil
end

-- For a label with RichText
function Interface.escaped(words: string): string
	return (string.gsub(string.gsub(string.gsub(words, "&", "&amp;"), "<", "&lt;"), ">", "&gt;"))
end

function Interface.capital(words: string): string
	return string.upper(string.sub(words, 1, 1)) .. string.sub(words, 2)
end

-- In a file the value of an enum is a number, so the server sends {Part.Material:512}. Here it gets its name
const enumNames: {[string]: string} = {}
function Interface.readable(words: string): string
	return (string.gsub(words, "{(%w+)%.(%w+):(%-?%d+)}", function(className: string, property: string, value: string): string
		const key = `{className}.{property}:{value}`
		if not enumNames[key] then
			enumNames[key] = value
			pcall(function()
				for _, item in (Instance.new :: any)(className)[property].EnumType:GetEnumItems() do
					if item.Value == tonumber(value) then enumNames[key] = item.Name end
				end
			end)
		end
		return enumNames[key]
	end))
end

-- The icon that the Explorer has for a class
function Interface.classIcon(className: string, size: number, properties: {[string]: any}?): any
	const image = make("ImageLabel", {BackgroundTransparency = 1, Size = UDim2.fromOffset(size, size)})
	pcall(function()
		for name, value in (StudioService :: any):GetClassIcon(className) do image[name] = value end
	end)
	for name, value in properties or {} do image[name] = value end
	return image
end

-- How many pixels a text needs in one line. Rather too many than too few, because Studio only knows it after it has drawn it
function Interface.widthOf(words: string, size: number): number
	return (utf8.len(words) or #words) * size * 0.5
end

-- "1 model", "3 models"
function Interface.count(count: number, noun: string): string
	return `{count} {noun}{if count == 1 then "" else "s"}`
end

return Interface
