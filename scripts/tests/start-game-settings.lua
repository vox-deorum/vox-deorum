-- Run the desktop StartGame template against fake front-end data and check what it asks Civ V to do.
-- The settings tables below have the shape VoxCivilization.toGameSettingsLua writes.
local file = assert(io.open("vox-agents/scripts/StartGame.template.lua"))
local template = file:read("*a")
file:close()

-- A GameInfo table: rows by type and ID, and a call that iterates rows matching a filter.
local function infoTable(rows)
  local lookup = {}
  for _, row in ipairs(rows) do
    lookup[row.Type] = row
    lookup[row.ID] = row
  end
  return setmetatable(lookup, { __call = function(_, filter)
    local i = 0
    return function()
      while true do
        i = i + 1
        local row = rows[i]
        if not row then return nil end
        local match = true
        for key, value in pairs(type(filter) == "table" and filter or {}) do
          if row[key] ~= value then match = false end
        end
        if match then return row end
      end
    end
  end })
end

-- Rows with sequential IDs from a list of type keys.
local function typed(types, first)
  local rows = {}
  for index, key in ipairs(types) do rows[index] = { ID = (first or 0) + index - 1, Type = key } end
  return rows
end

local GameInfoFake = {
  Worlds = infoTable(typed({ "WORLDSIZE_DUEL", "WORLDSIZE_TINY", "WORLDSIZE_SMALL", "WORLDSIZE_STANDARD", "WORLDSIZE_LARGE", "WORLDSIZE_HUGE" })),
  HandicapInfos = infoTable(typed({ "HANDICAP_SETTLER", "HANDICAP_CHIEFTAIN", "HANDICAP_WARLORD", "HANDICAP_PRINCE",
    "HANDICAP_KING", "HANDICAP_EMPEROR", "HANDICAP_IMMORTAL", "HANDICAP_DEITY" })),
  GameSpeeds = infoTable(typed({ "GAMESPEED_MARATHON", "GAMESPEED_EPIC", "GAMESPEED_STANDARD", "GAMESPEED_QUICK" })),
  Eras = infoTable(typed({ "ERA_ANCIENT", "ERA_CLASSICAL", "ERA_MEDIEVAL", "ERA_RENAISSANCE", "ERA_INDUSTRIAL",
    "ERA_MODERN", "ERA_POSTMODERN", "ERA_FUTURE" })),
  Climates = infoTable(typed({ "CLIMATE_TEMPERATE", "CLIMATE_TROPICAL", "CLIMATE_ARID", "CLIMATE_ROCKY", "CLIMATE_COLD" })),
  SeaLevels = infoTable(typed({ "SEALEVEL_LOW", "SEALEVEL_MEDIUM", "SEALEVEL_HIGH" })),
  Victories = infoTable(typed({ "VICTORY_TIME", "VICTORY_SPACE_RACE", "VICTORY_DOMINATION", "VICTORY_CULTURAL", "VICTORY_DIPLOMATIC" })),
  -- The game returns database flags as booleans; a numeric flag must work too.
  Civilizations = infoTable({
    { ID = 5, Type = "CIVILIZATION_ENGLAND", Playable = true, AIPlayable = true },
    { ID = 30, Type = "CIVILIZATION_ROME", Playable = 1, AIPlayable = 1 },
    { ID = 40, Type = "CIVILIZATION_HUMAN_ONLY", Playable = true, AIPlayable = false },
    { ID = 41, Type = "CIVILIZATION_LEADERLESS", Playable = true, AIPlayable = true },
    { ID = 43, Type = "CIVILIZATION_MINOR", Playable = false, AIPlayable = false },
  }),
  Leaders = infoTable(typed({ "LEADER_ELIZABETH", "LEADER_AUGUSTUS" })),
  GameOptions = infoTable({ { ID = 0, Type = "GAMEOPTION_VOX_TACTICAL_SEARCH", Default = true } }),
  Civilization_Leaders = infoTable({
    { ID = 0, Type = "", CivilizationType = "CIVILIZATION_ENGLAND", LeaderheadType = "LEADER_ELIZABETH" },
    { ID = 1, Type = "", CivilizationType = "CIVILIZATION_ROME", LeaderheadType = "LEADER_AUGUSTUS" },
    { ID = 2, Type = "", CivilizationType = "CIVILIZATION_LEADERLESS", LeaderheadType = "LEADER_MISSING" },
    { ID = 3, Type = "", CivilizationType = "CIVILIZATION_HUMAN_ONLY", LeaderheadType = "LEADER_AUGUSTUS" },
  }),
}

