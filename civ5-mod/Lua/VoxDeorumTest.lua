-- Observer addin, shipped with the mod despite its name. It holds the reference
-- listener for the Vox Deorum observer API (VoxDeorumPlayerInfo and
-- VoxDeorumAction, printed to Lua.log) and the relay that forwards render-time UI
-- events to the bridge as Render:* game events, which drive recording segments
-- and are stored by the knowledge store.

-- Log each player's AI label when the observer API announces it.
LuaEvents.VoxDeorumPlayerInfo.Add(function(playerID, aiLabel)
	print("[VoxDeorum] Player " .. playerID .. ": " .. aiLabel)
end)

-- Log each action an AI player takes, as the observer API reports it.
LuaEvents.VoxDeorumAction.Add(function(playerID, turn, actionType, summary, rationale)
	print("[VoxDeorum] Player " .. playerID .. " T" .. turn
		.. " (" .. actionType .. "): " .. summary)
end)

-- Return whether a player counts as minor. Barbarians count too, because recording
-- segment transitions ignore render events from city-states and barbarians.
local function isMinorCivPlayer(playerID)
	local p = Players[playerID]
	return p and (p:IsMinorCiv() or p:IsBarbarian()) or false
end

-- Return the animation fields the relay sends, with defaults for missing or
-- wrongly typed values.
local function normalizeAnimationEventInfo(eventInfo)
	if type(eventInfo) ~= "table" then
		eventInfo = {}
	end

	return {
		eventType       = type(eventInfo.eventType) == "string" and eventInfo.eventType or "",
		plotX           = type(eventInfo.plotX) == "number" and eventInfo.plotX or -1,
		plotY           = type(eventInfo.plotY) == "number" and eventInfo.plotY or -1,
		nearestCity     = type(eventInfo.nearestCity) == "string" and eventInfo.nearestCity or "unknown",
		nearestCityDist = type(eventInfo.nearestCityDist) == "number" and eventInfo.nearestCityDist or -1,
		description     = type(eventInfo.description) == "string" and eventInfo.description or "",
	}
end

-- Render-time event forwarding to the bridge (fire-and-forget via BroadcastEvent).
-- Fires when the top panel auto-switches to show a player (rationale arrived).
LuaEvents.VD_TopPanelAutoSwitchedPlayer.Add(function(playerID, prevPlayerID)
	Game.BroadcastEvent("Render:PlayerPanelSwitch", {
		playerID     = playerID,
		prevPlayerID = prevPlayerID,
		isMinorCiv   = isMinorCivPlayer(playerID),
		turn         = Game.GetGameTurn(),
		time         = Game.GetCurrentTimeEpochMs(),
	})
end)

-- Fires when a player's turn animations are estimated to begin.
-- VD_AnimationStarted is triggered externally; we forward it to the bridge.
LuaEvents.VD_AnimationStarted.Add(function(playerID, eventInfo)
	local info = normalizeAnimationEventInfo(eventInfo)
	Game.BroadcastEvent("Render:AnimationStarted", {
		playerID         = playerID,
		isMinorCiv       = isMinorCivPlayer(playerID),
		turn             = Game.GetGameTurn(),
		time             = Game.GetCurrentTimeEpochMs(),
		eventType        = info.eventType,
		plotX            = info.plotX,
		plotY            = info.plotY,
		nearestCity      = info.nearestCity,
		nearestCityDist  = info.nearestCityDist,
		description      = info.description,
	})
end)
