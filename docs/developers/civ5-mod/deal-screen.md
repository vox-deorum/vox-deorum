# Deal screen

The deal screen is where a player builds, reviews, or answers one trade proposal. It wraps the native Vox Populi and EUI trade editor, adding four things it lacks: promise terms (commitments such as Military or Border), an attached message, projection of terms the live game will not accept, and the propose, counter, accept, and reject vocabulary that the conversation uses.

This page is for a developer working on that wrapper. It covers when the screen mounts, the state it keeps, the transport that carries its actions, and what to touch when adding a control or a deal term. [Interactive diplomacy](../diplomacy.md) follows one proposal across the whole stack.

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

| Scope | Responsibility |
| --- | --- |
| This screen | Proposal state, promise controls, validation feedback, and action dispatch. It sends the action and waits for the durable rows that come back. |
| The rest of the stack | Enacts the deal and writes the transcript rows. |

## When the player sees it

In play, the screen opens from the [diplomacy panel](diplomacy-panel.md), in one of three modes:

| Mode | Opened by | Footer offers |
| --- | --- | --- |
| `author` | The panel's Propose Deal button. Starts from an empty table. | Propose, Cancel |
| `incoming` | Clicking an open proposal card the counterpart authored. | Accept, Cancel, Reject. A removed term gives Counter, Cancel, Reject; any edit gives Counter, Cancel, Reset. |
| `own` | Clicking an open proposal card the player authored. | Retract, Cancel. A removed term gives Counter, Cancel, Retract; any edit gives Counter, Cancel, Reset. |

The screen mounts as a popup at `PopupPriority.LeaderTrade`, the same priority the native trade screen uses to render above the leaderhead scene. While it is up, it demotes the conversation panel beneath itself; closing restores the panel.

## Files

The screen and its helpers live in these files under `civ5-mod/`:

| File | Role |
| --- | --- |
| `UI/Deals/VoxDeorumDealScreen.lua` | The wrapper: mount, projection, promise controls, footer, and the `VoxDeorumDealUI` driver surface. |
| `UI/Deals/VoxDeorumDealScreen.xml` | The copied native trade context plus the wrapper's own controls. |
| `UI/Deals/VoxDeorumDealTransport.lua` | The live driver: broadcasts the action and resolves it from durable rows. |
| `UI/Deals/VoxDeorumDealScreenMock.lua` | The offline sandbox driver and its scripted scenarios. |
| `UI/Shared/VoxDeorumDealUtils.lua` | Shared payload helpers, described below. |

The wrapper leans on hooks added to the EUI compatibility mod's `TradeLogic.lua`, which lives in the `civ5-dll` submodule under `(3a) VP - EUI Compatibility Files/LUA/`:

| Hook | Job |
| --- | --- |
| `VoxDeorumOpenDeal` | Binds the editor to a human-to-human pair. |
| `VoxDeorumResumeHumanToHumanEditor` | Re-establishes that binding after a popup-stack cycle. |
| Four `LuaEvents.VoxDeorumTradeLogic*` events | Tell the wrapper when the native screen rebuilt its pockets, table, or buttons, so it can restore its own rows. |

These hooks are one concrete reason the mod declares an EUI dependency.

## The data model

