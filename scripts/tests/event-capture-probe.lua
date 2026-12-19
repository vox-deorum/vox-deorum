-- The probe assembles these four local readers from the real MCP Lua scripts.
-- None of the usual MCP functions is replaced or invoked over the bridge.
${Readers}

local marker = "${Marker}"
local mode = "${Mode}"
local injected = false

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
Game.RegisterFunction("!CaptureGameEvent.PlayerDoneTurn", function(eventType, payload)
  if payload.PlayerID ~= 63 then return nil end
  if mode ~= "normal" and not injected then
    injected = true
    return fault()
  end
  return snapshot()
end)
return marker
