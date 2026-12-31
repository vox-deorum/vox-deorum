# Interactive diplomacy

Interactive diplomacy lets the player negotiate with an AI leader in conversation instead of the stock trade screen. The player talks to an LLM-voiced **diplomat**, the diplomat's **negotiator** decides which terms its civilization will accept, and the game enacts the resulting deal.

This page follows one proposal from the player's screen to the agents and back. It assumes programming experience but no prior knowledge of this repository. Read [protocol.md](protocol.md) for the layer boundaries and [architecture.md](architecture.md) for why the layers exist. Diplomacy travels over those same transports.

| Component | Owns |
| --- | --- |
| `civ5-mod` | The in-game conversation panel and deal screen, and their transport drivers. |
| `civ5-dll` | The Lua bindings those surfaces use to cross the pipe, plus `Deal:Enact` and `Player:SetPromise`. |
| `mcp-server` | The durable transcript store, the pinned deal contract, `inspect-deal`, and the transactional outcome tools. |
| `vox-agents` | The diplomat and negotiator agents, the term ledger, and the conversation-turn machinery both clients share. |

The bridge service carries this traffic between the game and the MCP server unchanged.

Two thin clients render a conversation that vox-agents runs: the in-game panel, and the portal's chat and deal views. `vox-agents/src/diplomacy/deal/deal-actions.ts` makes an accept mean the same thing on either screen.

```mermaid
flowchart LR
    P["Player at the diplomacy screen"]
    L["Mod panel (Lua)<br/>registers four Lua functions"]
    DLL["DLL<br/>Game.BroadcastEvent with id"]
    BR["Bridge service<br/>event fan-out"]
    MCP["MCP server<br/>stores events and transcript rows"]
    IB["vox-agents ingame-bridge<br/>dedupes and queues"]
    DIP["Diplomat<br/>speaks via send-message"]
    NEG["Negotiator<br/>decides terms"]
    T["MCP outcome tools<br/>enact-agent-deal or reject-agent-deal"]
    G["Game<br/>Deal:Enact and SetPromise"]
    PUSH["call-lua-function<br/>push callbacks"]

    P -->|opens| L
    L --> DLL --> BR --> MCP --> IB --> DIP --> NEG --> T --> G
    T -. committed rows .-> IB
    IB --> PUSH --> L
    L -->|renders| P
```

## The round trip at a glance

The same stages carry a proposal from the panel to the game and back.

| Stage | Component | Key file |
| --- | --- | --- |
| Open the panel | `civ5-mod` | `civ5-mod/UI/Diplomacy/VoxDeorumConverse.lua` |
| Register callbacks | `civ5-mod`, `civ5-dll` | `civ5-mod/UI/Diplomacy/VoxDeorumDiploTransport.lua`, `civ5-dll/CvGameCoreDLL_Expansion2/Lua/CvLuaGame.cpp` |
| Broadcast the event | `civ5-dll` | `civ5-dll/CvGameCoreDLL_Expansion2/Lua/CvLuaGame.cpp` |
| Fan out and store | `bridge-service`, `mcp-server` | `bridge-service/src/routes/events.ts`, `mcp-server/src/knowledge/schema/events/` |
| Run the turn | `vox-agents` | `vox-agents/src/diplomacy/ingame/ingame-bridge.ts` |
| Decide terms | `vox-agents` | `vox-agents/src/envoy/agents/negotiator.ts` |
| Enact, reject, and answer | `mcp-server`, `civ5-mod` | `mcp-server/src/tools/actions/enact-agent-deal.ts`, `mcp-server/src/tools/actions/reject-agent-deal.ts`, `civ5-mod/UI/Diplomacy/VoxDeorumDiploTransport.lua` |

## Opening a conversation

The conversation opens from the leaderhead screen and registers the callbacks that bring results back.

`civ5-mod/UI/Diplomacy/VoxDeorumConverse.lua` adds a **Converse** button beside Discuss, Trade, and War on the leaderhead screen. Pressing it shows the panel, and the panel's first presentation calls `VoxDeorumDiploTransport.EnsureRegistered()`. Registration waits for that first valid presentation because reaching `CvConnectionService` before its `Setup` crashes the game.

Registration is the inbound half of the transport. `VoxDeorumDiploTransport.lua` publishes four Lua functions by name through the DLL's `Game.RegisterFunction` binding (`civ5-dll/CvGameCoreDLL_Expansion2/Lua/CvLuaGame.cpp`, forwarding to `CvConnectionService`), so the AI stack can call them later:

