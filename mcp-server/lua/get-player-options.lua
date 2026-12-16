-- Extract player options information from the game
-- Returns options data (technologies, policies, strategies) for each player
-- No visibility needed as each player can only see their own options

local options = {}
local ideologyTriggerBuildings

-- Open the first-tenet list when ideology is due or either unlock threshold is close.
local function firstTenetWindowIsOpen(player, ideology)
  if ideology ~= -1 then return false end
  if player:IsTimeToChooseIdeology() then return true end

  local prerequisiteEra = GameDefines.IDEOLOGY_PREREQ_ERA
  local policiesNeeded = GameDefines.IDEOLOGY_UNLOCK_NUM_POLICIES_NEEDED
  if prerequisiteEra >= 0 and policiesNeeded >= 0 and player:GetCurrentEra() >= prerequisiteEra
      and player:GetNumPolicies(true, true) >= policiesNeeded - 2 then
    return true
  end

  -- Finished policy branches approximate the DLL's ideology points.
  local branchesNeeded = GameDefines.IDEOLOGY_UNLOCK_NUM_POLICY_BRANCHES_NEEDED
  if prerequisiteEra >= 0 and branchesNeeded > -1 and player:GetCurrentEra() >= prerequisiteEra
      and player:GetNumPolicyBranchesFinished() >= branchesNeeded - 1 then
    return true
  end

  if not ideologyTriggerBuildings then
    ideologyTriggerBuildings = {}
    for building in GameInfo.Buildings("XBuiltTriggersIdeologyChoice > 0") do
      if (building.XBuiltTriggersIdeologyChoice or 0) > 0 then
        table.insert(ideologyTriggerBuildings, building)
      end
    end
  end

  -- Use the civilization's building for each class, as the DLL does for unique replacements.
  for _, building in ipairs(ideologyTriggerBuildings) do
    if player:GetSpecificBuildingType(building.BuildingClass) == building.ID
        and player:GetBuildingClassCount(GameInfo.BuildingClasses[building.BuildingClass].ID)
          >= building.XBuiltTriggersIdeologyChoice - 1 then
      return true
    end
  end
  return false
end

-- A live request ranks one major's choices. The turn recorder needs every living major.
for playerID = requestedPlayerID or 0, requestedPlayerID or (GameDefines.MAX_MAJOR_CIVS - 1) do
  local player = Players[playerID]

  -- Only include players that are alive
  if player and player:IsAlive() then
    local playerOptions = {
      PlayerID = playerID,
      IsStrategist = player:IsVoxStrategist(),
      EconomicStrategies = player:GetPossibleEconomicStrategies(),
      MilitaryStrategies = player:GetPossibleMilitaryStrategies(),
      Technologies = player:GetPossibleTechs(true),
      NextResearch = player:GetNextResearch()
    }

    -- Report only the choices the game is waiting on this turn.
    local waits = player:GetStrategistWaits()
    local waiting = {}
    for _, kind in ipairs({ "Research", "Policy", "Ideology" }) do
      if waits[kind] then
        table.insert(waiting, kind)
      end
    end
    if #waiting > 0 then
      playerOptions.Waiting = waiting
    end

    -- Get possible policies and policy branches
    local possiblePolicies, possibleBranches = player:GetPossiblePolicies(true, requestedPlayerID ~= nil)
    playerOptions.Policies = possiblePolicies
    playerOptions.PolicyBranches = possibleBranches

    local nextPolicy, nextBranch = player:GetNextPolicy()
    playerOptions.NextPolicy = nextPolicy
    playerOptions.NextBranch = nextBranch

    playerOptions.FirstTenet = player:GetFirstTenet()
    playerOptions.Ideology = player:GetLateGamePolicyTree()
    playerOptions.FirstTenetWindowOpen = firstTenetWindowIsOpen(player, playerOptions.Ideology)
    playerOptions.FirstTenets = playerOptions.FirstTenetWindowOpen and player:GetPossibleFirstTenets() or {}

    -- Add to results
    table.insert(options, playerOptions)
  end
end

return options
