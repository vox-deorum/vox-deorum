-- Catalog, resources: how to use one, and which are still hidden. Put after technologies.lua.
-- Game rules only.

-- Improvements a Worker builds to work this resource, as {imp = row, tech = id or nil}.
-- Improvements of other civilizations and those only great people create are left out.
function Catalog.resourceImprovements(me, row)
  local list, seen = {}, {}
  local myCiv = GameInfo.Civilizations[me:GetCivilizationType()]
  for ir in GameInfo.Improvement_ResourceTypes{ ResourceType = row.Type } do
    local imp = GameInfo.Improvements[ir.ImprovementType]
    local foreign = imp and imp.CivilizationType and (not myCiv or imp.CivilizationType ~= myCiv.Type)
    if imp and not seen[imp.Type] and not foreign and not imp.CreatedByGreatPerson and not imp.GraphicalOnly then
      local build = nil
      for b in GameInfo.Builds{ ImprovementType = imp.Type } do build = b break end
      if build then
        seen[imp.Type] = true
        table.insert(list, { imp = imp, tech = build.PrereqTech and GameInfoTypes[build.PrereqTech] or nil })
      end
    end
  end
  return list
end

-- How to put a resource to use: the improvement, the technology it needs, and when that is.
function Catalog.resourceUse(me, row)
  local team = Teams[me:GetTeam()]
  local imps = Catalog.resourceImprovements(me, row)
  local parts = {}
  for i, e in ipairs(imps) do
    if i > 2 then break end
    local s = Catalog.rowName(e.imp)
    if e.tech and not team:IsHasTech(e.tech) then
      local path = Catalog.techPath(me, e.tech)
      local state = me:GetCurrentResearch() == e.tech and "being researched"
        or (#path .. (#path == 1 and " technology away" or " technologies away"))
      s = s .. string.format(", needs %s (%s)", Catalog.rowName(GameInfo.Technologies[e.tech]), state)
    else
      s = s .. ", you can build it now"
    end
    table.insert(parts, s)
  end
  local text
  if #parts == 0 then
    text = "no Worker improvement works it; a city working the tile or a special building uses it"
  else
    text = "a Worker builds a " .. table.concat(parts, "; or a ")
  end
  if row.TechCityTrade and not Catalog.hasTech(me, row.TechCityTrade) then
    local first = imps[1] and imps[1].tech and GameInfo.Technologies[imps[1].tech]
    if not first or first.Type ~= row.TechCityTrade then
      text = text .. "; it counts for your empire only after " .. Catalog.techName(row.TechCityTrade)
    end
  end
  return text
end

-- Resource types the player cannot see yet, grouped by the technology that reveals them,
-- nearest technology first. Game rules only: no locations.
function Catalog.hiddenResourcesText(me, maxTechs)
  local byTech, order = {}, {}
  for row in GameInfo.Resources() do
    if row.TechReveal and not Catalog.hasTech(me, row.TechReveal) then
      if not byTech[row.TechReveal] then
        byTech[row.TechReveal] = {}
        local id = GameInfoTypes[row.TechReveal]
        table.insert(order, { type = row.TechReveal, dist = id and #Catalog.techPath(me, id) or 99 })
      end
      table.insert(byTech[row.TechReveal], Catalog.rowName(row))
    end
  end
  if #order == 0 then return nil end
  table.sort(order, function(a, b) if a.dist ~= b.dist then return a.dist < b.dist end return a.type < b.type end)
  local parts = {}
  for i, t in ipairs(order) do
    if i > (maxTechs or 6) then break end
    table.insert(parts, string.format("%s (%d away): %s", Catalog.techName(t.type), t.dist, table.concat(byTech[t.type], ", ")))
  end
  return table.concat(parts, "; ")
end

-- "bonus", "strategic" or "luxury".
function Catalog.resourceKind(row)
  local u = row and row.ResourceUsage or 0
  if u == 1 then return "strategic" elseif u == 2 then return "luxury" end
  return "bonus"
end
