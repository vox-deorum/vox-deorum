-- Extract player options information from the game
-- Returns options data (technologies, policies, strategies) for each player
-- No visibility needed as each player can only see their own options

local options = {}

-- Iterate through all major players
for playerID = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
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
    local possiblePolicies, possibleBranches = player:GetPossiblePolicies(true)
    playerOptions.Policies = possiblePolicies
    playerOptions.PolicyBranches = possibleBranches

    local nextPolicy, nextBranch = player:GetNextPolicy()
    playerOptions.NextPolicy = nextPolicy
    playerOptions.NextBranch = nextBranch

    -- Add to results
    table.insert(options, playerOptions)
  end
end

return options
