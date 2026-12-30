# Diplomacy panel

The diplomacy panel is where a player holds a conversation with one AI civilization: a scrolling transcript, an input box, and cards for any deal proposal currently on the table. It is the in-game half of interactive diplomacy.

This page is for anyone working on that panel: where it opens from, how it is put together, and what to touch when you change it. For the full round trip from an agent's decision through the MCP tools and bridge back to this screen, see [diplomacy.md](../diplomacy.md).

## When the player sees it

Two entry points open the panel, both against a met, living, major civilization:

- **The Converse button** on the leader screen. `UI/Diplomacy/VoxDeorumConverse.lua` is included by the mod's `UI/LeaderHeadRoot.lua` override, so it runs inside that context and drives the Converse button sitting beside Discuss, Trade, and War.
- **A diplomacy notification.** Activating a `NOTIFICATION_VOX_DEORUM_DIPLOMACY` notification opens the conversation for that pair and dismisses the pair's other notifications. A notification with no valid counterpart falls back to showing its cached message in a plain popup.

The panel then presents itself in one of three states, tracked in `m_presentation`:

| State | What it looks like |
| --- | --- |
| `leader` | Queued as a popup at `PopupPriority.LeaderTrade`, so the panel renders over the live animated leaderhead scene. |
| `static` | The same panel over the map, used when that leader's scene is not up, as for pure observers and failed attempts to raise it. |
| `pending` | A transient state after a notification open. The panel asks the engine to raise the leaderhead (`DoBeginDiploWithHuman`) and waits a few seconds for the matching `AILeaderMessage`, falling back to `static` on failure or timeout. |

In both `leader` and `static`, the conversation is an opaque, full-height panel, 700 wide, docked to one side of the screen. The action buttons take the opposite bottom corner. The full-screen `MainGrid` behind them consumes the mouse, so the map cannot be clicked while the panel is open.

The panel steps aside politely: it demotes to `static` if a different leader takes the scene, and again when the deal screen mounts over it.

## Which side it docks on

Leaders stand in different places in their scenes, so the side depends on the counterpart's leader. `dockSide` looks up the leader type in `RIGHT_DOCK_LEADERS`, a table near the top of `VoxDeorumDiploPanel.lua`. A listed leader gets the panel on the right. Every other leader, including modded ones, gets it on the left. For example, Alexander is listed because he stands on the left of his scene.

To move a leader to the right, add its `Leaders.Type` to the table, such as `LEADER_ALEXANDER = true`. Remove the entry to move it back. The side never changes during a conversation, even when the panel moves between `leader` and `static`.

## Files

| File | Role |
| --- | --- |
| `UI/Diplomacy/VoxDeorumDiploPanel.lua` | Presentation, transcript state, and the `VoxDeorumDiploUI` surface every driver talks to. |
| `UI/Diplomacy/VoxDeorumDiploPanel.xml` | Layout: the row instances and the side panel. |
| `UI/Diplomacy/VoxDeorumDiploTransport.lua` | The live driver. Carries real traffic to and from the bridge. |
| `UI/Diplomacy/VoxDeorumDiploPanelMock.lua` | The offline sandbox driver. |
| `UI/Diplomacy/VoxDeorumConverse.lua` | The leader-screen launcher, included by the `LeaderHeadRoot` override. |
| `UI/Shared/VoxDeorumSeat.lua`, `UI/Shared/VoxDeorumDealUtils.lua` | Shared helpers, described below and in [deal-screen.md](deal-screen.md). |

## The driver seam

The panel never talks to the bridge itself. It exposes `VoxDeorumDiploUI`, the table of presentation calls a driver uses to update the screen: `reset`, `appendRow`, `prependRows`, `setPhase`, `setStreamingText`, `setHasMore`, `setCurrentTurn`, and `setInlineError`. Anything that leaves the context goes out through one installed **driver**: `onOpen`, `onSend`, `onRetry`, `onLoadEarlier`, `onUpdate`, `onHide`, and `setActive`.

