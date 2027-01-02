-- Extract player summary information from the game
-- Returns summary data with relative visibility between all players

-- Helper function to get civilization name with city-state prefix if applicable
local function getCivName(player)
  local civName = player:GetCivilizationShortDescription()
  if player:IsMinorCiv() then
    return "City-State " .. civName
  end
  return civName
end

-- Helper function to convert proximity value to readable string
local function getProximityString(proximityValue)
  if proximityValue == 0 then
    return "Distant"
  elseif proximityValue == 1 then
    return "Far"
  elseif proximityValue == 2 then
    return "Close"
  elseif proximityValue == 3 then
    return "Neighbors"
  else
    return "Unknown"
  end
end

-- Helper function to determine spy role
local function getSpyRole(spy, playerID)
  if spy.IsDiplomat then
    if spy.VassalDiplomatPlayer >= 0 then
      return "Vassal Diplomat"
    else
      return "Diplomat"
    end
  end

  -- Check if spy is in own city (counterspy)
  if spy.CityX and spy.CityY and spy.CityX >= 0 and spy.CityY >= 0 then
    local plot = Map.GetPlot(spy.CityX, spy.CityY)
    if plot then
      local city = plot:GetPlotCity()
      if city and city:GetOwner() == playerID then
        return "Counterspy"
      end
    end
  end

  return "Spy"
end

-- Helper function to calculate visibility between two players
local function getVisibility(fromPlayerID, toPlayerID)
  if fromPlayerID == toPlayerID then
    return 2  -- Self
  end

  local fromPlayer = Players[fromPlayerID]
  local toPlayer = Players[toPlayerID]

  if not fromPlayer or not toPlayer then
    return 0
  end

  local fromTeamID = fromPlayer:GetTeam()
  local toTeamID = toPlayer:GetTeam()

  if fromTeamID == toTeamID then
    return 2  -- Team member
  elseif Teams[fromTeamID]:IsHasMet(toTeamID) then
    return 1  -- Met
  else
    return 0  -- Not met
  end
end

-- Helper function to format a single deal item as a readable string
local function formatDealItem(itemType, data1, data2, fromPlayer, toPlayer)
  if itemType == TradeableItems.TRADE_ITEM_GOLD then
    return string.format("%d Gold", data1)

  elseif itemType == TradeableItems.TRADE_ITEM_GOLD_PER_TURN then
    return string.format("%d Gold per Turn", data1)

  elseif itemType == TradeableItems.TRADE_ITEM_MAPS then
    return "World Map"

  elseif itemType == TradeableItems.TRADE_ITEM_RESOURCES then
    local resource = GameInfo.Resources[data1]
    if resource then
      local resourceName = Locale.ConvertTextKey(resource.Description)
      return string.format("%d %s", data2, resourceName)
    end
    return string.format("%d Resource (ID: %d)", data2, data1)

  elseif itemType == TradeableItems.TRADE_ITEM_CITIES then
    local plot = Map.GetPlot(data1, data2)
    if plot then
      local city = plot:GetPlotCity()
      if city then
        return string.format("City of %s", city:GetName())
      end
    end
    return string.format("City at (%d, %d)", data1, data2)

  elseif itemType == TradeableItems.TRADE_ITEM_OPEN_BORDERS then
    return "Open Borders"

  elseif itemType == TradeableItems.TRADE_ITEM_DEFENSIVE_PACT then
    return "Defensive Pact"

  elseif itemType == TradeableItems.TRADE_ITEM_RESEARCH_AGREEMENT then
    local cost = Game.GetResearchAgreementCost(fromPlayer, toPlayer)
    return string.format("Research Agreement (%d Gold)", cost)

  elseif itemType == TradeableItems.TRADE_ITEM_PEACE_TREATY then
    return "Peace Treaty"

  elseif itemType == TradeableItems.TRADE_ITEM_THIRD_PARTY_PEACE or itemType == TradeableItems.TRADE_ITEM_THIRD_PARTY_WAR then
    local teamName = "Unknown"
    if data1 and Teams[data1] then
      local team = Teams[data1]
      local leaderID = team:GetLeaderID()
      if leaderID >= 0 then
        local leader = Players[leaderID]
        if leader then
          teamName = getCivName(leader)
        end
      end
    end
    local format = itemType == TradeableItems.TRADE_ITEM_THIRD_PARTY_PEACE and "Make Peace with %s" or "Declare War on %s"
    return string.format(format, teamName)

  elseif itemType == TradeableItems.TRADE_ITEM_ALLOW_EMBASSY then
    return "Embassy"

  elseif itemType == TradeableItems.TRADE_ITEM_DECLARATION_OF_FRIENDSHIP then
    return "Declaration of Friendship"

  elseif itemType == TradeableItems.TRADE_ITEM_VOTE_COMMITMENT then
    return "Vote Commitment (World Congress)"

  elseif itemType == TradeableItems.TRADE_ITEM_TECHS then
    local tech = GameInfo.Technologies[data1]
    if tech then
      local techName = Locale.ConvertTextKey(tech.Description)
      return string.format("Technology: %s", techName)
    end
    return string.format("Technology (ID: %d)", data1)

  elseif itemType == TradeableItems.TRADE_ITEM_VASSALAGE then
    return "Vassalage"

  elseif itemType == TradeableItems.TRADE_ITEM_VASSALAGE_REVOKE then
    return "End Vassalage"

  else
    return string.format("Unknown Item (Type: %d)", itemType or -1)
  end
end

