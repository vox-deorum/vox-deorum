-- Run the MCP city-state quest script, and the player summary script beside it, on a standalone
-- VP setup (no EUI, no Mouse, no UI includes) and check the quest records built for each
-- viewing major, the reported capability gaps, and the size of one response against the DLL's
-- JSON buffer.
-- Run from the repository root: lua51 scripts/tests/mcp-player-summary-quests.lua

-- Give every game object a default answer: predicates read as false, counters as zero.
-- Names listed in missing stay absent, as on a build without that binding.
local function unit(fields, missing)
	local value = fields or {}
	return setmetatable(value, {
		__index = function(self, key)
			if missing and missing[key] then return nil end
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

-- Number every quest type the way the DLL registers them.
local questSuffixes = {
	"ROUTE", "KILL_CAMP", "CONNECT_RESOURCE", "CONSTRUCT_WONDER", "GREAT_PERSON", "KILL_CITY_STATE",
	"FIND_PLAYER", "FIND_NATURAL_WONDER", "GIVE_GOLD", "PLEDGE_TO_PROTECT", "CONTEST_CULTURE",
	"CONTEST_FAITH", "CONTEST_TECHS", "INVEST", "BULLY_CITY_STATE", "DENOUNCE_MAJOR", "SPREAD_RELIGION",
	"TRADE_ROUTE", "WAR", "CONSTRUCT_NATIONAL_WONDER", "GIFT_SPECIFIC_UNIT", "FIND_CITY_STATE",
	"INFLUENCE", "CONTEST_TOURISM", "ARCHAEOLOGY", "CIRCUMNAVIGATION", "LIBERATION", "HORDE",
	"REBELLION", "CONTEST_ARTSY_UNITS", "CONTEST_SCIENCEY_UNITS", "EXPLORE_AREA", "BUILD_X_BUILDINGS",
	"SPY_MISSION", "SPY_ON_MAJOR", "COUP", "ACQUIRE_CITY", "FIND_CITY",
}
assert(#questSuffixes == 38)
local Q = {}
for index, suffix in ipairs(questSuffixes) do
	Q["MINOR_CIV_QUEST_" .. suffix] = index - 1
end

-- English text for the keys the script looks up; {1} and {2} take the arguments.
local texts = {
	TXT_KEY_BUILDING_PYRAMID = "Pyramids",
	TXT_KEY_RESOURCE_PORCELAIN = "Porcelain",
	TXT_KEY_CITY_STATE_QUEST_CONSTRUCT_WONDER_FORMAL = "They want you to build {1}.",
	TXT_KEY_CITY_STATE_QUEST_CONNECT_RESOURCE_FORMAL = "They want you to connect {1} to your trade network.",
	TXT_KEY_CITY_STATE_QUEST_CONTEST_CULTURE_LOSING_FORMAL = "Leader has {1} [ICON_CULTURE] Culture; you have {2}.",
	TXT_KEY_CITY_STATE_QUEST_CONTEST_CULTURE_WINNING_FORMAL = "You lead with {1} [ICON_CULTURE] Culture.",
	TXT_KEY_CITY_STATE_QUEST_TURNS_REMAINING_FORMAL = "(Turns remaining: {1})",
	TXT_KEY_DIPLO_MAJOR_CIV_DIPLO_STATE_MARRIED_TT = "[ICON_RES_MARRIAGE] You are married to this City-State.",
}
local function lookup(key, ...)
	local text = texts[key] or key
	local args = { ... }
	return (text:gsub("{(%d)}", function(n)
		local arg = args[tonumber(n)]
		return tostring(texts[arg] or arg)
	end))
end

local rewardString = "[COLOR_POSITIVE_TEXT]     Potential Quest Reward:[ENDCOLOR][NEWLINE]" ..
	"[COLOR_POSITIVE_TEXT]      [ICON_BULLET] 44[ENDCOLOR] [ICON_INFLUENCE] Influence[NEWLINE]" ..
	"[COLOR_POSITIVE_TEXT]      [ICON_BULLET] 220[ENDCOLOR] [ICON_GOLD] Gold"

-- Each city-state's quests per viewer: type -> { active, displayed, global, endTurn, data1, reward }.
-- An endTurn of nil marks an untimed quest.
local function cityState(id, questsByMajor, missing)
	local function quest(major, questType)
		return (questsByMajor[major] or {})[questType]
	end
	return unit({
		IsAlive = function() return true end,
		IsEverAlive = function() return true end,
		IsMinorCiv = function() return true end,
		GetTeam = function() return id end,
		GetName = function() return "City" .. id end,
		GetCivilizationShortDescription = function() return "City" .. id end,
		GetEspionageSpies = function() return {} end,
		GetCapitalCity = function() return nil end,
		IsMinorCivDisplayedQuestForPlayer = function(_, major, questType)
			local q = quest(major, questType)
			return q ~= nil and q.displayed ~= false
		end,
		IsGlobalQuest = function(_, questType)
			for _, quests in pairs(questsByMajor) do
				if quests[questType] then return quests[questType].global == true end
			end
			return false
		end,
		GetQuestData1 = function(_, major, questType) return quest(major, questType).data1 or -1 end,
		GetQuestData2 = function() return -1 end,
		GetQuestTurnsRemaining = function(_, major, questType, turn)
			local q = quest(major, questType)
			if not q or not q.endTurn then return -1 end
			return q.endTurn - turn
		end,
		GetRewardString = function(_, major, questType)
			return quest(major, questType).reward or ""
		end,
		GetMinorCivContestValueForPlayer = function(_, major) return major == 0 and 120 or 150 end,
		GetMinorCivContestValueForLeader = function() return 150 end,
		IsMinorCivContestLeader = function(_, major) return major == 1 end,
		IsMarried = function(_, major) return major == 0 end,
	}, missing)
end

local function major(id)
	return unit({
		IsAlive = function() return true end,
		IsEverAlive = function() return true end,
		IsMinorCiv = function() return false end,
		GetTeam = function() return id end,
		GetCivilizationShortDescription = function() return "Civ" .. id end,
		GetEspionageSpies = function() return {} end,
		GetTradeRoutes = function() return nil end,
		GetTradeRoutesToYou = function() return nil end,
		GetBestSettlementInfo = function() return nil end,
		GetCapitalCity = function() return nil end,
	})
end

local wonder = Q.MINOR_CIV_QUEST_CONSTRUCT_WONDER
local resource = Q.MINOR_CIV_QUEST_CONNECT_RESOURCE
local culture = Q.MINOR_CIV_QUEST_CONTEST_CULTURE

-- City 3: viewer 0 has a wonder quest, a culture contest and a hidden resource quest; viewer 1
-- has an untimed resource quest and leads the contest; viewer 2 has nothing.
local geneva = cityState(3, {
	[0] = {
		[wonder] = { endTurn = 105, data1 = 7, reward = rewardString },
		[culture] = { global = true, endTurn = 120 },
		[resource] = { displayed = false, endTurn = 110, data1 = 4 },
	},
	[1] = {
		[resource] = { data1 = 4 },
		[culture] = { global = true, endTurn = 120 },
	},
})

-- City 4 runs on a build without the reward and notice bindings.
local zurich = cityState(4, { [2] = { [wonder] = { endTurn = 103, data1 = 7, reward = rewardString } } },
	{ GetRewardString = true, IsMarried = true })
zurich.GetRewardString = nil
zurich.IsMarried = nil

local players = { [0] = major(0), major(1), major(2), geneva, zurich }

local teams = setmetatable({}, {
	__index = function(self, id)
		local team = unit({ GetTeamTechs = function() return unit({ GetNumTechsKnown = function() return 0 end }) end })
		rawset(self, id, team)
		return team
	end,
})

-- Supply only the game globals; Mouse, EUI and the UI helpers are deliberately absent.
local registered = {}
local gameTurn = 100
local env = {
	GameDefines = { MAX_MAJOR_CIVS = 3, MAX_CIV_PLAYERS = 5 },
	Players = players,
	Teams = teams,
	MinorCivQuestTypes = Q,
	GameInfo = {
		Eras = {}, Technologies = {}, Religions = {},
		Buildings = { [7] = { Description = "TXT_KEY_BUILDING_PYRAMID" } },
		Resources = setmetatable({ [4] = { Description = "TXT_KEY_RESOURCE_PORCELAIN" } }, {
			__call = function() return function() return nil end end,
		}),
		PolicyBranchTypes = function() return function() return nil end end,
		Policies = function() return function() return nil end end,
	},
	Map = { GetPlot = function() return nil end },
	UI = { GetNumCurrentDeals = function() return 0 end },
	Locale = { ConvertTextKey = lookup, Lookup = lookup },
	Game = {
		RegisterFunction = function(name, fn) registered[name] = fn end,
		GetActiveLeague = function() return nil end,
		GetNumReligionsStillToFound = function() return 0 end,
		GetGameTurn = function() return gameTurn end,
	},
	DomainTypes = { DOMAIN_LAND = 0 },
	TradeableItems = {},
	include = function(name) error("the script must not include " .. tostring(name)) end,
}
setmetatable(env, { __index = _G })
assert(env.Mouse == nil and env.EUI == nil)

-- Load a script the way the bridge registers it, with its placeholders replaced.
local function load(path, name, arguments)
	local file = assert(io.open(path, "r"))
	local source = file:read("*a")
	file:close()
	source = source:gsub("%${Name}", name)
	source = source:gsub("%${Arguments}", arguments)
	local chunk = assert(loadstring(source, path))
	setfenv(chunk, env)
	assert(chunk())
	return assert(registered[name], path .. " did not register its function")
end
local readQuests = load("mcp-server/lua/get-city-state-quests.lua", "getCityStateQuests", "minorID")
local readSummaries = load("mcp-server/lua/get-player-summary.lua", "getPlayerSummary", "")

-- Return the problems a reply reports, joined for matching.
local function problems(reply)
	return table.concat(reply.Problems, "\n")
end

-- The summary no longer carries quests; they come from one call per city-state.
for _, summary in ipairs(readSummaries()) do
	assert(summary.Quests == nil, "the summary should not carry quests")
end
assert(readQuests(0) == nil, "a major civilization has no city-state quests")

local reply = assert(readQuests(3))
assert(#reply.Problems == 0, problems(reply))
local quests = reply.Quests
assert(quests.Version == 1)

-- Viewer 0: the global contest comes first, then the wonder; the hidden quest is left out.
local first = assert(quests.Player0)
assert(#first == 3, "viewer 0 should see two quests and one notice, got " .. #first)
local contest, build, married = first[1], first[2], first[3]
assert(contest.Type == "MINOR_CIV_QUEST_CONTEST_CULTURE" and contest.Scope == "Global")
assert(contest.Progress.Score == 120 and contest.Progress.LeaderScore == 150 and contest.Progress.IsLeader == false)
assert(contest.Description == "Leader has 150 Culture; you have 120.", contest.Description)
assert(contest.TurnsRemaining == 21 and contest.EndTurn == 120)
assert(contest.Rewards == nil)

assert(build.Type == "MINOR_CIV_QUEST_CONSTRUCT_WONDER" and build.Scope == "Personal")
assert(build.Target.Kind == "Building" and build.Target.ID == 7 and build.Target.Name == "Pyramids")
assert(build.TurnsRemaining == 6 and build.EndTurn == 105, "countdown uses the turn before the current one")
assert(build.Rewards[1] == "44 Influence" and build.Rewards[2] == "220 Gold" and #build.Rewards == 2)
assert(build.Description == "They want you to build Pyramids.")
assert(build.Text == "They want you to build Pyramids. (Turns remaining: 6)\nPotential Quest Reward:\n44 Influence\n220 Gold", build.Text)

assert(married.Type == "NOTICE_MARRIED" and married.Scope == "Event" and married.TurnsRemaining == nil)
assert(married.Text == "You are married to this City-State.")

-- Viewer 1 sees the same city-state differently: leads the contest, has an untimed resource quest.
local second = assert(quests.Player1)
assert(#second == 2)
assert(second[1].Progress.IsLeader == true and second[1].Description == "You lead with 150 Culture.")
local connect = second[2]
assert(connect.Type == "MINOR_CIV_QUEST_CONNECT_RESOURCE" and connect.Target.Name == "Porcelain")
assert(connect.TurnsRemaining == nil and connect.EndTurn == nil and connect.Rewards == nil)
assert(connect.Text == "They want you to connect Porcelain to your trade network.")

-- Viewer 2 has no quests here: an empty list, not a missing seat.
assert(type(quests.Player2) == "table" and next(quests.Player2) == nil)

-- The next turn the same quest counts down from 6 to 5 and keeps its engine end turn.
gameTurn = 101
local nextBuild = readQuests(3).Quests.Player0[2]
assert(nextBuild.Type == "MINOR_CIV_QUEST_CONSTRUCT_WONDER")
assert(nextBuild.TurnsRemaining == 5 and nextBuild.EndTurn == 105, "the end turn stays put as the countdown ticks")
assert(nextBuild.Text:find("(Turns remaining: 5)", 1, true))
gameTurn = 100

-- Missing optional bindings drop only the reward and notice information.
local other = assert(readQuests(4)).Quests
assert(next(other.Player0) == nil and next(other.Player1) == nil)
assert(#other.Player2 == 1 and other.Player2[1].EndTurn == 103 and other.Player2[1].Rewards == nil)
assert(other.Player2[1].Text == "They want you to build Pyramids. (Turns remaining: 4)")

-- Every quest type builds a record with the expected target kind and a description.
local targetKinds = {
	CONSTRUCT_WONDER = "Building", CONSTRUCT_NATIONAL_WONDER = "Building", BUILD_X_BUILDINGS = "Building",
	CONNECT_RESOURCE = "Resource", GREAT_PERSON = "Unit", GIFT_SPECIFIC_UNIT = "Unit",
	KILL_CITY_STATE = "Player", FIND_CITY_STATE = "Player", SPY_ON_MAJOR = "Player", COUP = "Player",
	FIND_PLAYER = "Player", GIVE_GOLD = "Player", PLEDGE_TO_PROTECT = "Player", BULLY_CITY_STATE = "Player",
	DENOUNCE_MAJOR = "Player", WAR = "Player", FIND_CITY = "City", LIBERATION = "City", ACQUIRE_CITY = "City",
	SPREAD_RELIGION = "Religion", SPY_MISSION = "SpyMission",
}
players[1].GetNameKey = function() return "TXT_KEY_CIV1_NAME" end
players[1].GetCivilizationShortDescriptionKey = function() return "TXT_KEY_CIV1_SHORT" end
env.GameInfo.Buildings[1] = { Description = "TXT_KEY_BUILDING_LIBRARY" }
env.GameInfo.Units = { [1] = { Description = "TXT_KEY_UNIT_MERCHANT" } }
env.GameInfo.Resources[1] = { Description = "TXT_KEY_RESOURCE_SILK" }
env.Game.GetReligionName = function() return "Buddhism" end
-- Give a probe city-state every lookup the quest types need.
local function probeCityState(id, questsByMajor)
	local probe = cityState(id, questsByMajor)
	probe.GetTargetCityString = function() return "TXT_KEY_CITY_ROME" end
	probe.GetQuestSpyMissionString = function() return "TXT_KEY_SPY_MISSION_STEAL" end
	probe.IsMarried = function() return false end
	return probe
end
for _, suffix in ipairs(questSuffixes) do
	local questType = Q["MINOR_CIV_QUEST_" .. suffix]
	players[4] = probeCityState(4, { [0] = { [questType] = { endTurn = 130, data1 = 1 } } })
	local seat = readQuests(4).Quests.Player0
	assert(seat and #seat == 1, suffix .. " should build one record")
	local record = seat[1]
	assert(record.Type == "MINOR_CIV_QUEST_" .. suffix and record.EndTurn == 130, suffix)
	assert(type(record.Description) == "string" and record.Description ~= "", suffix .. " needs a description")
	assert((record.Target and record.Target.Kind) == targetKinds[suffix], suffix .. " target kind")
end
players[4] = zurich

-- A failing required binding omits only the seats that need it, and says why.
local isGlobalQuest = geneva.IsGlobalQuest
geneva.IsGlobalQuest = function() error("IsGlobalQuest is not registered", 0) end
reply = readQuests(3)
assert(reply.Quests.Version == 1 and reply.Quests.Player0 == nil and reply.Quests.Player1 == nil)
assert(type(reply.Quests.Player2) == "table" and next(reply.Quests.Player2) == nil)
assert(problems(reply):find("Player0: IsGlobalQuest is not registered", 1, true), problems(reply))
geneva.IsGlobalQuest = isGlobalQuest

-- A visibility answer that is not true or false leaves every seat unknown, not empty.
local isDisplayed = geneva.IsMinorCivDisplayedQuestForPlayer
geneva.IsMinorCivDisplayedQuestForPlayer = function() return nil end
reply = readQuests(3)
assert(reply.Quests.Player0 == nil and reply.Quests.Player1 == nil and reply.Quests.Player2 == nil)
assert(problems(reply):find("Player2: IsMinorCivDisplayedQuestForPlayer returned nil", 1, true), problems(reply))
-- (The stub would answer a nil field with a default, so false stands in for a missing binding.)
geneva.IsMinorCivDisplayedQuestForPlayer = false
reply = readQuests(3)
assert(reply.Quests.Player2 == nil)
assert(problems(reply):find("IsMinorCivDisplayedQuestForPlayer is not available", 1, true), problems(reply))
geneva.IsMinorCivDisplayedQuestForPlayer = isDisplayed

-- Without a usable quest enumeration no seat can be established, and the gap is reported.
env.MinorCivQuestTypes = nil
reply = readQuests(3)
assert(reply.Quests.Version == 1 and next(reply.Quests, next(reply.Quests)) == nil and reply.Quests.Player2 == nil)
assert(problems(reply) == "MinorCivQuestTypes is not available", problems(reply))
env.MinorCivQuestTypes = { MINOR_CIV_QUEST_SOMETHING_ELSE = 1 }
reply = readQuests(3)
assert(reply.Quests.Player0 == nil and reply.Quests.Player2 == nil)
assert(problems(reply) == "MinorCivQuestTypes defines none of the known quest types", problems(reply))
-- A build missing some quest types still reads the others and names the missing ones.
local partial = {}
for name, value in pairs(Q) do partial[name] = value end
partial.MINOR_CIV_QUEST_COUP = nil
env.MinorCivQuestTypes = partial
reply = readQuests(3)
assert(#reply.Quests.Player0 == 3 and type(reply.Quests.Player2) == "table")
assert(problems(reply) == "MinorCivQuestTypes lacks COUP", problems(reply))
env.MinorCivQuestTypes = Q

-- The summary's other fields still come back while quests are unavailable.
env.MinorCivQuestTypes = nil
local summaryKeys = {}
for _, summary in ipairs(readSummaries()) do summaryKeys[summary.Key] = summary.Population end
assert(summaryKeys[0] == 0 and summaryKeys[3] == 0 and summaryKeys[4] == 0)
env.MinorCivQuestTypes = Q

-- Size: one reply must fit the DLL's 524,288-byte ArduinoJson response buffer, which drops
-- members silently once full. ArduinoJson 6.20 spends one slot per value and links Lua's
-- strings and string keys instead of copying them, so the memory used is the slot count times
-- the slot size: 16 bytes in the 32-bit desktop DLL, 24 in a 64-bit build. Check the larger.
local capacity = 524288
local function jsonSlots(value)
	if type(value) ~= "table" then return 1 end
	local slots = 1
	for _, item in pairs(value) do slots = slots + jsonSlots(item) end
	return slots
end

-- The largest roster: 22 majors and the last city-state slot (ID 62). Every viewer sees
-- every quest type at once with rewards, plus every event and notice, far beyond a real game.
env.GameDefines = { MAX_MAJOR_CIVS = 22, MAX_CIV_PLAYERS = 63 }
local everything = {}
for _, questType in pairs(Q) do
	everything[questType] = { endTurn = 400, data1 = 1, global = questType % 3 == 0, reward = rewardString }
end
local all = {}
for id = 0, 21 do
	players[id] = players[id] or major(id)
	players[id].GetNameKey = players[1].GetNameKey
	players[id].GetCivilizationShortDescriptionKey = players[1].GetCivilizationShortDescriptionKey
	all[id] = everything
end
local last = probeCityState(62, all)
last.IsMarried = function() return true end
last.IsQuestInfluenceDisabled = function() return true end
last.IsThreateningBarbariansEventActiveForPlayer = function() return true end
last.IsProxyWarActiveForMajor = function() return true end
players[62] = last
gameTurn = 300
reply = readQuests(62)
assert(#reply.Problems == 0, problems(reply))
assert(#reply.Quests.Player21 == 42 and reply.Quests.Player21[1].Rewards[2] == "220 Gold")
-- The response wraps the result with its type, id and success fields.
local response = { type = "lua_response", id = "00000000-0000-0000-0000-000000000000", success = true, result = reply }
local slots = jsonSlots(response)
print(string.format("Largest quest reply: %d slots, %d bytes at 16 per slot, %d bytes at 24 (buffer %d)",
	slots, slots * 16, slots * 24, capacity))
local used = slots * 24
assert(used < capacity, "one city-state's quest reply must fit the DLL's JSON buffer")

print("MCP city-state quest records built without UI helpers")