Both the transport and the mock register themselves by name (`real` and `mock`) with `VoxDeorumDiploUI.registerDriver`. The panel, not include order, decides which one is active, and `LuaEvents.VoxDeorumUseMockDrivers` switches between them. The switch closes the panel and clears the transcript in either direction, so mock rows can never be mistaken for durable ones. The deal screen listens to the same toggle, so both contexts move together.

## The data model

**Transcript rows.** `m_rows` is the append-ordered list of durable rows, deduplicated by `ID` through `m_rowByID`. Each row carries at least `ID`, `Turn`, `SpeakerID`, `MessageType`, `Content`, and an optional `Payload`. `buildRowInstance` builds one bubble per row plus a turn separator when the turn changes, and skips two kinds of row entirely: hidden trigger tokens (content wrapped in triple braces) and deal outcome rows, which belong inside the card they answer.

**Proposal cards.** `deriveActiveProposal` and `deriveProposalOutcomes` port the reducers used by the Web transcript viewer. Every `deal-proposal` and `deal-counter` row keeps its own outcome, derived from the `deal-accept`, `deal-reject`, and `deal-enacted` rows that name it, so a proposal that was accepted still says so after a later proposal supersedes it. The card shows the proposal's message, two columns of terms built by `dealColumns`, the answering side's own words as an outcome line, and a status row (open, accepted, rejected, enacted, superseded). The card is clickable, with a visible Review button, only when it is the newest unanswered proposal, nothing is pending on it, the seat still matches, and input is not locked. Clicking the card or its button opens the [deal screen](deal-screen.md) in `incoming` or `own` mode.

**Conversation phase.** `m_phase` drives the transcript tail and input row: `loading`, `no-envoy`, `normal`, `sending`, `thinking`, `streaming`, `deal-pending`, `ack-timeout`, and `reply-timeout`. A separate check, `isClosedThisTurn`, locks input after a `close` row for the current turn. Three pooled tail instances render the optimistic outgoing bubble, the streaming reply, and a status line.

When the leader has no session assignment, the bridge answers the open request with `VoxDeorumDiploBegin` carrying `hasEnvoy: false` and `unassigned: true`. In this `no-envoy` state, `refreshInput` shows a placeholder inside the input frame and disables Send and Propose Deal. A configured leader missing a live context still gets an error status. Other input locks replace the box and Send with a reason row. Timeouts add Retry.

**Counterpart and seat.** `m_counterpartID` is the other civ; `m_activePlayerID` is `VoxDeorumSeat.EffectiveSeat()` captured at open, and `isBoundActorCurrent()` re-checks that the seat has not moved before offering any action. A pure observer's own side is drawn with barbarian artwork, since it has no civ of its own.

**Other surfaces.** The panel also tracks diplomacy notifications in both directions so it can dismiss a pair's notifications when that conversation opens, and offers a War button that mirrors `LeaderHeadRoot`'s own gating. Declaring war hands off to the native `BUTTONPOPUP_DECLAREWARMOVE` popup, which carries the consequence dossier an inline confirmation could not. The outcome comes back through `Events.WarStateChanged`.

Enter and Send both call `onSend`. It runs the draft through the same `sanitizeText` used for transcript text, folding unsupported punctuation before stripping the named-pipe delimiter. Leave the native edit box alone while typing. Replacing `，` with `,` in the character callback shortens the draft by two UTF-8 bytes and can leave the cursor past the end, crashing Civ V on the next keystroke.

## The transport

`UI/Diplomacy/VoxDeorumDiploTransport.lua` owns both directions of the panel's wire contract.

**Inbound**, it registers four DLL-callable push functions with `Game.RegisterFunction`: `VoxDeorumDiploBegin`, `VoxDeorumDiploMessages`, `VoxDeorumDiploStatus`, and `VoxDeorumDiploDelta`. Registration happens on the first valid presentation, never at context load, because reaching `CvConnectionService` before its `Setup` crashes the game. Each registration becomes a `lua_register` notification on the [connection service](../civ5-dll/connection.md), and the bridge invokes them with `lua_call`. Every push is re-fired as a `LuaEvent` before it is applied, so other contexts (notably the deal transport) can observe the same traffic.

