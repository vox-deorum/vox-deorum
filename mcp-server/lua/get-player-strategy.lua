local player = Players[playerId]
if player == nil then
  return nil
end

-- Get current strategies
local grandStrategy = player:GetGrandStrategy()
local economicStrategies = player:GetEconomicStrategies()
local militaryStrategies = player:GetMilitaryStrategies()

return {
  GrandStrategy = grandStrategy,
  EconomicStrategies = economicStrategies,
  MilitaryStrategies = militaryStrategies
}
