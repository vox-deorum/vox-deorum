-- Draw the newspaper issue list as a table of contents and track this session's unread issues and native notices.

VoxDeorumNewspaperArchive = VoxDeorumNewspaperArchive or {}

local NOTIFICATION_NAME = "NOTIFICATION_VOX_DEORUM_NEWSPAPER"
-- Row heights in the issue list, and label opacity for read rows and for rows
-- waiting behind another issue's open request.
local VOLUME_HEIGHT = 36
local ROW_HEIGHT = 48
local READ_ALPHA = 0.7
local IDLE_ALPHA = 0.4

local m_noticesByPaper = {}
-- Drawn issue rows by issue ID, and the issue whose open request is in flight.
local m_rows = {}
local m_pendingId = nil

-- Return whether the value names a major civilization's paper.
function VoxDeorumNewspaperArchive.IsPaperID(value)
	return type(value) == "number" and value >= 0 and value <= 21 and value % 1 == 0
end

-- Return whether a bridge value is a nonempty identifier.
local function isID(value)
	return type(value) == "string" and value ~= ""
end

-- Return whether a bridge value is a nonnegative integer.
local function isCount(value)
	return type(value) == "number" and value >= 0 and value % 1 == 0
end

-- Validate issue list entries before rebuilding controls or binding clicks.
function VoxDeorumNewspaperArchive.IsList(list)
	if type(list) ~= "table" or type(list.papers) ~= "table" or type(list.issues) ~= "table" then return false end
	local selected = false
	for _, paper in ipairs(list.papers) do
		if type(paper) ~= "table" or not VoxDeorumNewspaperArchive.IsPaperID(paper.playerId)
			or type(paper.name) ~= "string" or type(paper.own) ~= "boolean" then return false end
		if paper.playerId == list.paperId then selected = true end
	end
	if not selected then return list.paperId == nil and #list.papers == 0 and #list.issues == 0 end
	for _, issue in ipairs(list.issues) do
		if type(issue) ~= "table" or not isID(issue.issueId) or type(issue.title) ~= "string"
			or not isCount(issue.cutoffTurn) or not isCount(issue.itemCount)
			or (issue.leadHeadline ~= nil and type(issue.leadHeadline) ~= "string") then return false end
	end
	return true
end

-- Return the published notice for a paper and issue, if received this session.
local function getNotice(paperId, issueId)
	local notices = m_noticesByPaper[paperId]
	return notices and notices[issueId]
end

-- Write a positive integer as an upper-case Roman numeral for volume headings.
local function romanNumeral(value)
	local numerals = { { 1000, "M" }, { 900, "CM" }, { 500, "D" }, { 400, "CD" }, { 100, "C" }, { 90, "XC" },
		{ 50, "L" }, { 40, "XL" }, { 10, "X" }, { 9, "IX" }, { 5, "V" }, { 4, "IV" }, { 1, "I" } }
	local text = ""
	for _, pair in ipairs(numerals) do
		while value >= pair[1] do
			text = text .. pair[2]
			value = value - pair[1]
		end
	end
	return text
end

-- Upper-case a paper name for the masthead when the engine offers it.
local function masthead(name)
	if Locale ~= nil and type(Locale.ToUpper) == "function" then
		local ok, upper = pcall(Locale.ToUpper, name)
		if ok and type(upper) == "string" then return upper end
	end
	return name
end

-- Show a line in the press strip; busy lines pulse and carry elapsed seconds.
local function showStrip(text, elapsed, busy)
	Controls.IssueListStrip:SetHide(text == nil or text == "")
	Controls.IssueListMessage:SetText(text or "")
	Controls.IssueListElapsed:SetText(elapsed or "")
	Controls.IssueListPulse:SetHide(not busy)
end

-- Apply a row's unread, pending, and dimmed state without rebuilding the list.
local function paintRow(row)
	local controls = row.controls
	local pending = m_pendingId == row.issueId
	local alpha = READ_ALPHA
	if m_pendingId ~= nil and not pending then
		alpha = IDLE_ALPHA
	elseif row.unread or pending then
		alpha = 1
	end
	controls.PendingHL:SetHide(not pending)
	controls.UnreadMark:SetHide(not row.unread)
	controls.Headline:SetAlpha(alpha)
	controls.Meta:SetAlpha(alpha)
	controls.Turn:SetAlpha(alpha)
	if not pending then controls.Meta:SetText(row.meta) end
