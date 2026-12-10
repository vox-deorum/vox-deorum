-- Show the Vox Deorum newspaper archive and read issues delivered through the bridge.
--
-- Auto-binds to VoxDeorumNewspaper.xml. The context is shown directly with
-- ContextPtr:SetHide(false), matching the HumanPanel pattern, so it does not sit
-- in UIManager's popup queue and cannot leave native popups hidden behind it.
--
-- Bridge delivery provides { issue, bundle, assets, state, cacheRoot }.
-- Field shapes are owned by vox-agents/src/newspaper/contracts/{issue,reader}.ts
-- and contracts/render.ts. This viewer reads
-- issue.pages, issue.items, bundle.profile, bundle.header, bundle.pages,
-- bundle.pages[].strips, bundle.pages[].actions, bundle.pages[].voteSlots,
-- bundle.header.tabs, and state.{activePageId,scrollByPage,votes}. The assets
-- map turns a strip fileName or vote asset id into an absolute DDS path.
--
-- Images are optional. Every strip path is checked with
-- Game.IsNewspaperTextureAvailable(cacheRoot, path, pixelWidth, pixelHeight)
-- before SetTexture. Missing binding, missing file, bad header, or wrong
-- dimensions keep the page on the native text fallback. The fallback still
-- renders every page, paragraph, typed link, and vote from structured data.

pcall(include, "VoxDeorumSeat")
include("VoxDeorumNewspaperData")
include("VoxDeorumNewspaperArchive")

-- Page geometry in game control units. The render bundle is in CSS pixels, so
-- one scale factor converts every measured rectangle and image strip.
local HEADER_TOP = 32
local PAGE_TEXT_LEFT = 16
local STATUS_SECONDS = 4
local REPLY_TIMEOUT_SECONDS = 15
local RENDER_TIMEOUT_SECONDS = 90
-- Keep request IDs distinct even when a load recreates this Lua context.
local REQUEST_PREFIX = "newspaper:" .. tostring(os.clock()) .. ":" .. tostring({}) .. ":"
local OPEN_ERROR = "TXT_KEY_VD_NEWSPAPER_OPEN_ERROR"
local LIST_ERROR = "TXT_KEY_VD_NEWSPAPER_LIST_ERROR"
-- What a pending request is waiting on: the list, the archive lookup, or the
-- backend rendering the issue after VoxDeorumNewspaperPrepare accepted it.
local STAGE_KEYS = {
	list = "TXT_KEY_VD_NEWSPAPER_STAGE_LIST",
	fetch = "TXT_KEY_VD_NEWSPAPER_STAGE_FETCH",
	print = "TXT_KEY_VD_NEWSPAPER_STAGE_PRINT",
}
local TAB_HEIGHT = 26
local LINE_GAP = 6
local WINDOW_MARGIN = 40
local WINDOW_TOP = 40
local WINDOW_BOTTOM = 20
local WINDOW_CHROME_WIDTH = 24
-- Internal reader setting. Changing zoom requires a fresh export for the new view.
local READER_ZOOM = 1

-- Publication data, committed only after a candidate delivery validates.
local m_issue = nil
local m_bundle = nil
local m_assets = {}
local m_cacheRoot = nil
local m_itemsById = {}
local m_pages = {}
local m_pageById = {}
local m_renderPages = {}
local m_activePageId = nil
local m_windowWidth = 1000
local m_windowHeight = 720
local m_contentWidth = 900
local m_headerHeight = 0

-- Reader state that survives closing and reopening this context.
local m_scrollByPage = {}
local m_nativeScrollByPage = {}
local m_votes = {}
local m_readerOpen = false
local m_readerLive = false
local m_detailOpen = false
local m_listOpen = false
local m_list = nil
-- Error or timeout key shown in the issue list's press strip in place of progress.
local m_listMessage = nil
local m_scope = nil
local m_requestSerial = 0
local m_request = nil
local m_debugDelivery = nil
local m_lastDisplayedFixture = nil
local m_bundleView = nil
local m_layoutView = nil
local m_lastDisplayedView = nil
local m_useRenderedLayout = false
local m_nativeArticlePageId = nil

-- Dynamic control ownership. Images are unloaded before their parents are
-- cleared, and the highlight lists drive shared vote state on the current page.
local m_headerImages = {}
local m_pageImages = {}
local m_voteHighlights = {}
local m_tabUnderlines = {}
local m_textureChecks = {}
local m_scale = 1
local m_pageScale = 1
local m_pageRendered = false
local m_statusSeconds = 0
local m_scrollRestoreFrames = 0

-- Native UI work queued by bridge callbacks. The DLL runs registered functions from
-- game-core pumps, so callbacks only validate and queue; the UI frame does the drawing.
local m_uiQueue = {}

local onUpdate
local followLink
local dispatchAction
local selectPage
local closeReader
local hideNewspaper
local requestOpen
local requestList

-- Read the physical publication space remaining inside the current game window.
local function currentView()
	local getScreenSize = UIManager and UIManager.GetScreenSizeVal
	local ok, screenWidth, screenHeight
	if type(getScreenSize) == "function" then ok, screenWidth, screenHeight = pcall(getScreenSize, UIManager) end
	if not ok or type(screenWidth) ~= "number" or type(screenHeight) ~= "number" then
		screenWidth, screenHeight = 1040, 760
	end
	return {
		width = math.max(1, math.floor(screenWidth - WINDOW_MARGIN - WINDOW_CHROME_WIDTH)),
		height = math.max(1, math.floor(screenHeight - WINDOW_TOP - WINDOW_BOTTOM - HEADER_TOP)),
		zoom = math.max(0.5, math.min(2, READER_ZOOM)),
	}
end

-- Round an absolute CSS edge once, so neighboring controls share the same boundary.
local function scaledEdge(value)
	return math.floor(value * m_scale + 0.5)
end

-- Convert a CSS rectangle using its shared edges instead of rounding its size independently.
local function scaledRect(rect)
	local x, y = scaledEdge(rect.x), scaledEdge(rect.y)
	return x, y, scaledEdge(rect.x + rect.width) - x, scaledEdge(rect.y + rect.height) - y
end

-- Both views start hidden until the player asks for a newspaper.
ContextPtr:SetHide(true)
Controls.DialogDim:SetHide(true)
Controls.NewspaperGrid:SetHide(true)
Controls.DetailOverlay:SetHide(true)
Controls.IssueListGrid:SetHide(true)

-- Return the publication title, or a neutral reader label.
local function publicationTitle()
	if m_issue ~= nil and type(m_issue.publication) == "table" and type(m_issue.publication.title) == "string" then
		return m_issue.publication.title
	end
	return Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_TITLE")
end

-- ============================================================ texture safety

-- Return whether a DDS path passed the narrow file and header check.
local function textureAvailable(path, width, height)
	if type(path) ~= "string" or path == "" or type(m_cacheRoot) ~= "string" then return false end
	if type(width) ~= "number" or type(height) ~= "number" or width <= 0 or height <= 0 then return false end
	local key = path .. "|" .. tostring(width) .. "x" .. tostring(height)
	if m_textureChecks[key] ~= nil then return m_textureChecks[key] end

	local available = false
	local checker = nil
	if Game ~= nil then
		local ok, value = pcall(function() return Game.IsNewspaperTextureAvailable end)
		if ok and type(value) == "function" then checker = value end
	end
	if checker ~= nil then
		local ok, result = pcall(checker, m_cacheRoot, path, width, height)
		available = ok and result == true
	end
	m_textureChecks[key] = available
	return available
end

-- Return whether every strip in one region has a verified texture.
local function stripsAvailable(strips)
	if type(strips) ~= "table" or #strips == 0 then return false end
	for _, strip in ipairs(strips) do
		if type(strip) ~= "table" then return false end
		local path = m_assets[strip.fileName]
		if not textureAvailable(path, strip.pixelWidth, strip.pixelHeight) then return false end
	end
	return true
end

-- Return the exported vote icon edge in pixels for the bundle's raster scale.
local function voteIconPixelSize()
	local rasterScale = 1
	if type(m_bundle) == "table" and type(m_bundle.profile) == "table" then
		local value = tonumber(m_bundle.profile.rasterScale)
		if value ~= nil and value > 0 then rasterScale = value end
	end
	return math.max(1, math.floor(24 * rasterScale + 0.5))
end

-- Return whether every vote icon on one page passed the texture check.
local function voteIconsAvailable(page)
	local pixelSize = voteIconPixelSize()
	for _, slot in ipairs(page.voteSlots or {}) do
		if type(slot) == "table" then
			local neutral = m_assets[slot.neutralAssetId]
			local selected = m_assets[slot.selectedAssetId]
			if not textureAvailable(neutral, pixelSize, pixelSize) then return false end
			if not textureAvailable(selected, pixelSize, pixelSize) then return false end
		end
	end
	return true
