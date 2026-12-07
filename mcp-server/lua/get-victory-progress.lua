-- Extract victory progress information from the game
-- Returns a single global victory progress object for all victory types
-- Visible to all players (global knowledge)

local victoryProgress = {
  DominationVictory = "Not available",
  ScienceVictory = "Not available",
  CulturalVictory = "Not available",
  DiplomaticVictory = "Not available"
}

-- Helper function to get all original capitals in the game
local function getTotalOriginalCapitals()
  local count = 0
  for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
    local player = Players[playerID]
    if player and player:IsEverAlive() and not player:IsBarbarian() then
      count = count + 1
    end
  end
  return count
end

-- Check and populate Domination victory
local dominationVictory = GameInfo.Victories["VICTORY_DOMINATION"]
if dominationVictory and Game:IsVictoryValid(dominationVictory.ID) then
  local totalCapitals = getTotalOriginalCapitals()
  local capitalsNeeded = totalCapitals -- Need all original capitals

  local dominationData = {
    CapitalsNeeded = capitalsNeeded,
    Contender = nil
  }

  local maxCapitals = 0

  -- Iterate through all major players to count capitals controlled
  for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
    local player = Players[playerID]

    if player and player:IsAlive() then
      local capitalsControlled = {}

      -- Collect all original capitals this player controls
      for otherPlayerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        local otherPlayer = Players[otherPlayerID]
        if otherPlayer and otherPlayer:IsEverAlive() then
          local capitalPlot = otherPlayer:GetOriginalCapitalPlot()
          if capitalPlot then
            local capital = capitalPlot:GetPlotCity()
            if capital and capital:GetOwnerForDominationVictory() == playerID then
              table.insert(capitalsControlled, capital:GetName())
            end
          end
        end
      end

      -- Only include players who control two or more original capitals.
      if #capitalsControlled > 1 then
        local capitalsPercentage = math.floor((#capitalsControlled * 100) / totalCapitals)
        local playerName = player:GetCivilizationShortDescription()

        -- Track who's leading
        if #capitalsControlled > maxCapitals then
          maxCapitals = #capitalsControlled
          dominationData.Contender = playerName
        end

        dominationData[playerName] = {
          CapitalsControlled = capitalsControlled,
          CapitalsPercentage = capitalsPercentage
        }
      end
    end
  end

  victoryProgress.DominationVictory = dominationData
end

-- Check and populate Science victory
local scienceVictory = GameInfo.Victories["VICTORY_SPACE_RACE"]
if scienceVictory and Game:IsVictoryValid(scienceVictory.ID) then
  local apolloProject = GameInfo.Projects["PROJECT_APOLLO_PROGRAM"]

  if apolloProject then
    -- Use the same victory thresholds as the DLL; a part such as the booster can be required several times.
    local partProjects = {}
    local totalParts = 0
    for row in DB.Query([[
      SELECT Projects.ID, thresholds.Threshold
      FROM Projects
      JOIN Project_VictoryThresholds AS thresholds ON thresholds.ProjectType = Projects.Type
      WHERE Projects.Spaceship = 1 AND thresholds.VictoryType = 'VICTORY_SPACE_RACE'
        AND thresholds.Threshold > 0 AND Projects.Type <> 'PROJECT_APOLLO_PROGRAM'
    ]]) do
      table.insert(partProjects, row.ID)
      totalParts = totalParts + row.Threshold
    end
    local scienceData = { PartsNeeded = totalParts }

    local maxPartsCompleted = 0
    local spaceshipUnlocked = false

    -- Iterate through all major players to check spaceship progress
    for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
      local player = Players[playerID]

      if player and player:IsAlive() then
        local team = Teams[player:GetTeam()]

        -- Check if Apollo Program is complete
        local apolloComplete = team:GetProjectCount(apolloProject.ID)
        if apolloComplete > 0 then
          spaceshipUnlocked = true
        end

        -- Count spaceship parts (SS parts are projects)
        local partsCompleted = 0
        for _, projectID in ipairs(partProjects) do
          partsCompleted = partsCompleted + team:GetProjectCount(projectID)
        end

        local partsPercentage = totalParts > 0 and math.floor((partsCompleted * 100) / totalParts) or nil
        local playerName = player:GetCivilizationShortDescription()

        -- Track who's leading
        if partsCompleted > maxPartsCompleted then
          maxPartsCompleted = partsCompleted
          scienceData.Contender = playerName
        end

        scienceData[playerName] = {
          ApolloComplete = apolloComplete,
          PartsCompleted = partsCompleted,
          PartsPercentage = partsPercentage
        }
      end
    end

    if spaceshipUnlocked then
      victoryProgress.ScienceVictory = scienceData
    else
      victoryProgress.ScienceVictory = "Unlocked in the Information era"
    end
  end
end

-- Check and populate Cultural victory
local culturalVictory = GameInfo.Victories["VICTORY_CULTURAL"]
if culturalVictory and Game:IsVictoryValid(culturalVictory.ID) then
  -- Lookup table for influence levels
  local influenceLookup = {
    [InfluenceLevelTypes.INFLUENCE_LEVEL_UNKNOWN] = "Unknown",
    [InfluenceLevelTypes.INFLUENCE_LEVEL_EXOTIC] = "Exotic",
    [InfluenceLevelTypes.INFLUENCE_LEVEL_FAMILIAR] = "Familiar",
    [InfluenceLevelTypes.INFLUENCE_LEVEL_POPULAR] = "Popular",
    [InfluenceLevelTypes.INFLUENCE_LEVEL_INFLUENTIAL] = "Influential",
    [InfluenceLevelTypes.INFLUENCE_LEVEL_DOMINANT] = "Dominant"
  }

  local totalCivs = 0

  -- Count total major civs
  for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
    local player = Players[playerID]
    if player and player:IsAlive() then
      totalCivs = totalCivs + 1
    end
  end

  -- Need to be influential over all other civs (excluding self)
  local civsNeeded = totalCivs - 1

  local culturalData = {
    CivsNeeded = civsNeeded,
    Contender = nil
  }

  local maxInfluentialCivs = 0

  -- Iterate through all major players to check cultural influence
  for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
    local player = Players[playerID]

    if player and player:IsAlive() then
      local influentialCivs = 0
      local influenceDetails = {}

      -- Count how many civs this player is influential over and get detailed influence data
      for otherPlayerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
        if otherPlayerID ~= playerID then
          local otherPlayer = Players[otherPlayerID]
          if otherPlayer and otherPlayer:IsAlive() then
            local influenceLevel = player:GetInfluenceLevel(otherPlayerID)

            -- Track detailed influence information
            if influenceLevel and influenceLevel > InfluenceLevelTypes.INFLUENCE_LEVEL_UNKNOWN then
              local levelText = influenceLookup[influenceLevel]

              -- Calculate influence percentage
              local iInfluence = player:GetInfluenceOn(otherPlayerID)
              local iCulture = otherPlayer:GetJONSCultureEverGenerated()
              local iPercent = 0

              if iCulture > 0 then
                iPercent = math.floor((iInfluence * 100) / iCulture)
              end

              -- Get the trend information
              local iTrend = player:GetInfluenceTrend(otherPlayerID)
              local trendText = ""

              -- Calculate trending percentage (tourism per turn / their culture per turn)
              local tourismPerTurn = player:GetTourismPerTurnIncludingInstantTimes100(otherPlayerID)
              local culturePerTurn = otherPlayer:GetTotalJONSCulturePerTurn()
              local trendingPercent = 0

              if culturePerTurn > 0 then
                trendingPercent = math.floor((tourismPerTurn / culturePerTurn))
              end

              if iTrend == InfluenceLevelTrend.INFLUENCE_TREND_FALLING then
                trendText = string.format("Falling (tourism/culture ratio %d%%)", trendingPercent)
              elseif iTrend == InfluenceLevelTrend.INFLUENCE_TREND_STATIC then
                trendText = string.format("Static (tourism/culture ratio %d%%)", trendingPercent)
              elseif iTrend == InfluenceLevelTrend.INFLUENCE_TREND_RISING then
                local turnsToInfluential = player:GetTurnsToInfluential(otherPlayerID)
                -- Check if rising slowly or normal rising
                if turnsToInfluential >= 999 then
                  trendText = string.format("Rising Slowly (tourism/culture ratio %d%%)", trendingPercent)
                else
                  -- Add turns to influential if not already influential
                  if influenceLevel < InfluenceLevelTypes.INFLUENCE_LEVEL_INFLUENTIAL then
                    trendText = string.format("Rising (%d turns to Influential, tourism/culture ratio %d%%)", turnsToInfluential, trendingPercent)
                  else
                    trendText = string.format("Rising (tourism/culture ratio %d%%)", trendingPercent)
                  end
                end
              end

              local otherPlayerName = otherPlayer:GetCivilizationShortDescription()
              influenceDetails[otherPlayerName] = string.format("%s (%d%%) - %s", levelText, iPercent, trendText)
            end

            -- Influential = 4, Dominant = 5
            if influenceLevel >= InfluenceLevelTypes.INFLUENCE_LEVEL_INFLUENTIAL then
              influentialCivs = influentialCivs + 1
            end
          end
        end
      end

      -- Count policy progress (matching CvDiplomacyAI calculation)
      -- GetNumPolicies(true, true) = skip finishers, exclude free policies
      local policiesOwned = player:GetNumPolicies(true, true)

      -- Add unlocked branch openers (CvDiplomacyAI includes these)
      local branchesUnlocked = player:GetNumPolicyBranchesUnlocked()
      local totalPoliciesOwned = policiesOwned + branchesUnlocked

      -- Cap at 27 policies as per CvDiplomacyAI cultural victory calculation
      totalPoliciesOwned = math.min(totalPoliciesOwned, 27)
      local policyPercentage = math.floor((totalPoliciesOwned * 100) / 27)
      local playerName = player:GetCivilizationShortDescription()

      -- Track who's leading
      if influentialCivs > maxInfluentialCivs then
        maxInfluentialCivs = influentialCivs
        culturalData.Contender = playerName
      end

      culturalData[playerName] = {
        InfluentialCivs = influentialCivs,
        Influences = influenceDetails,  -- Add detailed influence information
        PolicyPercentage = policyPercentage
      }
    end
  end

  victoryProgress.CulturalVictory = culturalData
end

-- Check and populate Diplomatic victory
local diplomaticVictory = GameInfo.Victories["VICTORY_DIPLOMATIC"]
if diplomaticVictory and Game:IsVictoryValid(diplomaticVictory.ID) then
  local league = Game.GetActiveLeague()

  if league then
    local votesNeeded = Game.GetVotesNeededForDiploVictory()
    local statusPrefix = "World Congress"

    -- Check if we have United Nations
    for projectInfo in GameInfo.Projects() do
      if projectInfo.Type == "PROJECT_UNITED_NATIONS" then
        -- Check if any team has built the UN
        for teamID = 0, GameDefines.MAX_TEAMS - 1 do
          local team = Teams[teamID]
          if team and team:GetProjectCount(projectInfo.ID) > 0 then
            statusPrefix = "United Nations"
            break
          end
        end
        break
      end
    end

    -- Generate combined status string with session information
    local sessionStatus = ""
    if league:IsInSession() then
      sessionStatus = "Voting Now"
    else
      local turnsUntilSession = league:GetTurnsUntilSession()
      if turnsUntilSession == 1 then
        sessionStatus = "Voting in 1 turn"
      else
        sessionStatus = "Voting in " .. turnsUntilSession .. " turns"
      end
    end

    local diplomaticData = {
      VotesNeeded = votesNeeded,
      Status = statusPrefix .. " - " .. sessionStatus,
      Contender = nil,
      ActiveResolutions = {},
      Proposals = {}
    }

    -- Extract active proposals (exclude on-hold)
    local function processProposals(proposalList, direction)
      for _, proposal in ipairs(proposalList) do
        local proposalPlayer = proposal.ProposalPlayer
        local proposerName = "Unknown"

        if proposalPlayer and proposalPlayer >= 0 then
          local player = Players[proposalPlayer]
          if player then
            proposerName = player:GetCivilizationShortDescription()
          end
        end

        local choice = proposal.ProposerDecision or -1
        local resolutionName = league:GetResolutionName(proposal.Type, proposal.ID, choice, false)

        -- Get the raw Help text (contains TXT_KEY markers) instead of localized text
        local resolutionEntry = GameInfo.Resolutions[proposal.Type]
        local description = resolutionEntry and Locale.Lookup(resolutionEntry.Help) or "Unknown resolution"

        -- Use direction-prefixed name as key (like ActiveResolutions)
        local proposalKey = direction .. ": " .. resolutionName
        diplomaticData.Proposals[proposalKey] = {
          Proposer = proposerName,
          Description = description
        }
      end
    end

    -- Get active proposals only (not on-hold)
    local enactProposals = league:GetEnactProposals()
    local repealProposals = league:GetRepealProposals()

    -- Process both types
    processProposals(enactProposals, "Enact")
    processProposals(repealProposals, "Repeal")

    -- Extract active resolutions from the league
    for _, resolution in ipairs(league:GetActiveResolutions()) do
      local resolutionEntry = GameInfo.Resolutions[resolution.Type]
      local resolutionName = league:GetResolutionName(resolution.Type, resolution.ID, resolution.ProposerDecision or -1, false)

      -- Get the raw Help text (contains TXT_KEY markers) instead of localized text
      local description = resolutionEntry and Locale.Lookup(resolutionEntry.Help) or "Unknown resolution"

      diplomaticData.ActiveResolutions[resolutionName] = {
        Description = description,
        EnactedOn = resolution.TurnEnacted or 0
      }
    end

    local maxDelegates = 0

    -- Iterate through all major players to check delegates
    for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
      local player = Players[playerID]

      if player and player:IsAlive() then
        local delegates = league:CalculateStartingVotesForMember(playerID)
        local victoryPercentage = votesNeeded > 0 and math.floor((delegates * 100) / votesNeeded) or 0
        local playerName = player:GetCivilizationShortDescription()

        -- Track who's leading
        if delegates > maxDelegates then
          maxDelegates = delegates
          diplomaticData.Contender = playerName
        end

        diplomaticData[playerName] = {
          Delegates = delegates,
          VictoryPercentage = victoryPercentage
        }
      end
    end

    victoryProgress.DiplomaticVictory = diplomaticData
  else
    victoryProgress.DiplomaticVictory = "Unlocked in Atomic or Information eras"
  end
end

return {victoryProgress}
