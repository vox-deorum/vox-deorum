-- Shared helpers for the direct-control tools (src/tools/direct).
-- The server puts this file before every direct-control script, inside the registered function.
-- Fairness rule: report only what the viewing player could see on screen
-- (revealed tiles, currently visible units, met civilizations).

local Direct = {}

-- The lower-case text of any value, empty for nil.
function Direct.lower(s) return string.lower(tostring(s or "")) end

-- The text without spaces at its ends.
function Direct.trim(s)
  local r = string.gsub(tostring(s or ""), "^%s+", "")
  r = string.gsub(r, "%s+$", "")
  return r
end

-- Localize a text key; fall back to the key itself.
function Direct.text(key)
  if key == nil then return "" end
  local ok, v = pcall(Locale.ConvertTextKey, key)
  if ok and v and v ~= "" then return v end
  return tostring(key)
end

-- Remove Civ V markup such as [COLOR_RED], [ICON_GOLD] and [NEWLINE].
function Direct.plain(s)
  local r = string.gsub(tostring(s or ""), "%[NEWLINE%]", " ")
  r = string.gsub(r, "%[[^%]]*%]", "")
  r = string.gsub(r, "%s+", " ")
  return Direct.trim(r)
end

-- The name of a civilization, a city-state or the Barbarians.
function Direct.civName(pid)
  local p = Players[pid]
  if not p then return "Unknown" end
  if p:IsBarbarian() then return "Barbarians" end
  if p:IsMinorCiv() then return "City-State " .. p:GetName() end
  return p:GetCivilizationShortDescription()
end

-- The name of a civilization as the viewer knows it. An AI seat sees a human's units and land before
-- it meets that human, because the game waits for the human to find the AI.
function Direct.knownName(viewerID, pid)
  if Players[pid]:IsBarbarian() or Direct.hasMet(viewerID, pid) then return Direct.civName(pid) end
  return Players[pid]:IsMinorCiv() and "an unmet city-state" or "an unmet civilization"
end

-- The team ID of a player.
function Direct.teamOf(pid) return Players[pid]:GetTeam() end

-- Whether two players know each other.
function Direct.hasMet(viewerID, pid)
  if viewerID == pid then return true end
  return Teams[Direct.teamOf(viewerID)]:IsHasMet(Direct.teamOf(pid))
end

-- Whether two players are at war.
function Direct.atWar(viewerID, pid)
  if viewerID == pid then return false end
  return Teams[Direct.teamOf(viewerID)]:IsAtWar(Direct.teamOf(pid))
end

-- Parse "X,Y" or "(X, Y)".
function Direct.parseXY(spec)
  local x, y = string.match(tostring(spec or ""), "^%s*%(?%s*(%-?%d+)%s*[,;%s]%s*(%-?%d+)%s*%)?%s*$")
  if x then return tonumber(x), tonumber(y) end
  return nil
end

-- Map.GetPlot with map wrapping.
function Direct.plot(x, y)
  local w, h = Map.GetGridSize()
  if Map.IsWrapX() then x = x % w end
  if Map.IsWrapY() then y = y % h end
  if x < 0 or x >= w or y < 0 or y >= h then return nil end
  return Map.GetPlot(x, y)
end

-- The distance between two tiles, as the game counts it.
function Direct.dist(x1, y1, x2, y2) return Map.PlotDistance(x1, y1, x2, y2) end

-- Returns a function that says whether two tiles are joined by land that the team has explored.
-- Mountains do not join tiles. Unexplored land stays unknown, as it does for a human player.
function Direct.landRoutes(team)
  local regions, count = {}, 0
  -- Whether an army can stand on the tile, as far as the team knows.
  local function open(plot)
    return plot:IsRevealed(team, false) and not plot:IsWater() and not plot:IsMountain()
  end
  -- The number of the region a tile belongs to. The first tile of a region fills all of it.
  local function region(plot)
    if not regions[plot:GetPlotIndex()] then
      count = count + 1
      regions[plot:GetPlotIndex()] = count
      local queue = { plot }
      while #queue > 0 do
        local p = table.remove(queue)
        for direction = 0, DirectionTypes.NUM_DIRECTION_TYPES - 1 do
          local n = Map.PlotDirection(p:GetX(), p:GetY(), direction)
          if n and not regions[n:GetPlotIndex()] and open(n) then
            regions[n:GetPlotIndex()] = count
            table.insert(queue, n)
          end
        end
      end
    end
    return regions[plot:GetPlotIndex()]
  end
  return function(a, b)
    if not open(a) or not open(b) then return "no land route (water or mountain)" end
    return region(a) == region(b) and "joined by explored land" or "no explored land route"
  end