| Function | Carries |
| --- | --- |
| `VoxDeorumDiploBegin` | Signals the start of a transcript reflush, plus whether the pair has an envoy and whether it is busy. |
| `VoxDeorumDiploMessages` | A batch of durable transcript rows, appended or prepended. |
| `VoxDeorumDiploStatus` | The agent's activity state: composing, reasoning, using a tool, idle, or error. |
| `VoxDeorumDiploDelta` | The reply text accumulated so far, throttled to about once a second. |

The deal screen has its own driver, which resolves pending actions by watching the rows that arrive through the callbacks. The mod's reference tooltips script registers its own function separately.

From the portal, the same conversation opens through `POST /api/agents/chat` (`vox-agents/src/web/chat/factory.ts`). Threads are keyed by the ordered player pair, so both clients see one conversation. In the player's own conversation the portal also hides the AI's reasoning, as the in-game panel does.

## Crossing into the AI stack

Each diplomacy request leaves the game as a normal bridge event.

Everything the diplomacy screens send outward goes through `Game.BroadcastEvent(name, payload, true)`. The third argument makes the DLL stamp a turn-scoped event id, which the MCP server's id-based storage and resume logic require. The mod uses four events:

| Event | Sent when | Handled by |
| --- | --- | --- |
| `DiplomacyPanelOpened` | The panel opens or asks for a full reflush. | `ingame-bridge` push queue, reflush. |
| `DiplomacyTranscriptRequest` | The player asks for an older page, before a row id. | `ingame-bridge` push queue, prepend. |
| `DiplomacyChatMessage` | The player sends a chat line. | `ingame-bridge` action queue, chat turn. |
| `DiplomacyDealAction` | The player proposes, counters, accepts, or rejects. | `ingame-bridge` action queue, deal action. |

Each event then follows the ordinary path in [protocol.md](protocol.md): connection service, bridge, MCP server, and an MCP notification. The MCP server validates the wire shape against a schema in `mcp-server/src/knowledge/schema/events/`, stores the event, and forwards it without acting on it.

`vox-agents/src/diplomacy/ingame/ingame-bridge.ts` is the listener that acts. The same event can arrive over both the pipe and SSE, so it deduplicates by event id, then puts the work on one of two per-pair queues:

| Queue | Carries | Why it is separate |
| --- | --- | --- |
| **action** | Mutating work: a chat turn, a proposal or counter, an accept, or a reject. | A turn holds the thread lock for as long as the model runs, so per-pair mutating work runs in order. |
| **push** | Lua calls heading back to the game: a reflush, a transcript page, status, or streamed text. | Sink callbacks fire inside the model run and only append here. A streaming push must not wait on the action queue that produced it, because that would deadlock the run. |

While the leaderhead or trade scene is up, the engine stops ticking `CvGame::update`, so nothing drains the DLL's incoming queue. Both Lua screens call `Game.ProcessConnectionMessages()` from their per-frame update to drain it themselves.

## The diplomat answers

The diplomat turns player chat into a transcript-backed conversation turn.

A chat message becomes a call to `runChatTurn` (`vox-agents/src/web/chat/turn.ts`), the same function the portal route calls. The voiced agent is a `Diplomat` (`vox-agents/src/envoy/agents/diplomat.ts`), a [live envoy](vox-agents/agents/diplomacy/envoys.md) restricted to diplomacy threads.

- The diplomat never writes free text. It speaks through the `send-message` tool (`vox-agents/src/envoy/tools/send-message-tool.ts`), which appends the durable transcript row as part of delivering the line. A thread opens only for an agent that speaks solely through this tool.
- `close-conversation` stages a farewell that the turn commits last. A closed conversation cannot reopen until a later turn.
- The diplomat has no authority over terms. When talk turns to a deal, it hands off through `call-negotiator`.

## The negotiator decides terms

The negotiator turns a briefing and an inspection into a concrete offer.

`Negotiator` (`vox-agents/src/envoy/agents/negotiator.ts`) is the sole decider of deal terms. It never reads the human's free text; the diplomat writes it a briefing. Its context comes from three things:

- the civilization's strategy and briefings,
- a fresh `inspect-deal` of what is tradable and what each item is worth,
- whatever proposal is on the table.

It must finish by calling exactly one of `accept-deal`, `propose-deal`, or `reject-deal`, each returning an inward rationale plus one outward sentence for the diplomat to voice. `resolve-negotiator.ts` picks the negotiator per seat, so each seat can configure its own.

The negotiator authors terms as two lists of plain strings, `Give` and `Receive`, copied from a rendered menu, rather than as structured items with player ids. `vox-agents/src/envoy/ledger/` owns that surface; the menu and the grammar read the same label tables, so the model always copies something the parser recognizes:

