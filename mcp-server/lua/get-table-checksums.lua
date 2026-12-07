-- Checksum the ID and Type of every row in the named GameInfo tables.
-- The MCP server computes the same checksum from Civ5DebugDatabase.db (tableChecksum in database/manager.ts)
-- to prove its ID-to-name mappings match the live game. Keep the arithmetic in sync with that function.
local modulus = 2147483647
local results = {}

-- GameInfo.Eras can hold pre-mod rows. Use the live SQL table if this Lua context supports it.
local function readLiveEras()
  local rows = {}
  for row in DB.Query("SELECT ID, Type FROM Eras") do
    rows[#rows + 1] = { ID = row.ID, Type = row.Type }
  end
  return rows
end

for tableName in string.gmatch(tableNames, "[^,]+") do
  local rows
  if tableName == "Eras" and DB and type(DB.Query) == "function" then
    local ok, eras = pcall(readLiveEras)
    if ok and #eras > 0 then rows = eras end
  end
  if not rows then
    rows = {}
    local gameTable = GameInfo[tableName]
    if gameTable then
      for row in gameTable() do
        rows[#rows + 1] = { ID = row.ID, Type = row.Type }
      end
    end
  end

  -- Fold the rows in ID order as one sequence, so swapped IDs change the checksum
  table.sort(rows, function(a, b) return (a.ID or -1) < (b.ID or -1) end)
  local checksum = 0
  for _, row in ipairs(rows) do
    -- A missing ID or Type counts as empty text, as it does in TypeScript
    local text = tostring(row.ID or "") .. ":" .. tostring(row.Type or "") .. ";"
    for i = 1, #text do
      checksum = (checksum * 31 + string.byte(text, i)) % modulus
    end
  end
  results[tableName] = { Count = #rows, Checksum = checksum }
end

-- Read the locale independently so an unavailable locale never blocks table verification.
local language
if Locale and Locale.GetCurrentLanguage then
  local success, current = pcall(Locale.GetCurrentLanguage)
  if success and type(current) == "table" and type(current.Type) == "string" then
    language = current.Type
  end
end
return { language = language, tables = results }
