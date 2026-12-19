-- The probe assembles these four local readers from the real MCP Lua scripts,
-- without invoking MCP's functions over the bridge. It registers under MCP's
-- capture name, replacing MCP's turn checkpoint capture, so run it only on a
-- separate test game and bridge with no normal MCP attached.
${Readers}

local marker = "${Marker}"
local mode = "${Mode}"
local injected = false
local growth = ${Growth}
local noCapture = ${NoCapture}
local counters = { Marker = marker, Post = {}, Capture = {}, Lookups = {} }

-- Build nested siblings with more than 32767 pool slots between them. A numeric
-- table with a hole also exercises the general converter's metamethod lookups.
local function growingFixture(label)
  local values = {}
  for i = 1, 40000 do values[i] = i end
  local calls = 0
  local candidate = setmetatable({ [0] = false, [2] = 22 }, {
    __index = function(_, key)
      assert(key == 1)
      calls = calls + 1
      counters.Lookups[label] = calls
      return "lookup" .. calls
    end
  })
  return { Marker = marker, Nested = { candidate, values, "tail" },
    ["!@#$%^! café" .. string.char(1)] = "!@#$%^!@#$%^! café" .. string.char(2) }
end

if growth then
  -- Only use these registrations in an isolated bridge/game without MCP.
  EventCaptureProbeCounters = counters
  Game.RegisterFunction("!PostProcessGameEvent", function(eventType, payload)
    if eventType ~= "PlayerDoneTurn" then return nil end
    local turn = Game.GetGameTurn()
    if payload.PlayerID ~= 63 then
      if counters.Small then
        if counters.Small.Turn == turn and counters.Small.PlayerID == payload.PlayerID then
          counters.Small.Calls = counters.Small.Calls + 1
        end
        return nil
      end
      counters.Small = { Turn = turn, PlayerID = payload.PlayerID, Calls = 1 }
      local values = {}
      for i = 1, 1024 do values[i] = i end
      return values, { 0, 3 }
    end
    local label = "turn" .. tostring(turn)
    counters.Post[label] = (counters.Post[label] or 0) + 1
    if not counters.RefusedTurn then
      counters.RefusedTurn = turn
      return { Text = string.rep("x", 16 * 1024 * 1024) }, { 0, 3 }
    end
    local fixture = growingFixture(label)
    fixture.Count = counters.Post[label]
    return fixture, { 0, 3 }
  end)

  -- These numbered events are emitted in one Lua execution with no hook-producing
  -- calls in between. The oversized attempt consumes exactly one ID under pcall.
  Game.BroadcastEvent("ProbeGrowthBefore", { Marker = marker }, true)
  Game.BroadcastEvent("ProbeGrowthLarge", growingFixture("broadcast"), true)
  Game.BroadcastEvent("ProbeGrowthAfter", { Marker = marker }, true)
  local ok, reason = pcall(Game.BroadcastEvent, "ProbeGrowthRefused",
    { Text = string.rep("x", 16 * 1024 * 1024) }, true)
  assert(not ok and string.find(reason, "16 MiB", 1, true), tostring(reason))
  counters.BroadcastRefused = true
  Game.BroadcastEvent("ProbeGrowthNext", { Marker = marker }, true)
  Game.BroadcastEvent("ProbeGrowthNoId", growingFixture("no-id"))
end

-- Compute independent identities and totals from game objects at capture time.
local function checks()
  local result = { Players = {}, Majors = {}, Cities = {}, Population = 0, PlayerPopulation = 0 }
  for id = 0, GameDefines.MAX_CIV_PLAYERS do
    local player = Players[id]
    if player and player:IsAlive() then
      if id < GameDefines.MAX_CIV_PLAYERS then
        table.insert(result.Players, id)
        result.PlayerPopulation = result.PlayerPopulation + player:GetTotalPopulation()
        if id < GameDefines.MAX_MAJOR_CIVS then table.insert(result.Majors, id) end
      end
      for city in player:Cities() do
        table.insert(result.Cities, { Key = city:GetID(), X = city:GetX(), Y = city:GetY() })
        result.Population = result.Population + city:GetPopulation()
      end
    end
  end
  return result
end

-- Fractions, whole numbers past 2^53 and the finite extremes, each with its exact text,
-- which must arrive unchanged. The first eight are exact on any floating-point setting.
local function numbers()
  local largest = math.ldexp(2 - math.ldexp(1, -52), 1023)
  local values = {
    -0.5, math.ldexp(1, 53), math.ldexp(1, 53) + 2, -(math.ldexp(1, 53) + 2),
    largest, -largest, math.ldexp(1, -1022), math.ldexp(1, -1074),
    0.1, 1 / 3, 2 / 3 * 100, 1e20
  }
  local result = {}
  for i, value in ipairs(values) do
    result[i] = { Value = value, Text = string.format("%.17g", value) }
  end
  return result
end

-- The representative round snapshot.
local function snapshot()
  return {
    Marker = marker,
    Turn = Game.GetGameTurn(),
    Players = readPlayers(),
    Cities = readCities(),
    Options = readOptions(),
    Victory = readVictory(),
    Checks = checks(),
    Numbers = numbers()
  }
end

-- Inject one result, then return representative data on following rounds.
local function fault()
  -- The DLL injects these failures itself when started with VOX_DEORUM_CAPTURE_FAULT.
  if mode == "allocation" or mode == "serialization" then return snapshot() end
  if mode == "fail" then error("Event capture probe failure") end
  if mode == "oversize" then return string.rep("x", 16 * 1024 * 1024) end
  if mode == "boundary" then return string.rep("x", 16 * 1024 * 1024 - 2) end
  if mode == "nil" then return nil end
  if mode == "false" then return false end
  if mode == "cycle" then local t = {}; t.self = t; return t end
  if mode == "depth" then
    local t = {}; for i = 1, 32 do t = { t } end; return t
  end
  if mode == "unsupported" then return { bad = function() end } end
  if mode == "metatable" then return setmetatable({}, {}) end
  if mode == "collision" then return { [1] = true, ["1"] = false } end
  if mode == "invalid-string" then return "bad" .. string.char(0) end
  if mode == "delimiter" then return { ["!@#$%^!"] = "!@#$%^!@#$%^! café" } end
  if mode == "pool" then
    local t = {}; for i = 1, 3000000 do t[i] = true end; return t
  end
  error("Unknown probe mode")
end

-- PlayerDoneTurn for slot 63 marks the end of the round.
if not noCapture then
Game.RegisterFunction("!CaptureGameEvent.PlayerDoneTurn", function(eventType, payload)
  if payload.PlayerID ~= 63 then return nil end
  if growth then
    local label = "turn" .. tostring(Game.GetGameTurn())
    counters.Capture[label] = (counters.Capture[label] or 0) + 1
  end
  if mode ~= "normal" and not injected then
    injected = true
    return fault()
  end
  return snapshot()
end)
end
return marker
