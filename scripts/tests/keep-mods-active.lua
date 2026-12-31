-- Run each launch template against a fake front end and check that Vox Deorum's mods stay on when the
-- player returns to the main menu, that each main menu gets the portal row, and that Next in the Mods
-- menu applies the ticks while the mods are on. The fake builds Lua
-- contexts the way Civ V does: each screen gets its own environment, listed in the shared Threads table
-- before its keys are filled in one by one.
local voxDeorum = "04C67CA5-D408-4B9E-BE1B-BBC00E67FD8E"
local squads = "3645dbca-bdfb-4d86-bdc5-46cb5a426cc2"

-- Read a whole file.
local function read(path)
  local file = assert(io.open(path))
  local text = file:read("*a")
  file:close()
  return text
end

local keepModsActive = read("vox-agents/scripts/KeepModsActive.lua")
local realPrint, realTime = print, os.time

-- Start one template on a fake Civ V, up to the point where the mods are active.
-- moddingLast fills in Modding after every other key.
local function launch(templateName, moddingLast)
  local game = { active = false, enabled = true, unloads = 0, activations = 0, deactivations = 0, printed = {}, rows = {}, frame = nil, handlers = {}, civilization = -1 }
  -- What Civ V shares with every screen. Its Modding table must stay untouched.
  game.Modding = {
    GetLatestInstalledModVersion = function() return 1 end,
    EnableMod = function() end, DisableMod = function() end,
    -- Civ V ignores this call while any mod is active, even when the ticks changed.
    ActivateEnabledMods = function()
      if game.active then return end
      game.activations = game.activations + 1
      game.active, game.squadsActive = game.enabled or game.squadsTicked, game.squadsTicked
    end,
    DeactivateMods = function() game.deactivations = game.deactivations + 1; game.active, game.squadsActive = false, false end,
    GetActivatedMods = function()
      local mods = game.active and { { ID = voxDeorum, Version = 1 } } or {}
      if game.squadsActive then table.insert(mods, { ID = squads, Version = 1 }) end
      return mods
    end,
    -- The ticked mods come in another order than the active ones.
    GetEnabledModsByActivationOrder = function()
      local mods = game.squadsTicked and { { ModID = squads, Version = 1 } } or {}
      if game.enabled then table.insert(mods, { ModID = voxDeorum, Version = 1 }) end
      return mods
    end,
    ActivateDLC = function() game.unloads = game.unloads + 1; game.active = false end,
  }
  game.originalActivateDLC = game.Modding.ActivateDLC
  game.originalActivateEnabledMods = game.Modding.ActivateEnabledMods
  -- Civ V keeps the last game's setup in PreGame until something resets it.
  game.PreGame = { Reset = function() game.civilization = -1 end }

  -- Build one screen, as Civ V does for the front end and again after each game.
  function game.build(name)
    local env = { StateName = name }
    Threads[{}] = env
    env.ContextPtr = { LoadNewContext = function(_, file)
      if game.rowFails then error("no such screen") end
      game.rows[env] = (game.rows[env] or 0) + 1
      assert(file == "VoxDeorumPortalMenu")
      game.build(file)
    end }
    local keys = { { "UI", {} }, { "Modding", game.Modding }, { "PreGame", game.PreGame }, { "include", function() end }, { "Controls", {} }, { "Events", {} } }
    if moddingLast then table.insert(keys, table.remove(keys, 2)) end
    for _, pair in ipairs(keys) do env[pair[1]] = pair[2] end
    return env
  end
  -- What the main menu does whenever it is shown.
  function game.show(menu) menu.Modding.ActivateDLC() end
  -- The Community Patch DLL starts and listens to new contexts, replacing whatever listened before.
  -- Its listener removes itself from a context at "Controls", or at "include" without a name.
  function game.loadCommunityPatch()
    game.patched = {}
    local listener = { __newindex = function(tab, key, value)
      rawset(tab, key, value)
      if key == "include" and not tab.StateName then setmetatable(tab, nil)
      elseif key == "Controls" then setmetatable(tab, nil); game.patched[tab] = true end
    end }
    setmetatable(Threads, { __newindex = function(tab, thread, env)
      rawset(tab, thread, env)
      setmetatable(env, listener)
    end })
  end
  -- Civ V reports that the active mods changed.
  function game.notify() for _, f in ipairs(game.handlers) do f() end end

  local now = 1000
  Threads = {}
  os.time = function() return now end
  print = function(text) game.printed[#game.printed + 1] = tostring(text) end
  Automation = { SetEventFunction = function(_, f) game.frame = f end }
  Events = { AfterModsActivate = { Add = function(f) table.insert(game.handlers, f) end } }

  game.build("FrontEnd")
  game.build("MainMenu")
  local source = read("vox-agents/scripts/" .. templateName .. ".template.lua")
    :gsub("{{KEEP_MODS_ACTIVE}}", function() return keepModsActive end)
    :gsub("{{REQUIRED_MODS}}", "{}"):gsub("{{DISABLED_MODS}}", "{}")
    :gsub("{{GAME_SETTINGS}}", "{}"):gsub("{{PLAYER_SLOTS}}", "{}")
  assert(loadstring(source))()
  game.notify() -- The game without mods is ready.
  now = now + 5
  game.frame() -- The script turns the mods on.
  for thread in pairs(Threads) do Threads[thread] = nil end
  game.loadCommunityPatch()
  game.active = true
  game.build("FrontEnd")
  game.menu = game.build("MainMenu")
  game.browser = game.build("ModsBrowser")
  game.notify()
  return game
end

-- Nothing in the script may have failed quietly.
local function assertNoFailure(game)
  for _, line in ipairs(game.printed) do assert(not line:find("failed", 1, true), line) end
end

for _, name in ipairs({ "LoadMods", "StartGame", "LoadGame" }) do
  for _, moddingLast in ipairs({ false, true }) do
    local game = launch(name, moddingLast)

    -- The menu that was open when the mods came on has the portal row before it is shown again.
    assert(game.rows[game.menu] == 1, name .. ": the open menu has no portal row")

    -- It also keeps the mods.
    game.show(game.menu)
    assert(game.active, name .. ": the first menu turned the mods off")

    -- So does every new menu after a game, and the last game's setup is cleared each time.
    for round = 1, 3 do
      game.civilization = 30
      local screen = game.build("InGame")
      local menu = game.build("MainMenu")
      game.show(menu)
      game.show(menu)
      assert(game.active, name .. ": the mods went off after game " .. round)
      assert(game.rows[menu] == 1, name .. ": the menu after game " .. round .. " needs one portal row")
      assert(game.civilization == -1, name .. ": the last game's setup was kept")
      -- The Community Patch still sees every context, and no listener of ours is left on one.
      assert(game.patched[screen] and game.patched[menu], name .. ": the Community Patch missed a context")
      assert(getmetatable(screen) == nil and getmetatable(menu) == nil)
      assert(screen.Modding == game.Modding, "another screen's Modding was replaced")
    end
    assert(game.unloads == 0)
    assert(game.Modding.ActivateDLC == game.originalActivateDLC, "Civ V's shared table was changed")

    -- Next in the Mods menu applies a mod ticked while the mods are on, in the menu that was open when
    -- they came on and in the one built after a game. Without a change it reloads nothing.
    for _, browser in ipairs({ game.browser, game.build("ModsBrowser") }) do
      local activations, deactivations = game.activations, game.deactivations
      browser.Modding.ActivateEnabledMods()
      assert(game.activations == activations and game.deactivations == deactivations, name .. ": Next reloaded unchanged mods")
      game.squadsTicked = true
      browser.Modding.ActivateEnabledMods()
      assert(game.active and game.squadsActive, name .. ": Next did not turn on a newly ticked mod")
      game.squadsTicked = false
      browser.Modding.ActivateEnabledMods()
      assert(game.active and not game.squadsActive, name .. ": Next did not turn off an unticked mod")
      assert(game.activations == activations + 2 and game.deactivations == deactivations + 2)
      assert(getmetatable(browser) == nil and not game.rows[browser])
    end
    assert(game.Modding.ActivateEnabledMods == game.originalActivateEnabledMods, "Civ V's shared table was changed")

    -- With no mods on, Next activates the ticked ones without turning anything off first.
    local deactivations = game.deactivations
    game.active = false
    game.browser.Modding.ActivateEnabledMods()
    assert(game.active and game.deactivations == deactivations, name .. ": Next turned mods off with none on")

    -- Unticking the mod in the Mods menu and pressing Back turns it off, although it is still active.
    game.enabled = false
    local plain = game.build("MainMenu")
    game.show(plain)
    assert(game.unloads == 1 and not game.active, name .. ": the unticked mod stayed on")
    assert(not game.rows[plain], name .. ": a menu without the mods got the portal row")

    -- With the mods off, the main menu resets as usual even when the mod is ticked.
    game.enabled = true
    game.show(game.build("MainMenu"))
    assert(game.unloads == 2, name .. ": the reset was skipped without the mods")

    -- Turning them on again reloads the DLL, whose listener replaces ours, and rebuilds the menu.
    game.loadCommunityPatch()
    game.active = true
    local menu = game.build("MainMenu")
    game.notify()
    game.show(menu)
    game.show(game.build("MainMenu"))
    assert(game.active, name .. ": the mods went off after they were turned on again")

    -- A context without a name is left alone.
    local unnamed = {}
    Threads[{}] = unnamed
    unnamed.include = function() end
    unnamed.Controls = {}
    assert(getmetatable(unnamed) == nil)
    assertNoFailure(game)

    -- A row that cannot load leaves the menu working and names the problem in the log.
    -- The menu gets its row the next time it is shown.
    game.rowFails = true
    local late = game.build("MainMenu")
    game.show(late)
    assert(game.active, name .. ": a missing portal row turned the mods off")
    assert(game.printed[#game.printed]:find("failed: portal row", 1, true))
    game.rowFails = false
    game.show(late)
    assert(game.rows[late] == 1, name .. ": the portal row was not tried again")
  end
end

print, os.time = realPrint, realTime
print("keep-mods-active: ok")
