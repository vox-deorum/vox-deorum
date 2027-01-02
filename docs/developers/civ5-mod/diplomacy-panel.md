# Diplomacy panel

The diplomacy panel is where a player holds a conversation with one AI civilization: a scrolling transcript, an input box, and cards for any deal proposal currently on the table. It is the in-game half of [interactive diplomacy](../diplomacy.md). This page covers its presentation and transport for developers changing either.

```mermaid
flowchart TD
    A["Converse button or notification<br/>choose a counterpart"] --> B["Presentation<br/>leader, static, or pending"]
    B --> C["Diplomacy panel<br/>transcript, phases, proposal cards"]
    C --> D["Conversation driver<br/>real transport or mock sandbox"]
    C --> E["Deal screen<br/>author, incoming, or own proposal"]
    E --> F["Deal driver<br/>real transport or mock sandbox"]
```

## When the player sees it

Two entry points open the panel. Both require a living, major civilization other than the effective seat:

- **The Converse button** on the leader screen. `UI/Diplomacy/VoxDeorumConverse.lua` is included by the mod's `UI/LeaderHeadRoot.lua` override, so it runs inside that context and drives the Converse button sitting beside Discuss, Trade, and War. The button appears only when the two teams have met.
- **A diplomacy notification**. Activating a `NOTIFICATION_VOX_DEORUM_DIPLOMACY` notification opens the conversation for that pair and dismisses the pair's remaining notifications. A notification with no valid counterpart falls back to showing its cached message in a plain popup.

The panel presents itself in one of three states, tracked in `m_presentation`:

| State | What it looks like |
| --- | --- |
| `leader` | Queued as a popup at `PopupPriority.LeaderTrade`, so the panel renders over the live animated leaderhead scene. |
| `static` | The same panel over the map, used when that leader's scene is not up, as for pure observers and failed attempts to raise it. |
| `pending` | A transient state after a notification open with no leader on the scene. The panel asks the engine to raise the leaderhead (`DoBeginDiploWithHuman`) and waits up to 3 seconds; a matching `AILeaderMessage` opens it over the scene, otherwise it falls back to `static` on failure, mismatch, or timeout. |

A notification open goes straight to `leader` when that leader's scene is already up. Otherwise a pure observer or a scene held by another leader gets `static`, and only an empty scene enters `pending`. The panel demotes to `static` if a different leader takes the scene or the scene is torn down, and while the deal screen is mounted over it. When the deal screen closes, the panel returns to `leader` only if it was in `leader` and its counterpart's scene is still up, otherwise `static`.

In both `leader` and `static`, the conversation is an opaque, full-height panel, 700 wide, docked to one side of the screen. The action buttons take the opposite bottom corner. The full-screen `MainGrid` behind them consumes the mouse, so the map cannot be clicked while the panel is open.

**Docking example**. Leaders stand in different places in their scenes, so the side depends on the counterpart's leader. `dockSide` looks up the leader type in `RIGHT_DOCK_LEADERS`, a table near the top of `VoxDeorumDiploPanel.lua`. A listed leader gets the panel on the right; every other leader, including modded ones, gets it on the left. For example, Alexander is listed because he stands on the left of his scene. To move a leader to the right, add its `Leaders.Type` to the table, such as `LEADER_ALEXANDER = true`. Remove the entry to move it back. The side never changes during a conversation, even when the panel moves between `leader` and `static`.

## Files

| File | Role |
| --- | --- |
| [`UI/Diplomacy/VoxDeorumDiploPanel.lua`](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.lua) | Presentation, transcript state, and the `VoxDeorumDiploUI` surface every driver talks to. |
| [`UI/Diplomacy/VoxDeorumDiploPanel.xml`](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.xml) | Layout: the row instances, measuring label, and side panel. |
| [`UI/Diplomacy/VoxDeorumDiploTransport.lua`](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploTransport.lua) | The live driver and the panel's wire contract. |
| [`UI/Diplomacy/VoxDeorumDiploPanelMock.lua`](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanelMock.lua) | The offline sandbox driver. |
| [`UI/Diplomacy/VoxDeorumConverse.lua`](../../../civ5-mod/UI/Diplomacy/VoxDeorumConverse.lua) | The leader-screen launcher, included by the `LeaderHeadRoot` override. |
| [`UI/Shared/VoxDeorumSeat.lua`](../../../civ5-mod/UI/Shared/VoxDeorumSeat.lua), [`UI/Shared/VoxDeorumDealUtils.lua`](../../../civ5-mod/UI/Shared/VoxDeorumDealUtils.lua) | Shared seat and deal helpers, described in the [in-game UI guide](ui.md) and the [deal screen guide](deal-screen.md). |

