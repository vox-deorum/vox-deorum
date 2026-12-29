local modActivating = -1
local modActivated = -1

print("StartGame automation started!")

{{KEEP_MODS_ACTIVE}}

-- Access FrontEnd thread environment for direct API calls
local function getFrontEndEnv()
  local G = debug.getregistry()._LOADED._G
  for k, v in pairs(G.Threads) do
    if v.StateName == "FrontEnd" then
      return v
    end
  end
end

-- Activate required mods via direct Modding API access
local function activateMods()
  local env = getFrontEndEnv()
  if not env then
    print("ERROR: FrontEnd environment not found!")
    return
  end

  local Modding = env.Modding
  local requiredMods = {{REQUIRED_MODS}}

  for modId, modName in pairs(requiredMods) do
    local modVersion = Modding.GetLatestInstalledModVersion(modId)
    if modVersion and modVersion ~= -1 then
      Modding.EnableMod(modId, modVersion)
      print("Enabled: " .. modName .. " (" .. modId .. ", " .. modVersion .. ")")
    else
      print("WARNING: " .. modName .. " not found!")
    end
  end

  -- Civ5 persists the enabled-mods set across launches, so a mod enabled by a
  -- previous session stays on until explicitly disabled. Only force-disable the
  -- mods listed here (ours) -- the player's other modmods are left alone.
  local disabledMods = {{DISABLED_MODS}}
  for modId, modName in pairs(disabledMods) do
    local modVersion = Modding.GetLatestInstalledModVersion(modId)
    if modVersion and modVersion ~= -1 then
      Modding.DisableMod(modId, modVersion)
      print("Disabled: " .. modName .. " (" .. modId .. ", " .. modVersion .. ")")
    end
  end

  print("Activating enabled mods...")
  Modding.ActivateEnabledMods()
end

-- Game settings resolved by the session (src/game/game-settings.ts). Values are type keys;
-- an absent field keeps Civ V's saved setup choice.
local gameSettings = {{GAME_SETTINGS}}

-- Accept both boolean and numeric database flags.
local function isTrue(value)
  return value == true or value == 1
end

-- Look up every type key in the activated game data, so modded tables are respected.
-- Returns the IDs, or nil and a message naming the config field.
local function resolveSettings(GameInfo)
  local ids = { civilizations = {} }
  for field, tableName in pairs(gameSettings.tables) do
    local key = gameSettings[field]
    if key then
      local row = GameInfo[tableName][key]
      if not row then return nil, "game." .. field .. ": " .. key .. " is not in the game data" end
      ids[field] = row.ID
    end
  end
  if gameSettings.victories then
    ids.victories = {}
    for _, key in ipairs(gameSettings.victories) do
      local row = GameInfo.Victories[key]
      if not row then return nil, "game.victories: " .. key .. " is not in the game data" end
      ids.victories[row.ID] = true
    end
  end
  local problems = gameSettings.civilizationProblems
  for _, pick in ipairs(gameSettings.civilizations) do
    local civ = GameInfo.Civilizations[pick.type]
    local problem = nil
    if not civ then
      problem = problems.unknown
    elseif not isTrue(civ.Playable) then
      problem = problems.notMajor
    elseif not pick.human and not isTrue(civ.AIPlayable) then
      problem = problems.notAI
    else
      problem = problems.noLeader
      for link in GameInfo.Civilization_Leaders{ CivilizationType = pick.type } do
        if GameInfo.Leaders[link.LeaderheadType] then problem = nil; break end
      end
    end
    if problem then
      return nil, "game.civilizations[" .. pick.seat .. "]: " .. pick.type .. " " .. problem
    end
    ids.civilizations[pick.seat] = civ.ID
  end
  for i, pick in ipairs(gameSettings.seatDifficulties or {}) do
    if pick.overrideAI and not GameInfo.HandicapInfos[pick.difficulty] then
      return nil, "Missing AI difficulty at seat " .. (i-1) .. ": " .. pick.difficulty
    end
  end
  return ids
end

