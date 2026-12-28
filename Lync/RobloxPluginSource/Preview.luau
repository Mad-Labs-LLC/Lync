--!strict
-- Pictures of models and GUIs, in groups that are looked at from the same side: whoever turns one of them turns the others as well

const SerializationService = game:GetService("SerializationService")

const Interface = require(script.Parent.Interface)
const make = Interface.make

const FIELD_OF_VIEW = 40
const SLICE_SECONDS = 0.01 -- How long a picture is built before Studio can draw a frame
const MAX_SEPARATE_OUTLINES = 12 -- More of them would hide what they are around, so they become a single one
const MAX_FOCUSED = 5 -- So few objects in one picture are looked for behind walls, because each of them costs hundreds of rays
const MAX_WHOLE = 3 -- The whole model is shown instead of only what has changed in it, unless it is more than this many times larger
const MAX_OUTLINED = 0.6 -- An outline around more than this much of a model says nothing, unless it is what somebody is asked about
const FADED = 0.85 -- The transparency of what is in front of them
const AROUND_WHOLE, AROUND_FOCUS = 1.06, 1.45 -- How much more than the model, or than what has changed in it, is to be seen
const MAX_PART_SIZE = 2048 -- In studs. An area of terrain can be larger
const MIN_RADIUS = 1.5 -- In studs. A small object is seen together with what is around it
const CLICK_PIXELS = 4 -- Whoever moves the mouse further than this while a button is down does not click
const DEGREES_PER_PIXEL = 0.4
const SCREEN = Vector2.new(1280, 720) -- The screen on which a GUI is shown
const NOT_SHOWN = {"LuaSourceContainer", "Sound", "VideoFrame", "SurfaceGui", "BillboardGui", "ParticleEmitter", "Trail", "Beam"}
const DEFAULT_YAW, DEFAULT_PITCH = 35, 20
const NOTHING = "There is nothing to see here"

type Box = {Min: Vector3, Max: Vector3}
type Placed = {CFrame: CFrame, Size: Vector3}
type Picture = {
	Area: any; -- What the picture is in
	Message: TextLabel;
	Shows: string;
	IsDone: boolean;
	-- Of a model
	Viewports: {ViewportFrame};
	World: WorldModel?;
	Camera: Camera?;
	Outlined: {Placed & {Object: Instance, IsAsked: boolean}}; -- The objects in question, and what else has changed
	Focus: Box?; -- Around the objects in question
	Focused: {Instance};
	Whole: Box?;
	Seen: {Placed}; -- What is in it
	SeenThrough: {Instance};
	Faded: {[any]: number}; -- What is in front of the objects in question, with the transparency it has otherwise
	-- Of a GUI
	Canvas: any;
	Marked: any?; -- What it is about
	Changes: {Instance}; -- Outlines around what else has changed
}

const Preview = {}

const function newPause(): () -> ()
	local started = os.clock()
	return function(): ()
		if os.clock() - started > SLICE_SECONDS then
			task.wait()
			started = os.clock()
		end
	end
end

const function join(a: Box?, b: Box?): Box?
	if not a or not b then return a or b end
	return {Min = a.Min:Min(b.Min), Max = a.Max:Max(b.Max)}
end

const function boxAround(frame: CFrame, size: Vector3): Box
	const half = size / 2
	const x, y, z = frame.XVector * half.X, frame.YVector * half.Y, frame.ZVector * half.Z
	const reach = x:Abs() + y:Abs() + z:Abs()
	return {Min = frame.Position - reach, Max = frame.Position + reach}
end

-- Where an object is, also when it is something that has no place of its own
const function placeOf(object: Instance): (CFrame?, Vector3?)
	if object:IsA("BasePart") then return object.CFrame, object.Size end
	if object:IsA("Model") and object:FindFirstChildWhichIsA("BasePart", true) then return object:GetBoundingBox() end
	const part = object:FindFirstAncestorWhichIsA("BasePart")
	if object:IsA("Attachment") and part then return part.CFrame * object.CFrame, Vector3.one end
	if part then return part.CFrame, part.Size end
	local box: Box? = nil
	for _, inside in object:GetDescendants() do
		if inside:IsA("BasePart") then box = join(box, boxAround(inside.CFrame, inside.Size)) end
	end
	if box then return CFrame.new((box.Min + box.Max) / 2), box.Max - box.Min end
	return nil, nil
