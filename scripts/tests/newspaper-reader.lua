-- Verify the real newspaper reader against deterministic native controls in Lua 5.1.
-- Run from the repository root with a Lua 5.1 interpreter: lua scripts/tests/newspaper-reader.lua

-- Exercise the configured internal reader zoom with a fresh native-control environment.
local function runAtZoom(screen)
	local zoom = screen.zoom
	local instances = {}
	local receiver = 2
	local activeId, turn = 2, 42
	local pureObserver = false
	local callbacks = {}
	local requests, notices, removedNotices = {}, {}, {}
	local registrationCount = 0
	local failLayout = false
	local failTextWrites = {}
	local measuredHeights = {}
	local screenWidth, screenHeight = 1100, 800
	-- CSS widths of the sample captures used at 100% display scale.
	local paperWidths = { [360] = 296, [600] = 536, [800] = 736, [800.75] = 736, [1100] = 1036,
		[1280] = 1200, [1720] = 1200, [1920] = 1200 }
	local textureSupport = false
	-- Read the real XML and reader source to share their native geometry and callbacks.
	local function readUiFile(name)
		local file = assert(io.open("civ5-mod/UI/Newspaper/VoxDeorumNewspaper." .. name, "r"))
		local source = file:read("*a")
		file:close()
		return source
	end
	local xmlControls = {}
	for tag in readUiFile("xml"):gmatch("<[^!?/][^>]*>") do
		local id = tag:match('ID="([^"]+)"')
		if id then xmlControls[id] = tag end
	end

	-- Build an event with the Add and callable conventions used by Civ V.
	local function event()
		local listeners = {}
		return setmetatable({ Add = function(fn) listeners[#listeners + 1] = fn end }, {
			__call = function(_, ...)
				for _, listener in ipairs(listeners) do listener(...) end
			end,
		})
	end

	-- Supply the native control methods used by the reader and retain their observable state.
	local function control(name)
		local tag = xmlControls[name] or ""
		local width, height = tag:match('Size="(%d+),(%d+)"')
		local x, y = tag:match('Offset="(%d+),(%d+)"')
		local result = { name = name, hidden = false, width = tonumber(width) or 100, height = tonumber(height) or 30,
			x = tonumber(x) or 0, y = tonumber(y) or 0, anchor = tag:match('Anchor="([^"]+)"'),
			color = tag:match('Color="([^"]+)"'), scroll = 0, text = "", children = {} }
		function result:SetHide(value) self.hidden = value end
		function result:SetText(value)
			local failure = failTextWrites[1]
			if failure and failure.control == name and failure.text == value then
				table.remove(failTextWrites, 1)
				error("injected native drawing failure")
			end
			self.text = value
		end
		function result:SetSizeVal(width, height)
			if name == "ScrollContent" and failLayout then failLayout = false; error("injected layout failure") end
			self.width, self.height = width, height
		end
		function result:SetOffsetVal(x, y) self.x, self.y = x, y end
		function result:SetTexture(path) self.texture = path end
		function result:SetTextureSizeVal(width, height) self.textureWidth, self.textureHeight = width, height end
		function result:SetTextureOffsetVal(x, y) self.textureX, self.textureY = x, y end
		function result:NormalizeTexture() self.normalized = true end
		function result:UnloadTexture() self.unloaded = true end
		function result:SetSizeX(width) self.width = width end
		function result:SetSizeY(height) self.height = height end
		-- Retain native wrapping constraints for header inset checks.
		function result:SetWrapWidth(width) self.wrapWidth = width end
		-- Supply controlled native label measurements without simulating font layout.
		function result:GetSizeY() return measuredHeights[name] or self.height end
		function result:SetScrollValue(value) self.scroll = value end
		function result:GetScrollValue() return self.scroll end
		-- Retain the value that the native picker supplies on selection.
		function result:SetVoid1(value) self.void1 = value end
		function result:RegisterCallback(_, fn) self.callback = fn end
		function result:DestroyAllChildren() self.children = {} end
		-- Accept native layout methods whose effects are irrelevant to this contract test.
		return setmetatable(result, { __index = function() return function() end end })
	end

	Controls = setmetatable({}, { __index = function(self, key)
		local value = control(key)
		rawset(self, key, value)
		return value
	end })
	ContextPtr = control("ContextPtr")
	function ContextPtr:BuildInstanceForControl(name, instance, parent)
		setmetatable(instance, { __index = function(self, key)
			local value = control(key)
			rawset(self, key, value)
			return value
		end })
		instance.instanceName = name
		parent.children[#parent.children + 1] = instance
		instances[#instances + 1] = instance
	end
	function ContextPtr:SetUpdate(fn) self.update = fn end
	function ContextPtr:ClearUpdate() self.update = nil end
	function ContextPtr:SetInputHandler(fn) self.input = fn end
	Controls.PaperPicker.button = control("PickerButton")
	-- Expose the selected paper's label.
	function Controls.PaperPicker:GetButton() return self.button end
	-- Record each paper entry drawn by the archive.
	function Controls.PaperPicker:BuildEntry(name, instance) ContextPtr:BuildInstanceForControl(name, instance, self) end
	-- Clear the previous set of paper choices.
	function Controls.PaperPicker:ClearEntries() self.children = {} end
	-- Expose the native paper selection callback for the harness.
	function Controls.PaperPicker:RegisterSelectionCallback(fn) self.select = fn end
	-- Return the key, followed by its arguments when it has any, so formatted text stays checkable.
	local function convertTextKey(key, ...)
		local args = { ... }
		for index = 1, select("#", ...) do args[index] = tostring(args[index]) end
		return #args == 0 and key or key .. ":" .. table.concat(args, ",")
	end
	Locale = { ConvertTextKey = convertTextKey, ToUpper = string.upper }
	UIManager = { GetScreenSizeVal = function() return screenWidth, screenHeight end }
	Mouse = { eLClick = 1 }
	KeyEvents = { KeyDown = 1 }
	Keys = { VK_ESCAPE = 27 }
	Game = { RegisterFunction = function(name, callback)
		registrationCount = registrationCount + 1
		callbacks[name] = callback
	end, IsNewspaperTextureAvailable = function(_, path) return textureSupport and path ~= "missing" end }
	-- Report the real player independently of the observer pin.
	function Game.GetActivePlayer() return activeId end
	-- Report the current turn for issue visibility and requests.
	function Game.GetGameTurn() return turn end
	-- Record each bridge request as the live publisher would receive it.
	function Game.BroadcastEvent(name, request, generateId)
		assert(name == "NewspaperRequest" and generateId == true)
		requests[#requests + 1] = request
	end
	NotificationTypes = { NOTIFICATION_VOX_DEORUM_NEWSPAPER = 123 }
	Players = { [2] = { id = 2 }, [62] = { id = 62 } }
	-- Capture the native player's notification and the two fields EUI forwards on click.
	local function addNotification(player, name, _tooltip, _summary, _x, _y, cutoffTurn, paperId)
		assert(name == "NOTIFICATION_VOX_DEORUM_NEWSPAPER")
		local id = #notices + 1
		notices[id] = { id = id, cutoffTurn = cutoffTurn, paperId = paperId, ownerId = player.id }
		return id
	end
	Players[2].AddNotificationName, Players[62].AddNotificationName = addNotification, addNotification
	UI = {}
	-- Record which clicked notices the reader dismisses.
	function UI.RemoveNotification(id) removedNotices[#removedNotices + 1] = id end
	VoxDeorumSeat = { EffectiveSeat = function() return receiver end, IsPureObserver = function() return pureObserver end }
	LuaEvents = { VoxDeorumNewspaperOpen = event(), VoxDeorumNewspaperRegister = event(),
		VoxDeorumNewspaperNotificationActivated = event(), AdditionalInformationDropdownGatherEntries = event() }
	Events = { SequenceGameInitComplete = event(), LoadScreenClose = event(), GameplaySetActivePlayer = event(),
		LocalMachineAppUpdate = event() }

	-- Run one UI frame, where the reader draws work that a bridge callback queued.
	local function uiFrame() Events.LocalMachineAppUpdate() end
	-- Bridge callbacks only validate and answer; check their result after the UI frame that follows.
	local function afterFrame(reply)
		return function(...)
			local result = reply(...)
			uiFrame()
			return result
		end
	end

	-- Load the reader's data and archive helpers while retaining the supplied seat.
	function include(name)
		if name == "VoxDeorumNewspaperData" or name == "VoxDeorumNewspaperArchive" then
			dofile("civ5-mod/UI/Newspaper/" .. name .. ".lua")
		end
	end

	-- Construct a complete text-fallback delivery for two pages sharing one story.
	local function payload(id, title, paperId)
		-- Build a capture fixture for the current viewport; geometry cases assert independent display bounds.
		local width = zoom == 1 and paperWidths[screenWidth] or screen.cssWidth
		assert(width, "missing fixture width for " .. screenWidth)
		local body = {}
		for i = 1, 24 do body[i] = { { type = "text", text = "Paragraph " .. i } } end
		return {
			issue = { issueId = id, campaignId = "campaign", timelineId = "timeline", receiver = { playerId = paperId or receiver },
				publication = { title = title or id },
				items = { { id = "story", headline = { { type = "text", text = "Headline" } }, body = body } },
				pages = { { id = "first", label = "First", itemIds = { "story" } }, { id = "second", label = "Second", itemIds = { "story" } } } },
			bundle = { issueId = id, campaignId = "campaign", timelineId = "timeline", schemaVersion = 2, rendererVersion = "0.2.0", profile = { paperWidth = width, displayScale = zoom, textScale = 1, rasterScale = 2, maxTextureWidth = 4096, maxTextureHeight = 2048 },
				header = { width = width, height = 96, strips = {}, tabs = {}, actions = {} },
				pages = { { pageId = "first", width = width, height = 1000, strips = {}, actions = {}, voteSlots = {} },
					{ pageId = "second", width = width, height = 1000, strips = {}, actions = {}, voteSlots = {} } } },
			assets = {}, state = { activePageId = "first", scrollByPage = {}, votes = {} }, cacheRoot = "F:/cache",
		}
	end

	-- Locate an interactive instance in its current native parent.
	local function findInstance(parent, name, text)
		for _, instance in ipairs(parent.children) do
			if instance.instanceName == name and (text == nil or instance.Label.text == text) then return instance end
		end
		error("missing UI instance " .. name)
	end

	-- Check bounds and backing independently of the active render mode.
	local function assertReaderBounds()
		local window, scroll, page = Controls.NewspaperGrid, Controls.PageScroll, Controls.PageContent
		assert(window.anchor == "C,T" and window.y > 0 and window.y + window.height <= screenHeight)
		local close = Controls.CloseButton
		assert(close.y >= 0 and close.y + close.height <= scroll.y and Controls.StatusLabel.y >= 0)
		assert(scroll.y + scroll.height <= window.height, "the publication viewport fits inside the reader")
		local content, backing = Controls.ScrollContent, Controls.PublicationBackground
		assert(content.height == page.y + page.height and backing.width == content.width and backing.height == content.height)
		local red, green, blue, alpha = backing.color:match("(%d+),(%d+),(%d+),(%d+)")
		assert(tonumber(alpha) == 255 and tonumber(red) < 80 and tonumber(green) < 80 and tonumber(blue) < 80,
			"native beige text has an opaque dark backing")
	end

	-- Measure the current whole-publication scroll distance in native control units.
	local function scrollDistance()
		return Controls.PageScroll.scroll * math.max(0, Controls.ScrollContent.height - Controls.PageScroll.height)
	end

	-- Move the simulated scrollbar to a measured distance down the publication.
	local function scrollTo(distance)
		Controls.PageScroll:SetScrollValue(distance / (Controls.ScrollContent.height - Controls.PageScroll.height))
	end

	-- Click a target only when its complete hit area is visible in the publication viewport.
	local function clickVisible(button, contentY)
		local top = contentY - scrollDistance()
		assert(top >= 0 and top + button.height <= Controls.PageScroll.height, "hit area must be visible before clicking")
		button.callback()
	end

	local readerSource = readUiFile("lua"):gsub("local READER_ZOOM = 1", "local READER_ZOOM = " .. zoom, 1)
	assert(loadstring(readerSource, "VoxDeorumNewspaper.lua"))()
	assert(registrationCount == 0, "context load must never register with uninitialized DLL")
	assert(ContextPtr.hidden, "reader starts hidden")
	LuaEvents.VoxDeorumNewspaperRegister()
	assert(registrationCount == 5, "explicit DLL registration exposes the archive and reader callbacks")
	local prepare, deliverNow = callbacks.VoxDeorumNewspaperPrepare, callbacks.VoxDeorumNewspaperDeliver
	local deliver = afterFrame(deliverNow)
	-- Drive a new debug sample through preparation, acknowledgement, and a UI frame.
	local function openSample(fixture)
		local id = fixture.issue.issueId
		assert(prepare(id).success and deliver(id, fixture).success, id)
	end

	-- Build padded strip textures for a responsive render delivery.
	local function renderedPayload(id, headerHeight, raster)
		raster = raster or 2
		local result = payload(id)
		result.bundle.profile.rasterScale = raster
		local width = result.bundle.profile.paperWidth
		local pixelWidth = math.ceil(width * raster / 4) * 4
		-- Keep each source strip's CSS edges while padding its DDS dimensions to blocks.
		local function strip(name, y, height)
			result.assets[name] = id .. "/" .. name
			return { fileName = name, clip = { x = 0, y = y, width = width, height = height },
				pixelWidth = pixelWidth, pixelHeight = math.ceil(height * raster / 4) * 4 }
		end
		result.bundle.header.height = headerHeight or 100.25
		result.bundle.header.strips = { strip("masthead", 0, result.bundle.header.height) }
		result.bundle.header.tabs = { { pageId = "first", rect = { x = 10.25, y = 65.5, width = 80.25, height = 26 } },
			{ pageId = "second", rect = { x = 100.5, y = 65.5, width = 80.25, height = 26 } } }
		local page = result.bundle.pages[1]
		page.height = 1000.5
		page.strips = { strip("top", 0, 333.25), strip("middle", 333.25, 333.25), strip("bottom", 666.5, 334) }
		local second = result.bundle.pages[2]
		second.height = 1400.5
		second.strips = { strip("secondTop", 0, 700.25), strip("secondBottom", 700.25, 700.25) }
		local voteRect = { x = 10.25, y = 20.25, width = 40.25, height = 40.25 }
		page.voteSlots = { { itemId = "story", value = "up", rect = voteRect,
			neutralAssetId = "neutral", selectedAssetId = "selected" } }
		page.actions = { { action = { type = "vote", itemId = "story", value = "up" }, rects = { voteRect } },
			{ action = { type = "follow-link", target = { type = "city", cityId = "0" } },
				rects = { { x = 100.25, y = 70.25, width = 28.5, height = 18.5 } } } }
		result.assets.neutral, result.assets.selected = id .. "/neutral", id .. "/selected"
		return result
	end

	-- Find the texture currently mounted in a native image region.
	local function findTexture(parent, path)
		for _, instance in ipairs(parent.children) do
			if instance.instanceName == "ImageInstance" and instance.Image.texture == path then return instance.Image end
		end
		error("missing texture " .. path)
	end

	-- Locate a rendered tab hit area in the fixture's publication order.
	local function renderedTab(index)
		for _, instance in ipairs(Controls.HeaderOverlay.children) do
			if instance.instanceName == "HeaderHitInstance" then
				index = index - 1
				if index == 0 then return instance end
			end
		end
		error("missing rendered tab")
	end

	-- Negotiate and draw one representative window per zoom, then try its rendered actions.
	local function geometry()
		screenWidth, screenHeight = screen.width, screen.height
		local delivery = renderedPayload("geometry")
		local response = prepare("geometry")
		assert(response.view.zoom == zoom)
		assert(deliver("geometry", delivery).success)
		assertReaderBounds()
		assert(not Controls.HeaderImage.hidden and Controls.PageScroll.height == response.view.height)
		assert(Controls.NewspaperGrid.width < screenWidth and Controls.PageContent.width == screen.paper)
		assert(Controls.PageContent.y == Controls.HeaderImage.y + Controls.HeaderImage.height)
		local top = findTexture(Controls.PageContent, delivery.assets.top)
		local middle = findTexture(Controls.PageContent, delivery.assets.middle)
		local bottom = findTexture(Controls.PageContent, delivery.assets.bottom)
		assert(top.y == 0 and top.y + top.height == middle.y and middle.y + middle.height == bottom.y,
			"fractional strip edges share boundaries without gaps or overlap")
		assert(bottom.y + bottom.height == Controls.PageContent.height)
		assert(top.textureHeight == 666.5 and top.normalized, "only the content extent of the padded DDS is sampled")
		local vote = findInstance(Controls.PageContent, "PageHitInstance")
		local icon = findTexture(Controls.PageContent, delivery.assets.selected)
		assert(icon.hidden and vote.SelectedHL.hidden and icon.textureWidth > icon.width)
		assert(icon.x >= vote.Box.x and icon.x + icon.width <= vote.Box.x + vote.Button.width
			and icon.y >= vote.Box.y and icon.y + icon.height <= vote.Box.y + vote.Button.height,
			"the scaled artwork stays inside its hit area")
		clickVisible(vote.Button, Controls.PageContent.y + vote.Box.y)
		assert(not icon.hidden and not vote.SelectedHL.hidden, "the rendered vote hit selects its icon")
		local follow = Controls.PageContent.children[#Controls.PageContent.children]
		assert(follow.Box.x <= screen.linkX and screen.linkX < follow.Box.x + follow.Button.width
			and follow.Box.y <= screen.linkY and screen.linkY < follow.Box.y + follow.Button.height,
			"the scaled hit area covers a point inside the exported link")
		assert(Controls.StatusLabel.text == "")
		clickVisible(follow.Button, Controls.PageContent.y + follow.Box.y)
		assert(Controls.StatusLabel.text == "TXT_KEY_VD_NEWSPAPER_TARGET_UNAVAILABLE", "the rendered link dispatches its city action")
		Controls.CloseButton.callback()
		assert(top.unloaded and icon.unloaded, "closing releases strip and vote textures")
	end

	-- JSON parsing can move a decimal zoom one binary step.
	local function decimalZoom()
		local parsed = renderedPayload("parsed-decimal-zoom")
		parsed.bundle.profile.displayScale = 1.2000000000000002
		openSample(parsed)
		findTexture(Controls.HeaderImage, parsed.assets.masthead)
	end

	-- A debug delivery acknowledges before drawing, and a failed replacement keeps the cached issue.
	local function debugDelivery()
		assert(not prepare(42).success and not prepare("").success, "request IDs are explicit nonempty strings")
		pureObserver = true
		assert(not prepare("observer").success, "pure observer has no newspaper receiver")
		pureObserver = false
		local prepared = prepare("old")
		assert(prepared.success and prepared.receiver == 2 and prepared.requestId == "old")
		assert(prepared.view.width == 1036 and prepared.view.height == 708, "prepare exposes physical publication space")
		prepare("new")
		assert(not deliver("old", payload("old")).success and ContextPtr.hidden, "superseded request cannot open and draws nothing")
		local invalid = payload("bad")
		invalid.issue.pages = { { id = "empty", itemIds = { "absent" } } }
		assert(deliver("new", invalid).success, "a delivery that passes bridge validation is acknowledged")
		assert(ContextPtr.hidden, "an invalid first payload stays hidden after its UI frame")
		prepare("display")
		local sample = payload("sample", "Valid publication")
		sample.state.activePageId, sample.state.votes.story = "second", "up"
		assert(deliverNow("display", sample).success, "valid payload acknowledged")
		assert(ContextPtr.hidden, "the acknowledgement alone draws nothing")
		uiFrame()
		assert(not ContextPtr.hidden and not Controls.NewspaperGrid.hidden and Controls.HeaderTitle.text == "Valid publication",
			"the current delivery draws on the simulated UI frame")
		assert(not deliver("display", payload("sample")).success and Controls.HeaderTitle.text == "Valid publication",
			"a replay cannot replace the displayed issue")
		local count = #requests

		assert(not findInstance(Controls.HeaderTabs, "TabButtonInstance", "Second").Underline.hidden)
		local up = findInstance(Controls.PageContent, "VoteButtonInstance", "TXT_KEY_VD_NEWSPAPER_VOTE_UP")
		local down = findInstance(Controls.PageContent, "VoteButtonInstance", "TXT_KEY_VD_NEWSPAPER_VOTE_DOWN")
		assert(not up.SelectedHL.hidden and down.SelectedHL.hidden)
		down.Button.callback()
		assert(up.SelectedHL.hidden and not down.SelectedHL.hidden, "Doubtful replaces Notable")
		up.Button.callback()
		assert(not up.SelectedHL.hidden and down.SelectedHL.hidden, "Notable replaces Doubtful")
		up.Button.callback()
		assert(up.SelectedHL.hidden and down.SelectedHL.hidden, "clicking the chosen arrow again clears the vote")

		up.Button.callback()
		Controls.PageScroll:SetScrollValue(0.6)

		-- Check the current sample and the state preserved across deliveries.
		local function assertUpdatedPublication()
			assert(not ContextPtr.hidden and Controls.HeaderTitle.text == "Updated publication")
			assert(not findInstance(Controls.HeaderTabs, "TabButtonInstance", "Second").Underline.hidden)
			assert(not findInstance(Controls.PageContent, "VoteButtonInstance").SelectedHL.hidden)
			assert(math.abs(Controls.PageScroll.scroll - 0.6) < 0.0001, "the section keeps its previous reading position")
		end

		openSample(payload("sample", "Updated publication"))
		assertUpdatedPublication()

		invalid = payload("invalid")
		invalid.issue.items[1].body = "bad paragraphs"
		openSample(invalid)
		assertUpdatedPublication()
		prepare("wrongreceiver")
		assert(not deliver("wrongreceiver", payload("wrongreceiver", nil, 7)).success, "payload receiver must match preparation")

		-- Inject failures while replacing an open issue, restoring it, and drawing while closed.
		for _, attempt in ipairs({
			{ title = "Broken publication" },
			{ title = "Failed replacement", failRestore = true },
			{ title = "Failed while closed", closed = true },
		}) do
			if attempt.closed then
				Controls.CloseButton.callback()
				assert(ContextPtr.hidden and #requests == count, "closing a debug delivery hides it without requesting a list")
			end
			local candidate = payload(attempt.title, attempt.title)
			candidate.issue.items[1].body = { { { type = "text", text = "Short replacement changes the scroll range." } } }
			failTextWrites = { { control = "HeaderTitle", text = attempt.title } }
			if attempt.failRestore then
				failTextWrites[2] = { control = "HeaderTitle", text = "Updated publication" }
			end
			assert(prepare(attempt.title).success)
			assert(deliverNow(attempt.title, candidate).success, "the bridge acknowledges before painting")
			assert(#failTextWrites > 0, "painting must wait for the UI frame")
			uiFrame()
			assert(#failTextWrites == 0 and ContextPtr.hidden == (attempt.closed or attempt.failRestore or false),
				"the frame restores the old issue where possible, otherwise it hides the reader")
			if ContextPtr.hidden then LuaEvents.VoxDeorumNewspaperOpen() end
			assertUpdatedPublication()
			assert(#requests == count, "the last valid sample reopens without a backend request")
		end
	end

	-- Seat changes, loads, and new games stop stale samples at the bridge or on the UI frame.
	local function seatAndLoad()
		prepare("moved")
		receiver = 3
		assert(not deliver("moved", payload("wrongseat", nil, 2)).success, "effective receiver change without an active-player event rejects a late delivery")
		assert(not ContextPtr.hidden, "the rejected reply leaves the old reader for the seat update to close")
		ContextPtr.update(0.01)
		assert(ContextPtr.hidden, "the next update closes the old reader after a receiver change")
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(ContextPtr.hidden, "another receiver cannot reopen cached publication")
		receiver = 2
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(ContextPtr.hidden, "returning to the original seat does not restore its invalidated cache")
		assert(prepare("seat-event").success)
		activeId, receiver = 4, 4
		Events.GameplaySetActivePlayer()
		activeId, receiver = 2, 2
		assert(not deliver("seat-event", payload("seat-event")).success, "seat event invalidation survives switching back")
		Events.GameplaySetActivePlayer()
		-- Repeat with the reader hidden: the reply must still be valid for the old pin.
		assert(prepare("pin-rejected").success)
		local pinnedReply = payload("pin-rejected")
		receiver = 3
		assert(not deliver("pin-rejected", pinnedReply).success and ContextPtr.hidden, "a pin change rejects before acknowledgement")
		receiver = 2
		-- A pin change after acknowledgement but before the UI frame keeps the stale sample off screen (vd-79).
		Events.GameplaySetActivePlayer()
		assert(prepare("pin-after-ack").success)
		assert(deliverNow("pin-after-ack", payload("pin-after-ack")).success, "the prepared seat still acknowledges")
		receiver = 3
		uiFrame()
		assert(ContextPtr.hidden, "a pin change before the UI frame keeps the stale sample off screen")
		receiver = 2
		Events.GameplaySetActivePlayer()
		openSample(payload("seated"))
		pureObserver = true
		ContextPtr.update(0.01)
		assert(ContextPtr.hidden, "pure observer cannot keep a previous receiver's publication visible")
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(ContextPtr.hidden, "pure observer cannot reopen cached publication")
		pureObserver = false
		Events.GameplaySetActivePlayer()
		for _, reset in ipairs({ Events.SequenceGameInitComplete, Events.LoadScreenClose }) do
			assert(prepare("before-reset").success)
			reset()
			assert(not deliver("before-reset", payload("before-reset")).success, "a game reset invalidates prepared work")
		end
		-- A load leaves the cached seat nil; the live seat still accepts a debug delivery with no active-player event (vd-79).
		openSample(payload("fresh"))
		assert(not findInstance(Controls.HeaderTabs, "TabButtonInstance", "First").Underline.hidden and findInstance(Controls.PageContent, "VoteButtonInstance").SelectedHL.hidden, "new issue resets state")
		ContextPtr.update(0.01)
		assert(not ContextPtr.hidden and Controls.HeaderTitle.text == "fresh", "the sample delivered after a load stays visible on the next seat update")
	end

	-- Switch through both native and rendered sections and return to their separate offsets.
	local function sectionScroll(rendered)
		-- Get the current tab's hit area in publication coordinates.
		local function tab(index)
			if rendered then
				local hit = renderedTab(index)
				return hit.Button, Controls.HeaderOverlay.y + hit.Box.y
			end
			local hit = findInstance(Controls.HeaderTabs, "TabButtonInstance", index == 1 and "First" or "Second")
			return hit.Button, Controls.HeaderTabs.y + hit.Button.y
		end
		screenWidth, screenHeight = 800, 480
		local fixture
		if rendered then
			fixture = renderedPayload("rendered-sections")
			fixture.state = { activePageId = "removed", votes = { story = "old" },
				scrollByPage = { first = 20, second = "invalid", removed = 900 } }
		else
			fixture = payload("native-sections")
			fixture.issue.items[2] = { id = "second-story", headline = { { type = "text", text = "Second story" } },
				body = { unpack(fixture.issue.items[1].body, 1, 16) } }
			fixture.issue.pages[2].itemIds = { "second-story" }
		end
		openSample(fixture)
		if rendered then
			findTexture(Controls.PageContent, fixture.assets.top)
			assert(findInstance(Controls.PageContent, "PageHitInstance").SelectedHL.hidden, "an invalid vote is ignored")
			-- At 120% display scale the delivered 20 CSS pixels span 24 native pixels.
			local articleOffset = 24
			assert(math.abs(scrollDistance() - Controls.PageContent.y - articleOffset) < 0.0001,
				"a stale section falls back to the first page and scales its delivered article offset")
			Controls.CloseButton.callback()
			LuaEvents.VoxDeorumNewspaperOpen()
			findTexture(Controls.PageContent, fixture.assets.top)
			assert(math.abs(scrollDistance() - Controls.PageContent.y - articleOffset) < 0.0001,
				"a cached reopen scales the saved article offset back to the same reading position")
		end
		local firstHeight = Controls.PageContent.height
		scrollTo(10)
		clickVisible(tab(2))
		if rendered then findTexture(Controls.PageContent, fixture.assets.secondTop) end
		assert(Controls.PageContent.height ~= firstHeight and Controls.PageScroll.scroll == 0, "second section has its own extent and starts at its top")
		scrollTo(20)
		clickVisible(tab(1))
		assert(Controls.PageContent.height == firstHeight and math.abs(scrollDistance() - 10) < 0.0001, "first section restores its saved masthead position")
		clickVisible(tab(2))
		assert(math.abs(scrollDistance() - 20) < 0.0001, "second section restores its own position")
	end

	-- A capture survives compatible windows; incompatible or invalid updates leave the last issue readable.
	local function captureCompatibility()
		screenWidth, screenHeight = 1920, 720
		local capture = renderedPayload("reusable")
		prepare("late-height")
		screenHeight = 670
		assert(deliver("late-height", capture).success and not Controls.HeaderImage.hidden, "height alone does not invalidate a pending export")
		prepare("late-capped-width")
		screenWidth = 1820
		assert(deliver("late-capped-width", capture).success and not Controls.HeaderImage.hidden, "another capped width accepts the same capture")
		local beforeResize = Controls.PageScroll.height
		scrollTo(450)
		screenHeight = 620
		ContextPtr.update(0.01)
		assert(not Controls.HeaderImage.hidden and Controls.PageScroll.height == beforeResize - 50, "live resize reuses the capture at the new height")
		Controls.CloseButton.callback()
		screenWidth, screenHeight = 1720, 570
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(not Controls.HeaderImage.hidden and math.abs(scrollDistance() - 450) < 0.0001,
			"cached capture survives another capped width and height with its reading position")

		-- Distinguish bridge rejection from frame validation and keep the previous issue visible.
		prepare("stale-view")
		local stale = renderedPayload("stale")
		screenWidth = 600
		assert(not deliver("stale-view", stale).success, "an incompatible window invalidates a pending export")
		findTexture(Controls.PageContent, "reusable/top")
		for _, invalidCapture in ipairs({
			{ name = "profile-width", reject = true, change = function(bundle) bundle.profile.paperWidth = 535 end },
			{ name = "profile-zoom", reject = true, change = function(bundle) bundle.profile.displayScale = 1.25 end },
			{ name = "region-width", change = function(bundle) bundle.pages[1].width = 537 end },
			{ name = "strip-bounds", change = function(bundle) bundle.pages[1].strips[1].clip.width = 537 end },
			{ name = "schema", change = function(bundle) bundle.schemaVersion, bundle.rendererVersion = 1, "0.1.0" end },
		}) do
			local wrong = renderedPayload(invalidCapture.name)
			invalidCapture.change(wrong.bundle)
			prepare(invalidCapture.name)
			assert(deliver(invalidCapture.name, wrong).success == not invalidCapture.reject, invalidCapture.name)
			assert(not Controls.NewspaperGrid.hidden, "the previous issue remains visible after " .. invalidCapture.name)
			findTexture(Controls.PageContent, "reusable/top")
		end

		-- Cached captures use native fallback until a compatible export arrives.
		Controls.CloseButton.callback()
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(Controls.HeaderImage.hidden and Controls.HeaderTitle.text == "reusable" and not Controls.HeaderTitle.hidden)
		findInstance(Controls.PageContent, "VoteButtonInstance")
		openSample(renderedPayload("refresh"))
		assert(not Controls.HeaderImage.hidden, "explicit export restores textures for the changed view")
	end

	-- A tall masthead can leave the viewport and stay there on a cached reopen.
	local function tallMasthead()
		screenWidth, screenHeight = 1280, 480
		openSample(renderedPayload("tall", 468))
		assertReaderBounds()
		assert(not Controls.HeaderImage.hidden and Controls.PageContent.y > Controls.PageScroll.height,
			"the rendered masthead can fill the initial viewport")
		local articleOffset = Controls.PageContent.y
		scrollTo(articleOffset)
		Controls.CloseButton.callback()
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(math.abs(scrollDistance() - articleOffset) < 0.0001,
			"the masthead scrolls completely out of view and the position survives reopening")
	end

	-- Read either halfway through the masthead or 120 control units into the article.
	local function readingDistance(location)
		local headline = Controls.PageContent.y
		return location == "masthead" and headline / 2 or headline + 120
	end

	-- Missing strips or tabs fall back independently while preserving the reading position.
	local function textureFallback()
		screenWidth, screenHeight = 800, 600
		local missing = renderedPayload("missing-page", 250)
		missing.assets.top = "missing"
		openSample(missing)
		assert(not Controls.HeaderImage.hidden and Controls.HeaderTitle.hidden)
		assert(Controls.PageContent.y == Controls.HeaderImage.height, "native prose starts below the rendered masthead")
		findInstance(Controls.PageContent, "VoteButtonInstance")
		for _, location in ipairs({ "masthead", "article" }) do
			local original = readingDistance(location)
			scrollTo(original)
			screenWidth = 360
			ContextPtr.update(0.01)
			assert(Controls.HeaderImage.hidden and not Controls.HeaderTitle.hidden)
			local expected = readingDistance(location)
			assert(math.abs(expected - original) > 1 and math.abs(scrollDistance() - expected) < 0.0001,
				"native prose keeps its article position or proportional masthead progress after fallback")
			Controls.CloseButton.callback()
			screenWidth = 800
			LuaEvents.VoxDeorumNewspaperOpen()
			assert(not Controls.HeaderImage.hidden and math.abs(scrollDistance() - original) < 0.0001,
				"cached reopening with a restored masthead keeps the same reading point")
		end

		-- A missing captured tab selects native navigation without discarding valid page images.
		screenWidth, screenHeight = 800, 400
		local partial = renderedPayload("partial-header", 250)
		local missingTab = table.remove(partial.bundle.header.tabs)
		openSample(partial)
		assert(Controls.HeaderImage.hidden and not Controls.HeaderTitle.hidden and not Controls.HeaderTabs.hidden)
		for _, label in ipairs({ "Second", "First" }) do
			local tab = findInstance(Controls.HeaderTabs, "TabButtonInstance", label)
			clickVisible(tab.Button, Controls.HeaderTabs.y + tab.Button.y)
			assert(not findInstance(Controls.HeaderTabs, "TabButtonInstance", label).Underline.hidden)
			findTexture(Controls.PageContent, label == "First" and partial.assets.top or partial.assets.secondTop)
		end

		local masthead = partial.assets.masthead
		for _, location in ipairs({ "masthead", "article" }) do
			local distance = readingDistance(location)
			scrollTo(distance)
			Controls.CloseButton.callback()
			partial.bundle.header.tabs[2], partial.assets.masthead = missingTab, masthead
			LuaEvents.VoxDeorumNewspaperOpen()
			assert(not Controls.HeaderImage.hidden and math.abs(scrollDistance() - readingDistance(location)) < 0.0001,
				"restoring the rendered masthead keeps the reading point above an image page")
			Controls.CloseButton.callback()
			partial.assets.masthead = "missing"
			LuaEvents.VoxDeorumNewspaperOpen()
			assert(Controls.HeaderImage.hidden and math.abs(scrollDistance() - distance) < 0.0001)
			findTexture(Controls.PageContent, partial.assets.top)
		end
	end

	-- Raster-1 captures are readable at the same negotiated paper size.
	local function rasterOne()
		local alternate = renderedPayload("raster-one", nil, 1)
		alternate.bundle.profile.textScale = 1.25
		alternate.bundle.profile.maxTextureWidth, alternate.bundle.profile.maxTextureHeight = 2048, 1024
		openSample(alternate)
		findTexture(Controls.HeaderImage, alternate.assets.masthead)
	end

	-- The same section keeps independent rendered and native scroll positions.
	local function modeScroll()
		screenWidth, screenHeight = 1280, 720
		openSample(renderedPayload("mode-scroll"))
		Controls.PageScroll:SetScrollValue(0.45)
		screenWidth = 900
		ContextPtr.update(0.01)
		assert(Controls.HeaderImage.hidden and Controls.PageScroll.scroll == 0, "first native display starts at its own top")
		Controls.PageScroll:SetScrollValue(0.7)
		screenWidth = 1280
		ContextPtr.update(0.01)
		assert(not Controls.HeaderImage.hidden and math.abs(Controls.PageScroll.scroll - 0.45) < 0.0001,
			"returning to the capture restores its previous CSS location")
		screenWidth = 900
		ContextPtr.update(0.01)
		assert(Controls.HeaderImage.hidden and math.abs(Controls.PageScroll.scroll - 0.7) < 0.0001,
			"returning to native text restores its independent location")
	end

	-- Failed resize releases textures and leaves the previous reading position in the cache.
	local function resizeFailure()
		screenWidth, screenHeight = 800, 600
		local resizeDelivery = renderedPayload("resize-failure")
		openSample(resizeDelivery)
		Controls.PageScroll:SetScrollValue(0.35)
		local savedDistance, beforeFailure = scrollDistance(), #instances
		local priorHeader = findTexture(Controls.HeaderImage, resizeDelivery.assets.masthead)
		local priorPage = findTexture(Controls.PageContent, resizeDelivery.assets.top)
		local count = #requests
		failLayout = true
		screenHeight = screenHeight - 1
		ContextPtr.update(0.01)
		assert(ContextPtr.hidden and Controls.NewspaperGrid.hidden and Controls.IssueListGrid.hidden and #requests == count,
			"a native failure during debug resize hides the reader without requesting the issue list")
		assert(priorHeader.unloaded and priorPage.unloaded, "resize releases the former textures before rebuilding")
		for index = beforeFailure + 1, #instances do
			local instance = instances[index]
			if instance.instanceName == "ImageInstance" then assert(instance.Image.unloaded, "failure cleanup releases partially rebuilt textures") end
		end
		LuaEvents.VoxDeorumNewspaperOpen()
		assert(not ContextPtr.hidden, "cached publication reopens after resize recovery")
		findTexture(Controls.PageContent, resizeDelivery.assets.top)
		assert(math.abs(scrollDistance() - savedDistance) < 0.0001, "failed relayout cannot overwrite the last valid CSS scroll offset")
	end

	-- Fractional windows fit, and every section is reachable on a narrow native masthead.
	local function narrowWindow()
		screenWidth, screenHeight = 800.75, 600.75
		openSample(payload("fractional-screen"))
		assert(Controls.HeaderTitle.text == "fractional-screen" and Controls.NewspaperGrid.width < screenWidth)
		assertReaderBounds()

		-- Native fallback keeps every section reachable when tabs wrap on a narrow paper.
		screenWidth, screenHeight = 360, 600
		local sections = payload("wrapped-tabs")
		sections.issue.publication.title = "An extended publication title for a narrow multi-line native masthead"
		measuredHeights.HeaderTitle = 132
		for index = 3, 8 do
			local id = "section-" .. index
			sections.issue.pages[index] = { id = id, label = "Section " .. index, itemIds = { "story" } }
			sections.bundle.pages[index] = { pageId = id, width = sections.bundle.profile.paperWidth,
				height = 1000, strips = {}, actions = {}, voteSlots = {} }
		end
		openSample(sections)
		assertReaderBounds()
		local windowTop = Controls.NewspaperGrid.y
		assert(windowTop + Controls.CloseButton.y >= 32 and windowTop + Controls.StatusLabel.y >= 32,
			"Close and the status label stay below the EUI top bar")
		assert(Controls.HeaderTitle.y + Controls.HeaderTitle:GetSizeY() <= Controls.HeaderTabs.y, "native tabs start below the full measured height of a wrapped title")
		local header, title = Controls.HeaderTabs, Controls.HeaderTitle
		local tabs = header.children
		assert(title.x > 0 and title.x == header.x and title.wrapWidth == header.width, "title and tabs share insets")
		assert(tabs[#tabs].Button.y > tabs[1].Button.y, "section navigation wraps into multiple rows")
		for _, page in ipairs(sections.issue.pages) do
			local tab = findInstance(header, "TabButtonInstance", page.label)
			assert(tab.Button.x >= 0 and tab.Button.x + tab.Button.width <= header.width)
			assert(tab.Button.y + tab.Button.height <= header.height)
			clickVisible(tab.Button, header.y + tab.Button.y)
			assert(not findInstance(header, "TabButtonInstance", page.label).Underline.hidden, "every wrapped section remains selectable")
		end
		assert(Controls.PageContent.y >= Controls.HeaderTabs.y + Controls.HeaderTabs.height)
		measuredHeights.HeaderTitle = nil
	end

	-- Close, Escape, and resize dismiss detail and keep the underlying reading position.
	local function articleDetail()
		screenWidth, screenHeight = 1280, 600
		local rendered = renderedPayload("rendered-detail")
		rendered.bundle.pages[1].actions[2].action.target = { type = "article", itemId = "story" }
		openSample(rendered)
		local hit = Controls.PageContent.children[#Controls.PageContent.children]
		clickVisible(hit.Button, Controls.PageContent.y + hit.Box.y)
		assert(not Controls.DetailOverlay.hidden and Controls.DetailTitle.text == "Headline", "a rendered article hit opens native detail")
		Controls.CloseButton.callback()
		assert(not ContextPtr.hidden and Controls.DetailOverlay.hidden, "Close dismisses rendered detail before the paper")

		local article = payload("article-detail")
		article.issue.items[1].body[1][2] = { type = "link", text = "Related report", target = { type = "article", itemId = "story" } }
		openSample(article)
		Controls.PageScroll:SetScrollValue(1)
		local articlePosition = scrollDistance()
		-- Click the current detail link after the publication is drawn or resized.
		local function openArticle()
			local link = findInstance(Controls.PageContent, "LinkButtonInstance").Button
			clickVisible(link, Controls.PageContent.y + link.y)
			assert(not Controls.DetailOverlay.hidden and Controls.DetailContent.width <= Controls.DetailScroll.width)
		end
		-- Dismiss with the same Escape input the native context receives.
		local function escape() assert(ContextPtr.input(KeyEvents.KeyDown, Keys.VK_ESCAPE)) end
		local wideDetailWidth
		for _, dismiss in ipairs({ Controls.CloseButton.callback, escape, function()
			wideDetailWidth = Controls.DetailContent.width
			screenWidth = 360
			ContextPtr.update(0.01)
		end }) do
			openArticle()
			dismiss()
			assert(not ContextPtr.hidden and Controls.DetailOverlay.hidden and math.abs(scrollDistance() - articlePosition) < 0.0001,
				"dismissing detail keeps the underlying publication position")
		end
		measuredHeights.DetailTitle = 96
		openArticle()
		assert(Controls.DetailContent.width < wideDetailWidth, "detail reopens in the resized viewport")
		assert(Controls.DetailScroll.y >= Controls.DetailTitle.y + Controls.DetailTitle:GetSizeY(),
			"article paragraphs start below the wrapped headline")
		assert(Controls.DetailScroll.y + Controls.DetailScroll.height <= Controls.DetailOverlay.height)
		assert(Controls.DetailBar.height > 0 and Controls.DetailBar.height <= Controls.DetailScroll.height)
		for _, block in ipairs(Controls.DetailContent.children) do
			if block.instanceName == "TextInstance" then
				assert(block.Box.x + block.Text.wrapWidth <= Controls.DetailScroll.width, "detail prose wraps inside the narrower viewport")
			end
		end
		local count = #requests
		escape()
		escape()
		assert(ContextPtr.hidden and #requests == count, "Escape closes a debug issue without asking for a list")
		measuredHeights.DetailTitle = nil
	end

	textureSupport = true
	geometry()
	if zoom == 1.2 then
		decimalZoom()
		sectionScroll(true)
	end
	print("PASS: strip and action geometry at zoom " .. zoom)
	if zoom ~= 1 then return end
	textureSupport = false
	screenWidth, screenHeight = 1100, 800

	debugDelivery()
	seatAndLoad()
	sectionScroll(false)
	textureSupport = true
	captureCompatibility()
	tallMasthead()
	textureFallback()
	rasterOne()
	modeScroll()
	resizeFailure()
	narrowWindow()
	articleDetail()

	-- Use the same paper list to check observer navigation and notice routing.
	local receiveList = afterFrame(callbacks.VoxDeorumNewspaperList)
	local published = afterFrame(callbacks.VoxDeorumNewspaperPublished)
	local openFailed = afterFrame(callbacks.VoxDeorumNewspaperOpenFailed)
	local activate = LuaEvents.VoxDeorumNewspaperNotificationActivated
	local entries = {}
	LuaEvents.AdditionalInformationDropdownGatherEntries(entries)
	assert(#entries == 1, "EUI gathers one newspaper entry")
	local openMenu = entries[1].call
	local papers = { { playerId = 2, name = "First paper", own = false }, { playerId = 5, name = "Second paper", own = false } }
	local foreign = { issueId = "foreign", cutoffTurn = 40, title = "A foreign issue", itemCount = 1, leadHeadline = "Riders cross the river" }
	local older = { issueId = "older", cutoffTurn = 35, title = "An earlier issue", itemCount = 1 }
	local oldest = { issueId = "oldest", cutoffTurn = 30, title = older.title, itemCount = 3 }
	local emptyList = { papers = papers, paperId = 2, issues = {} }
	local foreignList = { papers = papers, paperId = 5, issues = { foreign, older, oldest } }
	-- Return the drawn instances of one kind in the issue list, in drawing order.
	local function listed(name)
		local found = {}
		for _, child in ipairs(Controls.IssueListContent.children) do
			if child.instanceName == name then found[#found + 1] = child end
		end
		return found
	end

	-- An observer can choose a paper, open an issue, follow a link, and return to its archive.
	local function observerArchive()
		Events.SequenceGameInitComplete()
		activeId, receiver, pureObserver = 62, 62, true
		openMenu()
		local initial = requests[#requests]
		assert(initial.Kind == "list" and initial.AsObserver and initial.PlayerID == 62 and initial.Turn == turn and initial.PaperID == nil)
		assert(receiveList(initial.RequestID, emptyList).success)
		assert(not Controls.IssueListEmpty.hidden and not Controls.PaperPicker.hidden and #Controls.PaperPicker.children == 2)
		assert(Controls.PaperPicker.button.text == papers[1].name)
		Controls.PaperPicker.select(Controls.PaperPicker.children[2].Button.void1)
		local selection = requests[#requests]
		assert(selection.Kind == "list" and selection.PaperID == 5 and selection.RequestID ~= initial.RequestID)
		assert(not receiveList(initial.RequestID, emptyList).success, "an old list reply cannot replace the current paper")
		assert(published({ { playerId = 5, issueId = foreign.issueId, cutoffTurn = foreign.cutoffTurn, title = foreign.title } }).success)
		assert(#notices == 0, "a pure observer gets unread marks without native notices")
		assert(receiveList(selection.RequestID, foreignList).success and Controls.IssueListEmpty.hidden)
		local rows = listed("IssueListRow")
		assert(#rows == 3 and rows[1].Headline.text == foreign.leadHeadline and rows[2].Headline.text == older.title,
			"rows show the lead headline and fall back to the publication title")
		local volumes = listed("IssueVolumeRow")
		assert(#volumes == 2 and volumes[1].Volume.text == "TXT_KEY_VD_NEWSPAPER_VOLUME:II" and volumes[2].Title.text == older.title
			and volumes[2].Range.text == "TXT_KEY_VD_NEWSPAPER_TURN_RANGE:30,35", "volumes split where the title changes and count from the oldest run")
		assert(rows[3].Meta.text == "TXT_KEY_VD_NEWSPAPER_ISSUE_META:1,3", "issues are numbered from the oldest")
		assert(Controls.IssueListPaperName.text == "SECOND PAPER" and Controls.IssueListDateline.text == "TXT_KEY_VD_NEWSPAPER_DATELINE_UNREAD:3,40,1")
		assert(not rows[1].UnreadMark.hidden and rows[2].UnreadMark.hidden, "only the published issue starts unread")
		assert(Controls.IssueListStrip.hidden, "the press strip is hidden while nothing is pending")
		rows[1].Button.callback()
		local opening = requests[#requests]
		assert(opening.Kind == "open" and opening.PaperID == 5 and opening.IssueID == foreign.issueId and opening.AsObserver)
		assert(not rows[1].PendingHL.hidden and rows[2].PendingHL.hidden, "only the clicked row is marked as opening")
		assert(not Controls.IssueListStrip.hidden and Controls.IssueListMessage.text == "TXT_KEY_VD_NEWSPAPER_STAGE_FETCH"
			and rows[1].Meta.text == Controls.IssueListMessage.text, "the strip and the row show the first stage")
		local count = #requests
		rows[1].Button.callback()
		assert(#requests == count, "clicking a pending issue again sends no new request")
		ContextPtr.update(2.5)
		assert(Controls.IssueListElapsed.text == "TXT_KEY_VD_NEWSPAPER_ELAPSED:2", "elapsed seconds count up while waiting")
		assert(not prepare(opening.RequestID, 2).success, "preparation must match the paper requested")
		local edition = payload(foreign.issueId, foreign.title, 5)
		local earlierReport = { type = "article", issueId = older.issueId, itemId = "older-story" }
		edition.issue.items[1].earlierReport = { target = earlierReport, label = "Earlier coverage",
			summary = { { { type = "text", text = "Summary of earlier coverage" } } } }
		assert(prepare(opening.RequestID, 5).receiver == 5)
		ContextPtr.update(1)
		assert(Controls.IssueListMessage.text == "TXT_KEY_VD_NEWSPAPER_STAGE_PRINT" and Controls.IssueListElapsed.text == "TXT_KEY_VD_NEWSPAPER_ELAPSED:3",
			"an accepted preparation moves the strip to the printing stage")
		assert(deliver(opening.RequestID, edition).success)
		assert(not Controls.NewspaperGrid.hidden and Controls.IssueListGrid.hidden, "a pure observer can open the selected paper")
		findInstance(Controls.PageContent, "LinkButtonInstance").Button.callback()
		local earlier = requests[#requests]
		assert(earlier.Kind == "open" and earlier.PaperID == 5 and earlier.IssueID == older.issueId and earlier.ItemID == earlierReport.itemId)
		assert(Controls.StatusLabel.text == "TXT_KEY_VD_NEWSPAPER_STAGE_FETCH", "a reader link reports its stage beside Close")
		ContextPtr.update(14)
		assert(prepare(earlier.RequestID, 5).success)
		ContextPtr.update(16)
		assert(Controls.DetailOverlay.hidden, "accepted preparation replaces the short reply deadline")
		assert(Controls.StatusLabel.text == "TXT_KEY_VD_NEWSPAPER_STAGE_PRINT  TXT_KEY_VD_NEWSPAPER_ELAPSED:30",
			"the reader status keeps counting past the short status timer")
		ContextPtr.update(73)
		assert(Controls.DetailOverlay.hidden, "the prepared request still waits at 89 seconds")
		ContextPtr.update(1)
		assert(not Controls.DetailOverlay.hidden and Controls.DetailTitle.text == edition.issue.items[1].earlierReport.label,
			"a silent render eventually opens the embedded summary")
		assert(findInstance(Controls.DetailContent, "TextInstance").Text.text == "Summary of earlier coverage")
		assert(not openFailed(earlier.RequestID, "late failure").success, "a late failure cannot act after timeout")
		Controls.CloseButton.callback()
		Controls.CloseButton.callback()
		local back = requests[#requests]
		assert(back.Kind == "list" and back.PaperID == 5 and not Controls.IssueListGrid.hidden
			and receiveList(back.RequestID, foreignList).success, "closing a live issue returns to its paper's list")
		assert(listed("IssueListRow")[1].UnreadMark.hidden, "successful delivery clears the issue's unread mark")
		listed("IssueListRow")[2].Button.callback()
		assert(openFailed(requests[#requests].RequestID, "could not open").success)
		local retryList = requests[#requests]
		assert(retryList.Kind == "list" and receiveList(retryList.RequestID, foreignList).success)
		assert(not Controls.IssueListStrip.hidden and Controls.IssueListMessage.text == "TXT_KEY_VD_NEWSPAPER_OPEN_ERROR",
			"an open failure stays visible in the recovered archive")
		listed("IssueListRow")[2].Button.callback()
		local abandoned = requests[#requests]
		assert(prepare(abandoned.RequestID, 5).success)
		Events.LoadScreenClose()
		assert(not deliver(abandoned.RequestID, payload(older.issueId, nil, 5)).success and ContextPtr.hidden,
			"a prepared live reply cannot open after a load")
		openMenu()
		local silentList = requests[#requests]
		assert(silentList.Kind == "list", "with no unread issues the menu goes to the list")
		ContextPtr.update(14)
		assert(Controls.IssueListElapsed.text == "TXT_KEY_VD_NEWSPAPER_ELAPSED:14", "the list is still waiting at 14 seconds")
		ContextPtr.update(1)
		assert(not Controls.IssueListStrip.hidden and Controls.IssueListMessage.text == "TXT_KEY_VD_NEWSPAPER_TIMEOUT")
		assert(not receiveList(silentList.RequestID, emptyList).success, "a list reply at the elapsed deadline is too late")
		assert(ContextPtr.input(KeyEvents.KeyDown, Keys.VK_ESCAPE) and ContextPtr.hidden, "Escape closes the issue list")
	end

	-- Notices route to the real owner of the pinned seat and stale clicks follow the current seat.
	local function notificationRouting()
		activeId, receiver, pureObserver = 62, 2, false
		local own = { playerId = 2, issueId = "own", cutoffTurn = 41, title = "Our issue" }
		local other = { playerId = 5, issueId = "other", cutoffTurn = 41, title = "Another issue" }
		local earlier = { playerId = 2, issueId = "own-earlier", cutoffTurn = 39, title = "Earlier news" }
		assert(published({ earlier, own, other }).success and #notices == 2)
		local notice = notices[2]
		assert(notice.ownerId == 62 and notice.paperId == 2 and notice.cutoffTurn == own.cutoffTurn,
			"a pinned observer gets only their civilization's notice on the real player slot")
		openMenu()
		local unread = requests[#requests]
		assert(unread.Kind == "open" and unread.IssueID == own.issueId, "the pinned reader's menu opens their newest unread issue")
		activate(notice.id, notice.cutoffTurn, notice.paperId, notice.ownerId)
		local noticed = requests[#requests]
		assert(removedNotices[1] == notice.id and noticed.Kind == "open" and noticed.IssueID == own.issueId
			and noticed.PlayerID == 2 and noticed.PaperID == 2 and noticed.AsObserver == nil)
		assert(not prepare(unread.RequestID, 2).success, "opening by notice supersedes the pending open from the menu")
		assert(prepare(noticed.RequestID, 2).success and deliver(noticed.RequestID, payload(own.issueId)).success)
		LuaEvents.VoxDeorumNewspaperOpen()
		Controls.CloseButton.callback()
		assert(ContextPtr.hidden and requests[#requests] == noticed, "a live issue reopened through the debug event closes without requesting the list")

		Events.SequenceGameInitComplete()
		activate(notice.id, notice.cutoffTurn, notice.paperId, notice.ownerId)
		local restored = requests[#requests]
		assert(restored.Kind == "list" and restored.PaperID == 2, "an EUI notice without an in-memory issue resolves by paper and turn")
		assert(receiveList(restored.RequestID, { papers = { { playerId = 2, name = "Own paper", own = true } }, paperId = 2,
			issues = { { issueId = own.issueId, cutoffTurn = own.cutoffTurn, title = own.title, itemCount = 1 } } }).success)
		assert(requests[#requests].Kind == "open" and requests[#requests].IssueID == own.issueId)

		local staleIssue = { playerId = 2, issueId = "stale-pin", cutoffTurn = 40, title = "Before the pin changed" }
		assert(published({ staleIssue }).success and #notices == 3)
		receiver = 5
		local stale = notices[3]
		for _, click in ipairs({ stale, { id = 4, paperId = 5, ownerId = 2 }, { id = 5, paperId = 5, ownerId = 62, noSeat = true } }) do
			if click.noSeat then activeId = -1 end
			local count = #requests
			activate(click.id, foreign.cutoffTurn, click.paperId, click.ownerId)
			assert(removedNotices[#removedNotices] == click.id, "the click dismisses an ineligible notice")
			if activeId == -1 then
				assert(#requests == count and ContextPtr.hidden, "without a seat, dismissal sends no request")
			else
				local list = requests[count + 1]
				assert(list and list.Kind == "list" and list.PlayerID == 5 and list.PaperID == nil and not Controls.IssueListGrid.hidden,
					"an old pin or foreign owner opens the current seat's list")
				assert(receiveList(list.RequestID, foreignList).success and #requests == count + 1 and Controls.IssueListMessage.text == "",
					"the replacement list loads even with an issue on the same turn")
			end
		end
	end

	observerArchive()
	notificationRouting()
	print("PASS: newspaper delivery, cache, reading state, archive, and notices")
end

for _, case in ipairs({
	{ zoom = 0.5, width = 800, height = 600, paper = 600, linkX = 57, linkY = 40, cssWidth = 1200 },
	{ zoom = 1, width = 1280, height = 720, paper = 1200, linkX = 114, linkY = 80 },
	{ zoom = 1.2, width = 800, height = 600, paper = 736, linkX = 137, linkY = 96, cssWidth = 613.328125 },
	{ zoom = 1.25, width = 1920, height = 1080, paper = 1500, linkX = 143, linkY = 100, cssWidth = 1200 },
	{ zoom = 2, width = 3840, height = 2160, paper = 2400, linkX = 228, linkY = 160, cssWidth = 1200 },
}) do runAtZoom(case) end
