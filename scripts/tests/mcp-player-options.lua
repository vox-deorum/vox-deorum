-- Exercise the same Lua function with an all-player snapshot and single-player requests.
local reads = {}

-- Supply the option getters and record who was evaluated, including seat zero.
local function player(id, alive)
  return {
    IsAlive = function() return alive end,
    IsVoxStrategist = function() return false end,
    GetPossibleEconomicStrategies = function() return {} end,
    GetPossibleMilitaryStrategies = function() return {} end,
    GetPossibleTechs = function() return {} end,
    GetNextResearch = function() return -1 end,
    GetStrategistWaits = function() return {} end,
    GetPossiblePolicies = function(_, ignoreCost, rank)
      assert(ignoreCost == true and type(rank) == "boolean")
      reads[#reads + 1] = id
      return rank and { 3, 1 } or { 1, 3 }, { 2 }
    end,
    GetNextPolicy = function() return -1, -1 end,
    GetFirstTenet = function() return -1 end,
    GetLateGamePolicyTree = function() return 1 end,
  }
end

local file = assert(io.open("mcp-server/lua/get-player-options.lua"))
local script = file:read("*a")
file:close()
local collect = assert(loadstring("return function(requestedPlayerID) " .. script .. "\nend"))()
GameDefines = { MAX_MAJOR_CIVS = 4 }
Players = { [0] = player(0, true), player(1, false), player(2, true) }

local snapshot = collect()
assert(#snapshot == 2 and snapshot[1].PlayerID == 0 and snapshot[2].PlayerID == 2)
assert(snapshot[1].Policies[1] == 1 and snapshot[2].Policies[1] == 1)
assert(table.concat(reads, ",") == "0,2")

for _, id in ipairs({ 0, 2 }) do
  reads = {}
  local live = collect(id)
  assert(#reads == 1 and reads[1] == id)
  assert(#live == 1 and live[1].PlayerID == id and live[1].Policies[1] == 3)
end
assert(#collect(1) == 0 and #collect(3) == 0)