| File | Role |
| --- | --- |
| `give-receive-menu.ts` | Renders every legal term for each side, with advisory values and durations. |
| `deal-ledger.ts` | Renders the deal currently on the table in the same first-person vocabulary. |
| `ledger-grammar.ts` | Parses one authored string (`Gold 100`, `Iron 2`, `Third-Party Peace with Rome`) into a canonical label plus an optional name and quantity. |
| `ledger-resolver.ts` | Turns parsed terms into directed, id-bearing items, gates them against the same tradable range the model was shown, and returns correctable errors with suggestions when an entry does not resolve. |

## Back to the screen

In the game, results return as ordinary Lua calls through the registered callbacks.

`ingame-bridge.ts` calls the MCP `call-lua-function` tool with one of the four registered names. Because the game cannot render markdown and the pipe has limits, transcript markdown is converted to Civ 5 markup (`vox-agents/src/diplomacy/ingame/civ5-markup.ts`) and batches are trimmed to a wire budget on the way out.

Separately, an outcome the player has not seen becomes a native game notification through `vox-agents/src/diplomacy/ingame/notify.ts` and the `post-notification` tool. The rule is narrow: a turn that completed cleanly sends no notification unless it produced a new durable row.

## Enacting the deal

Acceptance enacts the agreed terms in one serialized transaction.

An accept from either client goes to `acceptDealAction`, which takes the thread lock and calls the MCP `enact-agent-deal` tool. That tool does everything in one serialized store transaction: confirm the proposal is still the current open one and aimed at the right recipient, run the enactment, and write the `deal-accept` and `deal-enacted` rows. Losing a race returns a structured conflict rather than an error, so callers can distinguish it from a real failure.

Enactment runs `mcp-server/lua/inspect-deal.lua` in enact mode. The mod does not ship that script. `mcp-server/src/bridge/lua-function.ts` reads it at first use, wraps it in a `Game.RegisterFunction("inspectDeal", ...)` registration, and pushes it into the running game, after which the MCP server calls it by name.

In enact mode the script validates every term, then calls `Deal:Enact` and `Player:SetPromise`, both Vox Deorum additions in `civ5-dll/CvGameCoreDLL_Expansion2/Lua/CvLuaDeal.cpp` and `CvLuaPlayer.cpp`. `Deal:Enact` is a thin wrapper over the game's `FinalizeMPDeal` with acceptance pre-decided and the human-to-human path forced, so the AI's political opinion is never consulted while structural legality still holds.

When the gamecore finalizes the deal, `CvGameDeals::ActivateDeal` fires a `DealMade` event back out through `CvConnectionService` (`civ5-dll/CvGameCoreDLL_Expansion2/CvDealClasses.cpp`). That event is stored in the knowledge store and not pushed as a notification; the rest of the system later learns about the deal from that event, whoever made it.

Rejection is the mirror. `rejectDealAction` calls `reject-agent-deal`, which owns rejection idempotency and staleness in its own transaction and never touches game state. Either endpoint may reject; the proposer doing so is a retraction.

The DLL also offers `Game.CallExternal`, which lets game Lua invoke a registered external endpoint and block on the answer. Diplomacy uses broadcast events and registered push functions instead, so the game never blocks on a model run.

## Gameplay deal entry points

Gameplay Lua reaches deals through two native `Game` entry points instead of the UI-only `UI.GetScratchDeal`, `UI.LoadCurrentDeal` and `UI.GetNumCurrentDeals`. The human trade editor and the diplomacy AI keep their own deals, so gameplay code no longer reads or clears either one. The bindings live in `CvLuaGame`, `CvLuaDeal` and `CvDealClasses`.

### Hypothetical offers

`Game.GetScratchDeal()` returns the game's own clean `CvDeal`, or `nil` and a reason while another operation holds it. Each successful acquisition starts with no items, no parties and no stored values. Use the existing `Deal` bindings to set parties, add terms, check legality and value, and enact.

| Moment | Result |
| --- | --- |
| Successful acquisition | A clean native deal; the slot is now held. |
| Second acquisition while held | `nil` and the reason `scratch deal is already in use`; the held offer is unchanged. |
| `Deal:ClearItems()` | The deal empties, is destroyed, and its Lua handle stops resolving. Acquire again to continue. |
| Missed cleanup | Further acquisitions return the same reason until the next turn, unless a caller clears the deal sooner or the game resets or ends. |
| Turn start, new game or load, DLL teardown | Any held deal is destroyed. |

