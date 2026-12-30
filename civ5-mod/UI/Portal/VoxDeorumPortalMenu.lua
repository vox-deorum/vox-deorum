-- Vox Deorum's row in the main menu and in the Esc menu of a game. It opens the portal in the browser.
--
-- VoxDeorumPortal comes from Vox Deorum's build of the 64-bit patch (proxy_vd_portal.h). Without the
-- patch there is no way to open a browser, so the row never appears.

-- Seconds between two looks at whether Vox Deorum runs.
local CHECK_INTERVAL = 1
-- The Esc menu has room for 250 pixels of rows. That fits the patch's own 40 pixel row and six of these.
local ROW_WIDTH, ROW_HEIGHT = 320, 35
local GAME_MENU = "/InGame/GameMenu/"
local GAME_MENU_ROWS = {
	"RestartGameButton", "QuickSaveButton", "SaveGameButton", "LoadGameButton", "OptionsButton", "RetireButton",
	"MainMenuButton", "ExitGameButton",
}

local m_stack, m_button
local m_inGame = false
local m_menuRowHeight -- The height of the Esc menu's rows before ours joined them.
local m_sinceCheck = 0

-- Find the button stack of the menu this context belongs to. The main menu is this context's parent.
local function findStack()
	local stack = ContextPtr:LookUpControl("../MainStack")
	if stack then return stack, false end
	return ContextPtr:LookUpControl(GAME_MENU .. "MainStack"), true
end

-- Build the row once its menu exists. Returns whether there is a row.
local function buildRow()
	if m_button then return true end
	m_stack, m_inGame = findStack()
	if not m_stack then return false end
	local row = {}
	ContextPtr:BuildInstanceForControl("PortalRow", row, m_stack)
	m_button = row.Button
	m_button:SetHide(true)
	m_button:RegisterCallback(Mouse.eLClick, function() VoxDeorumPortal.Open() end)
	return true
end

-- Give all of the Esc menu's own rows one height.
local function setMenuRowHeight(height)
	for _, name in ipairs(GAME_MENU_ROWS) do
		local row = ContextPtr:LookUpControl(GAME_MENU .. name)
		if row then row:SetSizeVal(ROW_WIDTH, height) end
	end
end

-- Read the height of the Esc menu's own rows.
local function menuRowHeight()
	return (select(2, ContextPtr:LookUpControl(GAME_MENU .. "OptionsButton"):GetSizeVal()))
end

-- Make room in the Esc menu and put our row right above Retire. The patch adds its own row late and
-- resizes the others when it does, so a height that is not ours means the menu needs this again.
-- Returns whether anything changed.
local function fitGameMenu()
	local height = menuRowHeight()
	if height == ROW_HEIGHT then return false end
	m_menuRowHeight = height
	setMenuRowHeight(ROW_HEIGHT)
	m_button:SetSizeVal(ROW_WIDTH, ROW_HEIGHT)
	-- A stack shows its rows in the order they joined it, so the last two join again.
	m_button:ChangeParent(m_stack)
	local retire = ContextPtr:LookUpControl(GAME_MENU .. "RetireButton")
	if retire then retire:ChangeParent(m_stack) end
	return true
end

-- Show the row while Vox Deorum runs, and give the Esc menu its own look back when it stops.
local function refresh()
	local isRunning = VoxDeorumPortal.IsRunning()
	if not buildRow() then return end
	local changed = m_button:IsHidden() == isRunning
	m_button:SetHide(not isRunning)
	if m_inGame then
		if isRunning then
			changed = fitGameMenu() or changed
		elseif changed and menuRowHeight() == ROW_HEIGHT then
			-- Any other height was set by the patch after ours, and stays.
			setMenuRowHeight(m_menuRowHeight)
		end
	end
	if not changed then return end
	m_stack:CalculateSize()
	m_stack:ReprocessAnchoring()
end

if VoxDeorumPortal then
	refresh()
	ContextPtr:SetUpdate(function(elapsed)
		m_sinceCheck = m_sinceCheck + elapsed
		if m_sinceCheck < CHECK_INTERVAL then return end
		m_sinceCheck = 0
		refresh()
	end)
end