-- Add trade routes to the supplied table using their city and civilization names.
local function addTradeRoutes(destination, routes)
  if not routes then return end
  for _, route in ipairs(routes) do
    local fromCityName = route.FromCityName or "Unknown"
    local toCityName = route.ToCityName or "Unknown"
    local fromCivName = "Unknown"
    local toCivName = "Unknown"

    if route.FromID and Players[route.FromID] then
      fromCivName = getCivName(Players[route.FromID])
    end
    if route.ToID and Players[route.ToID] then
      toCivName = getCivName(Players[route.ToID])
    end

    local routeKey = string.format("%s (%s) => %s (%s)", fromCityName, fromCivName, toCityName, toCivName)
    destination[routeKey] = {
      TurnsLeft = route.TurnsLeft,
      Domain = route.Domain == DomainTypes.DOMAIN_LAND and "Land" or "Sea",
      FromGold = route.FromGPT > 0 and route.FromGPT / 100 or -1,
      ToGold = route.ToGPT > 0 and route.ToGPT / 100 or -1,
      ToFood = route.ToFood > 0 and route.ToFood / 100 or -1,
      ToProduction = route.ToProduction > 0 and route.ToProduction / 100 or -1,
      FromScience = route.FromScience > 0 and route.FromScience / 100 or -1,
      ToScience = route.ToScience > 0 and route.ToScience / 100 or -1,
      FromCulture = route.FromCulture > 0 and route.FromCulture / 100 or -1,
      ToCulture = route.ToCulture > 0 and route.ToCulture / 100 or -1,
    }
  end
end

-- City-state quests, read straight from the game's player bindings so the script loads no UI
-- library (the EUI status helper needs EUI globals, and the VP one reads the active player
-- instead of the viewer it is given).

-- Quest types in the order the city-state screen lists them. Copied from CityStateStatusHelper.
local questDisplayOrder = {
  "CONTEST_CULTURE", "CONTEST_ARTSY_UNITS", "CONTEST_SCIENCEY_UNITS", "CONTEST_FAITH", "CONTEST_TECHS",
  "INVEST", "CONTEST_TOURISM", "INFLUENCE", "KILL_CAMP", "HORDE", "REBELLION",
  "GIVE_GOLD", "PLEDGE_TO_PROTECT", "DENOUNCE_MAJOR", "WAR", "LIBERATION",
  "EXPLORE_AREA", "BUILD_X_BUILDINGS", "SPY_MISSION", "SPY_ON_MAJOR", "COUP", "ACQUIRE_CITY",
  "TRADE_ROUTE", "SPREAD_RELIGION", "BULLY_CITY_STATE", "FIND_NATURAL_WONDER", "FIND_PLAYER",
  "FIND_CITY", "KILL_CITY_STATE", "FIND_CITY_STATE", "GREAT_PERSON", "CONSTRUCT_WONDER",
  "CONNECT_RESOURCE", "ROUTE", "CONSTRUCT_NATIONAL_WONDER", "GIFT_SPECIFIC_UNIT",
  "ARCHAEOLOGY", "CIRCUMNAVIGATION",
}

-- Remove UI markup ([ICON_*], [COLOR_*], [NEWLINE] and so on) and extra spaces from one line.
local function plainText(text)
  if type(text) ~= "string" then return nil end
  text = text:gsub("%[[^%]]*%]", " "):gsub("%s+", " "):gsub("^ ", ""):gsub(" $", "")
  if text == "" then return nil end
  return text
end

-- Call an optional player binding; returns nil when the binding is missing or fails.
local function tryCall(object, method, ...)
  local fn = object[method]
  if type(fn) ~= "function" then return nil end
  local ok, result = pcall(fn, object, ...)
  if ok then return result end
  return nil
end

-- Target resolvers: each returns the quest's Target and the argument its formal text expects.
-- Resolve a database row (building, resource or unit) by ID.
local function databaseTarget(kind, rows, id)
  local row = rows[id]
  return { Kind = kind, Name = Locale.Lookup(row.Description) }, row.Description
end
-- Resolve a player by its own name, as city-state quests name other city-states.
local function playerNameTarget(id)
  local key = Players[id]:GetNameKey()
  return { Kind = "Player", Name = Locale.Lookup(key) }, key
end
-- Resolve a major player by its civilization's short name, such as "Egypt".
local function civilizationTarget(id)
  local key = Players[id]:GetCivilizationShortDescriptionKey()
  return { Kind = "Player", Name = Locale.Lookup(key) }, key
end
-- Resolve the city a quest names, as the city-state reports it to this viewer.
local function cityTarget(q)
  local key = q.minor:GetTargetCityString(q.major, q.type)
  return { Kind = "City", Name = Locale.Lookup(key) }, key
end

-- Contest quests describe the viewer's score, and the leader's score when the viewer trails.
local function contestQuest(suffix)
  return function(q)
    local score = q.minor:GetMinorCivContestValueForPlayer(q.major, q.type)
    if q.minor:IsMinorCivContestLeader(q.major, q.type) then
      return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_CONTEST_" .. suffix .. "_WINNING_FORMAL", score)
    end
    local leaderScore = q.minor:GetMinorCivContestValueForLeader(q.type)
    return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_CONTEST_" .. suffix .. "_LOSING_FORMAL", leaderScore, score)
  end
end

-- A quest whose formal text takes one resolved target.
local function targetQuest(resolve)
  return function(q, suffix)
    local target, argument = resolve(q)
    q.target = target
    return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_" .. suffix .. "_FORMAL", argument)
  end
end

