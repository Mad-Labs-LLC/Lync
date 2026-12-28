--!nocheck
-- Puts RobloxPluginSource/Plugin.luau into the plugin file that Lync installs, with the other files there as modules inside of it.
-- `lune run Compile_Plugin.lua check` writes nothing, and fails when somebody changed the plugin and forgot to run this script.
local fs = require("@lune/fs")
local luau = require("@lune/luau")
local process = require("@lune/process")
local roblox = require("@lune/roblox")

local PLUGIN_FILE = "Lync/Plugin.rbxm"
local SOURCE_FOLDER = "Lync/RobloxPluginSource/"

local knowsConst = pcall(luau.compile, "const a = 1")
local function readSource(name)
	local source = fs.readFile(SOURCE_FOLDER .. name):gsub("\r", "") -- so the result does not depend on the line endings that git uses on this computer
	-- A plugin with a syntax error would not start in Studio. With the debug information that a debugger needs, constants count among the 200 locals that Luau allows.
	-- Lune before 0.11 does not know `const`, so it gets to see `local`.
	local valid, message = pcall(luau.compile, if knowsConst then source else (source:gsub("%f[%w_]const(%s+[%a_])", "local%1")), { debugLevel = 2 })
	if not valid then
		error(SOURCE_FOLDER .. name .. ": " .. tostring(message), 0)
	end
	return source
end

local model = roblox.deserializeModel(fs.readFile(SOURCE_FOLDER .. "Model.rbxm"))
model[1].Source = readSource("Plugin.luau")
local names = fs.readDir(SOURCE_FOLDER)
table.sort(names)
for _, name in names do
	if name:find("%.luau$") and name ~= "Plugin.luau" then
		local module = roblox.Instance.new("ModuleScript")
		module.Name = name:gsub("%.luau$", "")
		module.Source = readSource(name)
		module.Parent = model[1]
	end
end

local plugin = roblox.serializeModel(model)
if process.args[1] == "check" then
	-- Written again by this version of Lune, which may order the bytes in another way than the one that made the file
	if roblox.serializeModel(roblox.deserializeModel(fs.readFile(PLUGIN_FILE))) ~= plugin then
		error(PLUGIN_FILE .. " is out of date. Run `lune run Compile_Plugin.lua` and commit the file", 0)
	end
	print(PLUGIN_FILE .. " is up to date")
else
	fs.writeFile(PLUGIN_FILE, plugin)
end
