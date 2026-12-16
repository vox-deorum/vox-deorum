-- Run the MCP deal scripts without the UI global and check the gameplay deal paths:
-- current-deal report snapshots and hypothetical-offer inspection/enactment.
-- Run from the repository root: lua51 scripts/tests/mcp-deal-gameplay.lua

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

local TI = {
	TRADE_ITEM_GOLD = 0,
	TRADE_ITEM_GOLD_PER_TURN = 1,
	TRADE_ITEM_MAPS = 2,
	TRADE_ITEM_RESOURCES = 3,
	TRADE_ITEM_CITIES = 4,
	TRADE_ITEM_OPEN_BORDERS = 5,
	TRADE_ITEM_DEFENSIVE_PACT = 6,
	TRADE_ITEM_RESEARCH_AGREEMENT = 7,
	TRADE_ITEM_PEACE_TREATY = 8,
	TRADE_ITEM_THIRD_PARTY_PEACE = 9,
	TRADE_ITEM_THIRD_PARTY_WAR = 10,
	TRADE_ITEM_ALLOW_EMBASSY = 11,
	TRADE_ITEM_DECLARATION_OF_FRIENDSHIP = 12,
	TRADE_ITEM_VOTE_COMMITMENT = 13,
	TRADE_ITEM_TECHS = 14,
	TRADE_ITEM_VASSALAGE = 15,
	TRADE_ITEM_VASSALAGE_REVOKE = 16,
}

local gameTurn = 100
local promises = {}
local enactCalls = 0
local enactSucceeds = true
local blocked = {}
local untradeableReason = {}
local tradeValues = {}

-- A scratch deal that records the items added, checks configured legality and reports enactment.
local heldDeal = nil
local function newScratchDeal()
	local deal = { itemCount = 0, itemList = {} }
	function deal:ClearItems()
		self.itemCount = 0
		self.itemList = {}
		if heldDeal == self then heldDeal = nil end
	end
	function deal:GetNumItems() return self.itemCount end
	function deal:SetFromPlayer(playerID) self.fromPlayerID = playerID end
	function deal:SetToPlayer(playerID) self.toPlayerID = playerID end
	local function add(kind)
		return function(self, giver)
			self.itemCount = self.itemCount + 1
			table.insert(self.itemList, { kind = kind, giver = giver })
		end
	end
	deal.AddGoldTrade = add("gold")
	deal.AddGoldPerTurnTrade = add("goldPerTurn")
	deal.AddMapTrade = add("maps")
	deal.AddResourceTrade = add("resources")
	deal.AddCityTrade = add("cities")
	deal.AddOpenBorders = add("openBorders")
	deal.AddDefensivePact = add("defensivePact")
	deal.AddResearchAgreement = add("researchAgreement")
	deal.AddPeaceTreaty = add("peaceTreaty")
	deal.AddThirdPartyPeace = add("thirdPartyPeace")
	deal.AddThirdPartyWar = add("thirdPartyWar")
	deal.AddAllowEmbassy = add("allowEmbassy")
	deal.AddDeclarationOfFriendship = add("declarationOfFriendship")
	deal.AddVoteCommitment = add("voteCommitment")
	deal.AddTechTrade = add("techs")
	deal.AddVassalageTrade = add("vassalage")
	deal.AddRevokeVassalageTrade = add("vassalageRevoke")
	function deal:IsPossibleToTradeItem(_, _, itemType)
		return not blocked[itemType]
	end
	function deal:GetReasonsItemUntradeable(_, _, itemType)
		return untradeableReason[itemType] or ""
	end
	function deal:GetTradeItemValue(_, _, itemType)
		local value = tradeValues[itemType] or { giver = 0, receiver = 0 }
		return value.giver, value.receiver
	end
	function deal:Enact()
		enactCalls = enactCalls + 1
		return enactSucceeds
	end
	return deal
end