end

-- Release one previously displayed texture without raising on older builds.
local function releaseImage(image)
	if image == nil then return end
	local ok, unload = pcall(function() return image.UnloadTexture end)
	if not ok or type(unload) ~= "function" then return end
	pcall(unload, image)
end

-- Release every image in a tracked list and empty the list.
local function releaseImages(images)
	for index = #images, 1, -1 do
		releaseImage(images[index])
		images[index] = nil
	end
end

-- Clear a dynamic container after releasing its displayed textures.
local function clearContainer(container, images)
	releaseImages(images)
	if container ~= nil then container:DestroyAllChildren() end
end

-- ============================================================ fixture adapter

-- Return whether a page id exists in the loaded issue.
local function hasPage(pageId)
	return type(pageId) == "string" and m_pageById[pageId] ~= nil
end

-- Install a validated candidate, preserving local reader state for the same publication and receiver.
local function loadFixture(fixture, indexed)
	local issue = fixture.issue
	local newIssue = m_issue == nil or m_issue.issueId ~= issue.issueId or m_issue.campaignId ~= issue.campaignId
		or m_issue.timelineId ~= issue.timelineId or m_issue.receiver.playerId ~= issue.receiver.playerId
	m_issue = issue
	m_bundle = fixture.bundle
	m_assets = type(fixture.assets) == "table" and fixture.assets or {}
	m_cacheRoot = type(fixture.cacheRoot) == "string" and fixture.cacheRoot or nil
	m_textureChecks = {}
	m_itemsById = indexed.itemsById
	m_pages = indexed.pages
	m_pageById = indexed.pageById
	m_renderPages = indexed.renderPages

	if newIssue then
		local initial = type(fixture.state) == "table" and fixture.state or {}
		m_votes = {}
		for itemId, vote in pairs(initial.votes or {}) do
			if (vote == "up" or vote == "down") and m_itemsById[itemId] ~= nil then
				m_votes[itemId] = vote
			end
		end
		m_scrollByPage = {}
		m_nativeScrollByPage = {}
		for pageId, offset in pairs(initial.scrollByPage or {}) do
			local number = tonumber(offset)
			if hasPage(pageId) and number ~= nil and number == number and number < math.huge then
				m_scrollByPage[pageId] = math.max(0, number)
			end
		end
		m_activePageId = hasPage(initial.activePageId) and initial.activePageId or m_pages[1].id
	end

	if not hasPage(m_activePageId) then m_activePageId = m_pages[1].id end
end

-- Return the active page record.
local function activePage()
	return m_pageById[m_activePageId]
end

-- Return the current vote for an item, treating an absent entry as no vote.
local function getVote(itemId)
	local vote = m_votes[itemId]
	if vote == "up" or vote == "down" then return vote end
	return "none"
end

-- Toggle one item's vote and refresh every visible copy on the active page.
local function toggleVote(itemId, value)
	if itemId == nil or (value ~= "up" and value ~= "down") then return end
	if getVote(itemId) == value then
		m_votes[itemId] = nil
	else
		m_votes[itemId] = value
	end
	for _, direction in ipairs({ "up", "down" }) do
		local selected = getVote(itemId) == direction
		for _, entry in ipairs(m_voteHighlights[itemId .. "|" .. direction] or {}) do
			if entry.box ~= nil then entry.box:SetHide(not selected) end
			if entry.neutral ~= nil then
				entry.neutral:SetHide(selected)
				entry.selected:SetHide(not selected)
			end
		end
	end
end

-- ============================================================ status and scroll

-- Show a temporary explanation beside the close button.
local function showStatus(text)
	Controls.StatusLabel:SetText(text or "")
	m_statusSeconds = STATUS_SECONDS
	ContextPtr:SetUpdate(onUpdate)
end

-- Return the pixel distance the active page can scroll.
local function scrollRange()
	local contentHeight = Controls.ScrollContent:GetSizeY()
	local viewportHeight = Controls.PageScroll:GetSizeY()
	return math.max(0, contentHeight - viewportHeight)
end

-- Save each page mode's distance and masthead size so header changes preserve the reading point.
local function saveScroll()
	if m_activePageId == nil then return end
	local range = scrollRange()
	local offsets = m_pageRendered and m_scrollByPage or m_nativeScrollByPage
	offsets[m_activePageId] = {
		distance = (Controls.PageScroll:GetScrollValue() * range) / m_pageScale,
		headerHeight = m_headerHeight / m_pageScale,
	}
end

-- Restore one page's scroll offset after its content has been rebuilt.
local function restoreScroll(pageId)
	if pageId == nil then return end
	local offsets = m_pageRendered and m_scrollByPage or m_nativeScrollByPage
	local saved = offsets[pageId]
	-- Delivered positive numeric state uses page-local CSS offsets. Local snapshots
	-- preserve progress through the masthead or distance into the articles.
	local offset = type(saved) == "number" and saved > 0 and m_headerHeight + saved * m_pageScale or 0
	if type(saved) == "table" and saved.distance > 0 then
		if saved.distance < saved.headerHeight then
			offset = saved.distance / saved.headerHeight * m_headerHeight
		else
			offset = m_headerHeight + (saved.distance - saved.headerHeight) * m_pageScale
		end
	end
	local range = scrollRange()
	if range <= 0 then
		Controls.PageScroll:SetScrollValue(0)
		return
	end
	Controls.PageScroll:SetScrollValue(math.max(0, math.min(1, offset / range)))
end

-- ============================================================ content helpers

local inlineToText = VoxDeorumNewspaperData.InlineToText
local collectItemLinks = VoxDeorumNewspaperData.CollectItemLinks

-- Add a wrapped text block and return the next vertical cursor position.
local function addTextBlock(instanceName, parent, x, y, width, text)
	if type(text) ~= "string" or text == "" then return y end
	local instance = {}
	ContextPtr:BuildInstanceForControl(instanceName, instance, parent)
	instance.Text:SetText(text)
	instance.Text:SetWrapWidth(width)
	local height = math.max(18, instance.Text:GetSizeY())
	instance.Box:SetOffsetVal(x, y)
	instance.Box:SetSizeVal(width, height + 2)
	instance.Text:SetSizeVal(width, height)
	return y + height + LINE_GAP
end

-- Add one horizontal rule and return the next cursor position.
local function addRule(parent, x, y, width)
	local instance = {}
	ContextPtr:BuildInstanceForControl("RuleInstance", instance, parent)
	instance.Box:SetOffsetVal(x, y)
	instance.Box:SetSizeVal(width, 1)
	return y + 10
end

-- Add one typed link button and return the next cursor position.
local function addLinkButton(instanceName, parent, x, y, width, text, target)
	local instance = {}
	ContextPtr:BuildInstanceForControl(instanceName, instance, parent)
	instance.Button:SetOffsetVal(x, y)
	instance.Button:SetSizeVal(width, 24)
	instance.Label:SetText(text or "")
	instance.Label:SetTruncateWidth(math.max(20, width - 12))
	instance.Button:RegisterCallback(Mouse.eLClick, function() followLink(target) end)
	return y + 28
end

