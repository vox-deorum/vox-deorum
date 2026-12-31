-- Catalog, technologies: what is researched, the path to a technology, and the turns it takes.
-- Put after catalog.lua.

-- Whether the player's team has a technology. A missing requirement counts as met.
function Catalog.hasTech(me, techType)
  if not techType or techType == "" then return true end
  local id = GameInfoTypes[techType]
  if not id then return true end
  return Teams[me:GetTeam()]:IsHasTech(id)
end

-- The display name of a technology.
function Catalog.techName(techType)
  local row = techType and GameInfo.Technologies[techType]
  return row and Catalog.rowName(row) or tostring(techType)
end

-- Unresearched technologies needed for goalID, prerequisites first (the goal is last).
function Catalog.techPath(me, goalID)
  local team = Teams[me:GetTeam()]
  local seen, order = {}, {}
  -- Add a technology after the ones it needs.
  local function visit(id)
    if not id or seen[id] or team:IsHasTech(id) then return end
    seen[id] = true
    local row = GameInfo.Technologies[id]
    if not row then return end
    for pre in GameInfo.Technology_PrereqTechs{ TechType = row.Type } do
      visit(GameInfoTypes[pre.PrereqTech])
    end
    table.insert(order, id)
  end
  visit(goalID)
  return order
end