local function playersForDeal()
	local players = {}
	for id = 0, 3 do
		players[id] = unit({
			IsAlive = function() return true end,
			IsEverAlive = function() return true end,
			IsMinorCiv = function() return false end,
			GetTeam = function() return id end,
			GetCivilizationShortDescription = function() return "Civ" .. id end,
			GetName = function() return "Player" .. id end,
			GetEspionageSpies = function() return {} end,
			GetTradeRoutes = function() return nil end,
			GetTradeRoutesToYou = function() return nil end,
			GetBestSettlementInfo = function() return nil end,
			GetCapitalCity = function() return nil end,
			GetCivilizationShortDescriptionKey = function() return "TXT_KEY_CIV" .. id end,
			GetNameKey = function() return "TXT_KEY_PLAYER" .. id end,
			CalculateGoldRate = function() return 10 end,
			GetGold = function() return 100 end,
			GetCurrentResearch = function() return -1 end,
			GetScience = function() return 0 end,
			GetNumTurnsMilitaryPromise = function() return -1 end,
			GetNumTurnsExpansionPromise = function() return -1 end,
			GetNumTurnsBorderPromise = function() return -1 end,
			IsValidCoopWarTarget = function() return true end,
			SetPromise = function(_, promiser, promiseType, targetPlayerID, final)
				table.insert(promises, {
					promiserID = promiser, promiseType = promiseType,
					targetPlayerID = targetPlayerID, final = final,
				})
			end,
		})
		players[id].GetEspionageSpies = function() return {} end
		players[id].Cities = function() return function() return nil end end
		players[id].GetCityByID = function() return nil end
	end
	-- Player 3 is outside MAX_MAJOR_CIVS, so it represents a city-state.
	players[3].IsMinorCiv = function() return true end
	return players
end

local players = playersForDeal()
local teams = setmetatable({}, {
	__index = function(self, id)
		local team = unit({
			IsAlive = function() return true end,
			IsHasMet = function() return true end,
			IsAtWar = function() return false end,
			GetLeaderID = function() return id end,
			GetTeamTechs = function() return unit({ GetNumTechsKnown = function() return 0 end }) end,
		})
		rawset(self, id, team)
		return team
	end,
})

-- Current-deal snapshots: player 0 has a two-item expiring deal, a permanent deal with the
-- same civ, a multi-item deal with another civ, an empty deal and a city-state deal.
local currentDeals = {
	[0] = {
		{ otherPlayerID = 1, items = {
			{ itemType = TI.TRADE_ITEM_GOLD, data1 = 40, data2 = -1, finalTurn = 120, fromPlayerID = 0 },
			{ itemType = TI.TRADE_ITEM_OPEN_BORDERS, data1 = 30, data2 = -1, finalTurn = 120, fromPlayerID = 1 },
		} },
		{ otherPlayerID = 1, items = {
			{ itemType = TI.TRADE_ITEM_ALLOW_EMBASSY, data1 = 30, data2 = -1, finalTurn = 0, fromPlayerID = 1 },
		} },
		{ otherPlayerID = 2, items = {
			{ itemType = TI.TRADE_ITEM_GOLD_PER_TURN, data1 = 5, data2 = -1, finalTurn = 130, fromPlayerID = 0 },
			{ itemType = TI.TRADE_ITEM_MAPS, data1 = 30, data2 = -1, finalTurn = 130, fromPlayerID = 2 },
		} },
		{ otherPlayerID = 3, items = {
			{ itemType = TI.TRADE_ITEM_GOLD, data1 = 10, data2 = -1, finalTurn = 0, fromPlayerID = 0 },
		} },
	},
	[1] = {},
	[2] = {
		{ otherPlayerID = 0, items = {} },
	},
}

local env = {
	GameDefines = {
		MAX_MAJOR_CIVS = 3, MAX_CIV_PLAYERS = 4, MAX_CIV_TEAMS = 4,
		COOP_WAR_SOON_COUNTER = 10,
	},
	Players = players,
	Teams = teams,
	GameInfo = {
		Eras = {}, Technologies = {}, Religions = {}, Buildings = {}, Units = {},
		Resources = function()
			local rows = {
				{ ID = 0, Description = "TXT_KEY_RESOURCE_IRON", ResourceClassType = "RESOURCECLASS_RUSH", ResourceUsage = 1 },
				{ ID = 1, Description = "TXT_KEY_RESOURCE_SILK", ResourceClassType = "RESOURCECLASS_LUXURY", ResourceUsage = 2 },
				{ ID = 2, Description = "TXT_KEY_RESOURCE_WHEAT", ResourceClassType = "RESOURCECLASS_BONUS", ResourceUsage = 0 },
			}
			local index = 0
			return function()
				index = index + 1
				return rows[index]
			end
		end,
		Technologies = function() return function() return nil end end,
		PolicyBranchTypes = function() return function() return nil end end,
		Policies = function() return function() return nil end end,
		Resolutions = {},
		ResolutionDecisions = { RESOLUTION_DECISION_REPEAL = { ID = 0 } },
	},
	Map = { GetPlot = function() return nil end },
	Locale = { ConvertTextKey = tostring, Lookup = tostring },
	Game = {
		RegisterFunction = function() end,
		GetActiveLeague = function() return nil end,
		GetNumActiveLeagues = function() return 0 end,
		GetNumReligionsStillToFound = function() return 0 end,
		GetGameTurn = function() return gameTurn end,
		GetDealDuration = function() return 30 end,
		GetPeaceDuration = function() return 10 end,
		GetRelationshipDuration = function() return 50 end,
		GetMilitaryPromiseDuration = function() return 30 end,
		GetExpansionPromiseDuration = function() return 50 end,
		GetBorderPromiseDuration = function() return 20 end,
		IsOption = function() return false end,
		GetScratchDeal = function()
			if heldDeal ~= nil then return nil, "scratch deal is already in use" end
			heldDeal = newScratchDeal()
			return heldDeal
		end,
		GetCurrentDeals = function(playerID) return currentDeals[playerID] or {} end,
	},
	DomainTypes = { DOMAIN_LAND = 0 },
	TradeableItems = TI,
	CoopWarStates = { COOP_WAR_STATE_PREPARING = 1 },
	include = function(name) error("the script must not include " .. tostring(name)) end,
}
setmetatable(env, { __index = _G })
assert(env.UI == nil, "the scripts must not need the UI global")