local common = [[
  tables = { mapSize = "Worlds", difficulty = "HandicapInfos", speed = "GameSpeeds", era = "Eras", climate = "Climates", seaLevel = "SeaLevels" },
  civilizationProblems = { unknown = "is unknown", notMajor = "is not a playable major civilization", notAI = "cannot be played by the AI", noLeader = "has no leader" },
  failureMarker = "VoxDeorumLaunchFailure test-launch:",
]]

-- Map scripts as the activated game data registers them: built-ins under Assets, mod and user
-- scripts under their installed paths.
local driftMod = [[D:\Documents\My Games\Sid Meier's Civilization 5\MODS\(2) Vox Populi\Mapscripts/Continental_Drift.lua]]
local driftUser = [[D:\Documents\My Games\Sid Meier's Civilization 5\Maps\Continental_Drift.lua]]
local continents = [[Assets\Maps\Continents.lua]]
GameInfoFake.MapScripts = infoTable({
  { ID = 0, Type = "", FileName = continents },
  { ID = 1, Type = "", FileName = driftUser },
  { ID = 2, Type = "", FileName = driftMod },
})
GameInfoFake.MapScriptOptions = infoTable({
  { ID = 0, Type = "", FileName = driftMod, OptionID = 11, DefaultValue = 3 },
  { ID = 1, Type = "", FileName = driftMod, OptionID = 12, DefaultValue = 5 },
})

-- Run one generated script through mod activation and the start frame. Returns what it did.
-- saved is the map selection Civ V holds: { script = path, options = { [id] = value } }. As in the
-- DLL, changing the script drops the options, and an unset one takes the script's registered default.
local function run(settings, slots, saved)
  local calls, printed, started = {}, {}, {}
  local map = { script = saved and saved.script or continents, options = {} }
  for id, value in pairs(saved and saved.options or {}) do map.options[id] = value end
  local function mapOption(id)
    if map.options[id] ~= nil then return map.options[id] end
    for row in GameInfoFake.MapScriptOptions{ FileName = map.script, OptionID = id } do return row.DefaultValue end
  end
  local now = 1000
  local frame
  local afterMods = {}
  local function record(name)
    return function(...) calls[#calls + 1] = { name, ... } end
  end
  local PreGame = {
    SetRandomWorldSize = record("SetRandomWorldSize"), SetWorldSize = record("SetWorldSize"),
    SetNumMinorCivs = record("SetNumMinorCivs"), SetHandicap = record("SetHandicap"),
    SetGameSpeed = record("SetGameSpeed"), SetVictory = record("SetVictory"), SetCivilization = record("SetCivilization"),
    SetGameOption = record("SetGameOption"),
    GetMapScript = function() return map.script end,
    SetMapScript = function(script)
      if script ~= map.script then map.script, map.options = script, {} end
    end,
    GetMapOption = mapOption,
    SetMapOption = function(id, value) map.options[id] = value end,
  }
  local Modding = {
    GetLatestInstalledModVersion = function() return 1 end,
    EnableMod = function() end, DisableMod = function() end, ActivateEnabledMods = function() end,
  }
  Threads = { { StateName = "FrontEnd", PreGame = PreGame, Modding = Modding, GameInfo = GameInfoFake } }
  GameInfo = nil
  os.time = function() return now end
  print = function(text) printed[#printed + 1] = tostring(text) end
  Automation = {
    SetEventFunction = function(_, f) frame = f end,
    SetGameCoreInit = function(t) started.t = t end,
  }
  Events = {
    AfterModsActivate = { Add = function(f) afterMods[#afterMods + 1] = f end },
    SerialEventStartGame = function() started.game = true end,
  }

  local source = template
    :gsub("{{KEEP_MODS_ACTIVE}}", "local function keepModsActive() end")
    :gsub("{{GAME_SETTINGS}}", function() return "{\n" .. settings .. common .. "}" end)
    :gsub("{{PLAYER_SLOTS}}", function() return slots end)
    :gsub("{{REQUIRED_MODS}}", "{}")
    :gsub("{{DISABLED_MODS}}", "{}")
  assert(loadstring(source))()

  afterMods[1]()          -- vanilla activation
  now = now + 3
  frame()                 -- activates our mods
  afterMods[1]()          -- custom mods active
  now = now + 3
  frame()                 -- starts the game
  started.map, started.option = map.script, mapOption
  return calls, printed, started
end

local function describe(call)
  local parts = {}
  for i = 2, #call do parts[#parts + 1] = tostring(call[i]) end
  return call[1] .. "(" .. table.concat(parts, ",") .. ")"
end

local function sequence(calls)
  local names = {}
  for _, call in ipairs(calls) do names[#names + 1] = describe(call) end
  return table.concat(names, " ")
end

-- Every launch that starts sets tactical search to the game data's default.
local tactical = "SetGameOption(GAMEOPTION_VOX_TACTICAL_SEARCH,true)"

-- A config without a game block: only the tactical search default, defaults in the init table, sea level Medium.
do
  local calls, printed, started = run([[
  majors = 2, mapSize = "WORLDSIZE_DUEL", era = "ERA_ANCIENT", climate = "CLIMATE_TEMPERATE", seaLevel = "SEALEVEL_MEDIUM",
  assignCivilizations = false, civilizations = {  },
]], "{ 2, 2 }")
  assert(sequence(calls) == tactical, sequence(calls))
  assert(started.game and started.t.worldSize == 0 and started.t.era == 0 and started.t.climate == 0 and started.t.seaLevel == 1)
  assert(started.t.slot[1] == 2 and started.t.slot[2] == 2 and started.t.autorunTurnDelay == 1)
  for _, line in ipairs(printed) do assert(not line:find("VoxDeorumLaunchFailure"), line) end
end

-- Every setting: world size before the city-state count, difficulty on player 0, every victory by
-- membership, and a civilization or random for every seat after the size.
do
  local calls, _, started = run([[
  majors = 4, mapSize = "WORLDSIZE_TINY", cityStates = 3, difficulty = "HANDICAP_IMMORTAL", speed = "GAMESPEED_QUICK",
  era = "ERA_CLASSICAL", climate = "CLIMATE_TROPICAL", seaLevel = "SEALEVEL_HIGH", victories = { "VICTORY_DOMINATION" },
  assignCivilizations = true, civilizations = { { seat = 1, type = "CIVILIZATION_ROME" }, { seat = 3, type = "CIVILIZATION_ENGLAND" } },
]], "{ 2, 2, 2, 2 }")
  assert(sequence(calls) == "SetRandomWorldSize(false) SetWorldSize(1) SetNumMinorCivs(3) " .. tactical .. " SetHandicap(0,6) SetGameSpeed(3) "
    .. "SetVictory(0,false) SetVictory(1,false) SetVictory(2,true) SetVictory(3,false) SetVictory(4,false) "
    .. "SetCivilization(0,-1) SetCivilization(1,30) SetCivilization(2,-1) SetCivilization(3,5)", sequence(calls))
  assert(started.game and started.t.worldSize == 1 and started.t.era == 1 and started.t.climate == 1 and started.t.seaLevel == 2)
end

-- A game block without picks still resets every seat, so a saved LastCiv cannot fill seat 0.
do
  local calls = run([[
  majors = 2, mapSize = "WORLDSIZE_DUEL", era = "ERA_ANCIENT", climate = "CLIMATE_TEMPERATE", seaLevel = "SEALEVEL_MEDIUM",
  assignCivilizations = true, civilizations = {  },
]], "{ 2, 2 }")
  assert(sequence(calls) == tactical .. " SetCivilization(0,-1) SetCivilization(1,-1)", sequence(calls))
end

-- A configured map path starts the game on the registered script, so its option defaults are found.
local basic = [[
  majors = 2, mapSize = "WORLDSIZE_DUEL", era = "ERA_ANCIENT", climate = "CLIMATE_TEMPERATE", seaLevel = "SEALEVEL_MEDIUM",
  assignCivilizations = false, civilizations = {  },
]]
local driftAlias = [[Assets\Maps\Continental_Drift.lua]]
local function startOn(mapScript, saved)
  local setting = mapScript and ("mapScript = " .. string.format("%q", mapScript) .. ",\n") or ""
  local _, _, started = run(basic .. setting, "{ 2, 2 }", saved)
  assert(started.game)
  return started
end

-- The alias desktop launches used to keep: the mod's script wins over a user copy of the same name.
-- The same holds in interactive play and autoplay.
for _, extra in ipairs({ "", "desktopAutoPlayStart = true,\n" }) do
  local _, _, started = run(basic .. extra .. [[mapScript = "Assets\\Maps\\Continental_Drift.lua",]], "{ 2, 2 }",
    { script = driftAlias })
  assert(started.map == driftMod, started.map)
  assert(started.option(11) == 3 and started.option(12) == 5)
end

-- Options already chosen under the alias survive the change of path.
local started = startOn("Assets/Maps/Continental_Drift.lua", { script = driftAlias, options = { [12] = 1 } })
assert(started.map == driftMod and started.option(11) == 3 and started.option(12) == 1)

-- Another script's options are not carried over.
started = startOn(driftAlias, { script = continents, options = { [12] = 1 } })
assert(started.map == driftMod and started.option(12) == 5)

-- An exact registered path wins over the mod's script, whichever way its slashes point.
started = startOn((driftUser:gsub("\\", "/")), { script = driftAlias })
assert(started.map == driftUser, started.map)
started = startOn("Assets/Maps/Continents.lua", { script = "Assets/Maps/Continents.lua" })
assert(started.map == continents, started.map)

-- A manual selection stays when no map is configured, and so does a path the game does not register.
started = startOn(nil, { script = driftUser, options = { [12] = 1 } })
assert(started.map == driftUser and started.option(12) == 1)
started = startOn([[Assets\Maps\Earth.Civ5Map]], { script = [[Assets\Maps\Earth.Civ5Map]] })
assert(started.map == [[Assets\Maps\Earth.Civ5Map]], started.map)

-- An original registered under the short path does not win over the mod's script with that file name,
-- and a full path still names an original, wherever the game registered it.
local highlands = [[Assets\Maps\Highlands.lua]]
local boreal = [[Assets\DLC\Expansion\Maps\Boreal.lua]]
local modFolder = [[D:\Documents\My Games\Sid Meier's Civilization 5\MODS\(2) Vox Populi\Mapscripts/]]
GameInfoFake.MapScripts = infoTable({
  { ID = 0, Type = "", FileName = continents },
  { ID = 1, Type = "", FileName = highlands },
  { ID = 2, Type = "", FileName = boreal },
  { ID = 3, Type = "", FileName = modFolder .. "Highlands.lua" },
  { ID = 4, Type = "", FileName = modFolder .. "Boreal.lua" },
})
for script, expected in pairs({
  [highlands] = modFolder .. "Highlands.lua",
  ["assets/maps/highlands.lua"] = modFolder .. "Highlands.lua",
  [ [[Assets\Maps\Boreal.lua]] ] = modFolder .. "Boreal.lua",
  [boreal] = boreal,
  [continents] = continents,
}) do
  started = startOn(script)
  assert(started.map == expected, script .. " -> " .. started.map)
end

-- The mod's script keeps its own option defaults when it replaces a registered original.
GameInfoFake.MapScriptOptions = infoTable({
  { ID = 0, Type = "", FileName = highlands, OptionID = 21, DefaultValue = 1 },
  { ID = 1, Type = "", FileName = modFolder .. "Highlands.lua", OptionID = 21, DefaultValue = 4 },
})
started = startOn(highlands, { script = highlands })
assert(started.map == modFolder .. "Highlands.lua" and started.option(21) == 4, started.option(21))

-- The person's own seat may take a civilization no computer player can.
do
  local calls = run([[
  majors = 2, mapSize = "WORLDSIZE_DUEL", era = "ERA_ANCIENT", climate = "CLIMATE_TEMPERATE", seaLevel = "SEALEVEL_MEDIUM",
  assignCivilizations = true, civilizations = { { seat = 0, type = "CIVILIZATION_HUMAN_ONLY", human = true } },
]], "{ 2, 2 }")
  assert(sequence(calls):find("SetCivilization(0,40)", 1, true), sequence(calls))
end

-- Refused settings print this launch's marker with the field and never start the game.
local refusals = {
  { [[civilizations = { { seat = 1, type = "CIVILIZATION_RMOE" } },]], "game.civilizations[1]: CIVILIZATION_RMOE is unknown" },
  { [[civilizations = { { seat = 0, type = "CIVILIZATION_MINOR" } },]], "game.civilizations[0]: CIVILIZATION_MINOR is not a playable major civilization" },
  { [[civilizations = { { seat = 1, type = "CIVILIZATION_HUMAN_ONLY" } },]], "game.civilizations[1]: CIVILIZATION_HUMAN_ONLY cannot be played by the AI" },
  { [[civilizations = { { seat = 1, type = "CIVILIZATION_LEADERLESS" } },]], "game.civilizations[1]: CIVILIZATION_LEADERLESS has no leader" },
  { [[civilizations = {  }, difficulty = "HANDICAP_MISSING",]], "game.difficulty: HANDICAP_MISSING is not in the game data" },
  { [[civilizations = {  }, victories = { "VICTORY_TIME", "VICTORY_RELIGION" },]], "game.victories: VICTORY_RELIGION is not in the game data" },
}
for _, case in ipairs(refusals) do
  local calls, printed, started = run([[
  majors = 2, mapSize = "WORLDSIZE_DUEL", era = "ERA_ANCIENT", climate = "CLIMATE_TEMPERATE", seaLevel = "SEALEVEL_MEDIUM",
  assignCivilizations = true, ]] .. case[1] .. "\n", "{ 2, 2 }")
  assert(#calls == 0, sequence(calls))
  assert(not started.t and not started.game, case[2])
  assert(printed[#printed] == "VoxDeorumLaunchFailure test-launch: " .. case[2], printed[#printed])
end

io.write("start-game-settings: ok\n")
