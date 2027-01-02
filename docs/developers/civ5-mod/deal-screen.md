# Deal screen

The deal screen is where a player builds, reviews, or answers one trade proposal. It wraps the native Vox Populi and EUI trade editor and adds promise terms (commitments such as Military or Border), an attached message, projection of terms the live game will not accept, and a propose, counter, accept, reject, and retract vocabulary. The screen owns proposal state, promise controls, validation feedback, and action dispatch; the rest of the stack enacts accepted terms and writes transcript rows. For the full round trip and [how an accepted deal is enacted](../diplomacy.md#enacting-the-deal), see [interactive diplomacy](../diplomacy.md).

This page is for a developer working on that wrapper. It covers when the screen mounts, the state it keeps, the transport that carries its actions, and what to touch when adding a control or a deal term.

```mermaid
flowchart TD
    A["Diplomacy panel<br/>opens author, incoming, or own"] --> B["Mount<br/>validate the request, keep baseline and draft"]
    B --> C["Ordinary terms<br/>project into the native scratch deal"]
    B --> P["Promises<br/>check against live game state"]
    N["Native scratch deal<br/>shared with the Vox Populi trade editor"] <--> C
    C --> D["Draft and fingerprints<br/>what is on the table and whether it changed"]
    P --> D
    D --> E["Footer<br/>Propose, Counter, Accept, Reject, Retract"]
    E --> F["Dispatch<br/>revalidate, build a packet, enter pending"]
    F --> G["Driver<br/>real transport or mock sandbox"]
    G -->|real| H["Durable transcript rows<br/>proposal, counter, accept, reject, enacted"]
    G -->|mock| I["Resolve<br/>close on success, restore the editor on failure"]
    H --> I
    I -->|failure| D
```

## When the player sees it

In play, the screen opens from the [diplomacy panel](diplomacy-panel.md), in one of three modes:

| Mode | Opened by | Footer offers |
| --- | --- | --- |
| `author` | The panel's Propose Deal button. Starts from an empty table. | Propose, Cancel |
| `incoming` | Clicking an open proposal card the counterpart authored. | Accept, Cancel, Reject. If projection drops a term: Counter, Cancel, Reject. While an edit changes the draft, or after any edit following a projected removal: Counter, Cancel, Reset. |
| `own` | Clicking an open proposal card the player authored. | Retract, Cancel. If projection drops a term: Counter, Cancel, Retract. While an edit changes the draft, or after any edit following a projected removal: Counter, Cancel, Reset. |

`ProposeButton` is the main footer slot and `VoxThirdAction` carries the third action. A typed message counts as a user edit. The screen mounts as a popup at `PopupPriority.LeaderTrade`, the priority the native trade screen uses to render above the leaderhead scene. While it is up, it demotes the conversation panel beneath itself; closing restores the panel.

## Files

The screen and its helpers live in these files under `civ5-mod/`:

| File | Role |
| --- | --- |
| [`UI/Deals/VoxDeorumDealScreen.lua`](../../../civ5-mod/UI/Deals/VoxDeorumDealScreen.lua) | The wrapper: mount, projection, promise controls, footer, and the `VoxDeorumDealUI` driver surface. |
| [`UI/Deals/VoxDeorumDealScreen.xml`](../../../civ5-mod/UI/Deals/VoxDeorumDealScreen.xml) | The copied native trade context plus the wrapper's own controls. |
| [`UI/Deals/VoxDeorumDealTransport.lua`](../../../civ5-mod/UI/Deals/VoxDeorumDealTransport.lua) | The live driver: broadcasts the action and resolves it from durable rows. |
| [`UI/Deals/VoxDeorumDealScreenMock.lua`](../../../civ5-mod/UI/Deals/VoxDeorumDealScreenMock.lua) | The offline sandbox driver and its scripted scenarios. |
| [`UI/Shared/VoxDeorumDealUtils.lua`](../../../civ5-mod/UI/Shared/VoxDeorumDealUtils.lua) | Shared payload helpers, described below. |

The wrapper leans on hooks added to the EUI compatibility mod's `TradeLogic.lua`, which lives in the `civ5-dll` submodule under `(3a) VP - EUI Compatibility Files/LUA/`. These hooks are one reason the mod declares an EUI dependency.

- `VoxDeorumOpenDeal` binds the editor to a human-to-human pair.
- `VoxDeorumResumeHumanToHumanEditor` re-establishes that binding after a popup-stack cycle.
- Four `LuaEvents` events, `VoxDeorumTradeLogicClearTable`, `VoxDeorumTradeLogicDisplayDeal`, `VoxDeorumTradeLogicResetDisplay`, and `VoxDeorumTradeLogicUpdateButtons`, tell the wrapper when the native screen rebuilt its pockets, table, or buttons, so it can restore its own rows.

## The data model

A mount request carries `counterpartID` and `mode`. For `incoming` and `own` it also carries a `DealPayload v1` deal (the proposal's wire format) and the `proposalMessageID` it answers. `mount` rejects a bad mode, an unaddressable seat, a counterpart that is not a living major or equals the actor, malformed payload or promise wire shape, and an `author` request carrying a deal. Live mounts use `VoxDeorumSeat.EffectiveSeat()`. An observer slot is addressable at mount, while proposal projection, promise evaluation, and live dispatch require both principals to be living majors and the effective seat to remain current; the mock demo mount described below uses its mount authorization instead. For `incoming` and `own`, `mount` normalizes the received proposal into baseline state and copies it to the draft. `originalMessage` holds the sanitized proposal message and the outgoing message starts empty.

| State | Holds | Used for |
| --- | --- | --- |
| `baselineItems`, `baselinePromises` | The proposal as received, normalized. | Reset and accept. |
| `draftItems`, `draftPromises` | The terms on the table now. | The footer choice and the dispatched packet. |
| `filteredFingerprint` | The draft as it stood after projection. | Compared with the live semantic fingerprint (a stable string of items and promises) to tell the footer whether the player changed the draft; a typed message also counts as a change. |
| `expectedSignature` | The native scratch deal's participants and items. | Detects another context clobbering the scratch deal, which triggers a reprojection. |

The mounted screen follows these rules:

- **Projection.** The screen does not trust a payload's terms to be legal. `projectItems` groups equivalent terms (ignoring direction for bilateral commitments), adds each group to the scratch deal (the temporary deal object the native editor edits), and keeps the group only if the editor retains it in full, so a bilateral commitment can never be left showing one half. A dropped group adds a readable reason and sets `counterRequired`, which reassigns the main `ProposeButton` slot to Counter. `probeCombination` separately runs the native `AreAllTradeItemsValid` check on the surviving set, a distinct question from whether any single term was removed.
- **Promise controls.** Five promise kinds (Military, Expansion, Border, No Digging, Cooperative War) render into wrapper-owned stacks nested inside the native pockets and table, styled like native trade rows. `evaluatePromises` re-checks every promise on every refresh against the live game state: its type and participating pair, whether a standard duration matches the game's own constant (No Digging carries none), whether a Military, Expansion, or Border promise is already active, whether a logical commitment appears twice, and whether a Cooperative War target is legal. Cooperative War opens an inline target chooser in the native pocket panel; target legality is cached once per refresh because it is evaluated for every major civilization on both sides.
- **Validation feedback.** One status frame carries everything in priority order: a pending status or action error first, an aggregate combination failure second, and the informational "terms were removed" notice last, with per-term reasons in its tooltip. An edit clears the removal notice.
- **Action dispatch.** The footer maps to one canonical vocabulary: `propose`, `counter`, `accept`, `reject`, `retract`, plus the local-only `reset` and `cancel`. `cancel` closes the screen and `reset` remounts the baseline, both before any seat or principal check. For the wire actions, `dispatch` first re-validates that the effective seat is current and both principals are living majors. It then checks the action's preconditions: propose and counter need a non-empty draft that survives projection and passes promise and aggregate checks, and counter also needs a dropped term or edit; accept needs an `incoming` draft that matches the projected baseline and re-projects cleanly; reject and retract need either no projected removal and an unchanged draft, or a projected removal with no edit since projection. `dispatch` builds the packet, enters the pending state, and hands it to the installed driver.
- **Pending state and recovery.** While an action is pending, the invisible `VoxPendingCover` blocks every control, the status animates, and a timeout fires after 10 seconds (`PENDING_TIMEOUT_SECONDS`). `resolve` closes the screen on success. On failure it clears pending, shows the reason, restores the mounted editor with the player's work intact, reprojects a clobbered scratch deal, and redraws the native controls as needed.

The screen uses the same named driver seam as the [diplomacy panel](diplomacy-panel.md#the-driver-seam): drivers register as `real` or `mock` with `VoxDeorumDealUI.registerDriver`, and `LuaEvents.VoxDeorumUseMockDrivers` switches both contexts together. Every successful switch closes a mounted editor, so the sandbox can never resolve a live pending action and mock terms can never reach a real action. If the requested driver is not registered, the screen prints once and keeps the current driver.

## The transport

`VoxDeorumDealTransport.lua` owns the outbound action, while the [panel's transport](diplomacy-panel.md#the-transport) supplies inbound deliveries.

**Outbound**, it broadcasts one `DiplomacyDealAction` game event with `Game.BroadcastEvent` and a generated event id. The payload carries `PlayerID` (the effective seat), `CounterpartID`, `Turn`, `Action`, `AsObserver = true` for a pure observer, and `ProposalMessageID` where required. For a proposal or counter it adds the serialized `Deal`; a non-empty deal message becomes `Text`. It then raises `VoxDeorumDealActionDispatched`, so the panel's transport switches to `thinking` and arms the acknowledgement timers it would for a chat message; a deal action runs a turn on the same conversation thread.

| Wire rule | Behavior |
| --- | --- |
| Retract | Local only: the wire vocabulary has no retract, so it maps to `reject`. |
| Proposal reference | Every action except propose must name the proposal it answers; the transport refuses to send an event without it. Counter uses the mounted proposal as the backend's stale-submission guard. |
| Seat rewrite | Before serializing, item and promise endpoints on the player's side are rewritten onto the effective seat and the counterpart's stay on the counterpart. Third-party fields such as a cooperative-war target or team ID are left alone. |

**Inbound**, the transport registers nothing with the DLL. It is a separate Lua context from the panel, so it cannot read the panel's globals, but `LuaEvents` cross context boundaries and the panel's transport re-fires every push before applying it. The deal transport listens to `VoxDeorumDiploMessages` and `VoxDeorumDiploStatus` and resolves the pending action from the durable transcript rows:

| Pending action | Row that resolves it |
| --- | --- |
| `propose` | A new `deal-proposal` from the submitting player, or a `deal-counter` from that player if either side already had an open offer. |
| `counter` | A new `deal-counter` from the submitting player. |
| `accept` | A `deal-accept` and a `deal-enacted` row, both answering the proposal, in either order. |
| `reject`, `retract` | A `deal-reject` row answering the proposal, from either endpoint and regardless of row ID, including the backend's idempotent re-push of an existing rejection. |
| Any action | A reported status with `state = "error"` for the pending pair fails the action. |

For `propose` and `counter`, the resolving row must come from the pending seat and have an ID greater than `floorID`, the highest row ID the transport had seen when the action was dispatched. The editor closes as soon as that row arrives, before the other leader replies. Batches with `mode = "prepend"` are ignored for resolution because older history cannot acknowledge a new action. While the mock owns the screen, the live transport is inactive, clears pending state, and ignores every row.

The screen pumps `Game.ProcessConnectionMessages` at the top of `onUpdate`, before timeout handling, inside a guarded call when the binding exists. The game core stops ticking under the leaderhead scene, and the conversation panel that would otherwise pump is queued below this popup and stops updating; without the pump, the rows that resolve the action never arrive. The [UI-thread drain](../civ5-dll/connection.md#the-ui-thread-drain) covers that drain and its constraints.

## The XML side

`VoxDeorumDealScreen.xml` copies the Vox Populi trade context under the unique context name `VoxDeorumDealScreen` and layers the wrapper's controls in:

- **Promise instances and stacks.** `VoxPromisePocketEntry` renders a choosable promise in a pocket, `VoxPromiseTableEntry` renders a promise on the table with its duration, and `VoxPromiseTargetEntry` renders a cooperative-war target. Each of the two pocket panels and two table panels carries one promise stack (four total), and each pocket panel has one cooperative-war target stack (two total). Promise rows are indented under their category header and cooperative-war targets one step further, matching native nested rows.
- **Footer.** `VoxFooterStack` holds `CancelButton`, `ProposeButton`, and `VoxThirdAction`. `ProposeButton` is the main action slot and carries Propose, Counter, Accept, or Retract; `VoxThirdAction` carries Reject, Retract, or Reset depending on mode and edit state.
- **Message.** `VoxMessageFrame`, `VoxMessageInput`, and `VoxMessagePlaceholder` hold the one-line message attached to a proposal or counter. The editor strips the named-pipe delimiter from the outgoing copy and leaves the edit box untouched so the native cursor stays in place while typing.
- **Status and pending.** `VoxStatusFrame` and `VoxStatusText` are the single status line. `VoxPendingCover` is the transparent full-screen box that swallows input while an action is pending.

**Adding a control** means touching both files:

1. Declare it in the XML with an `ID`.
2. Render it from the Lua `refresh` path and recalculate the stack it sits in (`recalcPocket` or `recalcTable` for editor stacks, or resize `VoxFooterStack` for footer controls), since the native panels size themselves from their children.
3. Put user-facing strings in `Text/VoxDeorum_Text.xml` under a `TXT_KEY_VD_DEAL_*` key, giving terse rows a tooltip key beside the label key.

**Adding a deal term** reaches further:

1. Extend the canonical field list, the known-type tables, and the wire validator in `VoxDeorumDealUtils`.
2. Handle the term in `decodeItem` and `addItem` in the screen.
3. Add a label key in `itemNameKeys` and its `TXT_KEY_VD_DEAL_ITEM_*` text.
4. Add a label in the diplomacy panel's `itemLabel` ([VoxDeorumDiploPanel.lua](../../../civ5-mod/UI/Diplomacy/VoxDeorumDiploPanel.lua)), so the term also reads correctly on a proposal card.

## Shared helpers

`UI/Shared/VoxDeorumDealUtils.lua` is [the shared module](../../../civ5-mod/UI/Shared/VoxDeorumDealUtils.lua) both screen contexts load. It defines the client side of `DealPayload v1` and enforces it for every consumer:

- **Wire validation.** `ValidatePayload` checks `version = 1`, dense array `items` and `promises`, optional string `message` and `rationale`, known item and promise types, their required integer and boolean fields, optional integer `duration`, and both endpoints belonging to the mounted pair. A Cooperative War promise requires `targetPlayerID`; other promises forbid it. The screen's `mount` also enforces `validPromiseWireShape`, which allows one entry per logical promise or exactly one Cooperative War in each direction.
- **Normalization.** `NormalizeItems` and `NormalizePromises` keep only canonical fields, stamp the live duration each type defines and clear `duration` otherwise, add the missing twin for bilateral terms (the four symmetric ordinary items: Defensive Pact, Research Agreement, Peace Treaty, and Declaration of Friendship, plus Cooperative War), and sort by every discriminator. Two payloads that mean the same thing normalize identically.
- **Fingerprints.** `ItemFingerprint` and `SemanticFingerprint` turn a normalized draft into stable newline-separated keys, which is how the screen detects edits and scratch-deal clobbering.
- **Cooperative War legality.** `IsLegalCoopWarTarget` returns whether the target is legal plus the first and final gate reasons: `target-invalid` when the target is not a living major or matches a principal; `contact` when a team or `IsHasMet` lookup fails or either principal has not met the target; `target-unavailable` when a principal's `IsValidCoopWarTarget` call fails or returns false; `state-unavailable` when `CoopWarStates.COOP_WAR_STATE_PREPARING` or either accepted-state lookup is unavailable; and `preparing` when either side is already in `COOP_WAR_STATE_PREPARING`. It checks every gate after the initial target-invalid check, recording the first failure for the status and the last for projection.
- **Guarded bindings.** `TryCall` invokes a method on an engine object without assuming it exists and preserves false returns, letting the module degrade cleanly on an older DLL.
- **Text safety.** `StripDelimiter` removes the named-pipe delimiter repeatedly, including any formed when surrounding text joins back together. `SanitizeMessage` strips the delimiter and trims whitespace; the deal screen uses it when storing a proposal's message and serializing a packet. `FoldUnrenderablePunctuation` rewrites punctuation the Civ 5 font atlases cannot draw (dashes, curly quotes, ellipses, exotic spaces, CJK punctuation, fullwidth IME characters) into ASCII counterparts, because the game draws nothing for a missing glyph; ideographs, emoji, and other scripts are left untouched. The diplomacy panel's `sanitizeText` folds punctuation before stripping delimiters, while the deal screen's message input only strips delimiters.

## The mock driver

`VoxDeorumDealScreenMock.lua` is the offline sandbox, dormant until the mock drivers are selected. It registers as the `mock` driver and replaces the transport with a delayed result (`MOCK_DELAY_SECONDS = 1.25`): normally it resolves as `TXT_KEY_VD_DEAL_MOCK_SUCCESS`, while the `error` scenario resolves as failure with `TXT_KEY_VD_DEAL_MOCK_ERROR`. Neither talks to the bridge or enacts gameplay state.

Scenarios open through `LuaEvents.VoxDeorumOpenDealScreenMock`, the diplomacy panel's hidden mock buttons, or directly from FireTuner with `VoxDeorumDealMock.Open`. Debug activation is shared with the panel: set `DebugPanel = 1` in Civ's `config.ini`, restart the game, and select the mock drivers as described in [the diplomacy panel's mock driver](diplomacy-panel.md#the-mock-driver). There are six scenarios, the three normal modes and three special cases:

| Scenario | What it exercises |
| --- | --- |
| `author` | An empty authoring table. |
| `incoming` | An incoming proposal. |
| `own` | The player's own proposal. |
| `error` | A delayed failure that leaves the mounted editor available, exercising the recovery path. |
| `unavailable` | An invalid city term and a self-targeted cooperative-war pair that projection drops, so the removal notice and forced Counter state can be seen. |
| `coop-war` | A symmetric cooperative-war proposal against the first fully legal third major target. The scenario does not open when no eligible civilization exists. |

**Eligibility.** Scenario opening refuses unless the mock driver owns the screen; otherwise it prints a message, because live durable rows would resolve the scripted editor. `selectMockPair` uses the living-major effective seat and the requested living-major counterpart, falling back to the first other living major; if the effective seat is not a living major, as for a pure observer, it picks the first two living majors as a demo pair. On the screen side, `openMock` always requires a living-major demo actor; when the effective seat is a living major the actor must equal it, otherwise, as for a pure observer seat, the screen mounts the demo actor with mock authorization.

**Construction.** Scenarios are built against the live game. For each candidate ordinary term the mock asks the native editor `IsPossibleToTradeItem`, adds it to a cumulative scratch deal when possible, and revalidates the whole deal with `AreAllTradeItemsValid`, rebuilding the scratch deal from the accepted terms when an added candidate fails. A base deal takes one promise whose guarded live getter reports no active commitment, with the structurally legal No Digging as fallback. The `unavailable` scenario adds a city term with `cityID = -1` and a paired cooperative-war promise aimed at one principal so projection drops them. The `coop-war` scenario prints and opens nothing when no legal third major exists. The source owns the exact candidate order and limits.