end

-- The twelve edges of a box as thin bright parts. Studio's own outlines do not show in a ViewportFrame
const function addEdges(parent: Instance, frame: CFrame, size: Vector3, thickness: number, color: Color3): ()
	const outer = size + Vector3.one * thickness
	for axis = 1, 3 do
		const along = ({Vector3.xAxis, Vector3.yAxis, Vector3.zAxis})[axis]
		const length = outer:Dot(along) + thickness
		const count = math.ceil(length / MAX_PART_SIZE)
		for corner = 0, 3 do
			const a, b = if corner % 2 == 0 then 0.5 else -0.5, if corner < 2 then 0.5 else -0.5
			const offset = Vector3.new(if axis == 1 then 0 else a, if axis == 2 then 0 elseif axis == 1 then a else b, if axis == 3 then 0 else b)
			for index = 1, count do
				const place = offset * outer + along * length * ((index - 0.5) / count - 0.5)
				make("Part", {Anchored = true, CanCollide = false, CanQuery = false, CastShadow = false, Material = Enum.Material.Neon, Color = color, Size = (Vector3.one - along) * thickness + along * length / count, CFrame = frame * CFrame.new(place), Parent = parent})
			end
		end
	end
end

--[[
	A group of pictures. `root` is what fills the window, because the mouse can leave a picture while somebody turns it. `onReady` is called when all of them are
	loaded, or when it is known that they cannot be.
	The functions of a group:
		add(shows, load, onClick)    a new picture as an object for the interface. `load` runs in the background and returns the bytes of a model, or nil when there
		                             is nothing to show. `shows` is "3d" or "gui"
		isHeld()                     whether somebody is turning a picture right now
		destroy()
]]
function Preview.group(colors: Interface.Colors, root: Instance, onReady: () -> ())
	const pictures: {Picture} = {}
	local isGone = false
	local isHeld = false
	local yaw, pitch, zoom = DEFAULT_YAW, DEFAULT_PITCH, 1
	local center, reach, height = Vector3.zero, 1, 1 -- What has to fit into the pictures: how far it goes to the sides, and half of how high it is
	local targets: {Vector3} = {} -- Points of the objects in question
	local middle, scale = SCREEN / 2, 1 -- Of a GUI

	-- How far away the camera has to be so that what it looks at fits into the pictures from this height, however it is turned there
	const function distanceAt(degrees: number): number
		local aspect = math.huge
		for _, picture in pictures do
			const size = picture.Area.AbsoluteSize
			if size.Y > 0 and size.X > 0 then aspect = math.min(aspect, size.X / size.Y) end
		end
		if aspect == math.huge then aspect = 1 end
		const tangent = math.tan(math.rad(FIELD_OF_VIEW / 2))
		const angle = math.rad(math.abs(degrees))
		const sine, cosine = math.sin(angle), math.cos(angle)
		return math.max((reach * sine + height * cosine) / tangent + math.abs(reach * cosine - height * sine), -- the edges at the top and at the bottom
			math.abs(height * cosine - reach * sine) / tangent + reach * cosine + height * sine, -- the edge that is nearest
			reach * math.sqrt((tangent * aspect) ^ -2 + cosine ^ 2) + height * sine) -- the sides, where those nearer to the camera look wider
	end

	const function fitOf(size: Vector2): number -- how much something has to shrink for the smallest picture
		local fit = math.huge
		for _, picture in pictures do
			const room = picture.Area.AbsoluteSize
			fit = math.min(fit, room.X / size.X, room.Y / size.Y)
		end
		return math.max(fit, 0.01)
	end

	const function rayParametersOf(picture: Picture): RaycastParams
		const parameters = RaycastParams.new()
		parameters.FilterType = Enum.RaycastFilterType.Exclude
		parameters.FilterDescendantsInstances = table.move(picture.SeenThrough, 1, #picture.SeenThrough, #picture.Focused + 1, table.clone(picture.Focused))
		return parameters
	end

	-- Walls and roofs become transparent when an object in question is behind them, or was behind them in another version
	const function clearView(picture: Picture, from: Vector3): ()
		for object, transparency in picture.Faded do object.Transparency = transparency end
		table.clear(picture.Faded)
		const parameters = rayParametersOf(picture)
		for _, target in targets do
			for _ = 1, 8 do
				const hit = (picture.World :: WorldModel):Raycast(from, target - from, parameters)
				if not hit then break end
				picture.Faded[hit.Instance] = (hit.Instance :: any).Transparency
				hit.Instance.Transparency = FADED
				parameters:AddToFilter(hit.Instance)
			end
		end
	end

	const function look(): ()
		const turned = CFrame.fromOrientation(math.rad(-pitch), math.rad(yaw), 0)
		const camera = CFrame.new(center) * turned * CFrame.new(0, 0, distanceAt(pitch) * zoom)
		const light = (turned * CFrame.fromOrientation(math.rad(-35), math.rad(-25), 0)).LookVector
		for _, picture in pictures do
			if picture.Camera then
				picture.Camera.CFrame = camera
				picture.Camera.Focus = CFrame.new(center)
				for _, viewport in picture.Viewports do viewport.LightDirection = light end
				clearView(picture, camera.Position)
			elseif picture.Canvas then
				const now = scale * zoom
				picture.Canvas.UIScale.Scale = now
				picture.Canvas.Position = UDim2.new(0.5, -middle.X * now, 0.5, -middle.Y * now)
			end
		end
	end

	-- Finds the side from which there is the least in front of the objects in question, with rays from them to where the camera could be
	const function chooseAngle(): ()
		const distance = distanceAt(DEFAULT_PITCH)
		local best = -math.huge
		const rays = {}
		for _, picture in pictures do
			if not picture.World then continue end
			const parameters = rayParametersOf(picture)
			for _, target in targets do table.insert(rays, {World = picture.World, Parameters = parameters, Start = target}) end
		end
		for _, high in {DEFAULT_PITCH, 45, 70} do
			for turn = 0, 345, 15 do
				const direction = CFrame.fromOrientation(math.rad(-high), math.rad(DEFAULT_YAW + turn), 0).ZVector
				local free = 0
				for _, ray in rays do
					const hit = ray.World:Raycast(ray.Start, direction * distance, ray.Parameters)
					free += (if hit then hit.Distance / distance else 1) / #rays
				end
				-- Another side than the usual one has to be clearly better, so that pictures of the same model are alike
				const effort = (if turn == 0 and high == DEFAULT_PITCH then 0 else 0.15) + (high - DEFAULT_PITCH) ^ 2 / 7000 + math.min(turn, 360 - turn) / 1800
				if free - effort > best then best, yaw, pitch = free - effort, DEFAULT_YAW + turn, high end
			end
		end
	end

	const function isAroundAll(picture: Picture, size: Vector3): boolean
		return picture.Whole ~= nil and size.Magnitude > (picture.Whole.Max - picture.Whole.Min).Magnitude * MAX_OUTLINED
	end

	const function arrange(): boolean -- whether there is anything to see
		local focus: Box?, whole: Box? = nil, nil
		local isAsked = false
		for _, picture in pictures do isAsked = isAsked or picture.Focus ~= nil end
		const outlined = {}
		for _, picture in pictures do
			if isAsked then -- what else has changed only distracts, above all where the object in question is gone
				const asked = {}
				for _, one in picture.Outlined do if one.IsAsked then table.insert(asked, one) end end
				picture.Outlined = asked
			else
				for _, one in picture.Outlined do
					picture.Focus = join(picture.Focus, boxAround(one.CFrame, one.Size))
					if #picture.Outlined <= MAX_FOCUSED then table.insert(picture.Focused, one.Object) end
				end
			end
			focus, whole = join(focus, picture.Focus), join(whole, picture.Whole)
			for index = 1, #picture.Focused, math.max(1, math.ceil(#picture.Focused / MAX_FOCUSED)) do
				const frame, size = placeOf(picture.Focused[index])
				if not frame or not size then continue end
				for _, corner in {Vector3.zero, Vector3.new(0.35, 0.35, 0.35), Vector3.new(-0.35, 0.35, -0.35), Vector3.new(0.35, -0.35, -0.35)} do table.insert(targets, frame * (size * corner)) end
			end
			for _, one in picture.Outlined do table.insert(outlined, one) end
		end
		local box = focus or whole
		if not box then return false end
		if focus and whole then
			const all = join(focus, whole) :: Box
			const most = if isAsked then AROUND_FOCUS / AROUND_WHOLE else MAX_WHOLE -- with less than that around it, everything fits into the picture anyway
			if (all.Max - all.Min).Magnitude <= (focus.Max - focus.Min).Magnitude * most then box, focus = if isAsked then all else whole, nil end
		end
		center = (box.Min + box.Max) / 2
		reach, height = 0, 0
		const function fit(all: {Placed}): ()
			for _, one in all do
				for corner = 0, 7 do
					const at = one.CFrame * (one.Size * Vector3.new(corner % 2 - 0.5, corner // 2 % 2 - 0.5, corner // 4 - 0.5)) - center
					reach, height = math.max(reach, Vector2.new(at.X, at.Z).Magnitude), math.max(height, math.abs(at.Y))
				end
			end
		end
		if focus or isAsked then fit(outlined) end
		if not focus then for _, picture in pictures do fit(picture.Seen) end end
		const larger = math.max(if focus then AROUND_FOCUS else AROUND_WHOLE, MIN_RADIUS / math.max(Vector2.new(reach, height).Magnitude, 0.001))
		reach, height = reach * larger, height * larger
		chooseAngle()
		if not isAsked then table.clear(targets) end -- so that nothing in front of them becomes transparent
		for _, picture in pictures do
			const isGoneHere = #picture.Outlined == 0 -- so this shows where it is in the other version
			local boxes: {Placed} = if isGoneHere then outlined else picture.Outlined
			if #boxes > MAX_SEPARATE_OUTLINES then
				local around: Box? = nil
				for _, one in boxes do around = join(around, boxAround(one.CFrame, one.Size)) end
				boxes = {{CFrame = CFrame.new(((around :: Box).Min + (around :: Box).Max) / 2), Size = (around :: Box).Max - (around :: Box).Min}}
			end
			for _, one in boxes do
				if not isAsked and isAroundAll(picture, one.Size) then continue end
				for _, viewport in picture.Viewports do
					addEdges(viewport:FindFirstChildOfClass("WorldModel") :: WorldModel, one.CFrame, one.Size, distanceAt(pitch) * 0.0035, if isGoneHere then colors.Alarm else colors.AccentHover)
				end
			end
		end
		look()
		return true
	end

	-- Shows the whole screen, or only a part of it when the object in question is small
	const function fitGuis(): ()
		local first: Vector2?, last: Vector2? = nil, nil
		for _, picture in pictures do
			const canvas, marked = picture.Canvas, picture.Marked
			if not canvas or not marked then continue end
			const now = canvas.UIScale.Scale
			const at = (marked.AbsolutePosition - canvas.AbsolutePosition) / now
			const to = at + marked.AbsoluteSize / now
			first, last = if first then first:Min(at) else at, if last then last:Max(to) else to
		end
		scale, middle = fitOf(SCREEN), SCREEN / 2
		if first and last and last.X > first.X and last.Y > first.Y then
			const close = math.min(fitOf((last - first) * 1.8), math.max(1, scale))
			if close > scale * 1.2 then scale, middle = close, (first + last) / 2 end
			-- The menu around it is in the middle when there is room for all of it
			for _, picture in pictures do
				local menu: any = picture.Marked
				if not menu then continue end
				while menu.Parent.Parent ~= picture.Canvas do menu = menu.Parent end
				const now = picture.Canvas.UIScale.Scale
				const size = menu.AbsoluteSize / now
				if fitOf(size) >= scale then middle = (menu.AbsolutePosition - picture.Canvas.AbsolutePosition) / now + size / 2 end
				break
			end
		end
		look()
	end

	const function finish(picture: Picture, message: string?): ()
		picture.IsDone = true
		if message then picture.Message.Text = message end
		for _, other in pictures do if not other.IsDone then return end end
		const hasModel = arrange()
		if picture.Shows == "gui" then
			task.wait() -- Studio lays them out before it draws the next frame
			if isGone then return end
			local isAsked = false
			for _, other in pictures do isAsked = isAsked or other.Marked ~= nil and #other.Changes == 0 end
			for _, other in pictures do
				if not isAsked or #other.Changes == 0 then continue end
				for _, outline in other.Changes do outline:Destroy() end -- the object in question is gone here
				other.Marked = nil
			end
			fitGuis()
		end
		for _, other in pictures do
			if #other.Viewports > 0 then other.Message.Text = NOTHING end
			if #other.Viewports > 0 and hasModel or other.Canvas then other.Message.Visible = false end
			for _, viewport in other.Viewports do viewport.Visible = true end
			if other.Canvas then other.Canvas.Visible = true end
		end
		onReady()
	end

	const function buildModel(picture: Picture, model: Instance): ()
		const pause = newPause()
		const world, camera = make("WorldModel"), make("Camera", {FieldOfView = FIELD_OF_VIEW})
		const all = model:GetDescendants()
		table.insert(all, 1, model)
		const marks: {[Instance]: string} = {}
		const marked: {Placed & {Object: Instance, IsAsked: boolean}} = {}
		for _, object in all do
			pause()
			if isGone then return model:Destroy() end
			const mark = object:GetAttribute("LyncMark")
			if object:IsA("BasePart") then
				if object.Transparency < 0.95 then
					picture.Whole = join(picture.Whole, boxAround(object.CFrame, object.Size))
					table.insert(picture.Seen, {CFrame = object.CFrame, Size = object.Size})
				end
				if object.Transparency > 0.4 then table.insert(picture.SeenThrough, object) end
			end
			if mark == nil then continue end
			marks[object] = mark
			const frame, size = placeOf(object)
			if not frame or not size then continue end
			const isAsked = mark == "focus"
			if isAsked then
				picture.Focus = join(picture.Focus, boxAround(frame, size))
				table.insert(picture.Focused, object)
			end
			table.insert(marked, {CFrame = frame, Size = size, Object = object, IsAsked = isAsked})
		end
		for _, one in marked do
			pause()
			if isGone then return model:Destroy() end
			if not one.IsAsked and isAroundAll(picture, one.Size) then
				marks[one.Object] = nil -- what has changed inside of it says more
				continue
			end
			local isInside = false
			local above = one.Object.Parent
			while above do
				isInside = isInside or marks[above] ~= nil and (not one.IsAsked or marks[above] == "focus")
				above = above.Parent
			end
			if not isInside then table.insert(picture.Outlined, one) end
		end
		for _, object in all do
			pause()
			if object ~= model and object.Parent == nil then continue end
			for _, className in NOT_SHOWN do
				if object:IsA(className) then object:Destroy() break end
			end
		end
		if isGone then return model:Destroy() end

		const function newViewport(properties: {[string]: any}, inside: Instance): ()
			const viewport = make("ViewportFrame", {Active = false, BackgroundTransparency = 1, CurrentCamera = camera, Size = UDim2.fromScale(1, 1), Visible = false, LightColor = Color3.fromRGB(205, 202, 195), Ambient = Color3.fromRGB(135, 138, 148)}, {inside, Interface.corner(6)})
			for name, value in properties do viewport[name] = value end
			viewport.Parent = picture.Area
			table.insert(picture.Viewports, viewport)
		end
		camera.Parent = world
		picture.World, picture.Camera = world, camera
		newViewport({Name = "Model"}, world)
		newViewport({Name = "Outlines", ImageTransparency = 0.6, ZIndex = 2}, make("WorldModel")) -- they shine through walls a little

		-- Many objects at once would hold Studio up
		const children = model:GetChildren()
		if #children > 100 and not model:IsA("BasePart") then
			const same = make(if model:IsA("Model") then "Model" else "Folder", {Name = model.Name, Parent = world})
			for _, child in children do
				pause()
				if isGone then return model:Destroy() end
				child.Parent = same
			end
			model:Destroy()
		else
			model.Parent = world
		end
	end

	const function buildGui(picture: Picture, model: Instance): ()
		const screens: {Instance}, marks: {Instance} = {}, {}
		const all = model:GetDescendants()
		table.insert(all, 1, model)
		for _, object: any in all do
			if object:IsA("LuaSourceContainer") or object:IsA("Sound") or object:IsA("VideoFrame") then
				if object ~= model then object:Destroy() end
				continue
			end
			if object:IsA("GuiButton") or object:IsA("TextBox") then object.Interactable = false end
			if object:IsA("ScrollingFrame") then object.ScrollingEnabled = false end
			if object:GetAttribute("LyncMark") ~= nil then table.insert(marks, object) end
			if (object:IsA("LayerCollector") or object:IsA("GuiObject")) and not object:FindFirstAncestorWhichIsA("GuiBase2d") then table.insert(screens, object) end
		end
		const function holdsMark(screen: Instance): boolean
			for _, mark in marks do if mark == screen or mark:IsDescendantOf(screen) then return true end end
			return false
		end

		const canvas = make("Frame", {Name = "Gui", BackgroundColor3 = colors.Text, BackgroundTransparency = 0.95, Size = UDim2.fromOffset(SCREEN.X, SCREEN.Y), Visible = false}, {make("UIScale")})
		for index, screen: any in screens do
			if #screens > 1 and #marks > 0 and not holdsMark(screen) then continue end
			const page = make("Frame", {BackgroundTransparency = 1, Size = UDim2.fromScale(1, 1), ZIndex = index, Parent = canvas})
			if screen:IsA("LayerCollector") then
				for _, child in screen:GetChildren() do child.Parent = page end
			else
				screen.Parent = page
			end
		end
		model:Destroy()

		local isAsked = false -- whether an object in question is in it
		for _, mark in marks do isAsked = isAsked or mark:GetAttribute("LyncMark") == "focus" end
		-- A mark on something that has no place of its own, such as a UICorner, means what it belongs to
		local objects: {any} = {}
		for _, mark in marks do
			if isAsked and mark:GetAttribute("LyncMark") ~= "focus" then continue end
			const object = if mark:IsA("GuiObject") then mark else mark:FindFirstAncestorWhichIsA("GuiObject")
			if object and object:IsDescendantOf(canvas) and not table.find(objects, object) then table.insert(objects, object) end
		end
		if not isAsked and #objects > 1 then -- all menus of a game at once would be on top of each other, so this shows what is visible anyway, or else a single one
			const visible = {}
			for _, object in objects do
				local above = object
				while above ~= canvas and (not above:IsA("GuiObject") or above.Visible) do above = above.Parent end
				if above == canvas then table.insert(visible, object) end
			end
			objects = if #visible == 0 then {objects[1]} elseif #visible > MAX_SEPARATE_OUTLINES then {} else visible
		end
		for _, object in objects do
			local above = object
			while above ~= canvas do -- many menus are hidden until somebody opens them in the game
				if above:IsA("GuiObject") then above.Visible = true end
				above = above.Parent
			end
			const outline = make("Frame", {Name = "Outline", BackgroundTransparency = 1, ZIndex = 5, Parent = picture.Area}, {Interface.stroke(colors.AccentHover, 2), Interface.corner(3)})
			const function follow(): ()
				outline.Position = UDim2.fromOffset(object.AbsolutePosition.X - picture.Area.AbsolutePosition.X - 3, object.AbsolutePosition.Y - picture.Area.AbsolutePosition.Y - 3)
				outline.Size = UDim2.fromOffset(object.AbsoluteSize.X + 6, object.AbsoluteSize.Y + 6)
			end
			object:GetPropertyChangedSignal("AbsolutePosition"):Connect(follow)
			object:GetPropertyChangedSignal("AbsoluteSize"):Connect(follow)
			if not isAsked then table.insert(picture.Changes, outline) end
			if isAsked or #objects == 1 then picture.Marked = object end
		end
		picture.Canvas = canvas
		canvas.Parent = picture.Area
	end

	const function turn(delta: Vector2): ()
		if pictures[1].Canvas then
			middle -= delta / (scale * zoom)
		else
			yaw -= delta.X * DEGREES_PER_PIXEL
			pitch = math.clamp(pitch + delta.Y * DEGREES_PER_PIXEL, -80, 88)
		end
		look()
	end

	const Group = {}

	function Group.add(shows: string, load: () -> string?, onClick: (() -> ())?): any
		const message = Interface.text("Loading…", colors.Muted, "small", {Name = "Message", AutomaticSize = Enum.AutomaticSize.None, Size = UDim2.new(1, -24, 1, 0), Position = UDim2.fromOffset(12, 0), TextXAlignment = Enum.TextXAlignment.Center})
		-- A button, so that what it is on does not take the end of a turn for a click
		const area = make("TextButton", {Name = "Preview", AutoButtonColor = false, Text = "", BackgroundColor3 = colors.Scene, ClipsDescendants = true, Size = UDim2.fromScale(1, 1)}, {message, Interface.corner(6)})
		const picture: Picture = {Area = area, Message = message, Shows = shows, IsDone = false, Viewports = {}, Outlined = {}, Seen = {}, Focused = {}, SeenThrough = {}, Faded = {}, Changes = {}} :: any
		table.insert(pictures, picture)

		area.InputChanged:Connect(function(input: InputObject)
			if input.UserInputType == Enum.UserInputType.MouseWheel then
				zoom = math.clamp(zoom * 0.88 ^ ((if picture.Canvas then -1 else 1) * input.Position.Z), 0.1, 8)
				look()
			end
		end)
		area.InputBegan:Connect(function(input: InputObject)
			if input.UserInputType ~= Enum.UserInputType.MouseButton1 then return end
			const start = Vector2.new(input.Position.X, input.Position.Y)
			local last, hasMoved = start, false
			isHeld = true
			const catcher = make("Frame", {Name = "Catcher", Active = true, BackgroundTransparency = 1, Size = UDim2.fromScale(1, 1), ZIndex = 100, Parent = root})
			const function moved(change: InputObject): ()
				if change.UserInputType ~= Enum.UserInputType.MouseMovement or isGone then return end
				const now = Vector2.new(change.Position.X, change.Position.Y)
				hasMoved = hasMoved or (now - start).Magnitude > CLICK_PIXELS
				if hasMoved then turn(now - last) end
				last = now
			end
			local ended: {RBXScriptConnection} = {}
			const function stop(change: InputObject?): ()
				if change and change.UserInputType ~= Enum.UserInputType.MouseButton1 then return end
				for _, connection in ended do connection:Disconnect() end
				catcher:Destroy()
				isHeld = false
				if change and not hasMoved and onClick and not isGone then onClick() end
			end
			ended = {
				catcher.InputChanged:Connect(moved),
				catcher.InputEnded:Connect(stop),
				area.InputEnded:Connect(stop),
				catcher.MouseLeave:Connect(function() stop() end),
			}
		end)
		area:GetPropertyChangedSignal("AbsoluteSize"):Connect(function()
			if not picture.IsDone or isGone then return end
			if picture.Canvas then fitGuis() elseif picture.Camera then look() end
		end)

		task.spawn(function()
			const isLoaded, content = pcall(load)
			if isGone then return end
			if not isLoaded then return finish(picture, `This picture could not be loaded. {tostring(content)}`) end
			if not content then return finish(picture, NOTHING) end
			const isModel, models: any = pcall(function() return (SerializationService :: any):DeserializeInstancesAsync(buffer.fromstring(content)) end)
			if isGone then
				for _, model in if isModel then models else {} do model:Destroy() end
				return
			end
			if not isModel or not models[1] then return finish(picture, "This picture could not be loaded") end
			const isBuilt, problem = pcall(if shows == "gui" then buildGui else buildModel, picture, models[1])
			if isGone then return end
			finish(picture, if isBuilt then nil else `This picture could not be made. {tostring(problem)}`)
		end)
		return area
	end

	function Group.isHeld(): boolean
		return isHeld
	end

	function Group.destroy(): ()
		isGone = true
		for _, picture in pictures do picture.Area:Destroy() end
	end

	return Group
end

return Preview
