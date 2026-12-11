-- Run the MCP opinion script with enough game state to read two rival civilizations.
-- Run from the repository root: lua51 scripts/tests/mcp-player-opinions.lua

-- Give each civilization a distinct opinion so the test can check both directions.
local function civilization(id)
	return {
		GetTeam = function() return id end,
		IsAlive = function() return true end,
		IsMinorCiv = function() return false end,
		IsBarbarian = function() return false end,
		GetApproachTowardsUsGuess = function() return 0 end,
		GetDiplomacyEvaluation = function() return { "Planning is steady" } end,
		GetOpinionTable = function(_, other)
			return { ("%d sees %d"):format(id, other) }
		end,
	}
end

-- Supply the game globals that the production script reads.
local peace = { IsAtWar = function() return false end };
local env = setmetatable({
	firstPlayer = 0,
	secondPlayer = 1,
	Players = { [0] = civilization(0), civilization(1), civilization(2) },
	Teams = { [0] = peace, peace, peace },
	GameDefines = { MAX_MAJOR_CIVS = 3 },
	Locale = { Lookup = tostring },
}, { __index = _G });

-- A leftover secondPlayer value must not select the old two-player result.
local opinions = setfenv(assert(loadfile("mcp-server/lua/get-player-opinions.lua")), env)();
assert(opinions["0"][1][1] == "Planning is steady");
assert(opinions["1"][1][1] == "1 sees 0" and opinions["1"][2][1] == "0 sees 1");
assert(opinions["2"][1][1] == "2 sees 0" and opinions["2"][2][1] == "0 sees 2");
print("MCP player opinions returned both directions for all rivals");
