-- Run the MCP player summary script with enough game state to check where diplomat
-- points are attributed. Run from the repository root:
-- lua51 scripts/tests/mcp-player-summary.lua

-- Give every game object a default answer: predicates read as false, counters as zero.
local function unit(fields)
	local value = fields or {}
	return setmetatable(value, {
		__index = function(self, key)
			local answer
			if key:match("^Is") or key:match("^Has") or key:match("^Can") then
				answer = function() return false end
			else
				answer = function() return 0 end
			end
			rawset(self, key, answer)
			return answer
		end,
	})
end

-- Hold one city per plot so a spy's coordinates resolve to its owner.
local plots = {}
local function city(x, y, owner)
	plots[x .. "," .. y] = {
		GetPlotCity = function()
			return unit({
				GetOwner = function() return owner end,
				GetName = function() return "City" .. owner end,
			})
		end,
	}
end

city(10, 20, 1)
city(11, 21, 1)
city(12, 22, 2)
city(13, 23, 3)

-- The viewer's roster: two diplomats, a rival spy that is not a diplomat, an
-- unassigned diplomat and a diplomat at a city-state capital.
local spies = {
	{ AgentID = 1, Name = "SPY_1", Rank = "TXT_KEY_SPY_RANK_1", State = "TXT_KEY_SPY_STATE_SCHMOOZE",
		CityX = 10, CityY = 20, IsDiplomat = true, VassalDiplomatPlayer = -1, NetworkPointsStored = 500 },
	{ AgentID = 2, Name = "SPY_2", Rank = "TXT_KEY_SPY_RANK_2", State = "TXT_KEY_SPY_STATE_SCHMOOZE",
		CityX = 12, CityY = 22, IsDiplomat = true, VassalDiplomatPlayer = 2, NetworkPointsStored = 800 },
	{ AgentID = 3, Name = "SPY_3", Rank = "TXT_KEY_SPY_RANK_0", State = "TXT_KEY_SPY_STATE_SURVEILLANCE",
		CityX = 11, CityY = 21, IsDiplomat = false, VassalDiplomatPlayer = -1, NetworkPointsStored = 999 },
	{ AgentID = 4, Name = "SPY_4", Rank = "TXT_KEY_SPY_RANK_1", State = "TXT_KEY_SPY_STATE_UNASSIGNED",
		CityX = -1, CityY = -1, IsDiplomat = true, VassalDiplomatPlayer = -1, NetworkPointsStored = 700 },
	{ AgentID = 5, Name = "SPY_5", Rank = "TXT_KEY_SPY_RANK_1", State = "TXT_KEY_SPY_STATE_SCHMOOZE",
		CityX = 13, CityY = 23, IsDiplomat = true, VassalDiplomatPlayer = -1, NetworkPointsStored = 600 },
}

-- Build a player whose roster is empty unless the test supplies spies.
local function player(id, minor)
	return unit({
		IsAlive = function() return true end,
		IsEverAlive = function() return true end,
		IsMinorCiv = function() return minor end,
		GetTeam = function() return id end,
		GetCivilizationShortDescription = function() return "Civ" .. id end,
		GetEspionageSpies = function() return {} end,
		GetTradeRoutes = function() return nil end,
		GetTradeRoutesToYou = function() return nil end,
		GetBestSettlementInfo = function() return nil end,
		GetCapitalCity = function() return nil end,
	})
end

local players = { [0] = player(0), player(1), player(2), player(3, true) }
players[0].GetEspionageSpies = function() return spies end

-- Teams carry a tech count read by every summary.
local teams = setmetatable({}, {
	__index = function(self, id)
		local team = unit({ GetTeamTechs = function() return unit({ GetNumTechsKnown = function() return 0 end }) end })
		rawset(self, id, team)
		return team
	end,
})

-- Supply the game globals that the production script reads.
local registered
local env = {
	GameDefines = { MAX_MAJOR_CIVS = 3, MAX_CIV_PLAYERS = 5 },
	Players = players,
	Teams = teams,
	GameInfo = {
		Eras = {}, Technologies = {}, Religions = {},
		Resources = function() return function() return nil end end,
		PolicyBranchTypes = function() return function() return nil end end,
		Policies = function() return function() return nil end end,
	},
	Map = {
		GetPlot = function(x, y) return plots[x .. "," .. y] end,
	},
	UI = { GetNumCurrentDeals = function() return 0 end },
	Locale = { ConvertTextKey = tostring, Lookup = tostring },
	Game = {
		RegisterFunction = function(_, fn) registered = fn end,
		GetActiveLeague = function() return nil end,
		GetNumReligionsStillToFound = function() return 0 end,
		GetGameTurn = function() return 0 end,
	},
	DomainTypes = { DOMAIN_LAND = 0 },
	TradeableItems = {},
	include = function() end,
	GetActiveQuestToolTip = function() return "" end,
}
setmetatable(env, { __index = _G })

-- The bridge replaces these placeholders before it sends the script to the game.
local file = assert(io.open("mcp-server/lua/get-player-summary.lua", "r"))
local source = file:read("*a")
file:close()
source = source:gsub("%${Name}", "getPlayerSummary")
source = source:gsub("%${Arguments}", "")
local chunk = assert(loadstring(source, "get-player-summary.lua"))
setfenv(chunk, env)
assert(chunk())
assert(registered, "script did not register its function")

local summaries = registered()
local function summaryFor(id)
	for _, summary in ipairs(summaries) do
		if summary.Key == id then return summary end
	end
end

-- The viewer's points follow the city owner, not the spy's vassal marker, and the
-- non-diplomat, unassigned and city-state entries add nothing.
local viewer = assert(summaryFor(0))
local points = assert(viewer.DiplomatPoints)
assert(points.Player1 == 500, "diplomat at a major capital should record that host's points")
assert(points.Player2 == 800, "vassal diplomat should record the vassal capital's points")
assert(points.Player3 == nil, "city-state host should not enter the major player map")
assert(points.Player0 == nil, "a player's own city should not count as a rival")

-- The roster still labels the vassal diplomat and the rival spy.
local roles = {}
for _, spy in pairs(viewer.Spies) do
	roles[spy.Role] = (roles[spy.Role] or 0) + 1
end
assert(roles["Vassal Diplomat"] == 1, "a vassal diplomat should be labelled Vassal Diplomat")
assert(roles["Spy"] == 1, "a non-diplomat at a rival city should be labelled Spy")

-- A player without diplomats has no points to spend on the gates.
local rival = assert(summaryFor(1))
assert(rival.DiplomatPoints == nil, "points belong only to the player whose roster holds the diplomat")

print("MCP player summary attributed diplomat points to the capital owners")
