-- get-map-area: text map of the tiles around a city or X,Y, plus cities, resources and visible units there.
-- Arguments: playerID, center, radius
local player = Players[playerID]
local team = player:GetTeam()
local centerPlot, err, centerCity = Direct.resolveTarget(playerID, center)
if not centerPlot then return { Error = err } end
radius = tonumber(radius) or 5
if radius < 1 then radius = 1 end
if radius > 8 then radius = 8 end
local cx, cy = centerPlot:GetX(), centerPlot:GetY()

local ownerLetters, ownerLegend, nextLetter = {}, {}, 65
-- The letter of a tile owner on the map. A new letter also goes to the legend.
local function ownerMark(pid)
  if pid == nil or pid < 0 then return "." end
  if pid == playerID then return "@" end
  if not ownerLetters[pid] then
    ownerLetters[pid] = string.char(nextLetter)
    nextLetter = nextLetter + 1
    if nextLetter == 91 then nextLetter = 97 end
    local tag = ""
    if Direct.atWar(playerID, pid) then tag = " (at war with you)" end
    table.insert(ownerLegend, ownerLetters[pid] .. " = " .. Direct.knownName(playerID, pid) .. tag)
  end
  return ownerLetters[pid]
end

local TERRAIN = { TERRAIN_GRASS = "g", TERRAIN_PLAINS = "p", TERRAIN_DESERT = "d", TERRAIN_TUNDRA = "t", TERRAIN_SNOW = "s" }
local FEATURE = { FEATURE_FOREST = "f", FEATURE_JUNGLE = "j", FEATURE_MARSH = "m", FEATURE_FLOOD_PLAINS = "v",
  FEATURE_OASIS = "a", FEATURE_ICE = "i", FEATURE_FALLOUT = "x", FEATURE_ATOLL = "k" }

-- The letter of the terrain of a tile.
local function terrainCode(plot)
  if plot:IsMountain() then return "M" end
  if plot:IsWater() then
    if plot:IsLake() then return "l" end
    local t = GameInfo.Terrains[plot:GetTerrainType()]
    if t and t.Type == "TERRAIN_OCEAN" then return "o" end
    return "c"
  end
  if plot:IsHills() then return "H" end
  local t = GameInfo.Terrains[plot:GetTerrainType()]
  return (t and TERRAIN[t.Type]) or "?"
end

-- The letter of the feature of a tile. A river makes it upper case.
local function featureCode(plot)
  local code = "."
  local f = plot:GetFeatureType()
  if f ~= nil and f >= 0 and GameInfo.Features[f] then
    local row = GameInfo.Features[f]
    code = FEATURE[row.Type] or (row.NaturalWonder and "w") or "*"
  end
  if plot:IsRiver() then
    if code == "." then code = "~" else code = string.upper(code) end
  end
  return code
end