-- Load a script the way the bridge registers it, with its placeholders replaced.
local function load(path, name, arguments)
	local file = assert(io.open(path, "r"))
	local source = file:read("*a")
	file:close()
	source = source:gsub("%${Name}", name)
	source = source:gsub("%${Arguments}", arguments)
	local chunk = assert(loadstring(source, path))
	setfenv(chunk, env)
	return chunk
end

-- get-player-summary.lua registers itself and reports the current deals it reads.
local registered = {}
env.Game.RegisterFunction = function(name, fn) registered[name] = fn end
local summaryChunk = load("mcp-server/lua/get-player-summary.lua", "getPlayerSummary", "")
assert(summaryChunk())
local readSummaries = assert(registered.getPlayerSummary)

local function summaryFor(id)
	for _, summary in ipairs(readSummaries()) do
		if summary.Key == id then return summary end
	end
end

local viewer = assert(summaryFor(0))
local deals = assert(viewer.DiplomaticDeals)

-- Expiring deal: both directions and the countdown from the first positive final turn.
local expiring = assert(deals.Civ1[1])
assert(expiring.TurnsRemaining == 20, "expiring deal should count down from finalTurn 120")
assert(#expiring.WeGive == 1 and expiring.WeGive[1] == "40 Gold", "gold is WeGive")
assert(#expiring.TheyGive == 1 and expiring.TheyGive[1] == "Open Borders", "open borders is TheyGive")

-- Permanent deal: finalTurn 0 falls through to the permanent sentinel.
local permanent = assert(deals.Civ1[2])
assert(permanent.TurnsRemaining == -1, "permanent deal should use the -1 sentinel")
assert(permanent.TheyGive[1] == "Embassy")

-- Multi-item deal: terms keep stored order and direction.
local multiple = assert(deals.Civ2[1])
assert(multiple.TurnsRemaining == 30)
assert(multiple.WeGive[1] == "5 Gold per Turn")
assert(multiple.TheyGive[1] == "World Map")
assert(deals.Civ3 == nil, "city-state deals are not reported")

-- A player with no deals and a player with an empty deal have no report.
assert(summaryFor(1).DiplomaticDeals == nil)
assert(summaryFor(2).DiplomaticDeals == nil)

-- Inspect-deal.lua is a top-level body, so wrap it as the bridge does.
local inspectSourceFile = assert(io.open("mcp-server/lua/inspect-deal.lua", "r"))
local inspectSource = inspectSourceFile:read("*a")
inspectSourceFile:close()
local wrapper = assert(loadstring(
	"return function(playerAID, playerBID, proposedItems, enact, proposedPromises)\n" ..
	inspectSource .. "\nend", "inspect-deal.lua"))
setfenv(wrapper, env)
local inspectDeal = assert(wrapper())

-- Empty menu: a clean scratch deal is acquired, both sides enumerated and the deal released.
local empty = assert(inspectDeal(1, 2, {}))
assert(empty.range["1"] and empty.range["2"], "both sides should have a range")
assert(empty.range["1"].gold.available == true)
assert(empty.range["1"].gold.max == 100)
assert(empty.items[1] == nil, "an empty proposal has no items")
assert(heldDeal == nil, "read-only inspection should release the scratch deal")

-- Proposal inspection: validity, reasons and both-direction values come from the deal.
blocked[TI.TRADE_ITEM_GOLD] = true
untradeableReason[TI.TRADE_ITEM_GOLD] = "not enough gold"
tradeValues[TI.TRADE_ITEM_GOLD] = { giver = 4, receiver = 9 }
local proposal = assert(inspectDeal(1, 2, {
	{ itemType = "GOLD", amount = 25, fromPlayerID = 1, toPlayerID = 2 },
	{ itemType = "UNKNOWN", fromPlayerID = 1 },
}))
assert(proposal.items[1].legal == false and proposal.items[1].reason == "not enough gold")
assert(proposal.items[1].valueToGiver == 4 and proposal.items[1].valueToReceiver == 9)
assert(proposal.items[2].unknown == true, "an unknown item type is reported")
assert(heldDeal == nil, "proposal inspection should release the scratch deal")

-- Valid offer: enactment runs once and promises apply after the trade items.
blocked = {}
enactCalls = 0
promises = {}
local valid = assert(inspectDeal(1, 2, {
	{ itemType = "GOLD", amount = 25, fromPlayerID = 1, toPlayerID = 2 },
}, { promises = {
	{ promiserID = 1, recipientID = 2, promiseType = "MILITARY" },
} }))
assert(valid.enacted == true)
assert(enactCalls == 1, "a valid offer enacts its trade items once")
assert(#promises == 1 and promises[1].promiseType == "MILITARY")
assert(heldDeal == nil, "enactment should release the scratch deal")

-- Failed enactment: a false Enact result refuses before promises and releases the deal.
blocked = {}
enactCalls = 0
promises = {}
enactSucceeds = false
local failedEnact = assert(inspectDeal(1, 2, {
	{ itemType = "GOLD", amount = 25, fromPlayerID = 1, toPlayerID = 2 },
}, { promises = {
	{ promiserID = 1, recipientID = 2, promiseType = "MILITARY" },
} }))
assert(failedEnact.enacted == false)
assert(enactCalls == 1, "a failed offer should attempt enactment once")
assert(#promises == 0, "a failed enactment must not apply promises")
assert(heldDeal == nil, "a failed enactment should release the scratch deal")
enactSucceeds = true

-- Rejected offer: an illegal term refuses before any write or promise.
blocked[TI.TRADE_ITEM_GOLD] = true
enactCalls = 0
promises = {}
local rejected = assert(inspectDeal(1, 2, {
	{ itemType = "GOLD", amount = 25, fromPlayerID = 1, toPlayerID = 2 },
}, { promises = {
	{ promiserID = 1, recipientID = 2, promiseType = "MILITARY" },
} }))
assert(rejected.enacted == false)
assert(#rejected.reasons >= 1)
assert(enactCalls == 0, "a rejected offer must not enact")
assert(#promises == 0, "a rejected offer must not apply promises")
assert(heldDeal == nil, "a refusal should release the scratch deal")

-- Rejected promise: an already-made promise refuses before any write.
blocked = {}
enactCalls = 0
promises = {}
players[2].GetNumTurnsMilitaryPromise = function() return 5 end
local promiseRejected = assert(inspectDeal(1, 2, {
	{ itemType = "GOLD", amount = 25, fromPlayerID = 1, toPlayerID = 2 },
}, { promises = {
	{ promiserID = 1, recipientID = 2, promiseType = "MILITARY" },
} }))
assert(promiseRejected.enacted == false)
assert(enactCalls == 0, "an invalid promise must refuse before enactment")
assert(#promises == 0)
assert(heldDeal == nil, "a promise refusal should release the scratch deal")

-- A step that raises must still release the scratch deal, so the next request can acquire again.
players[1].GetCityByID = function() error("city lookup failed") end
local raised, raiseError = pcall(inspectDeal, 1, 2, {
	{ itemType = "CITIES", cityID = 1, fromPlayerID = 1 },
})
assert(raised == false, "an erroring item should raise")
assert(tostring(raiseError):find("city lookup failed", 1, true), "the raised error should be preserved")
assert(heldDeal == nil, "a raised inspection should release the scratch deal")
players[1].GetCityByID = function() return nil end
local afterRaise = assert(inspectDeal(1, 2, {}))
assert(afterRaise.range["1"], "the next inspection should acquire a fresh scratch deal")
assert(heldDeal == nil, "the next inspection should release the scratch deal")

print("MCP deal scripts read current deals and run hypothetical offers without the UI global")
