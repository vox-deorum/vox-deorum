-- Draw the newspaper issue list and track this session's unread issues and native notices.

VoxDeorumNewspaperArchive = VoxDeorumNewspaperArchive or {}

local NOTIFICATION_NAME = "NOTIFICATION_VOX_DEORUM_NEWSPAPER"
local ROW_HEIGHT = 32

local m_noticesByPaper = {}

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
			or not isCount(issue.cutoffTurn) or not isCount(issue.itemCount) then return false end
	end
	return true
end

-- Return the published notice for a paper and issue, if received this session.
local function getNotice(paperId, issueId)
	local notices = m_noticesByPaper[paperId]
	return notices and notices[issueId]
end

-- Populate the picker and draw the backend's newest-first list.
function VoxDeorumNewspaperArchive.DrawList(list, messageKey, showIssues, onOpenIssue)
	local papers = list and list.papers or {}
	local paperId = list and list.paperId
	local picker = Controls.PaperPicker
	Controls.IssueListPaperName:SetText(#papers == 1 and papers[1].name or "")
	picker:ClearEntries()
	picker:SetHide(#papers < 2)
	if #papers > 1 then
		for _, paper in ipairs(papers) do
			local entry = {}
			picker:BuildEntry("PaperPickerEntry", entry)
			entry.Button:SetText(paper.name)
			entry.Button:SetVoid1(paper.playerId)
			if paper.playerId == paperId then picker:GetButton():SetText(paper.name) end
		end
		picker:CalculateInternals()
	end

	local content = Controls.IssueListContent
	content:DestroyAllChildren()
	local issues = showIssues and list and list.issues or {}
	Controls.IssueListEmpty:SetHide(not showIssues or list == nil or #issues > 0)
	Controls.IssueListMessage:SetText(messageKey and Locale.ConvertTextKey(messageKey) or "")
	for index, issue in ipairs(issues) do
		local issueId = issue.issueId
		local notice = getNotice(paperId, issueId)
		local row = {}
		ContextPtr:BuildInstanceForControl("IssueListRow", row, content)
		row.Button:SetOffsetVal(0, (index - 1) * ROW_HEIGHT)
		row.Title:SetText(issue.title)
		row.Turn:SetText(Locale.ConvertTextKey("TXT_KEY_VD_NEWSPAPER_ISSUE_TURN", issue.cutoffTurn))
		row.Unread:SetHide(not (notice and notice.unread))
		-- Request the exact issue selected in the current paper's list.
		row.Button:RegisterCallback(Mouse.eLClick, function() onOpenIssue(paperId, issueId) end)
	end
	content:SetSizeY(math.max(1, #issues * ROW_HEIGHT))
	Controls.IssueListScroll:CalculateInternalSize()
	Controls.IssueListScroll:SetScrollValue(0)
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