-- Add all of an item's typed links as a wrapping row and return the next cursor.
local function addLinkRow(parent, x, y, maxWidth, links)
	if #links == 0 then return y end
	local cursorX, cursorY = x, y
	for _, link in ipairs(links) do
		local width = math.max(90, math.min(maxWidth, #link.text * 7 + 28))
		if cursorX + width > x + maxWidth then
			cursorX = x
			cursorY = cursorY + 28
		end
		addLinkButton("LinkButtonInstance", parent, cursorX, cursorY, width, link.text, link.target)
		cursorX = cursorX + width + 6
	end
	return cursorY + 30
end

-- ============================================================ actions

-- Return the seat whose interface the reader follows.
local function activePlayerID()
	if VoxDeorumSeat ~= nil and type(VoxDeorumSeat.EffectiveSeat) == "function" then
		local ok, seat = pcall(VoxDeorumSeat.EffectiveSeat)
		if ok and type(seat) == "number" then return seat end
	end
	if Game ~= nil and type(Game.GetActivePlayer) == "function" then
		local ok, active = pcall(Game.GetActivePlayer)
		if ok and type(active) == "number" then return active end
	end
	return nil
end

-- Return the object for the seat whose interface the reader follows.
local function activePlayer()
	local playerID = activePlayerID()
	if playerID == nil or Players == nil then return nil end
	return Players[playerID]
end

-- Find a major civilization's player by campaign id or numeric player id.
local function findCivilization(civilizationId)
	local playerID = tonumber(civilizationId)
	if playerID ~= nil and Players ~= nil then return Players[playerID] end
	if type(civilizationId) ~= "string" or GameInfoTypes == nil or GameDefines == nil then return nil end
	local civType = GameInfoTypes[civilizationId]
	if civType == nil then return nil end
	local maxPlayers = tonumber(GameDefines.MAX_MAJOR_CIVS) or 0
	for loopID = 0, maxPlayers - 1 do
		local player = Players[loopID]
		if player ~= nil then
			local ok, value = pcall(player.GetCivilizationType, player)
			if ok and value == civType then return player end
		end
	end
	return nil
end

-- Return one player's capital city, or nil when it has none.
local function capitalCity(player)
	if player == nil then return nil end
	local ok, city = pcall(player.GetCapitalCity, player)
	if ok then return city end
	return nil
end

-- Return one player's capital plot, or nil when it has no capital.
local function capitalPlot(player)
	local city = capitalCity(player)
	if city == nil then return nil end
	local ok, plot = pcall(city.Plot, city)
	if ok then return plot end
	return nil
end

-- Hide the reader for a native screen while preserving page, scroll, and votes.
local function hideForGameScreen()
	if m_readerOpen then hideNewspaper() end
end

-- Show a status message for a target that cannot be resolved.
local function unavailableTarget()
	showStatus(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_TARGET_UNAVAILABLE"))
end

-- Open embedded earlier coverage or an article from the current issue.
local function openArticle(target)
	if type(target) ~= "table" then unavailableTarget(); return end
	local item = nil
	for _, source in ipairs(m_issue.items or {}) do
		local earlierReport = source.earlierReport
		if type(earlierReport) == "table" and type(earlierReport.target) == "table"
			and earlierReport.target.issueId == target.issueId and earlierReport.target.itemId == target.itemId then
			item = { headline = { { type = "text", text = earlierReport.label } }, body = earlierReport.summary }
			break
		end
	end
	if item == nil and (target.issueId == nil or target.issueId == m_issue.issueId) then item = m_itemsById[target.itemId] end
	if item == nil then unavailableTarget(); return end

	clearContainer(Controls.DetailContent, {})
	Controls.DetailTitle:SetText(inlineToText(item.headline))
	local contentWidth = math.max(1, m_windowWidth - 80)
	local detailTop = math.max(64, 24 + Controls.DetailTitle:GetSizeY() + 8)
	local detailHeight = math.max(1, Controls.DetailOverlay:GetSizeY() - detailTop - 40)
	Controls.DetailScroll:SetOffsetVal(40, detailTop)
	Controls.DetailScroll:SetSizeVal(contentWidth, detailHeight)
	Controls.DetailBar:SetSizeY(math.max(1, detailHeight - 42))
	local textWidth = math.max(1, contentWidth - 20)
	local y = addTextBlock("DeckInstance", Controls.DetailContent, 10, 4, textWidth, inlineToText(item.byline))
	for _, block in ipairs(item.body or {}) do
		y = addTextBlock("TextInstance", Controls.DetailContent, 10, y, textWidth, inlineToText(block)) + 4
	end
	y = addLinkRow(Controls.DetailContent, 10, y + 4, textWidth, collectItemLinks(item))
	Controls.DetailContent:SetSizeVal(contentWidth, math.max(1, y + 10))
	Controls.DetailScroll:CalculateInternalSize()
	Controls.DetailScroll:SetScrollValue(0)
	Controls.DetailOverlay:SetHide(false)
	m_detailOpen = true
end

-- Close the article detail overlay without changing the active page.
local function closeArticle()
	Controls.DetailOverlay:SetHide(true)
	m_detailOpen = false
	clearContainer(Controls.DetailContent, {})
end

-- Find a live city by its game-wide ID, or nil when it no longer exists.
local function findCity(cityId)
	-- Vox Populi city IDs are unique across players. GetCityByID is not used because
	-- it reads IDs below 1000 as list positions and could return an unrelated city.
	local id = tonumber(cityId)
	if id == nil or Players == nil or GameDefines == nil then return nil end
	local maxPlayers = tonumber(GameDefines.MAX_PLAYERS) or 0
	for playerID = 0, maxPlayers - 1 do
		local player = Players[playerID]
		if player ~= nil and type(player.Cities) == "function" then
			local ok, found = pcall(function()
				for city in player:Cities() do
					if city:GetID() == id then return city end
				end
				return nil
			end)
			if ok and found ~= nil then return found end
		end
	end
	return nil
end

-- Open the city screen for the real active player's own city, otherwise move the camera to the city.
local function openCity(cityId)
	local city = findCity(cityId)
	if city == nil or UI == nil then unavailableTarget(); return end
	local plotOK, plot = pcall(city.Plot, city)
	if not plotOK or plot == nil then unavailableTarget(); return end
	local ownerOK, owner = pcall(city.GetOwner, city)
	local activeOK, active = pcall(Game.GetActivePlayer)
	local own = ownerOK and activeOK and owner == active
	if own and type(UI.DoSelectCityAtPlot) == "function" then
		hideForGameScreen()
		pcall(UI.DoSelectCityAtPlot, plot)
	elseif type(UI.LookAt) == "function" then
		hideForGameScreen()
		pcall(UI.LookAt, plot, 0)
	else
		unavailableTarget()
	end
end

-- Focus a civilization link on its capital.
local function openCivilization(civilizationId)
	local player = findCivilization(civilizationId)
	local plot = capitalPlot(player)
	if plot == nil or UI == nil or type(UI.LookAt) ~= "function" then unavailableTarget(); return end
	hideForGameScreen()
	pcall(UI.LookAt, plot, 0)
end

-- Return the native popup type for one overview screen, or nil when unavailable.
local function screenPopupType(screen)
	if ButtonPopupTypes == nil then return nil end
	if screen == "trade" then return ButtonPopupTypes.BUTTONPOPUP_TRADE_ROUTE_OVERVIEW end
	if screen == "culture" then return ButtonPopupTypes.BUTTONPOPUP_CULTURE_OVERVIEW end
	if screen == "diplomacy" then return ButtonPopupTypes.BUTTONPOPUP_DIPLOMATIC_OVERVIEW end
	if screen == "military" then return ButtonPopupTypes.BUTTONPOPUP_MILITARY_OVERVIEW end
	return nil
end

-- Open one supported game screen from a typed link.
local function openScreen(screen)
	if screen == "city" or screen == "map" then
		local plot = capitalPlot(activePlayer())
		local opener = nil
		if UI ~= nil then
			if screen == "city" then
				opener = UI.DoSelectCityAtPlot
			else
				opener = UI.LookAt
			end
		end
		if plot == nil or type(opener) ~= "function" then unavailableTarget(); return end
		hideForGameScreen()
		if screen == "city" then
			pcall(opener, plot)
		else
			pcall(opener, plot, 0)
		end
		return
	end

	local popupType = screenPopupType(screen)
	if popupType == nil or Events == nil or Events.SerialEventGameMessagePopup == nil then
		unavailableTarget()
		return
	end
	local info = { Type = popupType, Data1 = 1 }
	if screen == "culture" then info.Data2 = 4 end
	hideForGameScreen()
	pcall(Events.SerialEventGameMessagePopup, info)
end

-- Open the trade route overview for a trade relationship link.
local function openTradeRelationship()
	openScreen("trade")
end

-- Open the Civilopedia by the entry's display name.
local function openPedia(entry)
	if type(entry) ~= "string" or entry == "" or Events == nil or Events.SearchForPediaEntry == nil then
		unavailableTarget()
		return
	end
	hideForGameScreen()
	pcall(Events.SearchForPediaEntry, entry)
	-- A frozen human strategist turn queues the popup without showing it; the
	-- human trigger refreshes popups only when its frozen-turn gate allows.
	if LuaEvents ~= nil and LuaEvents.VoxDeorumHumanRequestFlush ~= nil then
		pcall(LuaEvents.VoxDeorumHumanRequestFlush, false)
	end
end

-- Dispatch one typed link target emitted by the renderer.
followLink = function(target)
	if type(target) ~= "table" then unavailableTarget(); return end
	if target.type == "article" then
		if target.issueId ~= nil and target.issueId ~= m_issue.issueId then
			requestOpen(m_issue.receiver.playerId, target.issueId, target.itemId, target)
		else
			openArticle(target)
		end
	elseif target.type == "city" then
		openCity(target.cityId)
	elseif target.type == "civilization" then
		openCivilization(target.civilizationId)
	elseif target.type == "trade-relationship" then
		openTradeRelationship()
	elseif target.type == "screen" then
		openScreen(target.screen)
	elseif target.type == "pedia" then
		openPedia(target.entry)
	else
		unavailableTarget()
	end
end

-- ============================================================ header rendering

-- Add one already verified texture at a scaled rectangle.
local function addImage(parent, images, path, x, y, width, height, textureWidth, textureHeight)
	if type(path) ~= "string" or width <= 0 or height <= 0 then return nil end
	local instance = {}
	ContextPtr:BuildInstanceForControl("ImageInstance", instance, parent)
	instance.Image:SetOffsetVal(x, y)
	instance.Image:SetSizeVal(width, height)
	instance.Image:SetTexture(path)
	images[#images + 1] = instance.Image
	instance.Image:SetTextureOffsetVal(0, 0)
	instance.Image:SetTextureSizeVal(textureWidth, textureHeight)
	instance.Image:NormalizeTexture()
	return instance.Image
end

-- Add one verified image strip at a scaled CSS rectangle.
local function addStrip(parent, images, strip)
	local clip = strip.clip or {}
	local x, y, width, height = scaledRect(clip)
	-- Native CultureOverview uses this source rectangle to crop texture padding.
	addImage(parent, images, m_assets[strip.fileName], x, y, width, height,
		clip.width * m_bundle.profile.rasterScale, clip.height * m_bundle.profile.rasterScale)
end

-- Add one transparent button over a scaled bundle rectangle.
local function addHitRect(instanceName, parent, rect, callback)
	if type(rect) ~= "table" then return end
	local x, y, width, height = scaledRect(rect)
	local instance = {}
	ContextPtr:BuildInstanceForControl(instanceName, instance, parent)
	instance.Box:SetOffsetVal(x, y)
	instance.Box:SetSizeVal(width, height)
	instance.Button:SetSizeVal(width, height)
	instance.HoverAnim:SetSizeVal(width, height)
	instance.HoverHL:SetSizeVal(width, height)
	if instance.SelectedHL ~= nil then instance.SelectedHL:SetSizeVal(width, height) end
	instance.Button:RegisterCallback(Mouse.eLClick, callback)
	return instance
end

-- Add one tab underline at a scaled header rectangle.
local function addTabUnderline(rect)
	local instance = {}
	ContextPtr:BuildInstanceForControl("RuleInstance", instance, Controls.HeaderOverlay)
	local x, _, width = scaledRect(rect)
	local y = scaledEdge(rect.y + rect.height) - 3
	instance.Box:SetOffsetVal(x, y)
	instance.Box:SetSizeVal(math.max(1, width), 3)
	return instance.Box
end

-- Add one header action overlay from the bundle.
local function addHeaderAction(action)
	for _, rect in ipairs(action.rects or {}) do
		addHitRect("HeaderHitInstance", Controls.HeaderOverlay, rect, function() dispatchAction(action.action) end)
	end
end

-- Show the selected page's tab underline in both header modes.
local function updateTabSelection()
	for pageId, underline in pairs(m_tabUnderlines) do
		underline:SetHide(pageId ~= m_activePageId)
	end
end

-- Build the native tabs used when the masthead image cannot be verified.
local function renderTextHeader()
	local headerWidth = math.max(1, m_contentWidth - PAGE_TEXT_LEFT * 2)
	Controls.HeaderImage:SetHide(true)
	Controls.HeaderOverlay:SetHide(true)
	Controls.HeaderTitle:SetOffsetVal(PAGE_TEXT_LEFT, 2)
	Controls.HeaderTitle:SetWrapWidth(headerWidth)
	Controls.HeaderTitle:SetText(publicationTitle())
	Controls.HeaderTitle:SetHide(false)
	local tabsTop = math.max(40, Controls.HeaderTitle:GetSizeY() + 8)
	Controls.HeaderTabs:SetOffsetVal(PAGE_TEXT_LEFT, tabsTop)
	Controls.HeaderTabs:SetHide(false)
	Controls.HeaderTabs:DestroyAllChildren()
	m_tabUnderlines = {}
	local x, y = 0, 0

	for _, page in ipairs(m_pages) do
		local capturedPage = page
		local instance = {}
		ContextPtr:BuildInstanceForControl("TabButtonInstance", instance, Controls.HeaderTabs)
		local label = tostring(capturedPage.label or capturedPage.id or "")
		local width = math.min(headerWidth, math.max(96, math.min(190, #label * 8 + 28)))
		if x > 0 and x + width > headerWidth then x, y = 0, y + TAB_HEIGHT + 4 end
		instance.Button:SetOffsetVal(x, y)
		instance.Button:SetSizeVal(width, TAB_HEIGHT)
		instance.Label:SetText(label)
		instance.Label:SetTruncateWidth(width - 12)
		instance.Underline:SetSizeVal(width, 2)
		instance.Button:RegisterCallback(Mouse.eLClick, function() selectPage(capturedPage.id) end)
		m_tabUnderlines[capturedPage.id] = instance.Underline
		x = x + width + 4
	end

	Controls.HeaderTabs:SetSizeVal(headerWidth, y + TAB_HEIGHT)
	updateTabSelection()
	return tabsTop + Controls.HeaderTabs:GetSizeY() + 8
end

-- Build the masthead image, tabs, and header actions, or the native fallback.
local function renderHeader()
	clearContainer(Controls.HeaderImage, m_headerImages)
	clearContainer(Controls.HeaderOverlay, {})
	Controls.HeaderTabs:DestroyAllChildren()
	m_tabUnderlines = {}
	m_headerImages = {}
	m_textureChecks = {}

	local header = m_bundle.header
	if not m_useRenderedLayout or type(header) ~= "table" or not stripsAvailable(header.strips) then
		return renderTextHeader()
	end
	-- Every section needs a reachable tab in the scrolling masthead.
	local tabPages = {}
	for _, tab in ipairs(header.tabs or {}) do tabPages[tab.pageId] = true end
	for _, page in ipairs(m_pages) do
		if not tabPages[page.id] then return renderTextHeader() end
	end

	local width = scaledEdge(header.width)
	local height = scaledEdge(header.height)
	Controls.HeaderImage:SetOffsetVal(0, 0)
	Controls.HeaderImage:SetSizeVal(width, height)
	Controls.HeaderImage:SetHide(false)
	for _, strip in ipairs(header.strips) do addStrip(Controls.HeaderImage, m_headerImages, strip) end

	Controls.HeaderTitle:SetHide(true)
	Controls.HeaderTabs:SetHide(true)
	Controls.HeaderOverlay:SetOffsetVal(0, 0)
	Controls.HeaderOverlay:SetSizeVal(width, height)
	Controls.HeaderOverlay:SetHide(false)

	for _, action in ipairs(header.actions or {}) do
		-- Tabs below already own the select-page hit regions.
		if type(action.action) == "table" and action.action.type ~= "select-page" then addHeaderAction(action) end
	end
	for _, tab in ipairs(header.tabs or {}) do
		local capturedTab = tab
		if type(capturedTab) == "table" and type(capturedTab.pageId) == "string" and type(capturedTab.rect) == "table" then
			m_tabUnderlines[capturedTab.pageId] = addTabUnderline(capturedTab.rect)
			addHitRect("HeaderHitInstance", Controls.HeaderOverlay, capturedTab.rect, function() selectPage(capturedTab.pageId) end)
		end
	end
	updateTabSelection()
	return height
end

-- ============================================================ page rendering

-- Draw one vote slot's neutral and selected icons and register the shared state.
local function addVoteIcon(slot)
	local itemId, value, rect = slot.itemId, slot.value, slot.rect
	if type(itemId) ~= "string" or (value ~= "up" and value ~= "down") or type(rect) ~= "table" then return end

	local pixelSize = voteIconPixelSize()
	local neutralPath = m_assets[slot.neutralAssetId]
	local selectedPath = m_assets[slot.selectedAssetId]
	if not textureAvailable(neutralPath, pixelSize, pixelSize) then return end
	if not textureAvailable(selectedPath, pixelSize, pixelSize) then return end

	local iconSize = scaledEdge(20)
	local iconX = scaledEdge(rect.x + (rect.width - 20) / 2)
	local iconY = scaledEdge(rect.y + (rect.height - 20) / 2)
	local neutral = addImage(Controls.PageContent, m_pageImages, neutralPath, iconX, iconY, iconSize, iconSize, pixelSize, pixelSize)
	local selected = addImage(Controls.PageContent, m_pageImages, selectedPath, iconX, iconY, iconSize, iconSize, pixelSize, pixelSize)
	if neutral == nil or selected == nil then return end
	local voted = getVote(itemId) == value
	neutral:SetHide(voted)
	selected:SetHide(not voted)

	local key = itemId .. "|" .. value
	m_voteHighlights[key] = m_voteHighlights[key] or {}
	m_voteHighlights[key][#m_voteHighlights[key] + 1] = { neutral = neutral, selected = selected }
end

-- Add one native vote hit rectangle for one action geometry rectangle.
local function addVoteHit(itemId, value, rect)
	if type(itemId) ~= "string" or (value ~= "up" and value ~= "down") then return end
	local instance = addHitRect("PageHitInstance", Controls.PageContent, rect, function() toggleVote(itemId, value) end)
	if instance == nil then return end
	instance.SelectedHL:SetHide(getVote(itemId) ~= value)

	local key = itemId .. "|" .. value
	m_voteHighlights[key] = m_voteHighlights[key] or {}
	m_voteHighlights[key][#m_voteHighlights[key] + 1] = { box = instance.SelectedHL }
end

-- Add one native text vote button for the fallback article footer.
local function addTextVote(parent, x, y, itemId, value)
	local instance = {}
	ContextPtr:BuildInstanceForControl("VoteButtonInstance", instance, parent)
	instance.Button:SetOffsetVal(x, y)
	instance.Button:SetSizeVal(104, 24)
	instance.SelectedHL:SetSizeVal(104, 24)
	instance.Label:SetTruncateWidth(92)
	instance.Label:SetText(Locale.ConvertTextKey(value == "up" and "TXT_KEY_VD_NEWSPAPER_VOTE_UP" or "TXT_KEY_VD_NEWSPAPER_VOTE_DOWN"))
	instance.Button:RegisterCallback(Mouse.eLClick, function() toggleVote(itemId, value) end)
	local key = itemId .. "|" .. value
	instance.SelectedHL:SetHide(getVote(itemId) ~= value)
	m_voteHighlights[key] = m_voteHighlights[key] or {}
	m_voteHighlights[key][#m_voteHighlights[key] + 1] = { box = instance.SelectedHL }
	return y + 30
end

-- Render the lead analysis evidence table in the same order as the browser table.
local function renderTextEvidence(evidenceTable, x, y, width)
	y = addTextBlock("DeckInstance", Controls.PageContent, x, y, width, evidenceTable.title)
	y = addTextBlock("TextInstance", Controls.PageContent, x, y, width, evidenceTable.description)
	y = addTextBlock("TextInstance", Controls.PageContent, x, y, width, table.concat(evidenceTable.columns or {}, " | "))
	for _, row in ipairs(evidenceTable.rows or {}) do
		local cells = { row.label }
		for _, value in ipairs(row.values or {}) do cells[#cells + 1] = value end
		y = addTextBlock("TextInstance", Controls.PageContent, x, y, width, table.concat(cells, " | "))
	end
	return addTextBlock("TextInstance", Controls.PageContent, x, y, width, evidenceTable.footnote)
end

-- Draw the browser's visible story fields and return the next cursor.
local function renderTextItem(item, page, lead, x, y, width)
	local headline = inlineToText(item.headline)
	y = addTextBlock("HeadlineInstance", Controls.PageContent, x, y, width, headline)
	y = addTextBlock("DeckInstance", Controls.PageContent, x, y, width, inlineToText(item.subheadline))
	y = addTextBlock("DeckInstance", Controls.PageContent, x, y, width, inlineToText(item.byline))
	for _, block in ipairs(item.body or {}) do
		y = addTextBlock("TextInstance", Controls.PageContent, x, y, width, inlineToText(block)) + 4
	end
	if lead and page.layout == "analysis" and type(item.evidenceTable) == "table" then
		y = renderTextEvidence(item.evidenceTable, x, y, width)
	end
	local visible = { headline = item.headline, subheadline = item.subheadline, body = item.body, byline = item.byline }
	if type(item.earlierReport) == "table" then
		visible.earlierReport = { label = item.earlierReport.label, target = item.earlierReport.target }
	end
	y = addLinkRow(Controls.PageContent, x, y + 2, width, collectItemLinks(visible))
	y = addTextVote(Controls.PageContent, x, y, item.id, "up")
	y = addTextVote(Controls.PageContent, x + 110, y - 30, item.id, "down")
	return y + 8
end

-- Draw the active page and return the requested article's offset when present.
local function renderTextPage(page, focusItemId)
	local y = 12
	local width = m_contentWidth - 32
	local articleOffset
	for index, itemId in ipairs(page.itemIds or {}) do
		local item = m_itemsById[itemId]
		if item ~= nil then
			if itemId == focusItemId then articleOffset = y end
			y = renderTextItem(item, page, index == 1, PAGE_TEXT_LEFT, y, width)
			y = addRule(Controls.PageContent, PAGE_TEXT_LEFT, y, width)
		end
	end
	local publication = m_issue.publication
	if type(publication) == "table" then
		y = addTextBlock("DeckInstance", Controls.PageContent, PAGE_TEXT_LEFT, y, width, publication.motto)
	end
	Controls.PageContent:SetSizeVal(m_contentWidth, math.max(1, y + 12))
	return articleOffset
end

-- Draw the active page from verified image strips and typed action rectangles.
local function renderTexturePage(page)
	local width = scaledEdge(page.width)
	local height = math.max(1, scaledEdge(page.height))
	Controls.PageContent:SetSizeVal(width, height)

	for _, strip in ipairs(page.strips or {}) do addStrip(Controls.PageContent, m_pageImages, strip) end

	for _, slot in ipairs(page.voteSlots or {}) do
		if type(slot) == "table" then addVoteIcon(slot) end
	end

	for _, geometry in ipairs(page.actions or {}) do
		local action = geometry.action
		if type(action) == "table" then
			if action.type == "vote" then
				for _, rect in ipairs(geometry.rects or {}) do addVoteHit(action.itemId, action.value, rect) end
			else
				for _, rect in ipairs(geometry.rects or {}) do
					addHitRect("PageHitInstance", Controls.PageContent, rect, function() dispatchAction(action) end)
				end
			end
		end
	end
end

-- Rebuild the active page and keep the requested scroll offset pending.
local function renderPage(focusItemId)
	clearContainer(Controls.PageContent, m_pageImages)
	m_pageImages = {}
	m_voteHighlights = {}

	local page = activePage()
	if page == nil then return end
	local rendered = m_renderPages[m_activePageId]
	-- Image strips have action bounds but no headline positions. Use native text for the linked section.
	if page.id ~= m_nativeArticlePageId and m_useRenderedLayout and rendered ~= nil
		and stripsAvailable(rendered.strips) and voteIconsAvailable(rendered) then
		m_pageScale = m_scale
		m_pageRendered = true
		renderTexturePage(rendered)
	else
		m_pageScale = 1
		m_pageRendered = false
		local articleOffset = renderTextPage(page, focusItemId)
		if articleOffset ~= nil then m_nativeScrollByPage[page.id] = articleOffset end
	end
	Controls.PageContent:SetOffsetVal(0, m_headerHeight)
	local contentHeight = m_headerHeight + Controls.PageContent:GetSizeY()
	Controls.PublicationBackground:SetSizeVal(m_contentWidth, contentHeight)
	Controls.ScrollContent:SetSizeVal(m_contentWidth, contentHeight)
	Controls.PageScroll:CalculateInternalSize()
	m_scrollRestoreFrames = 2
end

-- Give the complete publication the space below the close button.
local function layoutPageScroll()
	local viewportHeight = m_layoutView.height
	Controls.PageScroll:SetOffsetVal(0, HEADER_TOP)
	Controls.PageScroll:SetSizeVal(m_contentWidth, viewportHeight)
	Controls.PageBar:SetSizeY(math.max(60, viewportHeight - 42))
end

-- Fit the negotiated paper at its requested zoom, falling back when the view cannot display it.
local function fitWindow()
	local view = currentView()
	m_layoutView = view
	local profile = m_bundle.profile
	m_useRenderedLayout = VoxDeorumNewspaperData.ProfileMatchesView(profile, m_bundleView)
		and VoxDeorumNewspaperData.ProfileMatchesView(profile, view)
	m_scale = m_useRenderedLayout and profile.displayScale or 1
	-- Text fallback uses its own native geometry and never rescales a stale capture.
	m_contentWidth = m_useRenderedLayout and scaledEdge(profile.paperWidth) or math.floor(math.min(view.width, 1200))
	m_windowWidth = m_contentWidth + WINDOW_CHROME_WIDTH
	m_windowHeight = view.height + HEADER_TOP
	Controls.NewspaperGrid:SetSizeVal(m_windowWidth, m_windowHeight)
	Controls.NewspaperGrid:SetOffsetVal(0, WINDOW_TOP)
	Controls.StatusLabel:SetWrapWidth(math.max(1, m_contentWidth - 110))
	Controls.DetailOverlay:SetOffsetVal(0, HEADER_TOP)
	Controls.DetailOverlay:SetSizeVal(m_windowWidth, view.height)
	Controls.DetailTitle:SetWrapWidth(math.max(1, m_windowWidth - 80))
	Controls.DetailScroll:SetSizeVal(m_windowWidth - 80, math.max(1, view.height - 104))
	Controls.DetailBar:SetSizeY(math.max(1, view.height - 146))
end

-- Rebuild the complete scrolling publication from the fixture.
local function renderReader(focusItemId)
	fitWindow()
	m_headerHeight = renderHeader()
	layoutPageScroll()
	renderPage(focusItemId)
	updateTabSelection()
end

-- ============================================================ page navigation

-- Switch pages after saving the old scroll offset and restore the new one.
selectPage = function(pageId)
	if pageId == nil or pageId == m_activePageId then return end
	if not hasPage(pageId) then return end
	saveScroll()
	m_activePageId = pageId
	renderPage()
	updateTabSelection()
	restoreScroll(pageId)
end

-- ============================================================ show, hide, update

-- Apply one typed reader action from a page or header overlay.
dispatchAction = function(action)
	if type(action) ~= "table" then return end
	if action.type == "select-page" then
		selectPage(action.pageId)
	elseif action.type == "vote" then
		toggleVote(action.itemId, action.value)
	elseif action.type == "follow-link" then
		followLink(action.target)
	end
end

-- Release reader controls without changing the archive or the saved reading position.
local function hideReaderControls()
	m_readerOpen = false
	m_readerLive = false
	m_detailOpen = false
	Controls.DetailOverlay:SetHide(true)
	clearContainer(Controls.DetailContent, {})
	clearContainer(Controls.PageContent, m_pageImages)
	clearContainer(Controls.HeaderImage, m_headerImages)
	Controls.HeaderOverlay:DestroyAllChildren()
	Controls.HeaderTabs:DestroyAllChildren()
	m_pageImages = {}
	m_headerImages = {}
	m_voteHighlights = {}
	m_tabUnderlines = {}
	m_statusSeconds = 0
	m_scrollRestoreFrames = 0
	Controls.StatusLabel:SetText("")
	Controls.NewspaperGrid:SetHide(true)
end

-- Render and show a validated candidate, restoring the earlier publication if native UI work fails.
local function openReader(fixture, bundleView, receiver, live, itemId)
	local checked, indexed, validationError = pcall(VoxDeorumNewspaperData.ValidateFixture, fixture)
	if not checked then return false, "Newspaper delivery validation failed: " .. tostring(indexed) end
	if indexed == nil then return false, validationError end
	if receiver ~= fixture.issue.receiver.playerId then
		return false, "The newspaper belongs to another receiver."
	end
	local targetPageId
	if itemId ~= nil then
		for _, page in ipairs(indexed.pages) do
			for _, id in ipairs(page.itemIds) do
				if id == itemId then targetPageId = page.id; break end
			end
			if targetPageId ~= nil then break end
		end
		if targetPageId == nil then return false, "The linked article is missing from the newspaper." end
	end
	if m_readerOpen then saveScroll() end
	local previous = {
		issue = m_issue, bundle = m_bundle, assets = m_assets, cacheRoot = m_cacheRoot,
		bundleView = m_bundleView,
		indexed = { itemsById = m_itemsById, pages = m_pages, pageById = m_pageById,
			renderPages = m_renderPages },
		activePageId = m_activePageId, scrollByPage = m_scrollByPage, votes = m_votes, open = m_readerOpen,
		nativeScrollByPage = m_nativeScrollByPage, nativeArticlePageId = m_nativeArticlePageId,
	}
	loadFixture(fixture, indexed)
	m_bundleView = bundleView
	m_nativeArticlePageId = targetPageId or (fixture == m_lastDisplayedFixture and previous.nativeArticlePageId) or nil
	if targetPageId ~= nil then m_activePageId = targetPageId end
	-- Finish native drawing before acknowledging that the delivered newspaper is visible.
	local function showReader(focusItemId)
		Controls.DetailOverlay:SetHide(true)
		clearContainer(Controls.DetailContent, {})
		renderReader(focusItemId)
		restoreScroll(m_activePageId)
		Controls.StatusLabel:SetText("")
		Controls.DialogDim:SetHide(false)
		Controls.NewspaperGrid:SetHide(false)
		Controls.IssueListGrid:SetHide(true)
		ContextPtr:SetHide(false)
		ContextPtr:SetUpdate(onUpdate)
		m_listOpen = false
		m_readerOpen = true
		m_detailOpen = false
		m_statusSeconds = 0
	end
	local rendered, renderError = pcall(showReader, itemId)
	if rendered then
		m_readerLive = live
		m_lastDisplayedFixture = fixture
		m_lastDisplayedView = bundleView
		return true
	end
	m_issue, m_bundle, m_assets, m_cacheRoot = previous.issue, previous.bundle, previous.assets, previous.cacheRoot
	m_bundleView = previous.bundleView
	m_itemsById, m_pages, m_pageById = previous.indexed.itemsById, previous.indexed.pages, previous.indexed.pageById
	m_renderPages = previous.indexed.renderPages
	m_activePageId, m_scrollByPage, m_votes = previous.activePageId, previous.scrollByPage, previous.votes
	m_nativeScrollByPage, m_nativeArticlePageId = previous.nativeScrollByPage, previous.nativeArticlePageId
	m_textureChecks = {}
	if previous.open then
		local restored = pcall(showReader)
		if not restored then pcall(hideNewspaper, true) end
	else
		-- Release partially drawn content without overwriting the restored publication's saved scroll.
		pcall(hideReaderControls)
	end
	return false, "Newspaper could not be displayed: " .. tostring(renderError)
end

-- Use Escape to close article detail, the reader, or the issue list.
local function inputHandler(uiMsg, wParam)
	if uiMsg == KeyEvents.KeyDown and wParam == Keys.VK_ESCAPE then
		if m_detailOpen then
			closeArticle()
			return true
		end
		if m_readerOpen then
			closeReader()
			return true
		end
		if m_listOpen then
			hideNewspaper()
			return true
		end
	end
	return false
end
ContextPtr:SetInputHandler(inputHandler)

-- ============================================================ archive and requests

-- Get a number from a game binding when it is present.
local function gameNumber(binding)
	local read = Game and Game[binding]
	if type(read) ~= "function" then return nil end
	local ok, value = pcall(read)
	if ok and type(value) == "number" and value >= 0 and value % 1 == 0 then return value end
	return nil
end

-- Close both views and ignore any in-flight reply after the player leaves.
hideNewspaper = function(skipScroll)
	m_request, m_debugDelivery = nil, nil
	if m_readerOpen then
		if skipScroll ~= true then saveScroll() end
		hideReaderControls()
	end
	m_listOpen = false
	Controls.IssueListGrid:SetHide(true)
	Controls.DialogDim:SetHide(true)
	ContextPtr:SetHide(true)
	ContextPtr:ClearUpdate()
end

-- Clear the catalogue, delivery cache, and queued replies when a load or seat change invalidates them.
local function resetViews()
	hideNewspaper(true)
	m_issue, m_lastDisplayedFixture, m_lastDisplayedView, m_list = nil, nil, nil, nil
	m_uiQueue = {}
end

-- Read the current reading seat without touching any controls, so bridge callbacks can use it.
local function readSeat()
	local activeId = gameNumber("GetActivePlayer")
	if activeId == nil or VoxDeorumSeat == nil or type(VoxDeorumSeat.EffectiveSeat) ~= "function"
		or type(VoxDeorumSeat.IsPureObserver) ~= "function" then return nil end
	local seatOK, playerId = pcall(VoxDeorumSeat.EffectiveSeat)
	local observerOK, pure = pcall(VoxDeorumSeat.IsPureObserver)
	if seatOK and type(playerId) == "number" and playerId >= 0 and playerId % 1 == 0
		and observerOK and type(pure) == "boolean" then
		return { activeId = activeId, playerId = playerId, pure = pure, scope = activeId .. ":" .. playerId .. ":" .. tostring(pure) }
	end
	return nil
end

-- Resolve the reading seat and close old views when the real seat, pin, or observer mode changes.
local function syncSeat()
	local seat = readSeat()
	local scope = seat and seat.scope
	if m_scope ~= scope then
		resetViews()
		m_scope = scope
	end
	return seat
end

-- Return whether a request is already opening this paper's issue.
local function openingIssue(paperId, issueId)
	local request = m_request
	return request ~= nil and request.kind == "open" and request.paperId == paperId and request.issueId == issueId
end

-- Open an issue clicked in the list if the list still belongs to the current seat and the issue is not already opening.
local function openListedIssue(paperId, issueId)
	if syncSeat() ~= nil and m_listOpen and not openingIssue(paperId, issueId) then requestOpen(paperId, issueId) end
end

-- Show the pending request's stage and whole seconds waited, redrawing only when either changes.
local function showProgress(force)
	local request = m_request
	if request == nil then return end
	local second = math.floor(request.elapsed)
	if not force and second == request.shownSecond and request.stage == request.shownStage then return end
	request.shownSecond, request.shownStage = second, request.stage
	local stage = Locale.ConvertTextKey(STAGE_KEYS[request.stage])
	local elapsed = second > 0 and Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_ELAPSED", second) or ""
	if request.fallback ~= nil then
		-- A reader link keeps the article on screen and reports progress beside Close.
		if m_readerOpen then
			Controls.StatusLabel:SetText(elapsed == "" and stage or stage .. "  " .. elapsed)
			m_statusSeconds = 0
		end
	elseif m_listOpen and m_listMessage == nil then
		VoxDeorumNewspaperArchive.ShowProgress(stage, elapsed)
	end
end

-- Show the archive directly, keeping the context ticking while a reply is pending.
local function showIssueList(messageKey, showIssues)
	if m_readerOpen then
		saveScroll()
		hideReaderControls()
	end
	local request = m_request
	local pendingId = request ~= nil and request.kind == "open" and request.fallback == nil
		and m_list ~= nil and request.paperId == m_list.paperId and request.issueId or nil
	m_listMessage = messageKey
	VoxDeorumNewspaperArchive.DrawList(m_list, messageKey, showIssues, openListedIssue, pendingId)
	m_listOpen = true
	showProgress(true)
	Controls.DialogDim:SetHide(false)
	Controls.IssueListGrid:SetHide(false)
	ContextPtr:SetHide(false)
	ContextPtr:SetUpdate(onUpdate)
end

-- Build and broadcast the shared NewspaperRequest payload with a generated event ID.
local function sendRequest(seat, request)
	local turn = gameNumber("GetGameTurn")
	if seat == nil or turn == nil or Game == nil or type(Game.BroadcastEvent) ~= "function" then return false end
	m_requestSerial = m_requestSerial + 1
	request.id = REQUEST_PREFIX .. tostring(m_requestSerial)
	request.scope, request.seconds = seat.scope, REPLY_TIMEOUT_SECONDS
	request.stage = request.kind == "list" and request.cutoffTurn == nil and "list" or "fetch"
	request.elapsed = 0
	m_request, m_debugDelivery = request, nil
	local payload = {
		PlayerID = seat.playerId, Turn = turn, RequestID = request.id, Kind = request.kind,
		PaperID = request.paperId, IssueID = request.issueId, ItemID = request.itemId,
		AsObserver = seat.pure and true or nil,
	}
	return pcall(Game.BroadcastEvent, "NewspaperRequest", payload, true)
end

-- Ask the publisher for the current paper choices and the requested paper's visible issues.
requestList = function(paperId, messageKey, cutoffTurn)
	local seat = syncSeat()
	if seat == nil then return end
	m_request, m_debugDelivery = nil, nil
	if sendRequest(seat, { kind = "list", paperId = paperId, messageKey = messageKey, cutoffTurn = cutoffTurn }) then
		-- An error carried into the reload stays in the strip; otherwise the strip shows progress.
		showIssueList(messageKey, false)
	else
		m_request = nil
		showIssueList(messageKey or (cutoffTurn ~= nil and OPEN_ERROR or LIST_ERROR), false)
	end
end

-- Recover from a rejected or silent request without reopening an old seat's views.
local function failRequest(request, messageKey)
	m_request = nil
	if request.kind == "list" then
		showIssueList(request.messageKey or messageKey or (request.cutoffTurn ~= nil and OPEN_ERROR or LIST_ERROR), false)
	elseif request.fallback ~= nil and m_readerOpen then
		Controls.StatusLabel:SetText("")
		m_statusSeconds = 0
		openArticle(request.fallback)
	else
		requestList(request.paperId, messageKey or OPEN_ERROR)
	end
end

-- Request the exact issue and optional article, retaining a summary fallback for links.
requestOpen = function(paperId, issueId, itemId, fallback)
	local seat = syncSeat()
	if seat == nil or (fallback ~= nil and not m_readerOpen) then return end
	local request = { kind = "open", paperId = paperId, issueId = issueId, itemId = itemId, fallback = fallback }
	if not sendRequest(seat, request) then
		failRequest(request)
		return
	end
	if fallback == nil and m_listOpen and m_list ~= nil and m_list.paperId == paperId
		and VoxDeorumNewspaperArchive.SetPending(issueId) then
		-- Switching rows keeps the list and its scroll position; only the highlight moves.
		m_listMessage = nil
		showProgress(true)
	elseif fallback == nil then
		-- A cached list from another paper stays hidden while this paper's issue loads.
		showIssueList(nil, m_list ~= nil and m_list.paperId == paperId)
	else
		showProgress(true)
	end
end

-- Close debug samples directly and return live issues to their paper's list.
closeReader = function(skipScroll)
	if syncSeat() == nil or not m_readerOpen then return end
	if not m_readerLive then
		hideNewspaper(skipScroll)
		return
	end
	if skipScroll ~= true then saveScroll() end
	hideReaderControls()
	requestList(m_issue.receiver.playerId)
end

-- Find a reply's still-pending request of the expected kind and seat.
local function pendingRequest(requestId, kind)
	local seat = readSeat()
	local request = m_request
	if seat ~= nil and request ~= nil and request.id == requestId and request.kind == kind
		and request.scope == seat.scope then return request end
	return nil
end

-- Return a bridge rejection without exposing technical details in player-facing controls.
local function reject(errorMessage)
	return { success = false, error = errorMessage }
end

-- Queue native UI work from a bridge callback for the next UI frame.
local function queueUi(work)
	m_uiQueue[#m_uiQueue + 1] = work
end

-- Run queued bridge replies on the UI thread in arrival order.
local function drainUiQueue()
	if m_uiQueue[1] == nil then return end
	local queue = m_uiQueue
	m_uiQueue = {}
	for _, work in ipairs(queue) do
		local ok, workError = pcall(work)
		if not ok then print("[VoxDeorumNewspaper] Queued reply failed: " .. tostring(workError)) end
	end
end

-- Show an accepted list, or open the issue a restored notice asked for.
local function showList(request, list)
	m_request, m_list = nil, list
	if request.cutoffTurn ~= nil then
		if list.paperId == request.paperId then
			for _, issue in ipairs(list.issues) do
				if issue.cutoffTurn == request.cutoffTurn then
					requestOpen(list.paperId, issue.issueId)
					return
				end
			end
		end
		showIssueList(OPEN_ERROR, true)
	else
		showIssueList(request.messageKey, true)
	end
end

-- Accept the latest requested list and draw it on the next UI frame.
local function receiveList(requestId, list)
	local request = pendingRequest(requestId, "list")
	if request == nil then return reject("This newspaper list request is no longer current.") end
	local backendError = type(list) == "table" and type(list.error) == "string"
	local valid = not backendError and VoxDeorumNewspaperArchive.IsList(list)
	queueUi(function()
		if m_request ~= request then return end
		if valid then showList(request, list) else failRequest(request) end
	end)
	if not valid and not backendError then return reject("The newspaper list is invalid.") end
	return { success = true }
end

-- Negotiate the view for a pending paper, or prepare a debug sample for the effective seat.
local function prepareDelivery(requestId, paperId)
	if type(requestId) ~= "string" or requestId == "" then return reject("Missing newspaper request id.") end
	local request
	if paperId == nil then
		m_debugDelivery = nil
		local seat = readSeat()
		if seat == nil or seat.pure then return reject("The current newspaper receiver is unavailable.") end
		request = { id = requestId, paperId = seat.playerId, scope = seat.scope }
		m_debugDelivery = request
	else
		request = pendingRequest(requestId, "open")
		if request == nil or paperId ~= request.paperId then return reject("This newspaper open request is no longer current.") end
		request.seconds = RENDER_TIMEOUT_SECONDS
		-- A plain field write: the next UI frame shows the new stage.
		request.stage = "print"
	end
	request.view = currentView()
	local view = { width = request.view.width, height = request.view.height, zoom = request.view.zoom }
	return { success = true, requestId = requestId, receiver = request.paperId, view = view }
end

-- Accept a prepared issue only for the original reading seat, paper, and live issue ID, then draw it on the next UI frame.
local function deliverNewspaper(requestId, payload)
	local request = pendingRequest(requestId, "open")
	local live = request ~= nil
	if not live then
		request = m_debugDelivery
		-- Compare against the live seat: a load or pin change need not fire an event first.
		local seat = readSeat()
		if request == nil or seat == nil or request.id ~= requestId or request.scope ~= seat.scope then
			return reject("This newspaper request is no longer current.")
		end
		m_debugDelivery = nil
	end
	local preparedView = request.view
	request.view = nil
	if preparedView == nil then return reject("The newspaper view was not prepared.") end
	local view = currentView()
	if view.zoom ~= preparedView.zoom or VoxDeorumNewspaperData.PaperWidth(view) ~= VoxDeorumNewspaperData.PaperWidth(preparedView) then
		return reject("The newspaper view has changed. Export it again for the current window.")
	end
	if type(payload) ~= "table" or type(payload.issue) ~= "table" or type(payload.issue.receiver) ~= "table"
		or payload.issue.receiver.playerId ~= request.paperId then
		return reject("The newspaper belongs to another receiver.")
	end
	if live and payload.issue.issueId ~= request.issueId then return reject("The newspaper issue does not match the request.") end
	if type(payload.bundle) ~= "table" or not VoxDeorumNewspaperData.ProfileMatchesView(payload.bundle.profile, preparedView) then
		return reject("The newspaper render profile does not match the requested view.")
	end
	queueUi(function()
		if live and m_request ~= request then return end
		if not live then
			-- The UI frame adopts the seat before drawing, so the next update keeps the sample.
			local seat = syncSeat()
			if seat == nil or seat.scope ~= request.scope then return end
		end
		local ok, displayed, displayError = pcall(openReader, payload, preparedView, request.paperId, live, request.itemId)
		if ok and displayed then
			if live then
				m_request = nil
				VoxDeorumNewspaperArchive.MarkRead(request.paperId, request.issueId)
			end
			return
		end
		print("[VoxDeorumNewspaper] Newspaper display failed: " .. tostring(ok and displayError or displayed))
		if live then failRequest(request) end
	end)
	return { success = true }
end

-- Handle an open failure only while the original request is still pending.
local function openFailed(requestId, _error)
	local request = pendingRequest(requestId, "open")
	if request == nil then return reject("This newspaper open request is no longer current.") end
	queueUi(function()
		if m_request == request then failRequest(request) end
	end)
	return { success = true }
end

-- Mark all published issues unread and refresh the selected paper if its list is visible.
local function published(notices)
	if not VoxDeorumNewspaperArchive.Publish(notices, readSeat()) then
		return reject("The newspaper notices are invalid.")
	end
	queueUi(function()
		if not m_listOpen or m_request ~= nil or m_list == nil then return end
		for _, notice in ipairs(notices) do
			if notice.playerId == m_list.paperId then
				requestList(m_list.paperId)
				return
			end
		end
	end)
	return { success = true }
end

-- Register bridge callbacks only after the running DLL explicitly requests them.
local function registerDelivery()
	if Game == nil or type(Game.RegisterFunction) ~= "function" then return end
	-- Registration at context load reaches the DLL before its connection service starts.
	pcall(Game.RegisterFunction, "VoxDeorumNewspaperList", receiveList)
	pcall(Game.RegisterFunction, "VoxDeorumNewspaperPrepare", prepareDelivery)
	pcall(Game.RegisterFunction, "VoxDeorumNewspaperDeliver", deliverNewspaper)
	pcall(Game.RegisterFunction, "VoxDeorumNewspaperOpenFailed", openFailed)
	pcall(Game.RegisterFunction, "VoxDeorumNewspaperPublished", published)
end

-- Reopen a debug fixture for the current effective receiver without a live request.
local function openDebugReader(fixture)
	local seat = syncSeat()
	if seat == nil or seat.pure then return end
	fixture = fixture or m_lastDisplayedFixture
	local view = fixture == m_lastDisplayedFixture and m_lastDisplayedView or currentView()
	local displayed = openReader(fixture, view, seat.playerId, false)
	if displayed then m_request, m_debugDelivery = nil, nil end
end

-- Check for seat changes, expire silent requests, and maintain the reader's layout.
onUpdate = function(delta)
	if syncSeat() == nil then return end
	delta = delta or 0
	if m_request ~= nil then
		m_request.seconds = m_request.seconds - delta
		m_request.elapsed = m_request.elapsed + delta
		if m_request.seconds <= 0 then
			failRequest(m_request, "TXT_KEY_VD_NEWSPAPER_TIMEOUT")
		else
			showProgress(false)
		end
	end
	if not m_readerOpen then return end
	if not VoxDeorumNewspaperData.SameView(currentView(), m_layoutView) then
		saveScroll()
		-- Keep the last reading position if a native relayout fails.
		local rendered = pcall(function()
			if m_detailOpen then closeArticle() end
			renderReader()
			restoreScroll(m_activePageId)
		end)
		if not rendered then
			closeReader(true)
			return
		end
	end
	if m_statusSeconds > 0 then
		m_statusSeconds = m_statusSeconds - delta
		if m_statusSeconds <= 0 then Controls.StatusLabel:SetText("") end
	end
	if m_scrollRestoreFrames > 0 then
		m_scrollRestoreFrames = m_scrollRestoreFrames - 1
		restoreScroll(m_activePageId)
	end
end

-- ============================================================ wiring

-- Open the newest visible unread issue for this reader, or browse from the default paper.
local function onNewspaperMenu()
	local seat = syncSeat()
	local turn = gameNumber("GetGameTurn")
	if seat == nil then return end
	local paperId
	if not seat.pure then paperId = seat.playerId end
	local newest = turn ~= nil and VoxDeorumNewspaperArchive.NewestUnread(paperId, turn)
	if newest then requestOpen(newest.playerId, newest.issueId) else requestList() end
end

-- Give EUI a top-bar icon for the newspaper's Additional Information entry.
local function gatherDropdownEntries(entries)
	entries[#entries + 1] = {
		text = Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_TITLE"),
		art = "DC45_VoxDeorumNewspaper.dds",
		tip = "TXT_KEY_VD_NEWSPAPER_MENU_TT",
		call = onNewspaperMenu,
	}
end

-- Rebuild EUI's menu after the addin registers its entry.
local function refreshDropdown()
	if LuaEvents ~= nil and LuaEvents.RequestRefreshAdditionalInformationDropdownEntries ~= nil then
		pcall(LuaEvents.RequestRefreshAdditionalInformationDropdownEntries)
	end
end

-- Dismiss a clicked notice and open its issue or the current seat's list.
local function onNotificationActivated(id, cutoffTurn, paperId, ownerId)
	if UI ~= nil and type(UI.RemoveNotification) == "function" then pcall(UI.RemoveNotification, id) end
	local seat = syncSeat()
	if seat == nil then return end
	if seat.pure or seat.activeId ~= ownerId or seat.playerId ~= paperId
		or not VoxDeorumNewspaperArchive.IsPaperID(paperId)
		or type(cutoffTurn) ~= "number" or cutoffTurn < 0 or cutoffTurn % 1 ~= 0 then
		requestList()
		return
	end
	local issueId = VoxDeorumNewspaperArchive.IssueAtTurn(paperId, cutoffTurn)
	if issueId ~= nil then
		requestOpen(paperId, issueId)
	else
		requestList(paperId, nil, cutoffTurn)
	end
end

-- Request a fresh catalogue for the paper selected from EUI's picker.
local function onPaperSelected(paperId)
	if syncSeat() ~= nil and m_listOpen and VoxDeorumNewspaperArchive.IsPaperID(paperId) then requestList(paperId) end
end

-- Return from article detail or close the reader.
local function onReaderClose()
	if m_detailOpen then closeArticle() else closeReader() end
end

-- Close the issue list and cancel its pending reply.
local function onListClose()
	hideNewspaper()
end

-- Drop pending work at the end of the load screen and update the menu.
local function onLoadClosed()
	resetViews()
	m_scope = nil
	refreshDropdown()
end

-- Start a fresh publication session when Civilization V initializes the game.
local function onGameInit()
	VoxDeorumNewspaperArchive.Reset()
	onLoadClosed()
end

Controls.CloseButton:RegisterCallback(Mouse.eLClick, onReaderClose)
Controls.CloseLabel:SetText(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_CLOSE"))
Controls.IssueListClose:RegisterCallback(Mouse.eLClick, onListClose)
Controls.PaperPicker:RegisterSelectionCallback(onPaperSelected)

if LuaEvents ~= nil then
	if LuaEvents.VoxDeorumNewspaperOpen ~= nil then LuaEvents.VoxDeorumNewspaperOpen.Add(openDebugReader) end
	if LuaEvents.VoxDeorumNewspaperRegister ~= nil then LuaEvents.VoxDeorumNewspaperRegister.Add(registerDelivery) end
	local activation = LuaEvents.VoxDeorumNewspaperNotificationActivated
	if activation ~= nil and type(activation.Add) == "function" then pcall(activation.Add, onNotificationActivated) end
	if LuaEvents.AdditionalInformationDropdownGatherEntries ~= nil then
		LuaEvents.AdditionalInformationDropdownGatherEntries.Add(gatherDropdownEntries)
		refreshDropdown()
	end
end
if Events ~= nil then
	-- Fires every UI frame even while this context is hidden, so queued deliveries always draw.
	if Events.LocalMachineAppUpdate ~= nil then Events.LocalMachineAppUpdate.Add(drainUiQueue) end
	if Events.SequenceGameInitComplete ~= nil then Events.SequenceGameInitComplete.Add(onGameInit) end
	if Events.LoadScreenClose ~= nil then Events.LoadScreenClose.Add(onLoadClosed) end
	if Events.GameplaySetActivePlayer ~= nil then Events.GameplaySetActivePlayer.Add(syncSeat) end
end