-- Point the game at the registered script behind the configured map path. Civ V looks up map
-- option defaults by the exact registered FileName, and a mod's script is registered under its
-- installed path, so "Assets\Maps\Continental_Drift.lua" loads the script without its defaults.
-- The short path "Assets\Maps\<file>" picks an activated mod's script with that file name before the
-- original. Any other registered path, such as "Assets\DLC\...", wins as written.
local function applyMapScript(PreGame, GameInfo)
  if not gameSettings.mapScript then return end
  local function normalize(path) return (string.lower(path):gsub("/", "\\")) end
  local function fileName(path) return normalize(path):match("[^\\]*$") end
  local wanted = normalize(gameSettings.mapScript)
  local current = PreGame.GetMapScript()
  local exact, mod, other, selected
  for row in GameInfo.MapScripts() do
    local path = normalize(row.FileName)
    if path == normalize(current) then selected = row.FileName end
    if path == wanted then
      exact = row.FileName
    elseif fileName(path) == fileName(wanted) then
      if path:find("\\mods\\", 1, true) then mod = row.FileName else other = other or row.FileName end
    end
  end
  local match = exact or mod or other
  if wanted == "assets\\maps\\" .. fileName(wanted) then match = mod or match end
  -- An unregistered path, such as a .Civ5Map, stays as config.ini set it.
  if not match or match == current then return end
  -- Changing the script resets its options, so carry over the ones already chosen for it. A script
  -- registered on its own, such as the original a mod replaces, has its own options and defaults.
  local chosen = {}
  if fileName(current) == fileName(match) and (not selected or selected == match) then
    for option in GameInfo.MapScriptOptions{ FileName = match } do
      chosen[option.OptionID] = PreGame.GetMapOption(option.OptionID)
    end
  end
  PreGame.SetMapScript(match)
  for id, value in pairs(chosen) do PreGame.SetMapOption(id, value) end
  print("Map script " .. current .. " resolved to " .. match)
end

-- Front-end setup calls the automation init keeps: city-states, difficulty, speed, victories
-- and civilizations. World size goes first because changing it can reset the slots.
local function applyPreGame(PreGame, GameInfo, ids)
  if gameSettings.cityStates then
    PreGame.SetRandomWorldSize(false)
    PreGame.SetWorldSize(ids.mapSize)
    PreGame.SetNumMinorCivs(gameSettings.cityStates)
  end
  -- Match standalone's active game-data default, independently of inference.
  local tactical = GameInfo.GameOptions["GAMEOPTION_VOX_TACTICAL_SEARCH"]
  PreGame.SetGameOption("GAMEOPTION_VOX_TACTICAL_SEARCH", tactical ~= nil and isTrue(tactical.Default))
  if gameSettings.desktopAutoPlayStart then PreGame.SetGameOption("VD_AI_AUTOPLAY_START", true) end
  for i, pick in ipairs(gameSettings.seatDifficulties or {}) do
    if pick.overrideAI then PreGame.SetGameOption("VD_AI_" .. (i-1) .. "_" .. pick.difficulty, true) end
  end
  if ids.difficulty then PreGame.SetHandicap(0, ids.difficulty) end
  if ids.speed then PreGame.SetGameSpeed(ids.speed) end
  if ids.victories then
    for row in GameInfo.Victories() do
      PreGame.SetVictory(row.ID, ids.victories[row.ID] == true)
    end
  end
  -- With a game block every seat is set, so a saved LastCiv cannot fill a seat without a pick.
  if gameSettings.assignCivilizations then
    for seat = 0, gameSettings.majors - 1 do
      PreGame.SetCivilization(seat, ids.civilizations[seat] or -1)
    end
  end
end

function onEndFrame()
  if modActivating > 0 and os.time() > modActivating + 2 then
    print("Trying to activate the mods...");
    activateMods();
    modActivating = 0;
  end
  if modActivated > 0 and os.time() > modActivated + 2 then
    Automation.SetEventFunction("EndFrame", nil);
    modActivated = -1
    local env = getFrontEndEnv() or {}
    local GameInfo = env.GameInfo or GameInfo
    local ids, problem = resolveSettings(GameInfo)
    if not ids then
      -- The host watches Lua.log for this launch's marker and stops the game.
      print(gameSettings.failureMarker .. " " .. problem)
      return
    end
    applyPreGame(env.PreGame or PreGame, GameInfo, ids)
    -- Settings the init call applies itself; it resets the PreGame world size and era.
    local t = {};
    t.worldSize = ids.mapSize;
    t.climate = ids.climate;
    t.seaLevel = ids.seaLevel;
    t.era = ids.era;
    -- Player slots
    -- 0 = empty
    -- 1 = human
    -- 2 = computer
    t.slot = {{PLAYER_SLOTS}};
    -- Set how many turns we want to play
    -- t.autorunTurnLimit = 10;
    -- Set the delay between AI turns, in seconds.  Can be 0.
    t.autorunTurnDelay = 1;
    -- Start the game
    print("Starting the game...");
    Automation.SetGameCoreInit(t);
    -- After the init call, so nothing it resets can put the configured path back.
    applyMapScript(env.PreGame or PreGame, GameInfo)
    Events.SerialEventStartGame(0);
  end
end

Events.AfterModsActivate.Add(function()
  if (modActivating == -1) then
    print("Vanilla game activated!");
    modActivating = os.time();
    -- Set the 'EndFrame' event handler
    Automation.SetEventFunction("EndFrame", onEndFrame);
    return
  end
  keepModsActive();
  if (modActivated == -1) then
    print("Custom mods activated!");
    modActivated = os.time();
  end
end)