A mount request carries `counterpartID` and `mode`. For `incoming` and `own` it also carries a `DealPayload v1` deal (the proposal's wire format) and the `proposalMessageID` it answers. `mount` validates the payload shape and the promise wire shape before touching the screen, then keeps the received proposal and the current draft side by side:

| State | Holds | Used for |
| --- | --- | --- |
| `baselineItems`, `baselinePromises` | The proposal as received. | Reset and accept. |
| `draftItems`, `draftPromises` | The terms on the table now. | The footer choice and the dispatched packet. |
| `filteredFingerprint` | The draft as it stood after projection. | Compared with the live semantic fingerprint (a stable string of items and promises) to tell the footer whether the player changed the draft; a typed message also counts as a change. |
| `expectedSignature` | The native scratch deal's participants and items. | Detects another context clobbering the scratch deal, which triggers a reprojection. |

The mounted screen follows these rules:

| Part | Rule |
| --- | --- |
| Projection | The screen does not trust incoming terms to be legal. `projectItems` groups equivalent terms, adds each group to the scratch deal (the temporary deal object the native editor edits), and keeps the group only if the editor retains it in full, so a bilateral commitment can never be left showing one half. A dropped group produces a human-readable reason and sets `counterRequired`, which turns the first footer button into Counter. |
| Aggregate check | `probeCombination` runs the native `AreAllTradeItemsValid` check on the surviving set, a separate question from whether any single term was removed. |
| Promise controls | Five promise kinds (Military, Expansion, Border, No Digging, Cooperative War) render into wrapper-owned stacks nested inside the native pockets and table, styled like native trade rows. `evaluatePromises` re-checks every promise on every refresh against the live game state: whether an equivalent promise is already active, whether both principals may legally prepare a war against a chosen third party, whether durations match the game's own constants, and whether the same logical commitment appears twice. Cooperative War opens an inline target chooser in the native pocket panel; target legality is cached once per refresh because it is evaluated for every major civilization on both sides. |
| Validation feedback | One status frame carries everything in priority order: a pending status or action error first, an aggregate combination failure second, and the informational "terms were removed" notice last, with per-term reasons in its tooltip. The notice clears as soon as the player edits the draft. |
| Action dispatch | The footer maps to one canonical vocabulary: `propose`, `counter`, `accept`, `reject`, `retract`, plus the local-only `reset` and `cancel`. `dispatch` re-validates the seat, re-runs the appropriate projection, builds a packet, enters a pending state, and hands the packet to the installed driver (the real transport or the mock sandbox). While the action is pending, an invisible cover blocks every control, the status animates, and a timeout fires after 10 seconds (`PENDING_TIMEOUT_SECONDS`). `resolve` closes the screen on success and restores the mounted editor on failure, leaving the player's work intact. |

Like the diplomacy panel, the deal screen has a named driver (`real` or `mock`), and `LuaEvents.VoxDeorumUseMockDrivers` switches between them. Every switch closes a mounted editor, so the sandbox can never resolve a live pending action.

## The transport

`UI/Deals/VoxDeorumDealTransport.lua` is small because it owns only the outbound action, while the panel's transport supplies the inbound deliveries.

**Outbound**, it broadcasts one game event, `DiplomacyDealAction`, carrying the seat, counterpart, turn, and action, plus the serialized deal for a proposal or counter. It also announces `VoxDeorumDealActionDispatched`, so the panel's transport arms the acknowledgement timers it would for a chat message; a deal action runs a turn on the same conversation thread.

| Wire rule | Behavior |
| --- | --- |
| Retract | Local only: the wire vocabulary has no retract, so it maps to `reject`. |
| Proposal reference | Every action except propose must name the proposal it answers; the transport refuses to send an event without it. |
| Seat rewrite | Before serializing, each human-side endpoint is rewritten onto the effective seat. Third-party fields such as a cooperative-war target are left alone. |

**Inbound**, it registers nothing with the DLL. It is a separate Lua context from the panel, so it cannot read the panel's globals, but `LuaEvents` cross context boundaries and the panel's transport re-fires every push it receives. The deal transport listens to those events and resolves the pending action from the durable transcript rows:

| Pending action | Row that resolves it |
| --- | --- |
| `propose` | A new `deal-proposal` from the submitting player, or a `deal-counter` from that player if either side already had an open offer. |
| `counter` | A new `deal-counter` from the submitting player. |
| `accept` | A `deal-accept` and a `deal-enacted` row, both answering the proposal. |
| `reject`, `retract` | A `deal-reject` row answering the proposal, including the backend's idempotent re-push of an existing rejection. |
| Any action | A reported error status fails the pending action. |

For both actions that submit terms, the row ID must exceed the highest ID seen when the player sent the deal. The editor closes as soon as the player's row arrives, before the other leader replies.

The screen pumps `Game.ProcessConnectionMessages` at the top of every frame. The game core stops ticking under the leaderhead scene, and the conversation panel that would otherwise pump is queued below this popup and stops updating; without the pump, the rows that resolve the action never arrive. [Connection service](../civ5-dll/connection.md) covers that drain.

## The XML side

`VoxDeorumDealScreen.xml` copies the Vox Populi trade context under a unique context name and layers the wrapper's controls in:

| Control | What it adds |
| --- | --- |
| `VoxPromisePocketEntry`, `VoxPromiseTableEntry`, `VoxPromiseTargetEntry` | Three instances: a choosable promise, a promise on the table with its duration, and a cooperative-war target. |
| Four promise stacks | Promise rows nested in the native pocket and table panels, one pair per side. |
| Two cooperative-war target stacks | Target choosers in the native pocket panels, one per side. |
| `VoxFooterStack`, `VoxThirdAction` | The footer, including the third button that carries Reject, Retract, or Reset. |
| `VoxMessageFrame`, `VoxMessageInput`, `VoxMessagePlaceholder` | The one-line message attached to a proposal or counter. The editor strips the named-pipe delimiter from the outgoing copy so the native cursor stays in place while typing. |
| `VoxStatusFrame`, `VoxStatusText` | The single status line. |
| `VoxPendingCover` | A transparent full-screen box that swallows input while an action is pending. |

**Adding a control** means touching both files:

1. Declare it in the XML with an `ID`.
2. Render it from the Lua `refresh` path and recalculate the stack it sits in (`recalcPocket`, `recalcTable`, or the footer stack), since the native panels size themselves from their children.
3. Put user-facing strings in `Text/VoxDeorum_Text.xml` under a `TXT_KEY_VD_DEAL_*` key, with a tooltip key beside it, because the rows themselves are terse by design.

**Adding a deal term** reaches further:

1. Extend the canonical field list, the known-type tables, and the wire validator in `VoxDeorumDealUtils`.
2. Handle the term in `decodeItem` and `addItem` in the screen.
3. Add a display name in `itemNameKeys`.
4. Add a label in the diplomacy panel's `itemLabel`, so the term also reads correctly on a proposal card.

## Shared helpers

`UI/Shared/VoxDeorumDealUtils.lua` is the module both screens and both transports depend on. It defines the client side of `DealPayload v1` and enforces it for every consumer:

| Helper | Job |
| --- | --- |
| `ValidatePayload` (validation) | Checks the wire shape of a whole payload before anything reaches a game binding: known item and promise types, integer fields, and both endpoints belonging to the mounted pair. |
| `NormalizeItems`, `NormalizePromises` (normalization) | Keep only canonical fields, stamp the fixed live duration where the game defines one, add the missing twin for bilateral terms such as a defensive pact or a cooperative war, and sort by every discriminator. Two payloads that mean the same thing normalize identically. |
| `ItemFingerprint`, `SemanticFingerprint` (fingerprints) | Turn a normalized draft into a stable string, which is how the screen detects edits and scratch-deal clobbering. |
| `IsLegalCoopWarTarget` (legality) | Runs every native gate for a cooperative war (contact, validity for both principals, and neither already preparing) and reports the reason, so the screen can explain a disabled row. |
| `TryCall` (guarded bindings) | Invokes a method on an engine object without assuming it exists, which lets the module degrade cleanly instead of erroring on an older DLL. |
| `StripDelimiter` (text safety) | Removes named-pipe delimiters, including any formed when the surrounding text joins back together. |
| `FoldUnrenderablePunctuation` (text safety) | Rewrites punctuation the Civ 5 font atlases cannot draw (dashes, curly quotes, ellipses, fullwidth IME characters) into ASCII counterparts. The game draws nothing at all for a missing glyph. |

## The mock driver

`UI/Deals/VoxDeorumDealScreenMock.lua` is the offline sandbox, dormant until the mock drivers are selected. It replaces the transport with a delayed result, so an action completes or fails on a timer without any bridge traffic or native enactment.

Scenarios open through `LuaEvents.VoxDeorumOpenDealScreenMock`, the diplomacy panel's hidden mock buttons, or directly from FireTuner with `VoxDeorumDealMock.Open`. There are six scenarios: the three normal modes and three special cases:

| Scenario | What it exercises |
| --- | --- |
| `author` | An empty authoring table. |
| `incoming` | An incoming proposal. |
| `own` | The player's own proposal. |
| `error` | A delayed failure that leaves the mounted editor available, exercising the recovery path. |
| `unavailable` | Ordinary and promise terms that projection is guaranteed to remove, so the removal notice and forced Counter state can be seen. |
| `coop-war` | A symmetric cooperative-war proposal against the first fully legal third major target. The scenario does not open when no eligible civilization exists. |

Scenarios are built against the live game. For each candidate term the mock asks the native editor whether the item is possible, adds it to a cumulative scratch deal, and revalidates the whole deal, rebuilding from the already accepted terms when a candidate fails. A promise is chosen only when its guarded live getter reports no active commitment, with the structurally legal No Digging as fallback. The resulting base deal is legal in whatever game is running; `unavailable` then adds terms that projection is meant to drop.