The deal is never serialized, so saves do not change. One operation holds it at a time and finishes in one continuous piece of Lua work. A held offer never crosses a turn, save/load, bridge round trip or other external wait.

A caller that may fail should clear outside `pcall`:

```lua
local deal, reason = Game.GetScratchDeal()
if not deal then
    return nil, reason
end

local ok, err = pcall(function()
    -- set parties, add items, inspect legality and value, enact
end)

deal:ClearItems()
if not ok then
    error(err)
end
```

Clearing after the call, not inside it, frees the slot even when the work raises. `deal:ClearItems()` destroys the native deal, so never use the handle after it.

### Current deals as data

`Game.GetCurrentDeals(playerID)` returns a Lua array indexed from 1, one entry per current deal involving the player, in native current-deal order:

| Field | Type | Meaning |
| --- | --- | --- |
| `otherPlayerID` | integer | The other party. |
| `items` | array | The deal's items, indexed from 1 in stored order. |

Each item carries `itemType` (a `TradeableItems` value), `duration`, `finalTurn`, `data1`, `data2`, `data3`, `flag1` (boolean) and `fromPlayerID`. The fields are copied unchanged from the native item; changing the result never changes the game's deals. A player with no deals gets an empty table. A `playerID` that is not an integer in `0 .. GameDefines.MAX_CIV_PLAYERS - 1` returns `nil` and the reason `invalid player ID`.

The read uses a local iterator over `m_CurrentDeals` and leaves `CvLuaDeal::m_iterator`, which `Deal:ResetIterator` and `Deal:GetNextItem` share, untouched.

`mcp-server/lua/inspect-deal.lua` and `mcp-server/lua/get-player-summary.lua` use these entry points. A hypothetical offer acquires a fresh scratch deal for each phase and releases it before returning, and a deal report reads the copied current-deal snapshots, so neither script reads or clears the human trade editor's deal.

## The data model

The **transcript** is an append-only record of a conversation. **Deal state is derived** from its rows, so the store carries no status column.

| Concept | Lifetime | Relationship and content |
| --- | --- | --- |
| **Transcript message** | Durable | One stored row: speech, a proposal, or an outcome. |
| **Deal** | Durable | Structured terms in a proposal or counter row's `Payload.Deal`. |
| **Deal state** | Derived | The latest proposal and its status, computed from transcript rows. |
| **Inspection** | Transient | A fresh read of live tradable terms, legality, and advisory values. |
| **Ledger term** | Transient | A plain string the negotiator authors and the ledger resolves into structured terms. |

### Deal status

`deal-reduce.ts` in `vox-agents/src/diplomacy/deal/` selects the latest proposal or counter, then follows outcome rows' `Payload.ProposalMessageID` references. The in-game panel's Lua reducer must follow the same rules.

| Status | How it is derived |
| --- | --- |
| `none` | No `deal-proposal` or `deal-counter` row exists. |
| `open` | The latest proposal or counter has no outcome row naming it, or only responses to earlier proposals. |
| `rejected` | A later `deal-reject` names the latest proposal while it is still `open`. |
| `accepted` | A `deal-accept` names the latest proposal. Acceptance is sticky: a later reject does not demote it. |
| `enacted` | A `deal-enacted` names the latest proposal. This state is terminal and outranks accepted. |

### Transcript rows

Transcript rows record every message in one conversation. They live in `DiplomaticMessages` (`mcp-server/src/knowledge/schema/timed.ts`) and are grouped by `Player1ID` and `Player2ID` (min and max, with `-1` reserved for an observer). There is one conversation per player pair. Each row carries `SpeakerID`, `MessageType`, free-text `Content`, JSON `Payload`, and the game `Turn`. The wire projection in `mcp-server/src/diplomacy/transcript-schema.ts` pins seven message types:

| Message type | Records | Written by |
| --- | --- | --- |
| `text` | Speech from either speaker. | `send-message` for the envoy; the chat turn for player input. |
| `close` | The conversation closed for this turn. | `close-conversation`, committed at the end of the turn. |
| `deal-proposal` | An opening offer with structured terms. | `appendDealProposal` through `append-message`. |
| `deal-counter` | A revised offer. | `appendDealProposal` through `append-message`. |
| `deal-accept` | The recipient accepted the offer. | `enact-agent-deal`. |
| `deal-enacted` | The game applied the deal. | `enact-agent-deal`. |
| `deal-reject` | A decline or a retraction. | `reject-agent-deal`. |

### Deal terms

A deal payload carries trade items and promises. The deal contract lives in `mcp-server/src/diplomacy/deals/deal-schema.ts`; its vocabulary lives in `deal-metadata.ts` so the browser can import those tables without zod. A proposal or counter row's `Payload.Deal` holds two kinds of terms:

