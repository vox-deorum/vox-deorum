-- Read one city-state's quests as structured records, one list per living major (the viewer).
-- Quests are read straight from the game's player bindings so the script loads no UI library
-- (the EUI status helper needs EUI's Mouse and EUI globals, which standalone VP lacks).
-- The MCP server calls this once per city-state: a whole map of records per viewer for every
-- city-state would not fit the DLL's JSON response buffer in a large late game.
-- Returns { Quests = { Version = 1, Player<N> = records }, Problems = { "..." } }, or nil
-- when the player is not a living city-state. A seat whose list cannot be established is
-- left out of Quests and its reason is listed in Problems.

-- Quest types in the order the city-state screen lists them: global quests first, then
-- personal support quests, then other personal quests. Copied from CityStateStatusHelper.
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

-- Look up localized text with arguments, as the status helper does.
local function questText(key, ...)
  return Locale.Lookup(key, ...)
end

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

-- Target resolvers: each returns the record's Target and the argument the formal text expects.
local function databaseTarget(kind, rows, id)
  local row = rows[id]
  return { Kind = kind, ID = id, Name = Locale.Lookup(row.Description) }, row.Description
end
local function playerNameTarget(id)
  local key = Players[id]:GetNameKey()
  return { Kind = "Player", ID = id, Name = Locale.Lookup(key) }, key
end
local function civilizationTarget(id)
  local key = Players[id]:GetCivilizationShortDescriptionKey()
  return { Kind = "Player", ID = id, Name = Locale.Lookup(key) }, key
end
local function cityTarget(q)
  local key = q.minor:GetTargetCityString(q.major, q.type)
  return { Kind = "City", Name = Locale.Lookup(key) }, key
end

-- Contest quests describe the viewer's score, and the leader's score when the viewer trails.
local function contestQuest(suffix)
  return function(q)
    local score = q.minor:GetMinorCivContestValueForPlayer(q.major, q.type)
    local leaderScore = q.minor:GetMinorCivContestValueForLeader(q.type)
    local isLeader = q.minor:IsMinorCivContestLeader(q.major, q.type) and true or false
    q.progress = { Score = score, LeaderScore = leaderScore, IsLeader = isLeader }
    if isLeader then
      return questText("TXT_KEY_CITY_STATE_QUEST_CONTEST_" .. suffix .. "_WINNING_FORMAL", score)
    end
    return questText("TXT_KEY_CITY_STATE_QUEST_CONTEST_" .. suffix .. "_LOSING_FORMAL", leaderScore, score)
  end
end

-- A quest whose formal text takes one resolved target.
local function targetQuest(resolve)
  return function(q, suffix)
    local target, argument = resolve(q)
    q.target = target
    return questText("TXT_KEY_CITY_STATE_QUEST_" .. suffix .. "_FORMAL", argument)
  end
end

-- A quest whose formal text takes no argument.
local function plainQuest(q, suffix)
  return questText("TXT_KEY_CITY_STATE_QUEST_" .. suffix .. "_FORMAL")
end

-- Build each quest type's description, filling q.target and q.progress where the type has them.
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
    return { Kind = "Religion", ID = q.data1, Name = plainText(name) }, name
  end),
  SPY_MISSION = targetQuest(function(q)
    local mission = q.minor:GetQuestSpyMissionString(q.major, q.type)
    return { Kind = "SpyMission", Name = plainText(Locale.Lookup(mission)) }, mission
  end),
  GIFT_SPECIFIC_UNIT = function(q, suffix)
    local target, argument = databaseTarget("Unit", GameInfo.Units, q.data1)
    q.target = target
    q.minimumXP = q.data2
    return questText("TXT_KEY_CITY_STATE_QUEST_GIFT_SPECIFIC_UNIT_FORMAL", argument, q.data2)
  end,
  BUILD_X_BUILDINGS = function(q)
    local target, argument = databaseTarget("Building", GameInfo.Buildings, q.data1)
    local remaining = q.minor:GetXQuestBuildingRemaining(q.major, q.type, q.data1)
    q.target = target
    q.progress = { Remaining = remaining }
    return questText("TXT_KEY_CITY_STATE_QUEST_BUILD_X_BUILDINGS_FORMAL", argument, remaining)
  end,
  SPY_ON_MAJOR = function(q)
    local target, argument = playerNameTarget(q.data1)
    local remaining = q.minor:QuestSpyActionsRemaining(q.major, q.type)
    q.target = target
    q.progress = { Remaining = remaining }
    return questText("TXT_KEY_CITY_STATE_QUEST_SPY_ON_MAJOR_FORMAL", argument, remaining)
  end,
  EXPLORE_AREA = function(q)
    local percent = q.minor:GetExplorePercent(q.major, q.type)
    q.progress = { Percent = percent }
    return questText("TXT_KEY_CITY_STATE_QUEST_EXPLORE_AREA_FORMAL", percent)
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
  local first = true
  for segment in (rewardString .. "[NEWLINE]"):gmatch("(.-)%[NEWLINE%]") do
    local line = plainText(segment)
    if first then
      heading = line
      first = false
    elseif line then
      table.insert(rewards, line)
    end
  end
  if #rewards == 0 then return nil, nil end
  return rewards, heading
end

