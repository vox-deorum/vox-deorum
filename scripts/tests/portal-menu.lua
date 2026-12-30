-- Check Vox Deorum's row in the main menu and the Esc menu: lua51 scripts/tests/portal-menu.lua
-- The real screen runs on fake menus whose stacks keep their rows in the order they joined.
local GAME_MENU = "/InGame/GameMenu/"

-- Build a control with the few methods the screen uses.
local function control(name, height)
	local c = { name = name, height = height, hidden = false, rows = {} }
	function c:GetSizeVal() return 320, self.height end
	function c:SetSizeVal(_, h) self.height = h end
	function c:SetHide(hidden) self.hidden = hidden end
	function c:IsHidden() return self.hidden end
	function c:RegisterCallback(_, fn) self.click = fn end
	function c:CalculateSize() self.layouts = (self.layouts or 0) + 1 end
	function c:ReprocessAnchoring() end
	function c:ChangeParent(stack)
		if self.stack then
			for i, row in ipairs(self.stack.rows) do
				if row == self then table.remove(self.stack.rows, i); break end
			end
		end
		self.stack = stack
		table.insert(stack.rows, self)
	end
	return c
end

-- Fill a stack with rows and list every control by its path.
local function addMenu(tree, prefix, names)
	local stack = control("MainStack", 0)
	tree[prefix .. "MainStack"] = stack
	for _, name in ipairs(names) do
		local row = control(name, 45)
		row:ChangeParent(stack)
		tree[prefix .. name] = row
	end
	return stack
end

-- Add the Esc menu of a game, with the exit buttons outside its stack.
local function addGameMenu(tree)
	local stack = addMenu(tree, GAME_MENU, { "QuickSaveButton", "SaveGameButton", "LoadGameButton", "OptionsButton", "RetireButton" })
	tree[GAME_MENU .. "MainMenuButton"] = control("MainMenuButton", 45)
	tree[GAME_MENU .. "ExitGameButton"] = control("ExitGameButton", 45)
	return stack
end

-- Do what the 64-bit patch does when it adds its options row to the Esc menu.
local function addPatchRow(tree)
	local stack = tree[GAME_MENU .. "MainStack"]
	local row = control("VP64", 40)
	row:ChangeParent(stack)
	tree[GAME_MENU .. "RetireButton"]:ChangeParent(stack)
	for path, c in pairs(tree) do
		if path:find("Button", 1, true) then c.height = 40 end
	end
end

-- Load the screen on the given controls. portal is the patch's table, or nil without the patch.
local function open(tree, portal)
	local screen = {}
	local env = setmetatable({ VoxDeorumPortal = portal, Mouse = { eLClick = 1 }, ContextPtr = {
		LookUpControl = function(_, path) return tree[path] end,
		BuildInstanceForControl = function(_, instance, into, stack)
			assert(instance == "PortalRow")
			into.Button = control("Portal", 45)
			into.Button:ChangeParent(stack)
			screen.button = into.Button
		end,
		SetUpdate = function(_, fn) screen.update = fn end,
	} }, { __index = _G })
	setfenv(assert(loadfile("civ5-mod/UI/Portal/VoxDeorumPortalMenu.lua")), env)()
	-- Let one second pass.
	function screen.wait() screen.update(0.6); screen.update(0.6) end
	return screen
end

-- Make the patch's table with a switch for whether Vox Deorum runs.
local function fakePortal(running)
	local portal = { running = running, opened = 0 }
	function portal.IsRunning() return portal.running end
	function portal.Open() portal.opened = portal.opened + 1; return true end
	return portal
end

-- List the visible rows of a stack and the height they take.
local function shown(stack)
	local names, height = {}, 0
	for _, row in ipairs(stack.rows) do
		if not row.hidden then table.insert(names, row.name); height = height + row.height end
	end
	return table.concat(names, " "), height
end

-- The main menu gets the row last, at the size of its other rows, and a click opens the portal.
do
	local tree, portal = {}, fakePortal(true)
	local stack = addMenu(tree, "../", { "SinglePlayerButton", "ExpansionRulesSwitch" })
	local screen = open(tree, portal)
	local names, height = shown(stack)
	assert(names == "SinglePlayerButton ExpansionRulesSwitch Portal" and height == 135, names)
	screen.button.click()
	assert(portal.opened == 1)
	-- Nothing is laid out again while nothing changes.
	local layouts = stack.layouts
	screen.wait()
	assert(stack.layouts == layouts)
	portal.running = false
	screen.wait()
	assert(shown(stack) == "SinglePlayerButton ExpansionRulesSwitch")
	portal.running = true
	screen.wait()
	assert(shown(stack) == names)
end

-- In a game the row sits between the patch's row and Retire, whichever of the two comes first.
for _, patchFirst in ipairs({ true, false }) do
	local tree, portal = {}, fakePortal(true)
	local stack = addGameMenu(tree)
	if patchFirst then addPatchRow(tree) end
	local screen = open(tree, portal)
	if not patchFirst then addPatchRow(tree); screen.wait() end
	local names, height = shown(stack)
	assert(names == "QuickSaveButton SaveGameButton LoadGameButton OptionsButton VP64 Portal RetireButton", names)
	assert(height == 250, "the rows run into the exit buttons: " .. height)
	assert(tree[GAME_MENU .. "MainMenuButton"].height == 35 and tree[GAME_MENU .. "ExitGameButton"].height == 35)

	-- The menu gets its own look back when Vox Deorum stops, and makes room again when it returns.
	portal.running = false
	screen.wait()
	names, height = shown(stack)
	assert(names == "QuickSaveButton SaveGameButton LoadGameButton OptionsButton VP64 RetireButton" and height == 240, height)
	portal.running = true
	screen.wait()
	assert(select(2, shown(stack)) == 250)
end

-- Vox Deorum stops just after the patch resized the rows. The patch's heights stay.
do
	local tree, portal = {}, fakePortal(true)
	local stack = addGameMenu(tree)
	local screen = open(tree, portal)
	addPatchRow(tree)
	portal.running = false
	screen.wait()
	local names, height = shown(stack)
	assert(height == 240, names .. " take " .. height)
	portal.running = true
	screen.wait()
	portal.running = false
	screen.wait()
	assert(select(2, shown(stack)) == 240)
end

-- Vox Deorum starts after the game did, and the Esc menu appears after the screen.
do
	local tree, portal = {}, fakePortal(false)
	local screen = open(tree, portal)
	screen.wait()
	local stack = addGameMenu(tree)
	screen.wait()
	local names, height = shown(stack)
	assert(names == "QuickSaveButton SaveGameButton LoadGameButton OptionsButton RetireButton" and height == 225)
	portal.running = true
	screen.wait()
	assert(shown(stack) == "QuickSaveButton SaveGameButton LoadGameButton OptionsButton Portal RetireButton")
end

-- Without the patch nothing can open a browser, so the menu stays as it is.
do
	local tree = {}
	local stack = addMenu(tree, "../", { "SinglePlayerButton" })
	local screen = open(tree, nil)
	assert(shown(stack) == "SinglePlayerButton" and not screen.update and not screen.button)
end

print("portal-menu: ok")