| Term kind | Contents | Enacted by |
| --- | --- | --- |
| **Trade item** | One directed entry from `fromPlayerID` to `toPlayerID`, mapped to the game's `TradeableItems` enum: gold, gold per turn, resources, cities, techs, maps, embassies, open borders, declarations of friendship, defensive pacts, research agreements, peace treaties, third-party peace and war, vote commitments, and vassalage grants and revocations. | The native deal. |
| **Promise** | A Vox Deorum addition with no enum entry. Only the five the tactical AI honors are authorable: military, expansion, border, no digging, and cooperative war. | `Player:SetPromise`. |

`appendDealProposal` (`vox-agents/src/diplomacy/deal/deal.ts`) normalizes terms before archival: `symmetrizeDeal` completes a mutual agreement listed on one side onto both, and a fresh inspection supplies durations and display names. The stored deal can then render correctly without a live game. Callers using raw `append-message` must perform that normalization themselves.

When the two civs are at war, `appendDealProposal` adds a Peace Treaty on both sides when the author left one out, then re-inspects so the treaty's legality and value come from the live game. While the game's war lock lasts, that inspection reports the treaty illegal with a locked-into-war reason, so the whole proposal is refused before anything is archived.

A proposal's payload can also carry `Value1` and `Value2`: advisory per-item snapshots of what each item was worth to each ordered player at proposal time. The agent path accepts terms independently of the game's trade valuation.

`inspect-deal` (`mcp-server/src/tools/knowledge/inspect-deal.ts`) returns each side's full tradable range, per-term legality and reasons, both-direction values, and per-promise agreeability factors. It uses a scratch deal that is never activated and stores no inspection state, so callers fetch it fresh when needed. Ledger terms exist only inside `vox-agents/src/envoy/ledger/` during authoring and resolution.

## Where the seams are

Use these checklists when a change crosses component boundaries.

**Adding a trade item type** touches the contract, the game bridge, and every renderer:

1. `mcp-server/src/diplomacy/deals/deal-metadata.ts`: the `TRADE_ITEM_TYPES` entry, plus the duration table, the agreement metadata, and the targeted or symmetric sets where they apply.
2. `mcp-server/lua/inspect-deal.lua`: the mapping to `TradeableItems`, the tradable-range probe, and the enact-mode constructor call.
3. `mcp-server/src/diplomacy/deals/deal-format.ts`: the friendly label agents and prompts read.
4. `vox-agents/src/envoy/ledger/ledger-grammar.ts` and `ledger-resolver.ts`: the authored label and how it resolves to a directed item, plus `give-receive-menu.ts` if it needs its own menu category.
5. `civ5-mod/UI/Deals/VoxDeorumDealScreen.lua` and `civ5-mod/UI/Shared/VoxDeorumDealUtils.lua`: building and reading the native deal object, and validating the wire payload.
6. `vox-agents/ui/src/utils/deal/`: the portal editor's catalog and renderer.

Drift-guard tests in `vox-agents/tests/mock/envoy/ledger/` assert that the ledger labels still match the canonical metadata tables, so a mismatch between steps 1 and 4 fails the suite rather than surfacing as an unparseable term at runtime.

**Adding a conversation action** driven from the game is shorter:

1. Broadcast a new event name from the mod's transport driver, always with the id flag set, and add a matching schema under `mcp-server/src/knowledge/schema/events/` plus an entry in the server's notification list.
2. Accept it in `ingame-bridge.ts`: extend the supported-event check, parse its payload, and route it to the action queue if it mutates or the push queue if it only reads.
3. If it produces something durable, give it a `MessageType` in `transcript-schema.ts` and decide which tool may write it. `append-message` is archival only and refuses the three terminal deal outcomes. Those belong to `enact-agent-deal` and `reject-agent-deal`, so proposal state is decided in one transaction rather than by a racing caller.

If the action must answer the game, prefer an existing registered push function. A new one means another `Game.RegisterFunction` call in `VoxDeorumDiploTransport.lua`.

## Where the per-component detail lives

The component guides cover the details this page leaves out.

- [envoy agents](vox-agents/agents/diplomacy/envoys.md) for envoys, threads, and how a chat reaches an agent.
- [MCP tools](mcp-server/tools.md) for how MCP tools are organized and built, and [knowledge store](mcp-server/knowledge/overview.md) for the store the transcript lives in.
- [Diplomacy panel](civ5-mod/diplomacy-panel.md) and [deal screen](civ5-mod/deal-screen.md) for the in-game surfaces.