-- A quest whose formal text takes no argument.
local function plainQuest(q, suffix)
  return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_" .. suffix .. "_FORMAL")
end

-- Each quest type's description, filling q.target where the type has one.
-- Mirrors QuestString in the VP EUI CityStateStatusHelper.
local questDescriptions = {
  CONSTRUCT_WONDER = targetQuest(function(q) return databaseTarget("Building", GameInfo.Buildings, q.data1) end),
  CONSTRUCT_NATIONAL_WONDER = targetQuest(function(q) return databaseTarget("Building", GameInfo.Buildings, q.data1) end),
  CONNECT_RESOURCE = targetQuest(function(q) return databaseTarget("Resource", GameInfo.Resources, q.data1) end),
  GREAT_PERSON = targetQuest(function(q) return databaseTarget("Unit", GameInfo.Units, q.data1) end),
  KILL_CITY_STATE = targetQuest(function(q) return playerNameTarget(q.data1) end),
  FIND_CITY_STATE = targetQuest(function(q) return playerNameTarget(q.data1) end),
  COUP = targetQuest(function(q) return playerNameTarget(q.data1) end),
  FIND_PLAYER = targetQuest(function(q) return civilizationTarget(q.data1) end),
  GIVE_GOLD = targetQuest(function(q) return civilizationTarget(q.data1) end),
  PLEDGE_TO_PROTECT = targetQuest(function(q) return civilizationTarget(q.data1) end),
  BULLY_CITY_STATE = targetQuest(function(q) return civilizationTarget(q.data1) end),
  DENOUNCE_MAJOR = targetQuest(function(q) return civilizationTarget(q.data1) end),
  WAR = targetQuest(function(q) return civilizationTarget(q.data1) end),
  FIND_CITY = targetQuest(cityTarget),
  LIBERATION = targetQuest(cityTarget),
  ACQUIRE_CITY = targetQuest(cityTarget),
  SPREAD_RELIGION = targetQuest(function(q)
    local name = Game.GetReligionName(q.data1)
    return { Kind = "Religion", Name = plainText(name) }, name
  end),
  SPY_MISSION = targetQuest(function(q)
    local mission = q.minor:GetQuestSpyMissionString(q.major, q.type)
    return { Kind = "SpyMission", Name = plainText(Locale.Lookup(mission)) }, mission
  end),
  GIFT_SPECIFIC_UNIT = function(q)
    local target, argument = databaseTarget("Unit", GameInfo.Units, q.data1)
    q.target = target
    return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_GIFT_SPECIFIC_UNIT_FORMAL", argument, q.data2)
  end,
  BUILD_X_BUILDINGS = function(q)
    local target, argument = databaseTarget("Building", GameInfo.Buildings, q.data1)
    q.target = target
    local remaining = q.minor:GetXQuestBuildingRemaining(q.major, q.type, q.data1)
    return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_BUILD_X_BUILDINGS_FORMAL", argument, remaining)
  end,
  SPY_ON_MAJOR = function(q)
    local target, argument = playerNameTarget(q.data1)
    q.target = target
    local remaining = q.minor:QuestSpyActionsRemaining(q.major, q.type)
    return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_SPY_ON_MAJOR_FORMAL", argument, remaining)
  end,
  EXPLORE_AREA = function(q)
    local percent = q.minor:GetExplorePercent(q.major, q.type)
    return Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_EXPLORE_AREA_FORMAL", percent)
  end,
  CONTEST_CULTURE = contestQuest("CULTURE"),
  CONTEST_FAITH = contestQuest("FAITH"),
  CONTEST_TECHS = contestQuest("TECHS"),
  CONTEST_TOURISM = contestQuest("TOURISM"),
  CONTEST_ARTSY_UNITS = contestQuest("ARTSY_UNITS"),
  CONTEST_SCIENCEY_UNITS = contestQuest("SCIENCEY_UNITS"),
  ROUTE = plainQuest, KILL_CAMP = plainQuest, FIND_NATURAL_WONDER = plainQuest, INVEST = plainQuest,
  TRADE_ROUTE = plainQuest, INFLUENCE = plainQuest, ARCHAEOLOGY = plainQuest,
  CIRCUMNAVIGATION = plainQuest, HORDE = plainQuest, REBELLION = plainQuest,
}

-- Split the DLL's reward string into its heading and one plain line per reward.
local function questRewards(rewardString)
  if type(rewardString) ~= "string" or rewardString == "" then return nil, nil end
  local heading, rewards = nil, {}
  for segment in (rewardString .. "[NEWLINE]"):gmatch("(.-)%[NEWLINE%]") do
    local line = plainText(segment)
    if heading == nil then
      heading = line or false
    elseif line then
      table.insert(rewards, line)
    end
  end
  if #rewards == 0 then return nil, nil end
  return rewards, heading or nil
end

