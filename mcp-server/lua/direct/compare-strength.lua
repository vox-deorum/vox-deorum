-- compare-strength: every met civilization against the player, with score trends.
-- Arguments: playerID
local me = Players[playerID]
local turn = Game.GetGameTurn()
local myMight = me:GetMilitaryMight()
if myMight == nil or myMight <= 0 then myMight = 1 end

-- A civilization's score on a past turn, or nil when the game has none.
local function scoreAt(p, t)
  if t < 0 then return nil end
  local ok, v = pcall(function() return p:GetScoreHistory(t) end)
  if ok and v and v > 0 then return v end
  return nil
end

-- The score of a civilization and its change over 10 and 30 turns.
local function trend(p)
  local now = p:GetScore()
  local parts = { "score " .. now }
  for _, back in ipairs({ 10, 30 }) do
    local old = scoreAt(p, turn - back)
    if old then
      local diff = now - old
      local sign = diff >= 0 and "+" or ""
      table.insert(parts, string.format("%s%d in %d turns", sign, diff, back))
    end
  end
  return table.concat(parts, ", ")
end

local out = {}
table.insert(out, string.format("You (%s): %d cities, %s.", Direct.civName(playerID), me:GetNumCities(), trend(me)))
table.insert(out, "Military and economy below are the in-game AI's own estimate of each civilization against you (Pathetic < Weak < Poor < Average < Strong < Powerful < Immense); it also weighs distance and current wars. Military might is the raw size of their military as a percent of yours.")
local any = false
for i = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
  local p = Players[i]
  if i ~= playerID and p and p:IsAlive() and not p:IsMinorCiv() and Direct.hasMet(playerID, i) then
    any = true
    local ratio = math.floor(p:GetMilitaryMight() * 100 / myMight + 0.5)
    local war = Direct.atWar(playerID, i) and "AT WAR" or "peace"
    table.insert(out, string.format("%s (%s): %s; military estimate %s, military might about %d%% of yours; economy estimate %s; %d cities; %s.",
      Direct.civName(i), p:GetName(), war, Direct.strengthName(me:GetMilitaryStrengthComparedToUs(i)), ratio,
      Direct.strengthName(me:GetEconomicStrengthComparedToUs(i)), p:GetNumCities(), trend(p)))
  end
end
if not any then table.insert(out, "You have not met any other civilization yet.") end
return { Text = table.concat(out, "\n") }
