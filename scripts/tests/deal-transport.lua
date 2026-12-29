-- Run the live deal driver against transcript pushes: lua51 scripts/tests/deal-transport.lua
local driver, onMessages, sent
local resolved = 0

-- Stub the game and capture the driver's outbound request and inbound callbacks.
Game = {
  GetGameTurn = function() return 98 end,
  BroadcastEvent = function(_, payload) sent = payload end,
}
VoxDeorumSeat = {
  EffectiveSeat = function() return 0 end,
  IsPureObserver = function() return false end,
}
VoxDeorumDealUI = { registerDriver = function(_, live) driver = live end }
LuaEvents = {
  VoxDeorumDiploMessages = { Add = function(handler) onMessages = handler end },
  VoxDeorumDiploStatus = { Add = function() end },
  VoxDeorumDealActionDispatched = function() end,
  VoxDeorumDealActionResolved = function(result)
    assert(result.success)
    resolved = resolved + 1
  end,
}
dofile("civ5-mod/UI/Shared/VoxDeorumDealUtils.lua")
dofile("civ5-mod/UI/Deals/VoxDeorumDealTransport.lua")

-- Deliver one transcript row through the same callback the panel uses.
local function push(id, speaker, kind, mode, counterpart)
  onMessages(0, counterpart or 5, {
    mode = mode or "append",
    messages = { { ID = id, SpeakerID = speaker, MessageType = kind } },
  })
end

-- Propose carries no reference, even when an earlier offer is still open.
driver.onOpen({ counterpartID = 5 })
push(4, 5, "deal-proposal")
push(10, 5, "text")
driver.onAction({ kind = "propose", deal = {} })
assert(sent.Action == "propose" and sent.ProposalMessageID == nil)
push(9, 0, "deal-counter")
push(11, 5, "deal-counter")
push(11, 0, "deal-counter", "prepend")
push(11, 0, "deal-counter", "append", 3)
assert(resolved == 0, "history, other authors and other pairs must not close the editor")
push(11, 0, "deal-counter")
assert(resolved == 1, "Propose must close when the server records a counteroffer")

-- A fresh proposal still closes the editor. An explicit counter must answer its offer.
driver.onAction({ kind = "propose", deal = {} })
push(12, 0, "deal-proposal")
assert(resolved == 2, "fresh proposal did not close the editor")
driver.onAction({ kind = "counter", expectedProposalID = 12, deal = {} })
assert(sent.Action == "counter" and sent.ProposalMessageID == 12)
push(13, 0, "deal-proposal")
assert(resolved == 2, "a fresh proposal cannot confirm an explicit counter")
push(14, 0, "deal-counter")
assert(resolved == 3, "explicit counter did not close the editor")
