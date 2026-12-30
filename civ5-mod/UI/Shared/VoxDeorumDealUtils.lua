-- Reusable data helpers for Vox Deorum DealPayload v1 screens.

VoxDeorumDealUtils = VoxDeorumDealUtils or {}

local delimiter = "!@#$%^!"
local delimiterPattern = string.gsub(delimiter, "(%W)", "%%%1")
local itemFields = { "fromPlayerID", "toPlayerID", "itemType", "amount", "duration", "resourceID", "quantity", "cityID", "thirdPartyTeamID", "techID", "resolutionID", "voteChoice", "numVotes", "repeal" }
local promiseFields = { "promiserID", "recipientID", "promiseType", "targetPlayerID", "duration" }
local symmetricItems = { DEFENSIVE_PACT = true, RESEARCH_AGREEMENT = true, PEACE_TREATY = true, DECLARATION_OF_FRIENDSHIP = true }
local knownPromises = { MILITARY = true, EXPANSION = true, BORDER = true, NO_DIGGING = true, COOP_WAR = true }
local knownItems = {
	GOLD = true, GOLD_PER_TURN = true, MAPS = true, RESOURCES = true, CITIES = true, OPEN_BORDERS = true,
	DEFENSIVE_PACT = true, RESEARCH_AGREEMENT = true, PEACE_TREATY = true, THIRD_PARTY_PEACE = true,
	THIRD_PARTY_WAR = true, ALLOW_EMBASSY = true, DECLARATION_OF_FRIENDSHIP = true, VOTE_COMMITMENT = true,
	TECHS = true, VASSALAGE = true, VASSALAGE_REVOKE = true,
}
local promiseDurationGetters = { MILITARY = "GetMilitaryPromiseDuration", EXPANSION = "GetExpansionPromiseDuration", BORDER = "GetBorderPromiseDuration" }
local promiseStateGetters = { MILITARY = "GetNumTurnsMilitaryPromise", EXPANSION = "GetNumTurnsExpansionPromise", BORDER = "GetNumTurnsBorderPromise" }

-- Safely invoke one object method while preserving false return values.
function VoxDeorumDealUtils.TryCall(object, method, ...)
	if object == nil or type(method) ~= "string" then return false, nil end
	local methodOK, callback = pcall(function(value, name) return value[name] end, object, method)
	if not methodOK or type(callback) ~= "function" then return false, nil end
	return pcall(callback, object, ...)
end

-- Return the native state getter for one standard promise type.
function VoxDeorumDealUtils.PromiseStateGetter(promiseType)
	return promiseStateGetters[promiseType]
end

-- Return a deep data-only copy that preserves shared table references.
function VoxDeorumDealUtils.DeepCopy(value, seen)
	if type(value) ~= "table" then return value end
	seen = seen or {}
	if seen[value] ~= nil then return seen[value] end
	local copy = {}
	seen[value] = copy
	for key, child in pairs(value) do copy[VoxDeorumDealUtils.DeepCopy(key, seen)] = VoxDeorumDealUtils.DeepCopy(child, seen) end
	return copy
end

-- Read the standard deal duration through a guarded game binding.
function VoxDeorumDealUtils.DefaultDealDuration(game)
	game = game or Game
	if game == nil or type(game.GetDealDuration) ~= "function" then return nil end
	local ok, value = pcall(game.GetDealDuration)
	return ok and value or nil
end

-- Return the fixed live duration for one ordinary item type.
function VoxDeorumDealUtils.DurationForItem(itemType, game)
	game = game or Game
	local fallback = VoxDeorumDealUtils.DefaultDealDuration(game)
	if itemType == "PEACE_TREATY" or itemType == "THIRD_PARTY_PEACE" then
		if game ~= nil and type(game.GetPeaceDuration) == "function" then
			local ok, value = pcall(game.GetPeaceDuration)
			if ok then return value end
		end
		return fallback
	elseif itemType == "DECLARATION_OF_FRIENDSHIP" then
		if game ~= nil and type(game.GetRelationshipDuration) == "function" then
			local ok, value = pcall(game.GetRelationshipDuration)
			if ok then return value end
		end
		return fallback
	elseif itemType == "GOLD_PER_TURN" or itemType == "RESOURCES" or itemType == "OPEN_BORDERS" or itemType == "DEFENSIVE_PACT" or itemType == "RESEARCH_AGREEMENT" then
		return fallback
	end
	return nil