-- Build one displayed quest's entry: Type, Text, and EndTurn, Rewards and Target when present.
-- Raises an error when a required input is missing.
local function questEntry(minor, majorID, questType, suffix, turn)
  local q = {
    minor = minor, major = majorID, type = questType,
    data1 = minor:GetQuestData1(majorID, questType),
    data2 = minor:GetQuestData2(majorID, questType),
  }
  local text = plainText(questDescriptions[suffix](q, suffix))
  assert(text, "quest description missing")
  local entry = { Type = "MINOR_CIV_QUEST_" .. suffix, Target = q.target }

  -- The status helper asks with the turn before the current one, since quests begin on the
  -- city-state's turn; the quest's engine end turn is that turn plus the countdown.
  local remaining = minor:GetQuestTurnsRemaining(majorID, questType, turn - 1)
  assert(type(remaining) == "number", "quest timer missing")
  if remaining >= 0 then
    entry.EndTurn = turn - 1 + remaining
    local countdown = plainText(Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_TURNS_REMAINING_FORMAL", remaining))
    if countdown then text = text .. " " .. countdown end
  end

  -- Rewards are optional: a missing binding leaves them out.
  local rewards, heading = questRewards(tryCall(minor, "GetRewardString", majorID, questType))
  if rewards then
    entry.Rewards = rewards
    if heading then text = text .. "\n" .. heading end
    text = text .. "\n" .. table.concat(rewards, "\n")
  end

  entry.Text = text
  return entry
end

-- Add an untimed event or notice entry, as the city-state screen lists under other information.
local function addEvent(entries, eventType, text)
  text = plainText(text)
  if text then table.insert(entries, { Type = eventType, Text = text }) end
end

-- Call a required binding that must answer true or false; raise an error otherwise, so a
-- build that lacks it leaves the seat unknown instead of reading as "no quest".
local function askBoolean(object, method, ...)
  local fn = object[method]
  if type(fn) ~= "function" then error(method .. " is not available", 0) end
  local answer = fn(object, ...)
  if type(answer) ~= "boolean" then error(method .. " returned " .. tostring(answer), 0) end
  return answer
end

-- Resolve the quest types this build defines, in display order; nil when none are known, so
-- every seat stays unknown instead of reading as "no quests".
local function questTypeList()
  if type(MinorCivQuestTypes) ~= "table" then return nil end
  local list = {}
  for _, suffix in ipairs(questDisplayOrder) do
    local questType = MinorCivQuestTypes["MINOR_CIV_QUEST_" .. suffix]
    if type(questType) == "number" then
      table.insert(list, { suffix = suffix, type = questType })
    end
  end
  if #list == 0 then return nil end
  return list
end

-- List the entries one major's city-state screen shows for this city-state: global quests,
-- then personal quests, then events and notices. Returns nil when the list cannot be read,
-- so the seat stays absent (unknown).
local function readQuests(minor, majorID, questTypes, turn)
  local ok, result = pcall(function()
    local entries, personal = {}, {}
    for _, quest in ipairs(questTypes) do
      if askBoolean(minor, "IsMinorCivDisplayedQuestForPlayer", majorID, quest.type) then
        local entry = questEntry(minor, majorID, quest.type, quest.suffix, turn)
        if askBoolean(minor, "IsGlobalQuest", quest.type) then
          table.insert(entries, entry)
        else
          table.insert(personal, entry)
        end
      end
    end
    for _, entry in ipairs(personal) do table.insert(entries, entry) end

    -- Events and notices are optional: a missing binding leaves that entry out.
    if tryCall(minor, "IsThreateningBarbariansEventActiveForPlayer", majorID) then
      addEvent(entries, "EVENT_THREATENING_BARBARIANS", Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_INVADING_BARBS_FORMAL"))
    end
    if tryCall(minor, "IsProxyWarActiveForMajor", majorID) then
      addEvent(entries, "EVENT_PROXY_WAR", Locale.Lookup("TXT_KEY_CITY_STATE_QUEST_GIFT_UNIT_FORMAL"))
    end
    if tryCall(minor, "IsQuestInfluenceDisabled", majorID) then
      addEvent(entries, "NOTICE_INFLUENCE_DISABLED", Locale.Lookup("TXT_KEY_CITY_STATE_DISABLED_QUEST_INFLUENCE_YES_TT", minor:GetName()))
    end
    if tryCall(minor, "IsMarried", majorID) then
      addEvent(entries, "NOTICE_MARRIED", Locale.Lookup("TXT_KEY_DIPLO_MAJOR_CIV_DIPLO_STATE_MARRIED_TT"))
    end
    return entries
  end)
  if ok then return result end
  return nil
end

  local summaries = {}
  -- Get the active league once at the beginning
  local league = Game.GetActiveLeague()
  -- Read the quest types and turn once, so every quest countdown uses the same reference turn
  local questTypes = questTypeList()
  local turn = Game.GetGameTurn()

  -- Iterate through all major players
  for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
    local player = Players[playerID]
    
    -- Only include players that are alive
    if player and player:IsAlive() then
      -- Get current era information
      local currentEra = ""
      -- Use player method for era if available, otherwise fall back to team
      local eraID = player:GetCurrentEra()
      if eraID and GameInfo.Eras[eraID] then
        currentEra = GameInfo.Eras[eraID].Type
      end
      -- Tech count still requires team access
      local teamID = player:GetTeam()
      local fromTeam = Teams[player:GetTeam()]
      
      -- Get current research with estimated turns
      local currentResearch = nil
      local techID = player:GetCurrentResearch()
      if techID and techID >= 0 and GameInfo.Technologies[techID] then
        local techName = Locale.ConvertTextKey(GameInfo.Technologies[techID].Description)
        -- Calculate turns to complete research
        local sciencePerTurn = player:GetScience()
        if sciencePerTurn > 0 then
          local researchCost = player:GetResearchCost(techID)
          local researchProgress = player:GetResearchProgress(techID)
          local researchRemaining = researchCost - researchProgress
          local turnsToComplete = math.ceil(researchRemaining / sciencePerTurn)
          currentResearch = techName .. " (Estimated in " .. turnsToComplete .. " turns)"
        else
          currentResearch = techName .. " (No science)"
        end
      else
        currentResearch = "None"
      end

      -- Get votes in the league if it exists
      local votes = nil
      if league then
        votes = league:CalculateStartingVotesForMember(playerID)
      end

      -- Calculate Golden Age status
      local goldenAge = nil
      if player:IsGoldenAge() then
        local turnsLeft = player:GetGoldenAgeTurns()
        goldenAge = turnsLeft .. " turns remaining"
      else
        -- Calculate turns until next golden age
        local progress = player:GetGoldenAgeProgressMeterTimes100() / 100
        local threshold = player:GetGoldenAgeProgressThreshold()
			  local excessHappiness = player:GetHappinessForGAP()
        local iGAPReligion = player:GetGAPFromReligion();
        local iGAPTrait = player:GetGAPFromTraits();
        local iGAPCities = player:GetGAPFromCitiesTimes100() / 100;
        local progressPerTurn = (excessHappiness + iGAPReligion + iGAPTrait + iGAPCities);

        if progressPerTurn <= 0 then
          goldenAge = "Need more happiness"
        else
          local turnsNeeded = math.ceil((threshold - progress) / progressPerTurn)
          goldenAge = "Estimated in " .. turnsNeeded .. " turns"
        end
      end

      -- Calculate turns until next policy
      local nextPolicyTurns = nil
      local culturePerTurn = player:GetTotalJONSCulturePerTurnTimes100() / 100
      if culturePerTurn > 0 then
        local cultureCost = player:GetNextPolicyCost()
        local cultureProgress = player:GetJONSCultureTimes100() / 100
        local cultureRemaining = cultureCost - cultureProgress
        if cultureRemaining > 0 then
          nextPolicyTurns = math.ceil(cultureRemaining / culturePerTurn)
        else
          nextPolicyTurns = 0  -- Can adopt policy now
        end
      end

      local summary = {
        Key = playerID,
        Score = player:GetScore(),  -- Player's current score
        Era = currentEra,
        Votes = votes,  -- Votes in the World Congress/UN
        Cities = player:GetNumCities(),
        Population = player:GetTotalPopulation(),
        Territory = player:GetNumPlots(),  -- Number of plots owned (major civs only)
        BestSettlementLocation = "None",  -- Will be populated if the player has a best settlement location
        Gold = player:GetGold(),
        GoldPerTurn = player:CalculateGoldRate(),
        HappinessPercentage = player:GetExcessHappiness(),  -- Excess happiness (can be negative)
        GoldenAge = goldenAge,  -- Golden Age status (e.g., "5 turns remaining", "Estimated in 8 turns", "Need More Happiness")
        TourismPerTurn = player:GetTourism() / 100, -- Raw tourism output
        CulturePerTurn = player:GetTotalJONSCulturePerTurn(),  -- Culture per turn (visible to met players)
        FaithPerTurn = player:GetTotalFaithPerTurn(),  -- Faith per turn (only visible to team)
        SciencePerTurn = player:GetScience(),  -- Science per turn (only visible to team)
        Technologies = fromTeam:GetTeamTechs():GetNumTechsKnown() or 0,
        CurrentResearch = currentResearch,
        NextPolicyTurns = nextPolicyTurns,  -- Turns until next policy can be adopted
        MilitaryUnits = player:GetNumUnitsToSupply(),  -- Current military units needing supply
        MilitarySupply = player:GetNumUnitsSupplied(),  -- Maximum supply capacity
        MilitaryStrength = player:GetMilitaryMight(),  -- Total military strength (attack power of all units)
        PolicyBranches = nil,  -- Will be populated if player has policies
        FoundedReligion = nil,  -- Will be populated if player founded religion
        MajorityReligion = nil,  -- Will be populated from the religion in most of the player's cities
        Resources = nil,  -- Will be populated if player has resources
        Relationships = nil,  -- Will be populated if player has diplomatic relationships
        OutgoingTradeRoutes = nil,  -- Will be populated if player has outgoing trade routes
        IncomingTradeRoutes = nil,  -- Will be populated if player has incoming trade routes
        Spies = nil,  -- Will be populated if player has spies
        DiplomaticDeals = nil  -- Will be populated if player has active deals
      }

      -- Get best settlement locations (major civs only)
      local settlements = player:GetBestSettlementInfo(5)
      if settlements and #settlements > 0 then
        summary.BestSettlementLocation = settlements
      end

      -- Add relative visibility to all other players
      for otherPlayerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        local otherPlayer = Players[otherPlayerID]
        if otherPlayer and otherPlayer:IsEverAlive() then
          local fieldName = "Player" .. otherPlayerID
          summary[fieldName] = getVisibility(playerID, otherPlayerID)
        end
      end
      
      -- Get policy branches with individual policies
      local policyBranches = nil  -- Start with nil, only allocate if needed
      for policyBranchInfo in GameInfo.PolicyBranchTypes() do
        local branchType = policyBranchInfo.ID

        -- Check if player has unlocked this policy branch
        if player:IsPolicyBranchUnlocked(branchType) then
          if not policyBranches then policyBranches = {} end  -- Lazy allocate
          local branchName = Locale.ConvertTextKey(policyBranchInfo.Description)
          
          -- Initialize policies array
          local policies = {}

          -- Get individual policies in this branch
          for policyInfo in GameInfo.Policies() do
            if policyInfo.PolicyBranchType == policyBranchInfo.Type or policyBranchInfo.FreePolicy == policyInfo.Type then
              -- Check if player has this specific policy
              if player:HasPolicy(policyInfo.ID) then
                local policyName = Locale.ConvertTextKey(policyInfo.Description)
                policies[#policies + 1] = policyName
              end
            end
          end

          -- Add the branch with its policies
          policyBranches[branchName] = policies
        end
      end
      summary.PolicyBranches = policyBranches
      
      -- Get religion information
      local createdReligion = player:GetReligionCreatedByPlayer()
      if createdReligion and createdReligion > 0 then
        local religionInfo = GameInfo.Religions[createdReligion]
        if religionInfo then
          summary.FoundedReligion = Locale.ConvertTextKey(religionInfo.Description)
        end
      elseif player:HasCreatedPantheon() then
        -- Player has a pantheon but no full religion
        -- Check if religion is still possible (religions still available to found)
        local religionsStillToFound = Game.GetNumReligionsStillToFound()
        if religionsStillToFound > 0 then
          summary.FoundedReligion = "Pantheon (Religion Possible)"
        else
          summary.FoundedReligion = "Pantheon (Religion Impossible)"
        end
      end
      
      -- Majority religion: the religion followed in most of the player's cities. (GetStateReligionName
      -- reads a key the DLL never sets, so it was always empty.) 0 is the pantheon, not a religion.
      local majorityReligion = player:GetMajorityReligion()
      if majorityReligion and majorityReligion > 0 then
        local religionInfo = GameInfo.Religions[majorityReligion]
        if religionInfo then
          summary.MajorityReligion = Locale.ConvertTextKey(religionInfo.Description)
        end
      end
      
      -- Get resources for major civs: strategic as "available / total", luxuries as available count
      local resources = nil  -- Start with nil, only allocate if needed
      local monopolies = nil
      for resource in GameInfo.Resources() do
        if player:IsResourceRevealed(resource.ID) then
          local available = player:GetNumResourceAvailable(resource.ID, true)
          local resourceValue = nil
          if resource.ResourceClassType == "RESOURCECLASS_RUSH" or resource.ResourceClassType == "RESOURCECLASS_MODERN" then
            local total = player:GetNumResourceTotal(resource.ID, true)
            resourceValue = available .. " / " .. total
          elseif resource.ResourceClassType == "RESOURCECLASS_LUXURY" then
            resourceValue = available
          end
          if resourceValue ~= nil then
            if not resources then resources = {} end
            local resourceName = Locale.ConvertTextKey(resource.Description)
            resources[resourceName] = resourceValue
            -- Read the actual award even when a ban leaves both counts unchanged.
            if player.GetMonopolyCounts then
              local controlled, total, target = player:GetMonopolyCounts(resource.ID)
              if controlled then
                monopolies = monopolies or {}
                monopolies[resourceName] = {
                  Status = player:HasGlobalMonopoly(resource.ID) and "Global"
                    or player:HasStrategicMonopoly(resource.ID) and "Strategic" or "NoMonopoly",
                  OneCopyTarget = target, -- Newspaper only. Older DLLs return nil.
                  ControlledCopies = controlled,
                  TotalCopies = total
                }
              end
            end
          end
        end
      end
      summary.Resources = resources
      summary.Monopolies = monopolies

      -- Get diplomatic relationships with other major civilizations (only if player is major civ)
      local relationships = {}

      for otherPlayerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        if otherPlayerID ~= playerID then
          local otherPlayer = Players[otherPlayerID]
          local otherTeamID = otherPlayer:GetTeam()
          if otherPlayer and otherPlayer:IsAlive() and not otherPlayer:IsMinorCiv() and fromTeam:IsHasMet(otherTeamID) then
            local relationshipList = {}

            -- Get proximity from both sides and take the larger value
            local proximityToOther = player:GetProximityToPlayer(otherPlayerID)
            local proximityFromOther = otherPlayer:GetProximityToPlayer(playerID)
            local maxProximity = math.max(proximityToOther, proximityFromOther)
            local proximityStr = getProximityString(maxProximity)

            -- Add proximity information
            relationshipList[#relationshipList + 1] = string.format("Distance: %s", proximityStr)

            -- Check for war using player method if available
            if player:IsAtWarWith(otherPlayerID) then
              -- Include war score (positive = winning, negative = losing)
              local warScore = player:GetWarScore(otherPlayerID)
              local weariness = player:GetWarWearinessPercent(otherPlayerID)
              relationshipList[#relationshipList + 1] = string.format("War (Our Score: %d%%; Our War Weariness: %d%%)", warScore, weariness)
            elseif fromTeam:IsDefensivePact(otherTeamID) then
              -- Defensive pacts still need team check
              relationshipList[#relationshipList + 1] = "Defensive Pact"
            end

            -- Check for peace treaty
            if fromTeam:IsForcePeace(otherTeamID) then
              relationshipList[#relationshipList + 1] = "Peace Treaty"
            end

            -- Check if other team is our vassal
            local otherTeam = Teams[otherTeamID]
            if otherTeam:IsVassal(teamID) then
              local voluntary = otherTeam:IsVoluntaryVassal(player:GetTeam())
              relationshipList[#relationshipList + 1] = voluntary and "Our Vassal (Voluntary)" or "Our Vassal (Capitulated)"
            -- Check if we are vassal of other team
            elseif fromTeam:IsVassal(otherTeamID) then
              local voluntary = fromTeam:IsVoluntaryVassal(otherTeamID)
              relationshipList[#relationshipList + 1] = voluntary and "Our Master (Voluntary)" or "Our Master (Capitulated)"
            end

            -- Check for other agreements
            if fromTeam:IsAllowsOpenBordersToTeam(otherTeamID) then
              relationshipList[#relationshipList + 1] = "Open Borders"
            end

            -- Check for research agreement
            if fromTeam:IsHasResearchAgreement(otherTeamID) then
              relationshipList[#relationshipList + 1] = "Research Agreement"
            end

            -- Check for Declaration of Friendship
            if player:IsDoF(otherPlayerID) then
              relationshipList[#relationshipList + 1] = "Declaration of Friendship"
            end

            -- Check for denouncement
            if player:IsDenouncedPlayer(otherPlayerID) then
              relationshipList[#relationshipList + 1] = "Denounced Them"
            end

            if otherPlayer:IsDenouncedPlayer(playerID) then
              relationshipList[#relationshipList + 1] = "They Denounced Us"
            end

            relationships[getCivName(otherPlayer)] = relationshipList
          end
        end
      end
      summary.Relationships = relationships

      -- Get diplomat network points with other major civilizations. The DLL returns the
      -- spy's city coordinates but no owner, so resolve the host from the plot.
      local diplomatPoints = nil
      local espionageSpies = player:GetEspionageSpies()

      if espionageSpies then
        for _, spy in ipairs(espionageSpies) do
          if spy.IsDiplomat and spy.CityX and spy.CityY and spy.CityX >= 0 and spy.CityY >= 0 then
            local plot = Map.GetPlot(spy.CityX, spy.CityY)
            local city = plot and plot:GetPlotCity()
            local hostID = city and city:GetOwner()
            if hostID and hostID >= 0 and hostID < GameDefines.MAX_MAJOR_CIVS and hostID ~= playerID then
              if not diplomatPoints then diplomatPoints = {} end
              diplomatPoints["Player" .. hostID] = spy.NetworkPointsStored or 0
            end
          end
        end
      end
      summary.DiplomatPoints = diplomatPoints

      -- Get outgoing trade routes
      local outgoingTradeRoutes = {}
      local playerTradeRoutes = player:GetTradeRoutes()
      local activeRouteCount = playerTradeRoutes and #playerTradeRoutes or 0
      local maxRoutes = player:GetNumInternationalTradeRoutesAvailable()
      local unassignedCount = maxRoutes - activeRouteCount

      if unassignedCount > 0 then
        outgoingTradeRoutes["Available"] = unassignedCount
      end

      addTradeRoutes(outgoingTradeRoutes, playerTradeRoutes)
      summary.OutgoingTradeRoutes = outgoingTradeRoutes

      -- Get incoming trade routes
      local incomingTradeRoutes = {}
      addTradeRoutes(incomingTradeRoutes, player:GetTradeRoutesToYou())
      summary.IncomingTradeRoutes = incomingTradeRoutes

      -- Get spy information
      local espionageSpies = player:GetEspionageSpies()

      if espionageSpies then
        local spies = {}
        for _, spy in ipairs(espionageSpies) do
          -- Get spy location
          local location = "Unassigned"
          if spy.CityX and spy.CityY and spy.CityX >= 0 and spy.CityY >= 0 then
            local plot = Map.GetPlot(spy.CityX, spy.CityY)
            if plot then
              local city = plot:GetPlotCity()
              if city then
                local cityName = city:GetName()
                local cityOwner = Players[city:GetOwner()]
                if cityOwner then
                  local civName = getCivName(cityOwner)
                  location = string.format("%s (%s)", cityName, civName)
                else
                  location = cityName
                end
              end
            end
          end

          -- Determine spy role
          local role = getSpyRole(spy, playerID)

          -- Get rank name (localized)
          local rankName = Locale.ConvertTextKey(spy.Rank)

          -- Create condensed spy identifier
          local spyIdentifier = string.format("%s %s (%d)", rankName, Locale.ConvertTextKey(spy.Name), spy.AgentID)

          -- Build spy entry
          local spyEntry = {
            Role = role,
            Location = location,
            State = Locale.ConvertTextKey(spy.State),
            Network = spy.NetworkPointsStored,
            NetworkPerTurn = spy.NetworkPointsPerTurn
          }

          -- Add to spies table using spy identifier as key
          spies[spyIdentifier] = spyEntry
        end
        summary.Spies = spies
      end

      -- Get diplomatic deals with other major civilizations from copied deal snapshots,
      -- apart from the human trade screen's deal.
      local diplomaticDeals = nil
      local currentDeals = Game.GetCurrentDeals(playerID)

      if currentDeals and #currentDeals > 0 then
        for _, current in ipairs(currentDeals) do
          local otherPlayerID = current.otherPlayerID
          local otherPlayer = Players[otherPlayerID]

          if otherPlayer and not otherPlayer:IsMinorCiv() then
            local weGive = {}
            local theyGive = {}
            local dealFinalTurn = nil

            for _, item in ipairs(current.items or {}) do
              -- Capture finalTurn from any item that has it. Permanent items (e.g. an
              -- Embassy) report finalTurn 0, which Lua treats as true, so only a positive
              -- final turn counts; permanent deals fall through to the -1 sentinel below.
              local finalTurn = item.finalTurn
              if finalTurn and finalTurn > 0 and not dealFinalTurn then
                dealFinalTurn = finalTurn
              end

              local itemStr = formatDealItem(item.itemType, item.data1, item.data2, playerID, otherPlayerID)

              if item.fromPlayerID == playerID then
                table.insert(weGive, itemStr)
              else
                table.insert(theyGive, itemStr)
              end
            end

            if #weGive > 0 or #theyGive > 0 then
              if not diplomaticDeals then diplomaticDeals = {} end
              local civName = getCivName(otherPlayer)

              -- Initialize array for this civ if it doesn't exist
              if not diplomaticDeals[civName] then
                diplomaticDeals[civName] = {}
              end

              -- Set turnsLeft to -1 if finalTurn is still nil
              local turnsLeft = dealFinalTurn and (dealFinalTurn - Game.GetGameTurn()) or -1

              -- Add this deal to the array
              table.insert(diplomaticDeals[civName], {
                TurnsRemaining = turnsLeft,
                WeGive = weGive,
                TheyGive = theyGive
              })
            end
          end
        end
      end

      summary.DiplomaticDeals = diplomaticDeals

      -- Add to results
      table.insert(summaries, summary)
    end
  end

  -- Also check minor civs (city-states)
  for playerID = GameDefines.MAX_MAJOR_CIVS, GameDefines.MAX_CIV_PLAYERS - 1 do
    local player = Players[playerID]

    -- Only include minor civs that are alive
    if player and player:IsAlive() and player:IsMinorCiv() then
      -- Get current tech information (still requires team access)
      local fromTeam = Teams[player:GetTeam()]

      local summary = {
        Key = playerID,
        MajorAlly = nil,  -- Will be populated below
        Cities = player:GetNumCities(),
        Population = player:GetTotalPopulation(),
        Gold = player:GetGold(),
        GoldPerTurn = math.floor(player:CalculateGoldRateTimes100() / 100),
        Technologies = fromTeam:GetTeamTechs():GetNumTechsKnown() or 0,  -- Get actual tech count for minor civs
        Resources = nil,  -- Will be populated with actual available resources
        Relationships = nil  -- Will be populated with relationships to major civs
      }
      
      -- Get ally name for minor civs
      local allyID = player:GetAlly()
      if allyID and allyID >= 0 then
        local allyPlayer = Players[allyID]
        if allyPlayer then
          summary.MajorAlly = getCivName(allyPlayer)
        end
      end

      -- Get relationships with all major civs
      local relationships = {}
      for majorID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        local major = Players[majorID]
        if major and major:IsAlive() then
          -- Get influence score
          local influence = player:GetMinorCivFriendshipWithMajor(majorID)

          -- Get the major civ's proximity to it
          local proximity = major:GetProximityToPlayer(playerID)
          local proximityStr = getProximityString(proximity)

          -- Determine relationship status
          local status = "Neutral"
          local majorTeam = Teams[major:GetTeam()]
          local isProtected = player:IsProtectedByMajor(majorID)

          -- Check war status first
          if fromTeam:IsAtWar(major:GetTeam()) then
            if player:IsMinorPermanentWar(majorTeam) then
              status = "Permanent War"
            -- Check if peace is blocked
            elseif player:IsPeaceBlocked(majorTeam) then
              status = "War - Peace Currently Blocked"
            else
              status = "War"
            end
          -- Check if major is the ally
          elseif player:IsAllies(majorID) then
            status = "Ally"
          -- Check if major is friends
          elseif player:IsFriends(majorID) then
            status = "Friends"
          -- Neutral
          else
            status = "Neutral"
          end

          -- Format the status with influence, proximity, and protected status
          local formattedStatus
          if isProtected then
            formattedStatus = string.format("%s (Influence: %d, Distance: %s, Protected)", status, influence, proximityStr)
          else
            formattedStatus = string.format("%s (Influence: %d, Distance: %s)", status, influence, proximityStr)
          end

          relationships[getCivName(major)] = formattedStatus
        end
      end
      summary.Relationships = relationships

      -- Add relative visibility to all other players
      for otherPlayerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        local otherPlayer = Players[otherPlayerID]
        if otherPlayer and otherPlayer:IsEverAlive() then
          local fieldName = "Player" .. otherPlayerID
          summary[fieldName] = getVisibility(playerID, otherPlayerID)
        end
      end

      -- Get majority religion for city-state
      local capital = player:GetCapitalCity()
      if capital then
        local majorityReligion = capital:GetReligiousMajority()
        if majorityReligion and majorityReligion > 0 then
          local religionInfo = GameInfo.Religions[majorityReligion]
          if religionInfo then
            summary.MajorityReligion = Locale.ConvertTextKey(religionInfo.Description)
          end
        end
      end
      
      -- Get actual available resources for minor civs (skip 0s)
      local availableResources = nil  -- Start with nil, only allocate if needed
      for resource in GameInfo.Resources() do
        local resourceCount = player:GetNumResourceAvailable(resource.ID, true)
        if resourceCount > 0 then
          if not availableResources then availableResources = {} end  -- Lazy allocate
          -- Use localized name
          local resourceName = Locale.ConvertTextKey(resource.Description)
          availableResources[resourceName] = resourceCount
        end
      end
      summary.Resources = availableResources

      -- Quests each living major sees from this city-state, one entry list per seat.
      -- Without the quest types every seat stays unknown.
      if questTypes then
        local quests = {}
        for majorID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
          local major = Players[majorID]
          if major and major:IsAlive() then
            quests["Player" .. majorID] = readQuests(player, majorID, questTypes, turn)
          end
        end
        summary.Quests = quests
      end
      
      -- Add relative visibility to all other players
      for otherPlayerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        local otherPlayer = Players[otherPlayerID]
        if otherPlayer and otherPlayer:IsEverAlive() then
          local fieldName = "Player" .. otherPlayerID
          summary[fieldName] = getVisibility(playerID, otherPlayerID)
        end
      end
      
      -- Add to results
      table.insert(summaries, summary)
    end
  end

  return summaries