end

-- Find the viewer or an alive civilization or city-state it has met, by civilization name, leader name,
-- adjective or player ID. An unmet one is not found, so the answer does not tell that it exists.
function Direct.findPlayer(viewerID, spec)
  local s = Direct.lower(Direct.trim(spec))
  if s == "" then return nil end
  local n = tonumber(s)
  if n then return Players[n] and Players[n]:IsAlive() and Direct.hasMet(viewerID, n) and n or nil end
  local partial = nil
  for i = 0, GameDefines.MAX_CIV_PLAYERS - 1 do
    local p = Players[i]
    if p and p:IsAlive() and not p:IsBarbarian() and Direct.hasMet(viewerID, i) then
      local names = { p:GetName(), p:GetCivilizationShortDescription(), p:GetCivilizationDescription(), p:GetCivilizationAdjective() }
      for _, nm in ipairs(names) do
        local l = Direct.lower(nm)
        if l == s then return i end
        if not partial and l ~= "" and string.find(l, s, 1, true) then partial = i end
      end
    end
  end
  return partial
end

-- Find a city revealed to the viewer by name or by "X,Y".
function Direct.findCity(viewerID, spec)
  local team = Direct.teamOf(viewerID)
  local x, y = Direct.parseXY(spec)
  if x then
    local plot = Direct.plot(x, y)
    if plot and plot:IsCity() and plot:IsRevealed(team, false) then return plot:GetPlotCity() end
    return nil
  end
  local s = Direct.lower(Direct.trim(spec))
  if s == "" then return nil end
  local partial = nil
  for i = 0, GameDefines.MAX_CIV_PLAYERS - 1 do
    local p = Players[i]
    if p and p:IsAlive() then
      for city in p:Cities() do
        if city:Plot():IsRevealed(team, false) then
          local nm = Direct.lower(city:GetName())
          if nm == s then return city end
          if not partial and string.find(nm, s, 1, true) then partial = city end
        end
      end
    end
  end
  return partial
end

-- The player's city nearest to a place. Returns distance and city, or nil when the player has no city.
function Direct.nearestOwnCity(viewerID, x, y)
  local best, bestCity = nil, nil
  for c in Players[viewerID]:Cities() do
    local d = Direct.dist(c:GetX(), c:GetY(), x, y)
    if not best or d < best then best, bestCity = d, c end
  end
  return best, bestCity
end

-- Resolve a target given as a city name or "X,Y". Returns plot, error, city.
function Direct.resolveTarget(viewerID, spec)
  local team = Direct.teamOf(viewerID)
  local x, y = Direct.parseXY(spec)
  if x then
    local p = Direct.plot(x, y)
    if not p then return nil, "Coordinates (" .. x .. "," .. y .. ") are outside the map." end
    if not p:IsRevealed(team, false) then return nil, "Tile (" .. x .. "," .. y .. ") is not explored yet." end
    local c = nil
    if p:IsCity() then c = p:GetPlotCity() end
    return p, nil, c
  end
  local city = Direct.findCity(viewerID, spec)
  if city then return city:Plot(), nil, city end
  return nil, "No known city named '" .. tostring(spec) .. "'. Use a city name from your reports or coordinates as X,Y."
end

Direct.STRENGTH = { [0] = "Pathetic", [1] = "Weak", [2] = "Poor", [3] = "Average", [4] = "Strong", [5] = "Powerful", [6] = "Immense" }
-- The game's word for a strength comparison.
function Direct.strengthName(v) return Direct.STRENGTH[v] or "Unknown" end

-- The display name of a unit type.
function Direct.unitName(unit)
  local info = GameInfo.Units[unit:GetUnitType()]
  if info then return Direct.text(info.Description) end
  return "Unit"
end

-- Health in percent of the maximum.
function Direct.hpPercent(cur, max)
  if not max or max <= 0 then return 100 end
  return math.floor(cur * 100 / max + 0.5)
end

-- True when the unit is hidden from the viewer's team (invisible unit, or cargo of an invisible transport).
function Direct.hiddenFrom(unit, team)
  if unit:IsInvisible(team, false) then return true end
  if unit:IsCargo() then
    local t = unit:GetTransportUnit()
    if t and t:IsInvisible(team, false) then return true end
  end
  return false
end

-- The defense of a city as the screen shows it.
function Direct.cityStrength(city) return math.floor(city:GetStrengthValue() / 100) end

-- The health of a city in percent.
function Direct.cityHealth(city)
  local max = city:GetMaxHitPoints()
  return Direct.hpPercent(max - city:GetDamage(), max)
end