## The driver seam

The panel never talks to the bridge itself. [VoxDeorumDiploPanel.lua](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.lua) exposes `VoxDeorumDiploUI` for the presentation calls a driver makes, including row, phase, paging, inline-error and driver-registration helpers, and sends anything that leaves the context through one installed **driver**. The live driver callbacks live in the `Driver` table in [VoxDeorumDiploTransport.lua](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploTransport.lua); the mock registers its own in [VoxDeorumDiploPanelMock.lua](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanelMock.lua).

Both drivers register by name (`real` and `mock`) with `VoxDeorumDiploUI.registerDriver`. The panel, not include order, decides which is active, and `LuaEvents.VoxDeorumUseMockDrivers` switches between them. Every switch, in either direction, closes the panel and clears the transcript, so mock rows can never be mistaken for durable ones and a live pending action cannot be resolved by the sandbox. The deal screen listens to the same toggle, so both contexts move together.

## The data model

**Transcript**. `m_rows` is the append-ordered list of durable rows, deduplicated by `ID` through `m_rowByID`. Each row carries at least `ID`, `Turn`, `SpeakerID`, `MessageType`, `Content`, and an optional `Payload`; the [interactive diplomacy guide](../diplomacy.md) owns the message types and payloads. `buildRowInstance` builds one bubble per row plus a turn separator when the turn changes, and skips two kinds of row entirely: hidden trigger tokens (content that is only a triple-braced token such as `{{{Greeting}}}`) and deal outcome rows, which belong inside the proposal card they answer.

**Proposal outcomes**. `deriveActiveProposal` and `deriveProposalOutcomes` port the Web deal reducers in [deal-reduce.ts](../../../vox-agents/src/diplomacy/deal/deal-reduce.ts). Every `deal-proposal` and `deal-counter` row keeps its own outcome, derived from the `deal-accept`, `deal-reject`, and `deal-enacted` rows that name it, so a proposal that was accepted still says so after a later proposal supersedes it. A card shows the proposal's message, two columns of terms built by `dealColumns`, the answering side's own words as an outcome line, and a status row (`open`, `accepted`, `rejected`, `enacted`, or `superseded`). It is clickable, with a visible Review button, only when it is the latest proposal or counter, still `open`, nothing is pending on it, the seat still matches, and input is not locked. Clicking the card or its button opens the [deal screen](deal-screen.md) in `incoming` or `own` mode.

**Phase locks**. `m_phase` drives the transcript tail and input row: `loading`, `no-envoy`, `normal`, `sending`, `thinking`, `streaming`, `deal-pending`, `ack-timeout`, and `reply-timeout`. A separate check, `isClosedThisTurn`, locks input while `currentTurn <= closeTurn` for the last `close` row. Three pooled tail instances render the optimistic outgoing bubble, the streaming reply, and a status line. When the leader has no session assignment, the bridge answers the open request with `VoxDeorumDiploBegin` carrying `hasEnvoy: false` and `unassigned: true`. In that case, `refreshInput` shows a placeholder inside the input frame and disables Send and Propose Deal; a configured leader without an envoy gets the no-envoy reason instead, and one missing a live context gets an error status. Other input locks replace the box and Send with a reason row, and timeouts add Retry.

**Seat and war**. `m_counterpartID` is the other civ; `m_activePlayerID` is `VoxDeorumSeat.EffectiveSeat()` captured at open. `isBoundActorCurrent()` re-checks that the seat has not moved before offering the Propose Deal button or the War button, and before making proposal cards actionable with a visible Review button. A pure observer's own side is drawn with barbarian artwork, since it has no civ of its own. Diplomacy notifications are tracked only for the real active player (`Game.GetActivePlayer()`), not the effective seat, and a notification for a pair already open on the live driver is removed as it arrives; [seat resolution](ui.md#seat-resolution-in-human-strategist-mode) explains why. The War button is hidden for pure observers, human strategists, a stale seat, or an existing war; when available it is disabled with the blocking tooltip if `CanDeclareWar` refuses, mirroring `LeaderHeadRoot`'s peace-branch gating. Declaring war hands off to the native `BUTTONPOPUP_DECLAREWARMOVE` popup, which carries the consequence dossier an inline confirmation could not. The outcome arrives through `Events.WarStateChanged`: over the live leader scene a declaration closes the panel and leaves the scene; otherwise the button is re-gated.

**Draft text**. Enter and Send both call `onSend`. It runs the draft through the same `sanitizeText` used for transcript text, folding unsupported punctuation before stripping the named-pipe delimiter. Leave the native edit box alone while typing. Replacing `，` with `,` in the character callback shortens the draft by two UTF-8 bytes and can leave the cursor past the end, crashing Civ V on the next keystroke.