-- Collect cities first so the grid can mark them.
local cityIndex, cityList = {}, {}
local INDEX_CHARS = "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
local units = {}
-- Resources your technologies reveal on explored tiles: what a human sees on the map.
local resources = {}
for dy = radius, -radius, -1 do
  for dx = -radius, radius do
    local plot = Direct.plot(cx + dx, cy + dy)
    if plot and plot:IsRevealed(team, false) then
      if plot:IsCity() then
        local city = plot:GetPlotCity()
        if #cityList < string.len(INDEX_CHARS) then
          table.insert(cityList, city)
          cityIndex[plot:GetPlotIndex()] = string.sub(INDEX_CHARS, #cityList, #cityList)
        end
      end
      local r = plot:GetResourceType(team)
      if r and r >= 0 and GameInfo.Resources[r] then table.insert(resources, { plot = plot, row = GameInfo.Resources[r] }) end
      if plot:IsVisible(team, false) then
        for i = 0, plot:GetNumUnits() - 1 do
          local u = plot:GetUnit(i)
          if u and not Direct.hiddenFrom(u, team) then table.insert(units, u) end
        end
      end
    end
  end
end

-- Grid. Rows go from north (high Y) to south (low Y). Odd rows are shifted half a tile right.
local lines = {}
local header = "         "
for dx = -radius, radius do
  local x = cx + dx
  local w = Map.GetGridSize()
  if Map.IsWrapX() then x = x % w end
  header = header .. string.format("%3d ", x)
end
table.insert(lines, header)
for dy = radius, -radius, -1 do
  local y = cy + dy
  local row = string.format("y=%3d: ", y)
  if y % 2 == 1 then row = row .. "  " end
  for dx = -radius, radius do
    local plot = Direct.plot(cx + dx, y)
    local cell = "   "
    if plot and plot:IsRevealed(team, false) then
      local owner = ownerMark(plot:GetRevealedOwner(team, false))
      if cityIndex[plot:GetPlotIndex()] then
        cell = "C" .. cityIndex[plot:GetPlotIndex()] .. owner
      else
        cell = terrainCode(plot) .. featureCode(plot) .. owner
      end
    elseif plot then
      cell = "???"
    end
    row = row .. cell .. " "
  end
  table.insert(lines, row)
end

local out = {}
local label = centerCity and (centerCity:GetName() .. " ") or ""
table.insert(out, string.format("Map around %s(%d,%d), radius %d, turn %d.", label, cx, cy, radius, Game.GetGameTurn()))
table.insert(out, "Each tile is 3 letters: terrain, feature, owner. Odd rows are drawn half a tile to the right, as in the game.")
table.insert(out, "Terrain: g grass, p plains, d desert, t tundra, s snow, H hills, M mountain, c coast, o ocean, l lake.")
table.insert(out, "Feature: . none, ~ river, f forest, j jungle, m marsh, v flood plains, a oasis, i ice, x nuclear fallout, k atoll, w natural wonder, * other. An upper-case feature letter means the tile also has a river.")
local owners = "Owner: . nobody, @ you"
if #ownerLegend > 0 then owners = owners .. ", " .. table.concat(ownerLegend, ", ") end
table.insert(out, owners .. ". C<n><owner> is city n from the list below. ??? is unexplored.")
table.insert(out, "```")
for _, l in ipairs(lines) do table.insert(out, l) end
table.insert(out, "```")

if #cityList > 0 then
  table.insert(out, "Cities on this map:")
  for i, city in ipairs(cityList) do
    local owner = city:GetOwner()
    local flags = ""
    if city:IsCapital() then flags = flags .. ", capital" end
    if owner == playerID then flags = flags .. ", yours" end
    table.insert(out, string.format("C%s %s (%d,%d): %s, population %d, defense %d, health %d%%, %d tiles from center%s",
      string.sub(INDEX_CHARS, i, i), city:GetName(), city:GetX(), city:GetY(), Direct.knownName(playerID, owner), city:GetPopulation(),
      Direct.cityStrength(city), Direct.cityHealth(city), Direct.dist(cx, cy, city:GetX(), city:GetY()), flags))
  end
end

if #resources > 0 then
  table.sort(resources, function(a, b)
    return Direct.dist(cx, cy, a.plot:GetX(), a.plot:GetY()) < Direct.dist(cx, cy, b.plot:GetX(), b.plot:GetY())
  end)
  table.insert(out, "Resources you can see on this map (nearest first; your technologies reveal more later):")
  local useText = {}
  for i, res in ipairs(resources) do
    if i > 40 then
      table.insert(out, string.format("... and %d more resources.", #resources - 40))
      break
    end
    local plot, row = res.plot, res.row
    local kind = Catalog.resourceKind(row)
    local amount = ""
    if kind == "strategic" and plot:GetNumResource() > 0 then amount = " x" .. plot:GetNumResource() end
    local owner = plot:GetRevealedOwner(team, false)
    local whose = "unclaimed"
    if owner == playerID then whose = "yours" elseif owner ~= nil and owner >= 0 then whose = Direct.knownName(playerID, owner) end
    local imp = plot:GetRevealedImprovementType(team, false)
    local state
    if imp ~= nil and imp >= 0 and GameInfo.Improvements[imp] then
      state = "improved: " .. Direct.text(GameInfo.Improvements[imp].Description)
      if plot:IsVisible(team, false) and plot:IsImprovementPillaged() then state = state .. " (pillaged)" end
    else
      useText[row.ID] = useText[row.ID] or Catalog.resourceUse(player, row)
      state = "not improved; to use it " .. useText[row.ID]
    end
    table.insert(out, string.format("(%d,%d) %s%s, %s, %s, %s, %d tiles from center",
      plot:GetX(), plot:GetY(), Direct.text(row.Description), amount, kind, whose, state, Direct.dist(cx, cy, plot:GetX(), plot:GetY())))
  end
else
  table.insert(out, "No resources you can see on this map yet; your technologies reveal more later.")
end
local hidden = Catalog.hiddenResourcesText(player, 5)
if hidden then
  table.insert(out, "Resources your technologies do not show yet, by the technology that reveals them: " .. hidden .. ".")
end

if #units > 0 then
  table.sort(units, function(a, b)
    return Direct.dist(cx, cy, a:GetX(), a:GetY()) < Direct.dist(cx, cy, b:GetX(), b:GetY())
  end)
  table.insert(out, "Units you can see on this map (nearest first):")
  local shown = 0
  for _, u in ipairs(units) do
    if shown >= 40 then
      table.insert(out, string.format("... and %d more units.", #units - shown))
      break
    end
    local owner = u:GetOwner()
    local who = (owner == playerID) and "yours" or Direct.knownName(playerID, owner)
    local str = ""
    if u:GetBaseCombatStrength() > 0 then str = str .. " strength " .. u:GetBaseCombatStrength() end
    if u:GetBaseRangedCombatStrength() > 0 then str = str .. " ranged " .. u:GetBaseRangedCombatStrength() end
    if u:NukeDamageLevel() > 0 then str = str .. " NUCLEAR" end
    local extra = ""
    if u:IsEmbarked() then extra = extra .. ", embarked" end
    table.insert(out, string.format("(%d,%d) %s: %s, health %d%%%s%s, %d tiles from center",
      u:GetX(), u:GetY(), who, Direct.unitName(u), Direct.hpPercent(u:GetCurrHitPoints(), u:GetMaxHitPoints()), str, extra,
      Direct.dist(cx, cy, u:GetX(), u:GetY())))
    shown = shown + 1
  end
else
  table.insert(out, "You see no units on this map right now.")
end

return { Text = table.concat(out, "\n") }