end

-- Write the dateline: issue count, latest cutoff turn, and unread count when there are any.
local function drawDateline(issues, unread)
	local text = ""
	if #issues > 0 then
		local key = unread > 0 and "TXT_KEY_VD_NEWSPAPER_DATELINE_UNREAD" or "TXT_KEY_VD_NEWSPAPER_DATELINE"
		text = Locale.ConvertTextKey(key, #issues, issues[1].cutoffTurn, unread)
	end
	Controls.IssueListDateline:SetText(text)
end

-- Add a volume heading for a run of issues that share a title.
local function addVolume(content, y, volume, title, firstTurn, lastTurn)
	local heading = {}
	ContextPtr:BuildInstanceForControl("IssueVolumeRow", heading, content)
	heading.Box:SetOffsetVal(0, y)
	heading.Volume:SetText(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_VOLUME", romanNumeral(volume)))
	heading.Title:SetText(title)
	if firstTurn == lastTurn then
		heading.Range:SetText(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_ISSUE_TURN", lastTurn))
	else
		heading.Range:SetText(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_TURN_RANGE", firstTurn, lastTurn))
	end
end

-- Populate the picker, masthead, and dateline, then draw the newest-first list grouped into volumes.
function VoxDeorumNewspaperArchive.DrawList(list, messageKey, showIssues, onOpenIssue, pendingId)
	local papers = list and list.papers or {}
	local paperId = list and list.paperId
	local picker = Controls.PaperPicker
	local paperName = Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_TITLE")
	picker:ClearEntries()
	picker:SetHide(#papers < 2)
	for _, paper in ipairs(papers) do
		if paper.playerId == paperId then paperName = paper.name end
		if #papers > 1 then
			local entry = {}
			picker:BuildEntry("PaperPickerEntry", entry)
			entry.Button:SetText(paper.name)
			entry.Button:SetVoid1(paper.playerId)
			if paper.playerId == paperId then picker:GetButton():SetText(paper.name) end
		end
	end
	if #papers > 1 then picker:CalculateInternals() end
	Controls.IssueListPaperName:SetText(masthead(paperName))

	local content = Controls.IssueListContent
	content:DestroyAllChildren()
	m_rows, m_pendingId = {}, pendingId
	local issues = showIssues and list and list.issues or {}
	Controls.IssueListEmpty:SetHide(not showIssues or list == nil or #issues > 0)
	showStrip(messageKey and Locale.ConvertTextKey(messageKey) or nil, nil, false)

	-- Count runs of one title first so volumes are numbered from the oldest run.
	local volume, lastTitle = 0, nil
	for _, issue in ipairs(issues) do
		if issue.title ~= lastTitle then volume, lastTitle = volume + 1, issue.title end
	end
	local y, unread = 0, 0
	lastTitle = nil
	for index, issue in ipairs(issues) do
		if issue.title ~= lastTitle then
			lastTitle = issue.title
			local oldest = index
			while issues[oldest + 1] ~= nil and issues[oldest + 1].title == lastTitle do oldest = oldest + 1 end
			addVolume(content, y, volume, lastTitle, issues[oldest].cutoffTurn, issue.cutoffTurn)
			volume = volume - 1
			y = y + VOLUME_HEIGHT
		end
		local issueId = issue.issueId
		local notice = getNotice(paperId, issueId)
		local controls = {}
		ContextPtr:BuildInstanceForControl("IssueListRow", controls, content)
		controls.Box:SetOffsetVal(0, y)
		-- Issues saved before lead headlines were stored show their publication title.
		local headline = issue.leadHeadline
		if type(headline) ~= "string" or headline == "" then headline = issue.title end
		controls.Headline:SetText(headline)
		controls.Turn:SetText(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_ISSUE_TURN", issue.cutoffTurn))
		local row = {
			controls = controls, issueId = issueId, unread = notice ~= nil and notice.unread == true,
			meta = Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_ISSUE_META", #issues - index + 1, issue.itemCount),
		}
		if row.unread then unread = unread + 1 end
		m_rows[issueId] = row
		paintRow(row)
		-- Request the exact issue selected in the current paper's list.
		controls.Button:RegisterCallback(Mouse.eLClick, function() onOpenIssue(paperId, issueId) end)
		y = y + ROW_HEIGHT
	end
	drawDateline(issues, unread)
	content:SetSizeY(math.max(1, y))
	Controls.IssueListScroll:CalculateInternalSize()
	Controls.IssueListScroll:SetScrollValue(0)
end

-- Mark a drawn issue as the one being opened and dim the rest, keeping the scroll position. Return whether the issue is drawn.
function VoxDeorumNewspaperArchive.SetPending(issueId)
	if m_rows[issueId] == nil then return false end
	m_pendingId = issueId
	for _, row in pairs(m_rows) do paintRow(row) end
	return true
end

-- Report a pending request's stage in the press strip and on the issue being opened.
function VoxDeorumNewspaperArchive.ShowProgress(stage, elapsed)
	showStrip(stage, elapsed, true)
	local row = m_pendingId and m_rows[m_pendingId]
	if row then row.controls.Meta:SetText(stage) end
end

-- Select the latest visible unread issue from one paper or, for a pure observer, any paper.
function VoxDeorumNewspaperArchive.NewestUnread(paperId, turn)
	local newest = nil
	for id, notices in pairs(m_noticesByPaper) do
		if paperId == nil or id == paperId then
			for _, notice in pairs(notices) do
				if notice.unread and notice.cutoffTurn < turn and (newest == nil or notice.cutoffTurn > newest.cutoffTurn
					or (notice.cutoffTurn == newest.cutoffTurn and notice.playerId < newest.playerId)) then
					newest = notice
				end
			end
		end
	end
	return newest
end

-- Clear the unread mark after an issue actually opens.
function VoxDeorumNewspaperArchive.MarkRead(paperId, issueId)
	-- The issue can be opened from the list before its round's notices arrive.
	local paper = m_noticesByPaper[paperId] or {}
	m_noticesByPaper[paperId] = paper
	local notice = paper[issueId] or {}
	notice.unread = false
	paper[issueId] = notice
end

-- Store the issue's turn and paper in the native notice so EUI can open it even after a reload.
local function postNotice(player, notice)
	if NotificationTypes == nil or type(NotificationTypes[NOTIFICATION_NAME]) ~= "number"
		or type(player.AddNotificationName) ~= "function" then return end
	local tooltip = Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_NOTIFICATION_TT", notice.title)
	local summary = Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_NOTIFICATION")
	pcall(player.AddNotificationName, player, NOTIFICATION_NAME, tooltip, summary, -1, -1, notice.cutoffTurn, notice.playerId)
end

-- Mark issues unread and post notices for the effective seat on the real player's notification list.
function VoxDeorumNewspaperArchive.Publish(notices, seat)
	if type(notices) ~= "table" then return false end
	for _, notice in ipairs(notices) do
		if type(notice) ~= "table" or not VoxDeorumNewspaperArchive.IsPaperID(notice.playerId) or not isID(notice.issueId)
			or not isCount(notice.cutoffTurn) or type(notice.title) ~= "string" then return false end
	end
	local player = seat and not seat.pure and Players and Players[seat.activeId]
	for _, notice in ipairs(notices) do
		local paperId = notice.playerId
		local paper = m_noticesByPaper[paperId] or {}
		m_noticesByPaper[paperId] = paper
		local previous = paper[notice.issueId]
		if previous == nil or previous.cutoffTurn == nil then
			notice.unread = previous == nil
			paper[notice.issueId] = notice
			if player and paperId == seat.playerId then postNotice(player, notice) end
		end
	end
	return true
end

-- Identify a notice's issue immediately if it was announced during this session.
function VoxDeorumNewspaperArchive.IssueAtTurn(paperId, cutoffTurn)
	for _, notice in pairs(m_noticesByPaper[paperId] or {}) do
		if notice.cutoffTurn == cutoffTurn then return notice.issueId end
	end
end

-- Forget notices when a new game or save is loaded.
function VoxDeorumNewspaperArchive.Reset()
	m_noticesByPaper = {}
end