**Outbound**, it broadcasts three game events with `Game.BroadcastEvent`, always with a generated event id: `DiplomacyPanelOpened` for a full reflush, `DiplomacyChatMessage` for a player message, and `DiplomacyTranscriptRequest` for an older page. The DLL turns each into a `game_event` message on the pipe.

**Responsiveness** rests on two timers. An acknowledgement timer covers "nothing arrived at all" and a much longer silence timer covers "acknowledged, then nothing further". They differ in what Retry does: an acknowledgement failure means nothing was delivered, so it repeats the original request, while a reply-silence failure only re-requests the read-only reflush, because a committed message must never be sent twice.

Because the engine stops ticking the game core while the leaderhead scene is up, the panel's per-frame update calls `Game.ProcessConnectionMessages` before anything else. Without that pump, no push would ever be routed and every request would reach its timeout. [connection.md](../civ5-dll/connection.md) explains that drain and its constraints.

## The XML side

`VoxDeorumDiploPanel.xml` holds three reusable instances, one hidden measuring label and the panel itself:

- `TurnInstance`, the turn and year between two thin rules.
- `MessageInstance`, one row: a portrait (`HeadFrame`) beside a bubble (`CardButton`, `Border`, `Bubble`) with one `Text` label. `sizeBubble` puts both on the right for the player's own messages. `Pending` is the "sending" line. Deal cards also show `Terms`, `Outcome` and `StatusRow` with its `ReviewButton`.
- `StatusInstance`, the tail status row.
- `MeasureLabel`, which is never shown and has no wrap width. `fitBubbleWidth` reads the natural width of a message from it, so a short message gets a narrow bubble. Its font must match the `Text` label.
- `MainGrid`, containing `ContentColumn` (the panel) and `ActionStack` (Goodbye, Propose Deal, War, and the six hidden mock buttons). `ContentColumn` holds the header with the counterpart's portrait and name and the Load Earlier button, the `TranscriptScroll` with `TranscriptStack` and `TailStack`, and the footer. The footer shows either the input box with Send, or `InputStatusSlot` with its reason label and Retry button.

To add a field, touch both files:

1. Declare the control in the XML with an `ID`, inside the instance or the part of the panel where it belongs.
2. Bind it in the Lua. Row content belongs in `bindStaticRow` for anything static and `refreshDealRow` for anything that depends on later rows. Gating and visibility belong in `refreshInput` or `refreshState`.
3. Give it a size. Widths are fixed in the XML, and the few that the Lua needs are repeated as constants at the top of the panel, so change both together. `layoutPanel` sets only the side and the height. Bubble heights are summed by hand in `bindStaticRow` and `resizeDealBubble`, so a new control that adds height needs a line there or it will overlap its neighbour.
4. Put user-facing text in `Text/VoxDeorum_Text.xml` under a `TXT_KEY_VD_DIPLO_*` key rather than inline English.

## The mock driver

`UI/Diplomacy/VoxDeorumDiploPanelMock.lua` is an offline sandbox retained from the panel's first build stage. It is dormant until `LuaEvents.VoxDeorumUseMockDrivers(true)` selects it, which the leader screen's **Converse (Mock)** button does. That button is hidden unless Civ's own debug flag is on: set `DebugPanel = 1` in the game's `config.ini` and restart the game. The mock cycles the panel through every phase on a timer with scripted rows, a word-by-word streamed reply, and a smoke notification, so the presentation can be exercised with no backend at all. Closing the panel does not leave the sandbox. Click **Converse** to return to the live conversation.

While the mock owns the panel, six otherwise hidden buttons appear in the action stack: Author, Incoming, Own, Unavailable, Coop War, and Error. Each opens the deal screen's mock scenario of that name for the panel's current counterpart. These controls are mock-only and never appear in a live conversation.