-- Build one displayed quest's record, or raise an error when a required input is missing.
local function questRecord(minor, majorID, questType, suffix, scope, turn)
  local q = {
    minor = minor, major = majorID, type = questType,
    data1 = minor:GetQuestData1(majorID, questType),
    data2 = minor:GetQuestData2(majorID, questType),
  }
  local description = plainText(questDescriptions[suffix](q, suffix))
  assert(description, "quest description missing")
  local record = {
    Type = "MINOR_CIV_QUEST_" .. suffix, Scope = scope, Target = q.target, Progress = q.progress,
    MinimumXP = q.minimumXP, Description = description,
  }
  local text = description

  -- The helper asks with the turn before the current one, since quests begin on the
  -- city-state's turn; the quest's engine end turn is that turn plus the countdown.
  local remaining = minor:GetQuestTurnsRemaining(majorID, questType, turn - 1)
  assert(type(remaining) == "number", "quest timer missing")
  if remaining >= 0 then
    record.TurnsRemaining = remaining
    record.EndTurn = turn - 1 + remaining
    local countdown = plainText(questText("TXT_KEY_CITY_STATE_QUEST_TURNS_REMAINING_FORMAL", remaining))
    if countdown then text = text .. " " .. countdown end
  end

  -- Rewards are optional: a missing binding leaves them out.
  local rewards, heading = questRewards(tryCall(minor, "GetRewardString", majorID, questType))
  if rewards then
    record.Rewards = rewards
    if heading then text = text .. "\n" .. heading end
    text = text .. "\n" .. table.concat(rewards, "\n")
  end

  record.Text = text
  return record
end

-- Build an untimed event or notice entry that the city-state screen lists under other information.
local function eventRecord(eventType, description)
  description = plainText(description)
  if not description then return nil end
  return { Type = eventType, Scope = "Event", Description = description, Text = description }
end

-- Call a required binding that must answer true or false; raise an error otherwise, so a
-- build that lacks it or answers nil leaves the seat unknown instead of reading as "no quest".
local function askBoolean(object, method, ...)
  local fn = object[method]
  if type(fn) ~= "function" then error(method .. " is not available", 0) end
  local answer = fn(object, ...)
  if type(answer) ~= "boolean" then error(method .. " returned " .. tostring(answer), 0) end
  return answer
end

-- Resolve the quest types this build defines, in display order. Returns the list and a
-- description of any gap; the list is nil when no known quest type can be resolved.
local function questTypeList()
  if type(MinorCivQuestTypes) ~= "table" then
    return nil, "MinorCivQuestTypes is not available"
  end
  local list, missing = {}, {}
  for _, suffix in ipairs(questDisplayOrder) do
    local questType = MinorCivQuestTypes["MINOR_CIV_QUEST_" .. suffix]
    if type(questType) == "number" then
      table.insert(list, { suffix = suffix, type = questType })
    else
      table.insert(missing, suffix)
    end
  end
  if #list == 0 then
    return nil, "MinorCivQuestTypes defines none of the known quest types"
  end
  if #missing > 0 then
    return list, "MinorCivQuestTypes lacks " .. table.concat(missing, ", ")
  end
  return list, nil
end

-- List the quests one major's city-state screen shows for this city-state, in display order.
-- Returns nil and the reason when the quest list cannot be established, so the caller omits
-- that seat.
local function readQuests(minor, majorID, questTypes, turn)
  local ok, result = pcall(function()
    local globalQuests, personalQuests = {}, {}
    for _, entry in ipairs(questTypes) do
      if askBoolean(minor, "IsMinorCivDisplayedQuestForPlayer", majorID, entry.type) then
        if askBoolean(minor, "IsGlobalQuest", entry.type) then
          table.insert(globalQuests, questRecord(minor, majorID, entry.type, entry.suffix, "Global", turn))
        else
          table.insert(personalQuests, questRecord(minor, majorID, entry.type, entry.suffix, "Personal", turn))
        end
      end
    end
    local quests = globalQuests
    for _, record in ipairs(personalQuests) do table.insert(quests, record) end

    -- Events and notices are optional: a missing binding leaves that entry out.
    local others = {}
    if tryCall(minor, "IsThreateningBarbariansEventActiveForPlayer", majorID) then
      table.insert(others, eventRecord("EVENT_THREATENING_BARBARIANS", questText("TXT_KEY_CITY_STATE_QUEST_INVADING_BARBS_FORMAL")))
    end
    if tryCall(minor, "IsProxyWarActiveForMajor", majorID) then
      table.insert(others, eventRecord("EVENT_PROXY_WAR", questText("TXT_KEY_CITY_STATE_QUEST_GIFT_UNIT_FORMAL")))
    end
    if tryCall(minor, "IsQuestInfluenceDisabled", majorID) then
      table.insert(others, eventRecord("NOTICE_INFLUENCE_DISABLED", questText("TXT_KEY_CITY_STATE_DISABLED_QUEST_INFLUENCE_YES_TT", minor:GetName())))
    end
    if tryCall(minor, "IsMarried", majorID) then
      table.insert(others, eventRecord("NOTICE_MARRIED", questText("TXT_KEY_DIPLO_MAJOR_CIV_DIPLO_STATE_MARRIED_TT")))
    end
    for _, record in ipairs(others) do table.insert(quests, record) end
    return quests
  end)
  if ok then return result, nil end
  return nil, tostring(result)
end

Game.RegisterFunction("${Name}", function(${Arguments})
  local minor = Players[minorID]
  if not (minor and minor:IsAlive() and minor:IsMinorCiv()) then return nil end

  local quests = { Version = 1 }
  local problems = {}
  local questTypes, gap = questTypeList()
  if gap then table.insert(problems, gap) end

  -- Without the quest types no seat can be established, so every seat stays unknown.
  if questTypes then
    -- Read the turn once so every countdown in this call uses the same reference turn.
    local turn = Game.GetGameTurn()
    for majorID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
      local major = Players[majorID]
      if major and major:IsAlive() then
        local seat, problem = readQuests(minor, majorID, questTypes, turn)
        quests["Player" .. majorID] = seat
        if problem then table.insert(problems, "Player" .. majorID .. ": " .. problem) end
      end
    end
  end

  return { Quests = quests, Problems = problems }
end)

return true
