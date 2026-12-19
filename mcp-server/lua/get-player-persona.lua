local player = Players[playerId]
if player == nil then
  return nil
end

-- Get persona values (returns entire table)
local persona = player:GetPersona()

-- Return the entire persona table
return persona
