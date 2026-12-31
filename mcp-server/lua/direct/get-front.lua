-- get-front: known cities of one civilization, sorted by distance to the player's nearest city.
-- Arguments: playerID, enemy
local me = Players[playerID]
local team = me:GetTeam()
local eid = Direct.findPlayer(playerID, enemy)
if eid == nil then return { Error = "No civilization or city-state that you have met matches '" .. tostring(enemy) .. "'." } end
if eid == playerID then return { Error = "That is you. Name another civilization." } end
local them = Players[eid]

-- The number and total strength of the military units of an owner that the player sees near a place.
local function visibleMilitaryNear(x, y, owner, range)
  local count, strength = 0, 0
  for dx = -range, range do
    for dy = -range, range do
      local p = Direct.plot(x + dx, y + dy)
      if p and p:IsVisible(team, false) and Direct.dist(x, y, p:GetX(), p:GetY()) <= range then
        for i = 0, p:GetNumUnits() - 1 do
          local u = p:GetUnit(i)
          if u and u:GetOwner() == owner and not Direct.hiddenFrom(u, team) then
            local s = math.max(u:GetBaseCombatStrength(), u:GetBaseRangedCombatStrength())
            if s > 0 then count = count + 1; strength = strength + s end
          end
        end
      end
    end
  end
  return count, strength
end

local rows = {}
for city in them:Cities() do
  if city:Plot():IsRevealed(team, false) then
    local d, own = Direct.nearestOwnCity(playerID, city:GetX(), city:GetY())
    table.insert(rows, { city = city, own = own, d = d or 9999 })
  end
end
table.sort(rows, function(a, b) return a.d < b.d end)

local out = {}
local war = Direct.atWar(playerID, eid) and "AT WAR with you" or "not at war with you"
local line = string.format("%s: %s.", Direct.civName(eid), war)
if not them:IsMinorCiv() then
  local myMight = math.max(me:GetMilitaryMight(), 1)
  line = line .. string.format(" Game's estimate of their military against yours: %s; their total military might is about %d%% of yours. Economy against yours: %s.",
    Direct.strengthName(me:GetMilitaryStrengthComparedToUs(eid)), math.floor(them:GetMilitaryMight() * 100 / myMight + 0.5),
    Direct.strengthName(me:GetEconomicStrengthComparedToUs(eid)))
end
table.insert(out, line)
if #rows == 0 then
  table.insert(out, "You have not discovered any of their cities.")
  return { Text = table.concat(out, "\n") }
end
table.insert(out, "Their known cities, nearest to you first:")
local landRoute = Direct.landRoutes(team)
for i, r in ipairs(rows) do
  if i > 12 then table.insert(out, string.format("... and %d more known cities.", #rows - 12)); break end
  local c = r.city
  local flags = ""
  if c:IsCapital() then flags = flags .. ", capital" end
  if c:IsCoastal(10) then flags = flags .. ", coastal" end
  local near = "you have no cities"
  if r.own then
    near = string.format("%d tiles from your %s, %s", r.d, r.own:GetName(), landRoute(r.own:Plot(), c:Plot()))
  end
  local n, s = visibleMilitaryNear(c:GetX(), c:GetY(), eid, 2)
  table.insert(out, string.format("%s (%d,%d): population %d, defense %d, health %d%%%s; %s; visible military within 2 tiles: %d units, total strength %d",
    c:GetName(), c:GetX(), c:GetY(), c:GetPopulation(), Direct.cityStrength(c), Direct.cityHealth(c), flags, near, n, s))
  if i <= 3 and not them:IsMinorCiv() then
    local ok, preview = pcall(function() return me:GetWarmongerPreviewString(eid, c, nil, playerID) end)
    if ok and preview and preview ~= "" then
      local text = Direct.plain(preview)
      if string.len(text) > 220 then text = string.sub(text, 1, 220) .. "..." end
      table.insert(out, "  If you capture it: " .. text)
    end
  end
end
return { Text = table.concat(out, "\n") }
