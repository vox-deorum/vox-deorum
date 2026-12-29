-- Leave-game addin. It tells Vox Deorum when the player chooses to leave the game,
-- so the closed connection that follows is not taken for a crash or a freeze.
-- Each way out raises one of the events below, and each is reported once as
-- PlayerLeftGame with the reason: menu, load or quit.

-- Send the player's choice. A failure is only logged, so the player can always leave.
-- generateId is mandatory, as for the mod's other events.
local function report(reason)
	local ok, errorMessage = pcall(Game.BroadcastEvent, "PlayerLeftGame", { Reason = reason }, true)
	if not ok then print("[VDLeaveGame] PlayerLeftGame broadcast failed: " .. tostring(errorMessage)) end
end

-- Report the main menu, chosen in the game menu or on the end screen.
local function onExitToMainMenu()
	report("menu")
end

-- Report that the player loads another save. If the load fails and the game goes on,
-- a later way out is still reported.
local function onLoadGame()
	report("load")
end

-- Report a confirmed quit to the desktop, raised by the mod's UI/ExitConfirm.lua.
local function onQuitGame()
	report("quit")
end

Events.ExitToMainMenu.Add(onExitToMainMenu)
Events.PlayerChoseToLoadGame.Add(onLoadGame)
LuaEvents.VoxDeorumQuitGame.Add(onQuitGame)

-- Stop listening when this game's UI closes. The main menu also raises the load and
-- quit events, and the next game loads this addin again.
ContextPtr:SetShutdown(function()
	Events.ExitToMainMenu.Remove(onExitToMainMenu)
	Events.PlayerChoseToLoadGame.Remove(onLoadGame)
	LuaEvents.VoxDeorumQuitGame.Remove(onQuitGame)
end)
