-- measure-distance: tile distances computed by the game.
-- Arguments: playerID, from, to. Empty "from" means every city of the player.
local toPlot, err, toCity = Direct.resolveTarget(playerID, to)
if not toPlot then return { Error = err } end
local tx, ty = toPlot:GetX(), toPlot:GetY()
local toLabel = (toCity and (toCity:GetName() .. " ") or "") .. "(" .. tx .. "," .. ty .. ")"
local landRoute = Direct.landRoutes(Players[playerID]:GetTeam())

local out = {}
if from == nil or Direct.trim(from) == "" then
  local rows = {}
  for city in Players[playerID]:Cities() do
    table.insert(rows, { city = city, d = Direct.dist(city:GetX(), city:GetY(), tx, ty) })
  end
  table.sort(rows, function(a, b) return a.d < b.d end)
  table.insert(out, "Distance from your cities to " .. toLabel .. ", nearest first:")
  for i, r in ipairs(rows) do
    if i > 10 then break end
    table.insert(out, string.format("%s (%d,%d): %d tiles, %s", r.city:GetName(), r.city:GetX(), r.city:GetY(), r.d, landRoute(r.city:Plot(), toPlot)))
  end
  if #rows == 0 then table.insert(out, "You have no cities.") end
else
  local fromPlot, err2, fromCity = Direct.resolveTarget(playerID, from)
  if not fromPlot then return { Error = err2 } end
  local fx, fy = fromPlot:GetX(), fromPlot:GetY()
  local fromLabel = (fromCity and (fromCity:GetName() .. " ") or "") .. "(" .. fx .. "," .. fy .. ")"
  table.insert(out, string.format("%s to %s: %d tiles, %s.", fromLabel, toLabel, Direct.dist(fx, fy, tx, ty), landRoute(fromPlot, toPlot)))
end
table.insert(out, "Distances are counted in tiles by the game. Without an explored land route, an army needs embarking or ships, or the land between is not explored yet. Terrain, rivers and roads change how many turns a march takes.")
return { Text = table.concat(out, "\n") }