end

-- Return the fixed live duration for one authorable promise type.
function VoxDeorumDealUtils.DurationForPromise(promiseType, game, gameDefines)
	game, gameDefines = game or Game, gameDefines or GameDefines
	if promiseType == "COOP_WAR" then return gameDefines and gameDefines.COOP_WAR_SOON_COUNTER or nil end
	local getter = promiseDurationGetters[promiseType]
	if getter ~= nil and game ~= nil and type(game[getter]) == "function" then
		local ok, value = pcall(game[getter])
		if ok then return value end
	end
	return nil
end

-- Build a stable scalar key from a declared field list.
function VoxDeorumDealUtils.StableKey(entry, fields)
	local values = {}
	for _, field in ipairs(fields) do values[#values + 1] = field .. "=" .. tostring(entry[field]) end
	return table.concat(values, "|")
end

-- Keep canonical item fields and stamp its fixed live duration.
function VoxDeorumDealUtils.NormalizeItem(item, game)
	local out = {}
	for _, field in ipairs(itemFields) do if item[field] ~= nil then out[field] = item[field] end end
	local duration = VoxDeorumDealUtils.DurationForItem(out.itemType, game)
	if duration ~= nil then out.duration = duration else out.duration = nil end
	return out
end

-- Keep canonical promise fields and stamp its fixed live duration.
function VoxDeorumDealUtils.NormalizePromise(promise, game, gameDefines)
	local out = {}
	for _, field in ipairs(promiseFields) do if promise[field] ~= nil then out[field] = promise[field] end end
	local duration = VoxDeorumDealUtils.DurationForPromise(out.promiseType, game, gameDefines)
	if duration ~= nil then out.duration = duration else out.duration = nil end
	return out
end

-- Normalize, symmetrize, and sort an ordinary item array.
function VoxDeorumDealUtils.NormalizeItems(items, game)
	local out = {}
	for _, item in ipairs(items or {}) do out[#out + 1] = VoxDeorumDealUtils.NormalizeItem(item, game) end
	local originalCount = #out
	for index = 1, originalCount do
		local item = out[index]
		if symmetricItems[item.itemType] then
			local found = false
			for _, candidate in ipairs(out) do
				if candidate.itemType == item.itemType and candidate.fromPlayerID == item.toPlayerID and candidate.toPlayerID == item.fromPlayerID then found = true break end
			end
			if not found then
				local twin = VoxDeorumDealUtils.DeepCopy(item)
				twin.fromPlayerID, twin.toPlayerID = item.toPlayerID, item.fromPlayerID
				out[#out + 1] = twin
			end
		end
	end
	-- Sort items by every canonical discriminator.
	table.sort(out, function(a, b) return VoxDeorumDealUtils.StableKey(a, itemFields) < VoxDeorumDealUtils.StableKey(b, itemFields) end)
	return out
end

-- Normalize, symmetrize, and sort a promise array.
function VoxDeorumDealUtils.NormalizePromises(promises, game, gameDefines)
	local out = {}
	for _, promise in ipairs(promises or {}) do out[#out + 1] = VoxDeorumDealUtils.NormalizePromise(promise, game, gameDefines) end
	local originalCount = #out
	for index = 1, originalCount do
		local promise = out[index]
		if promise.promiseType == "COOP_WAR" then
			local found = false
			for _, candidate in ipairs(out) do
				if candidate.promiseType == "COOP_WAR" and candidate.promiserID == promise.recipientID and candidate.recipientID == promise.promiserID and candidate.targetPlayerID == promise.targetPlayerID then found = true break end
			end
			if not found then
				local twin = VoxDeorumDealUtils.DeepCopy(promise)
				twin.promiserID, twin.recipientID = promise.recipientID, promise.promiserID
				out[#out + 1] = twin
			end
		end
	end
	-- Sort promises by every canonical discriminator.
	table.sort(out, function(a, b) return VoxDeorumDealUtils.StableKey(a, promiseFields) < VoxDeorumDealUtils.StableKey(b, promiseFields) end)
	return out
end

-- Return a stable ordinary-item scratch fingerprint.
function VoxDeorumDealUtils.ItemFingerprint(items, game)
	local keys = {}
	for _, item in ipairs(VoxDeorumDealUtils.NormalizeItems(items, game)) do keys[#keys + 1] = VoxDeorumDealUtils.StableKey(item, itemFields) end
	return table.concat(keys, "\n")
end

-- Return a stable full semantic fingerprint for Accept protection.
function VoxDeorumDealUtils.SemanticFingerprint(items, promises, game, gameDefines)
	local keys = { VoxDeorumDealUtils.ItemFingerprint(items, game), "PROMISES" }
	for _, promise in ipairs(VoxDeorumDealUtils.NormalizePromises(promises, game, gameDefines)) do keys[#keys + 1] = VoxDeorumDealUtils.StableKey(promise, promiseFields) end
	return table.concat(keys, "\n")
end

-- Return whether one ID identifies a living major civilization in the supplied game tables.
function VoxDeorumDealUtils.IsLivingMajor(playerID, players, gameDefines)
	players, gameDefines = players or Players, gameDefines or GameDefines
	if not VoxDeorumDealUtils.IsInteger(playerID) or type(gameDefines) ~= "table" or playerID < 0 or playerID >= gameDefines.MAX_MAJOR_CIVS then return false end
	local player = players and players[playerID] or nil
	local aliveOK, alive = VoxDeorumDealUtils.TryCall(player, "IsAlive")
	local minorOK, minor = VoxDeorumDealUtils.TryCall(player, "IsMinorCiv")
	local barbarianOK, barbarian = VoxDeorumDealUtils.TryCall(player, "IsBarbarian")
	return aliveOK and minorOK and barbarianOK and alive == true and minor ~= true and barbarian ~= true
end

-- Return whether both principals may legally prepare a cooperative war against one target.
function VoxDeorumDealUtils.IsLegalCoopWarTarget(actorID, counterpartID, targetID, players, teams, gameDefines, coopWarStates)
	players, teams, gameDefines, coopWarStates = players or Players, teams or Teams, gameDefines or GameDefines, coopWarStates or CoopWarStates
	if not VoxDeorumDealUtils.IsLivingMajor(targetID, players, gameDefines) or targetID == actorID or targetID == counterpartID then return false, "target-invalid", "target-invalid" end
	local firstReason, finalReason = nil, nil
	-- Preserve the screen's first status reason and final projection reason while evaluating every gate.
	local function reject(reason)
		firstReason, finalReason = firstReason or reason, reason
	end
	local actor, counterpart, target = players and players[actorID] or nil, players and players[counterpartID] or nil, players and players[targetID] or nil
	local actorTeamOK, actorTeamID = VoxDeorumDealUtils.TryCall(actor, "GetTeam")
	local counterpartTeamOK, counterpartTeamID = VoxDeorumDealUtils.TryCall(counterpart, "GetTeam")
	local targetTeamOK, targetTeamID = VoxDeorumDealUtils.TryCall(target, "GetTeam")
	if not actorTeamOK or not counterpartTeamOK or not targetTeamOK or type(actorTeamID) ~= "number" or type(counterpartTeamID) ~= "number" or type(targetTeamID) ~= "number" then reject("contact")
	else
		local actorMetOK, actorMet = VoxDeorumDealUtils.TryCall(teams and teams[actorTeamID] or nil, "IsHasMet", targetTeamID)
		local counterpartMetOK, counterpartMet = VoxDeorumDealUtils.TryCall(teams and teams[counterpartTeamID] or nil, "IsHasMet", targetTeamID)
		if not actorMetOK or not counterpartMetOK or actorMet ~= true or counterpartMet ~= true then reject("contact") end
	end
	local actorValidOK, actorValid = VoxDeorumDealUtils.TryCall(actor, "IsValidCoopWarTarget", targetID, false)
	local counterpartValidOK, counterpartValid = VoxDeorumDealUtils.TryCall(counterpart, "IsValidCoopWarTarget", targetID, false)
	if not actorValidOK or not counterpartValidOK or actorValid ~= true or counterpartValid ~= true then reject("target-unavailable") end
	local preparing = type(coopWarStates) == "table" and coopWarStates.COOP_WAR_STATE_PREPARING or nil
	local actorStateOK, actorState = VoxDeorumDealUtils.TryCall(actor, "GetCoopWarAcceptedState", counterpartID, targetID)
	local counterpartStateOK, counterpartState = VoxDeorumDealUtils.TryCall(counterpart, "GetCoopWarAcceptedState", actorID, targetID)
	if preparing == nil or not actorStateOK or not counterpartStateOK then reject("state-unavailable")
	elseif actorState == preparing or counterpartState == preparing then reject("preparing") end
	return firstReason == nil, firstReason, finalReason
end

-- Return whether a value is a finite Lua integer.
local function isInteger(value)
	return type(value) == "number" and value == value and value % 1 == 0
end

-- Return whether a table is a dense one-based array.
local function isArray(value)
	if type(value) ~= "table" then return false end
	local count = 0
	for key, _ in pairs(value) do if not isInteger(key) or key < 1 then return false else count = count + 1 end end
	return count == #value
end

-- Return whether two IDs form one valid directed principal pair.
local function isPairDirection(fromPlayerID, toPlayerID, actorID, counterpartID)
	return (fromPlayerID == actorID and toPlayerID == counterpartID) or (fromPlayerID == counterpartID and toPlayerID == actorID)
end

-- Validate one ordinary term's DealPayload v1 fields.
local function validateItem(item, actorID, counterpartID)
	if type(item) ~= "table" or not knownItems[item.itemType] then return false end
	if not isInteger(item.fromPlayerID) or not isInteger(item.toPlayerID) or not isPairDirection(item.fromPlayerID, item.toPlayerID, actorID, counterpartID) then return false end
	if item.duration ~= nil and not isInteger(item.duration) then return false end
	if item.name ~= nil and type(item.name) ~= "string" then return false end
	local kind = item.itemType
	if kind == "GOLD" or kind == "GOLD_PER_TURN" then return isInteger(item.amount) end
	if kind == "RESOURCES" then return isInteger(item.resourceID) and isInteger(item.quantity) end
	if kind == "CITIES" then return isInteger(item.cityID) end
	if kind == "THIRD_PARTY_PEACE" or kind == "THIRD_PARTY_WAR" then return isInteger(item.thirdPartyTeamID) end
	if kind == "TECHS" then return isInteger(item.techID) end
	if kind == "VOTE_COMMITMENT" then return isInteger(item.resolutionID) and isInteger(item.voteChoice) and isInteger(item.numVotes) and (item.repeal == nil or type(item.repeal) == "boolean") end
	return true
end

-- Validate one promise term's DealPayload v1 fields.
local function validatePromise(promise, actorID, counterpartID)
	if type(promise) ~= "table" or not knownPromises[promise.promiseType] then return false end
	if not isInteger(promise.promiserID) or not isInteger(promise.recipientID) or not isPairDirection(promise.promiserID, promise.recipientID, actorID, counterpartID) then return false end
	if promise.duration ~= nil and not isInteger(promise.duration) then return false end
	if promise.promiseType == "COOP_WAR" then return isInteger(promise.targetPlayerID) end
	return promise.targetPlayerID == nil
end

-- Validate a complete DealPayload v1 before normalization or game calls.
function VoxDeorumDealUtils.ValidatePayload(deal, actorID, counterpartID)
	if type(deal) ~= "table" or deal.version ~= 1 or not isArray(deal.items) or not isArray(deal.promises) then return false end
	if deal.message ~= nil and type(deal.message) ~= "string" then return false end
	if deal.rationale ~= nil and type(deal.rationale) ~= "string" then return false end
	for _, item in ipairs(deal.items) do if not validateItem(item, actorID, counterpartID) then return false end end
	for _, promise in ipairs(deal.promises) do if not validatePromise(promise, actorID, counterpartID) then return false end end
	return true
end

-- Removing a delimiter can join the text on either side into another delimiter.
function VoxDeorumDealUtils.StripDelimiter(text)
	local clean, removed = tostring(text or ""), 0
	repeat
		clean, removed = string.gsub(clean, delimiterPattern, "")
	until removed == 0
	return clean
end

-- Civilization V draws UI text from the bitmap atlases in
-- Assets/UI/Fonts/Tw Cent MT/TwCenMT*.ggxml, and those carry only U+0020-U+007E,
-- U+00A0-U+00FF, OE/oe, and R-acute. Every other codepoint draws *nothing at all* --
-- the character is silently missing rather than shown as a fallback box. Two sources
-- routinely produce such text on the diplomacy path: a fullwidth IME (U+FF01-U+FF5E,
-- so a typed "，" vanishes) and model prose (em dashes, curly quotes, ellipses,
-- U+02BB). Each of those has an exact ASCII counterpart, so folding them is lossless
-- in meaning and safe in both directions.
--
-- Ideographs, emoji, and other scripts have no ASCII counterpart and are deliberately
-- left untouched: the game cannot render them either way, and rewriting them would
-- corrupt the outbound message the envoy reads.
local punctuationFolds = {
	-- General Punctuation dashes (U+2010-U+2015) and the minus sign (U+2212).
	["\226\128\144"] = "-", ["\226\128\145"] = "-", ["\226\128\146"] = "-",
	["\226\128\147"] = "-", ["\226\128\148"] = "-", ["\226\128\149"] = "-",
	["\226\136\146"] = "-",
	-- Curly quotes and primes (U+2018-U+201F, U+2032-U+2033).
	["\226\128\152"] = "'", ["\226\128\153"] = "'", ["\226\128\154"] = ",",
	["\226\128\155"] = "'", ["\226\128\156"] = "\"", ["\226\128\157"] = "\"",
	["\226\128\158"] = "\"", ["\226\128\159"] = "\"",
	["\226\128\178"] = "'", ["\226\128\179"] = "\"",
	-- Bullet, ellipsis, angle quotes, fraction slash.
	["\226\128\162"] = "*", ["\226\128\166"] = "...",
	["\226\128\185"] = "<", ["\226\128\186"] = ">", ["\226\129\132"] = "/",
	-- Exotic spaces (U+2002-U+200A, U+202F) collapse to one space; ZWSP disappears.
	["\226\128\130"] = " ", ["\226\128\131"] = " ", ["\226\128\132"] = " ",
	["\226\128\133"] = " ", ["\226\128\134"] = " ", ["\226\128\135"] = " ",
	["\226\128\136"] = " ", ["\226\128\137"] = " ", ["\226\128\138"] = " ",
	["\226\128\175"] = " ", ["\226\128\139"] = "",
	-- Modifier letter apostrophes, as in "Hawai'i" (U+02B9-U+02BC).
	["\202\185"] = "'", ["\202\186"] = "\"", ["\202\187"] = "'", ["\202\188"] = "'",
	-- CJK punctuation an IME emits alongside the fullwidth forms (U+3000-U+3002,
	-- U+300C-U+300D, U+3010-U+3011). Brackets fold to parentheses, never to "[",
	-- so a fold can never manufacture Civ 5 markup.
	["\227\128\128"] = " ", ["\227\128\129"] = ",", ["\227\128\130"] = ".",
	["\227\128\140"] = "\"", ["\227\128\141"] = "\"",
	["\227\128\144"] = "(", ["\227\128\145"] = ")",
}

-- Fold one UTF-8 sequence: an explicit counterpart first, then the fullwidth block.
local function foldSequence(sequence)
	local mapped = punctuationFolds[sequence]
	if mapped ~= nil then return mapped end
	-- U+FF01-U+FF5E are ASCII 0x21-0x7E shifted by 0xFEE0, which in UTF-8 means the
	-- EF BC and EF BD lead pairs with a fixed offset on the trailing byte.
	if #sequence == 3 and string.byte(sequence, 1) == 239 then
		local lead, trail = string.byte(sequence, 2), string.byte(sequence, 3)
		if lead == 188 and trail >= 129 then return string.char(trail - 96) end
		if lead == 189 and trail <= 158 then return string.char(trail - 32) end
	end
	return sequence
end

-- Replace punctuation the Civ 5 font cannot draw with its ASCII counterpart. Valid
-- UTF-8 lets one pass claim a whole sequence: continuation bytes never start one.
function VoxDeorumDealUtils.FoldUnrenderablePunctuation(text)
	local folded = string.gsub(tostring(text or ""), "[\194-\244][\128-\191]*", foldSequence)
	return folded
end

-- Remove the named-pipe delimiter and trim a message for serialization.
function VoxDeorumDealUtils.SanitizeMessage(text)
	local clean = VoxDeorumDealUtils.StripDelimiter(text)
	clean = string.gsub(clean, "^%s+", "")
	clean = string.gsub(clean, "%s+$", "")
	return clean
end

VoxDeorumDealUtils.ItemFields = itemFields
VoxDeorumDealUtils.PromiseFields = promiseFields
VoxDeorumDealUtils.SymmetricItems = symmetricItems
VoxDeorumDealUtils.IsInteger = isInteger
