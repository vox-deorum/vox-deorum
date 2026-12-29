-- Check what the mod reports when the player leaves a game: lua51 scripts/tests/leave-game.lua
-- The real leave-game addin and quit question run in a fake Civ V whose events outlive each game.

-- Build an event with the Add, Remove and callable conventions Civ V uses. A listener's error
-- reaches whoever raised the event, which is the worst case for the player.
local function event()
	local listeners = {}
	return setmetatable({
		Add = function(fn) table.insert(listeners, fn) end,
		Remove = function(fn)
			for i, listener in ipairs(listeners) do
				if listener == fn then table.remove(listeners, i); return end
			end
		end,
	}, { __call = function(_, ...)
		for _, listener in ipairs({ unpack(listeners) }) do listener(...) end
	end })
end

-- Build an event table that creates each event on first use, as Civ V's LuaEvents does.
local function eventTable()
	return setmetatable({}, { __index = function(events, name)
		events[name] = event()
		return events[name]
	end })
end

-- Start a fake Civ V at its main menu.
local function startCiv()
	local civ = { sent = {}, quits = 0, broadcastFails = false, contexts = {}, question = nil }
	local Events, LuaEvents = eventTable(), eventTable()
	civ.Events, civ.LuaEvents = Events, LuaEvents
	local Game = nil

	-- Load one of the mod's Lua files as a UI context with its own controls.
	local function loadContext(path)
		local context = { buttons = {} }
		function context:SetShutdown(fn) self.shutdown = fn end
		function context:SetShowHideHandler() end
		function context:SetInputHandler() end
		local env = setmetatable({
			ContextPtr = context, Events = Events, LuaEvents = LuaEvents, Game = Game,
			Controls = setmetatable({}, { __index = function(_, name)
				return { RegisterCallback = function(_, _, fn) context.buttons[name] = fn end }
			end }),
			Mouse = { eLClick = 1 },
			UIManager = {
				PushModal = function(_, shown) civ.question = shown end,
				PopModal = function() civ.question = nil end,
			},
			UI = { ExitGame = function() civ.quits = civ.quits + 1 end },
			print = function() end,
		}, { __index = _G })
		setfenv(assert(loadfile(path)), env)()
		table.insert(civ.contexts, context)
	end

	-- Close every context of the current screen.
	local function closeContexts()
		for _, context in ipairs(civ.contexts) do
			if context.shutdown then context.shutdown() end
		end
		civ.contexts = {}
	end

	-- Show the main menu, where no game exists.
	function civ.openMenu()
		closeContexts()
		Game = nil
		loadContext("civ5-mod/UI/ExitConfirm.lua")
	end

	-- Start or load a game.
	function civ.openGame()
		closeContexts()
		Game = { BroadcastEvent = function(name, payload, generateId)
			if civ.broadcastFails then error("injected broadcast failure") end
			-- Once Civ V starts to close, nothing more gets out.
			if civ.quits > 0 then return end
			table.insert(civ.sent, { name = name, reason = payload.Reason, generateId = generateId })
		end }
		loadContext("civ5-mod/UI/ExitConfirm.lua")
		loadContext("civ5-mod/Lua/VoxDeorumLeaveGame.lua")
	end

	-- Ask to quit and press Yes or No.
	function civ.answerQuit(button)
		Events.UserRequestClose()
		assert(civ.question, "the quit question did not open")
		civ.question.buttons[button]()
		assert(civ.question == nil, "the quit question stayed open")
	end

	civ.openMenu()
	return civ
end

-- Check the reasons reported since the last check, in order.
local function assertSent(civ, ...)
	local expected = { ... }
	assert(#civ.sent == #expected, "expected " .. #expected .. " notices, got " .. #civ.sent)
	for i, reason in ipairs(expected) do
		local notice = civ.sent[i]
		assert(notice.name == "PlayerLeftGame" and notice.reason == reason, "wrong notice: " .. tostring(notice.reason))
		assert(notice.generateId == true, "the notice needs an event ID")
	end
	civ.sent = {}
end

-- Each way out sends one notice with its reason.
local ways = {
	menu = function(civ) civ.Events.ExitToMainMenu() end,
	load = function(civ) civ.Events.PlayerChoseToLoadGame("Saves/a.Civ5Save") end,
	quit = function(civ) civ.answerQuit("Yes") end,
}
for reason, leave in pairs(ways) do
	local civ = startCiv()
	civ.openGame()
	assertSent(civ)
	leave(civ)
	assertSent(civ, reason)
	assert(civ.quits == (reason == "quit" and 1 or 0))
end

-- Answering No sends nothing and keeps Civ V open.
do
	local civ = startCiv()
	civ.openGame()
	civ.answerQuit("No")
	assertSent(civ)
	assert(civ.quits == 0)
end

-- A failed broadcast, or another mod's failing listener, never stops the player from leaving.
do
	local civ = startCiv()
	civ.openGame()
	civ.broadcastFails = true
	civ.Events.ExitToMainMenu()
	civ.Events.PlayerChoseToLoadGame("Saves/a.Civ5Save")
	civ.answerQuit("Yes")
	assert(civ.quits == 1, "a failed broadcast stopped the quit")
	civ.LuaEvents.VoxDeorumQuitGame.Add(function() error("injected listener failure") end)
	civ.answerQuit("Yes")
	assert(civ.quits == 2, "a failing listener stopped the quit")
end

-- A load that fails leaves the player in the game, and the later exit is still reported.
do
	local civ = startCiv()
	civ.openGame()
	civ.Events.PlayerChoseToLoadGame("Saves/broken.Civ5Save")
	civ.answerQuit("Yes")
	assertSent(civ, "load", "quit")
end

-- At the main menu, loading a save and quitting report nothing, before the first game or after one.
-- A later game reports each exit once, whether it was started from the menu or loaded in a game.
do
	local civ = startCiv()
	for _ = 1, 3 do
		civ.Events.PlayerChoseToLoadGame("Saves/a.Civ5Save")
		assertSent(civ)
		civ.openGame()
		civ.Events.PlayerChoseToLoadGame("Saves/b.Civ5Save")
		assertSent(civ, "load")
		civ.openGame()
		civ.Events.ExitToMainMenu()
		assertSent(civ, "menu")
		civ.openMenu()
	end
	civ.answerQuit("Yes")
	assertSent(civ)
	assert(civ.quits == 1)
end

print("leave-game: ok")
