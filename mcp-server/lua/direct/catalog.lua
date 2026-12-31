-- Names and lookup of the game's items, for scripts that explain or list them.
-- Put after helpers.lua. The files technologies.lua and resources.lua add to it.
-- Fairness: the player's own data, its own options, met civilizations and revealed cities only.
-- Game rules (requirements, costs) are public knowledge, like the Civilopedia.

local Catalog = {}

-- The display name of a game entry.
function Catalog.rowName(row)
  if not row then return "?" end
  local n = Direct.text(row.Description or row.ShortDescription or row.Type)
  if n == "" then n = tostring(row.Type) end
  return n
end