## The transport

`UI/Diplomacy/VoxDeorumDiploTransport.lua` owns both directions of the panel's wire contract.

**Inbound**, it registers four DLL-callable push functions with `Game.RegisterFunction`: `VoxDeorumDiploBegin`, `VoxDeorumDiploMessages`, `VoxDeorumDiploStatus`, and `VoxDeorumDiploDelta`. Registration happens on the first valid presentation, never at context load, because reaching `CvConnectionService` before its `Setup` crashes the game; a failed attempt stays unregistered and is retried on the next presentation. Each registration becomes a `lua_register` notification on the [connection service](../civ5-dll/connection.md), and the bridge invokes them with `lua_call`; [interactive diplomacy](../diplomacy.md) describes the message types and payloads. Every push is re-fired as a `LuaEvent`, which the transport's own listener applies and other contexts, notably the deal transport's `VoxDeorumDiploMessages` and `VoxDeorumDiploStatus` listeners, can observe.

**Outbound**, it broadcasts three game events with `Game.BroadcastEvent`, always with a generated event id: `DiplomacyPanelOpened` for a full reflush, `DiplomacyChatMessage` for a player message, and `DiplomacyTranscriptRequest` for an older page. The DLL turns each into a `game_event` message on the pipe ([the connection guide](../civ5-dll/connection.md)).

**Responsiveness** rests on two timers, and Retry behaves differently for each; a deal action dispatched from the deal screen announces `VoxDeorumDealActionDispatched`, arming the same acknowledgement tier with no chat text to resend:

| Timeout | Trigger | What it means | Retry |
| --- | --- | --- | --- |
| `ack-timeout` | 10 s (`ACK_TIMEOUT_SECONDS`) with no push for the open pair | No acknowledgement arrived; nothing was delivered. | Resends a pending chat message, or requests the read-only reflush when there is no text to resend, as for an open request or a deal action. |
| `reply-timeout` | 90 s (`REPLY_TIMEOUT_SECONDS`) after acknowledgement with no further push | A turn is acknowledged but has gone silent, and a message may already be committed. | Requests the read-only reflush and never resends. |

Because the engine stops ticking the game core while the leaderhead scene is up, the panel's per-frame update calls `Game.ProcessConnectionMessages` before anything else. Without that pump, no push would be routed and every request would reach `ack-timeout`; on an older DLL without the binding the panel degrades to that same stall. The [connection guide](../civ5-dll/connection.md) explains the drain and its constraints.

## The XML side

[VoxDeorumDiploPanel.xml](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.xml) holds reusable row instances, a hidden measuring label, and the panel's `MainGrid`. [VoxDeorumDiploPanel.lua](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.lua) binds them and computes the panel side, heights, and each bubble's position and size. To add a field, touch both files:

1. Declare the control in the XML with an `ID` inside the instance or the part of the panel where it belongs.
2. Bind it in the Lua. Row content belongs in `bindStaticRow` for anything static and `refreshDealRow` for anything that depends on later rows. Gating and visibility belong in `refreshInput` or `refreshState`.
3. Give it a size. Widths are fixed in the XML, and the few that the Lua needs are repeated as constants at the top of the panel, so change both together. `layoutPanel` sets only the side and the height. Bubble heights are summed by hand in `bindStaticRow` and `resizeDealBubble`, so a new control that adds height needs a line there or it will overlap its neighbour. `MeasureLabel` is never shown, has no wrap width, and must keep the same font as the message `Text` label; `fitBubbleWidth` reads its natural width so a short message gets a narrow bubble.
4. Put user-facing text in `Text/VoxDeorum_Text.xml` under a `TXT_KEY_VD_DIPLO_*` key rather than inline English.

## The mock driver

[VoxDeorumDiploPanelMock.lua](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanelMock.lua) is the offline sandbox. It is dormant until `LuaEvents.VoxDeorumUseMockDrivers(true)` selects it, which the leader screen's **Converse (Mock)** button does. That button is hidden unless Civ's own debug flag is on: set `DebugPanel = 1` in the game's `config.ini` and restart the game. The mock cycles the panel through every phase on a timer with scripted rows and four-word streamed reply chunks every 0.8 seconds, and posts a smoke notification to the real active player when the leader-screen Converse launcher opens it (`LuaEvents.VoxDeorumDiploOpen`), so the presentation can be exercised with no backend at all. Closing the panel does not leave the sandbox. Click **Converse** to return to the live conversation.

While the mock owns the panel, six otherwise hidden mock-only buttons appear in the action stack, one for each [deal-screen mock scenario](deal-screen.md#the-mock-driver) for the panel's current counterpart. They never appear in a live conversation.
