# Give strategists every technology, policy and ideology choice

## Desired outcome

A civilization with a strategist has its technologies, policies, ideology and tenets chosen by that strategist. The game's own AI chooses for it only when the strategist was given a full turn to answer and did not.

When this plan is done, all of the following hold for a seat with a strategist:

1. **The ideology is the strategist's choice.** It chooses by picking its first tenet, in one `set-policy` call. The game adopts that tenet's ideology and spends the free tenet on that tenet. The game AI picks neither.
2. **The choice is offered ahead of time.** A predictor lists the first tenets a few turns before the ideology unlocks, so in normal play the pick is already stored when the choice comes due and nothing is delayed.
3. **No choice is taken before the strategist has seen it.** If a technology, policy, tenet or ideology comes due with nothing queued, the game waits one turn and the strategist is asked that turn. This also covers the turns the predictor misses.
4. **Teams stay on one ideology.** A vassal or teammate is offered only the tenets of the ideology its master or teammate already has.
5. **The choices cost little attention.** The strategist uses the tools it already has, sees ideology options only near the unlock, and makes one pick for ideology and first tenet together.
6. **Everyone else plays as before.** Civilizations without a strategist, and `none-strategist` seats, see no change in timing or choices.

The game AI still chooses for a strategist in one case only: the one-turn wait has passed and the strategist has queued nothing. A strategist that fails to answer loses that choice.

Today none of the first four hold. The game AI picks the ideology and its free tenet at the start of a turn, before the strategist knows the choice exists, and it picks a technology or policy the moment one is due and nothing is queued.

## What a strategist sees

Nothing changes in how a strategist acts: it reads `get-options` and calls `set-research` or `set-policy`.

### The normal path

| Choice | When the strategist sees it | What the strategist does | What the game does |
| --- | --- | --- | --- |
| Next technology | Every turn, as today. | Keeps one technology queued with `set-research`. | Starts it when the current one finishes. |
| Next policy or tenet | Every turn, as today. | Keeps one queued with `set-policy`. | Adopts it when culture or a free pick allows. |
| First ideology | From a few turns before the unlock. The **predictor** in the options script opens the list when the player is in the prerequisite era and within 2 policies, or within 1 factory, of the unlock. | Picks one level 1 tenet, listed as a first tenet, with `set-policy`. | When the choice comes due, adopts that tenet's ideology and spends the free tenet on the picked tenet. |
| First ideology, when a teammate or the master already has one | Same predictor. Only that ideology's level 1 tenets are listed. | Picks its first tenet from that list. | Adopts the shared ideology with the picked tenet. |

One example, for a civilization that will reach its ideology on turn 230:

| Turn | What happens |
| --- | --- |
| 227 | The player is one policy short of the unlock, so the predictor opens the list. `get-options` shows the first tenets, and its `Ideology` block shows `Current: None`, `FirstTenet: None`. |
| 228 | The strategist calls `set-policy` with the Order tenet it wants. The `Ideology` block now shows that tenet and the rationale. The queued normal policy is untouched. |
| 230 | At the start of the turn the game adopts Order and spends the free tenet on the picked tenet. |
| 231 onward | Order's remaining tenets appear beside normal policies, as they do today, and go through the normal policy queue. |

### The one-turn wait

The wait covers what the normal path misses: the predictor did not open the list in time, or the strategist left a queue empty.

| Case | What the game does |
| --- | --- |
| A choice is due and the strategist has queued nothing | Waits one turn. The seat is made to decide that turn, even if its pacing would skip it, and sees the options. |
| The strategist answers during that turn | Uses its pick at the start of the next turn. |
| The strategist still has not answered | The game AI picks, as it does today. |

Example: the predictor misses, and the ideology comes due on turn 230 with no first tenet stored. The game waits. The strategist sees the first tenets during turn 230 and picks one. The game adopts it at the start of turn 231.

The prompt tells strategists to keep one technology and one policy queued at all times. A strategist that does so never meets the wait for those.

## Decisions

These were settled with the owner before this plan was written.

| Topic | Decision |
| --- | --- |
| Which players are affected | Only players carrying a **strategist mark** in the DLL. Every Vox Agents seat is marked except `none-strategist`, which stays the baseline for the unmodified game AI. Players without a seat behave exactly as before. |
| Life of the mark | Not saved. Vox Agents sets it when a seat starts, sets it again after a DLL reconnect or whenever the game reports the seat as unmarked (a reload), and clears it when the session stops. It has no effect while the bridge connection is down. |
| Length of the wait | One turn, for research, policy and ideology alike. After that the game AI picks. A strategist that fails to answer loses the choice. |
| Empty queue | Always means "wait one turn, then the game AI picks". There is no explicit "let the game AI decide" answer. |
| Ideology choice | Made by picking one level 1 tenet. There are no ideology-name options. |
| Teammates and vassals | The first-tenet list is limited to the ideology of the master, or of a teammate that already has one. |
| When first tenets are listed | From a few turns before the unlock, decided by a small predictor in the Lua options script. The one-turn wait covers any case the predictor misses. |
| Null strategist | Picks a first tenet at random like any other policy option. |
| Human panel | First tenets are more entries in the single policy list. A person stages one policy or one first tenet per turn. |
| Save format | The first-tenet pick is saved. Existing saves load with an empty first-tenet slot. |
| Custom flavors | Unchanged. They are a separate mechanism that other mods can use, and they do not depend on the mark. |

## How it works today

- **Research.** `CvPlayerAI::AI_chooseResearch` picks the next technology. It is called from `CvPlayer::doResearch` each turn while research is empty, from `CvTeam::setHasTech` the moment a technology completes, and from `CvGame::setAIAutoPlay`. It first tries a teammate's research and a Lua override, then `CvTechAI::ChooseNextTech`, which uses the queued technology (`m_iNextResearch`) if it is still valid and otherwise picks by weight. Science earned while nothing is being researched goes to overflow and is spent on the next technology.
- **Policy.** `CvPlayerPolicies::DoPolicyAI` loops while the player has enough culture, a free policy, or a free tenet. Each pass calls `CvPolicyAI::ChooseNextPolicy`, which takes the queued pick (`m_iNextPolicy`), clears the slot, and only then checks the pick. An invalid pick is lost without notice.
- **Policies and tenets share one list.** With no free tenet pending, `ChooseNextPolicy` weighs normal policies, adoptable tenets and new branches together and picks by weight. With a free tenet pending it weighs tenets only.
- **Ideology.** `CvPolicyAI::DoChooseIdeology` runs when `IsTimeToChooseIdeology()` is true and the player has no ideology. It has two call sites: `CvPlayerAI::AI_ChoosePolicy` at the start of a turn, and `CvPlayer::processPolicies` whenever any policy is adopted. Its rules run in this order:
  1. the vassal rule: take the master's ideology and return
  2. the team-leader rule: take the leader's ideology if a happiness check passes, and return
  3. scoring over every branch flagged `IsPurchaseByLevel`
  4. an adoption tail on the scoring path only: `SetPolicyBranchUnlocked`, `LogBranchChoice`, the great person trait grant, and the `PlayerAdoptPolicyBranch` Lua hook
- **Free tenets.** `SetPolicyBranchUnlocked` grants free tenets on adoption. Vox Populi data gives every adopter 1, plus trait extras. `DoPolicyAI` spends them in the same step.
- **Human players.** A human seat goes through `CvPlayer::ChooseIdeology` and the game's own popup, and never reaches `DoChooseIdeology`. This plan does not change that path.
- **Who has a strategist.** The DLL cannot tell. Vox Agents creates one `VoxPlayer` per configured seat in `StrategistSession.handleGameSwitched`, and nothing marks the seat in the game. A same-game reload keeps the same `VoxPlayer` objects, and a reload to a later turn is not detected at all.
- **Pacing.** A seat does not decide every turn. `VoxPlayer.execute` skips the strategist unless the turn is scheduled (`isScheduledDecision`) or an interruption strategy fires (`shouldInterruptDecision` in `strategist/pacing/policy.ts`).
- **What the strategist sees.** `get-player-options.lua` collects policies and branches from `GetPossiblePolicies(true)`. `get-options` labels them `(Continuing X Branch)`, `(Level N Tenet of Ideology X)` or `(New Branch)`. `set-policy` validates against the same list, so a tenet of an ideology the player does not have is rejected.

## Stage 0: save the first-tenet slot

Reserve the first-tenet slot in the DLL before adding the strategist functions. Save format version 1 writes `CvPolicyAI::m_iFirstTenet` after `m_iNextPolicy`. When loading a version 0 save, the DLL sets the slot to `NO_POLICY` without reading any extra bytes. The slot starts empty in new games as well.

Check this stage on its own: load a save from the prior DLL, save it again, then reload the new save. The existing policy queue should survive both loads. Saves written with version 1 require a DLL that supports version 1.

## Stage 1: the strategist mark

After this stage the DLL knows which players have a strategist. Nothing uses the mark yet, so game behavior is unchanged.

### DLL (`civ5-dll/CvGameCoreDLL_Expansion2/`)

Mark every edit outside `CvConnectionService` with `// Vox Deorum:`.

- `CvConnectionService`: add a public connection counter that goes up by one each time a client connects, and a public query for whether a client is connected. The pipe thread writes them and the game thread reads them, so update the counter with an interlocked increment and keep the connected state `volatile`, as `m_bClientConnected` is today.
- `CvPlayerAI`: add an unsaved mark that stores the connection counter value at the time it was set, or a cleared value. Reset it in `AI_reset`, like `m_bInPolicyChoice`. `CvPlayerAI::Serialize` is empty, so nothing is saved.
- Add `SetVoxStrategist(bool)` and `IsVoxStrategist()`. The query is true only when `MOD_IPC_CHANNEL` is on, a client is connected, and the stored counter value equals the current one. A mark therefore stops counting when the connection drops, and a reconnect does not revive it. The setter runs wherever the existing Lua setters such as `SetNextPolicy` run, and needs no extra locking: it writes one integer.
- `Lua/CvLuaPlayer`: bind `SetVoxStrategist` and `IsVoxStrategist` next to `SetNextPolicy`.

### MCP server (`mcp-server/`)

- Add an action tool `set-strategist` in `src/tools/actions/`, modeled on `pause-game`, and register it in `src/tools/index.ts`. It takes `PlayerID` and `Active` and calls the Lua setter.
- `lua/get-player-options.lua` and the `PlayerOptions` getter: report `IsStrategist` from `player:IsVoxStrategist()`, so a seat can see when the game has lost its mark. This is a live value and is not stored as a column.

### Vox Agents (`vox-agents/`)

- `src/strategist/seats/vox-player.ts`: add a method that sends the mark for the seat. A `none-strategist` seat never sends it.
  - Call it at the top of `execute()`, beside the existing `strategist-<playerID>` metadata write, and wait for it before the first turn runs.
  - Call it again on any turn where the refreshed options report `IsStrategist` as false. This covers every reload, including one to a later turn, without a write on ordinary turns.
- `src/strategist/session/strategist-session.ts`:
  - In `handleDLLConnected`, re-send the mark for every active player.
  - On session shutdown, send `Active: false` for every active player, as a best effort. Seats aborted by a game switch do not clear their mark, because the new seat for the same player may already have set it.

## Stage 2: the one-turn wait

After this stage a marked player with nothing queued gets one turn before the game AI picks.

### The rule

For each kind of choice (research, policy, ideology) the DLL keeps one unsaved **wait turn** per player on `CvPlayerAI`, reset in `AI_reset`.

| When the game AI is about to pick and nothing usable is queued | Result |
| --- | --- |
| The player is not marked | The game AI picks, as today. |
| Marked, no wait turn recorded | Record the current turn and skip the pick. |
| Marked, wait turn equals the current turn | Skip the pick. This covers repeated triggers in one turn. |
| Marked, wait turn is earlier | The game AI picks. |

The wait turn is cleared whenever a pick of that kind is made, by the queue or by the game AI. Put the rule in one helper so the call sites share it.

"Usable" means the queued pick would pass the same check the chooser applies. A queued pick that has become invalid counts as nothing queued, so it starts the wait instead of handing the choice to the game AI at once.

### DLL call sites

- **Research.** In `CvPlayerAI::AI_chooseResearch`, after the teammate and Lua override checks and before `ChooseNextTech`: apply the rule when `m_iNextResearch` is empty or can no longer be researched. Placing it here covers all three callers, including the completion path in `CvTeam::setHasTech`. Skipping leaves the current research empty, so `doResearch` asks again next turn and the turn's science goes to overflow. Free technology awards do not go through this function and are not delayed.
- **Policy.** In `CvPlayerPolicies::DoPolicyAI`, inside the loop before each `ChooseNextPolicy` call: apply the rule and leave the loop on a skip. The gate belongs here because `CvGame` also calls `DoPolicyAI` directly, and because the Lua binding `GetPossiblePolicies` calls `ChooseNextPolicy` only to list options.
- **A queued pick that does not fit a free tenet.** In the forced-pick block of `ChooseNextPolicy`: when a free tenet is pending and the queued pick is a branch or a normal policy the player cannot afford, leave the pick in its slot. `DoPolicyAI` treats that case as nothing queued for the free tenet and applies the rule. This also stops the silent loss of a queued policy on the ideology adoption turn.
- **Ideology.** Apply the rule at both call sites of `DoChooseIdeology` (`AI_ChoosePolicy` and `processPolicies`), around the whole block, so the adoption free technology in `AI_ChoosePolicy` is delayed together with the adoption. In this stage "nothing queued" is always true for ideology. Stage 3 adds the slot.
- **No second wait after an ideology fallback.** When the ideology wait has expired and the game AI chooses the ideology, it also spends the first free tenet in the same step, as it does today. The policy rule does not start a new wait for that tenet.
- **Lua.** Bind `GetStrategistWaits()` on the player. It returns which of the three kinds are waiting this turn.

### MCP server and Vox Agents

- `mcp-server/lua/get-player-options.lua` and the `PlayerOptions` getter: report the waiting kinds as a live `Waiting` value, and pass it through `get-options`.
- `vox-agents/src/strategist/seats/vox-player.ts`: a waiting choice forces a decision on that turn, whatever the pacing cadence, interruption strategy or triage says. Without this the wait would often expire on a turn the seat skipped.
- `vox-agents/prompts/shared/goals.md`: rewrite the `set-research` and `set-policy` bullets. They should say to keep one technology and one policy queued, and that with nothing queued the game waits one turn and then picks on its own.
- `vox-agents/prompts/evaluator-strategist.md`: adjust the line about the next technology and policy the same way.
- `null-strategist.ts`, `evaluator-questions.ts` and `human-strategist.ts` need no change in this stage. The null strategist already queues a random pick whenever nothing is queued.

## Stage 3: ideology by first tenet

After this stage a strategist chooses its ideology.

### DLL

- **Slot.** Add `SetFirstTenet` and `GetFirstTenet` for the slot saved by Stage 0.
- **Valid first tenets.** Add `GetPossibleFirstTenets(pPlayer, out)` on `CvPolicyAI`. It must not go through `ChooseNextPolicy`.

  | Case | Result |
  | --- | --- |
  | Minor civilization, or the player already has an ideology | Empty. |
  | The master has an ideology | Level 1 tenets of that ideology. |
  | A teammate has an ideology (the team leader first) | Level 1 tenets of that ideology. |
  | Otherwise | Level 1 tenets of every `IsPurchaseByLevel` branch that passes `CanAdoptIdeology`. |

- **Adoption.** Move the adoption tail of `DoChooseIdeology` into a private `AdoptIdeology(pPlayer, eBranch)` and call it from the scoring path. At the top of `DoChooseIdeology`, before the vassal rule: if `m_iFirstTenet` is set and is in `GetPossibleFirstTenets`, call `AdoptIdeology` with the tenet's branch and return. The slot stays set. A pick that is no longer valid is cleared and the existing rules run unchanged. The vassal and team-leader blocks keep their own direct adoption, so their behavior without a pick stays the same.
- **Spending the first tenet.** In the forced-pick block of `ChooseNextPolicy`, check `m_iFirstTenet` before `m_iNextPolicy`:

  | State of the first tenet | Result |
  | --- | --- |
  | The player has no ideology yet | Leave it alone. |
  | The player's ideology is the tenet's branch and the tenet can be adopted | Clear the slot and return the tenet. With a free tenet pending, which is the normal case, `DoPolicyAI` spends it on this tenet in the same step as the adoption. |
  | Same branch, but the tenet cannot be adopted yet (no free tenet and too little culture) | Keep it for a later pass. |
  | The player's ideology is a different branch | Clear the slot. |

  This keeps one purchase path, keeps the pick until it is bought, and never touches the queued normal policy.
- **A saved pick is honored without the mark.** The mark only controls the wait. A first tenet stored in a save is used after a reload even if the seat has not run yet.
- **Wait.** The ideology rule from Stage 2 now treats a first tenet that is still in `GetPossibleFirstTenets` as queued. A pick that went stale, for example because the master adopted another ideology, is cleared and starts the wait like an empty slot.
- **Lua bindings.** Add `GetPossibleFirstTenets()` (a table of policy IDs), `SetFirstTenet(policyID)` and `GetFirstTenet()` to `Lua/CvLuaPlayer`. Add `IsTimeToChooseIdeology()` if the player binding does not already expose it.

### MCP server

- **`lua/get-player-options.lua`.** Add `FirstTenet = player:GetFirstTenet()` and `Ideology = player:GetLateGamePolicyTree()`. Add `FirstTenets`, which is `player:GetPossibleFirstTenets()` while the window is open and empty otherwise. The window is open when the player has no ideology and any of these holds:
  - `IsTimeToChooseIdeology()` is true
  - the player is in the prerequisite era (`IDEOLOGY_PREREQ_ERA`) and within 2 policies of `IDEOLOGY_UNLOCK_NUM_POLICIES_NEEDED`
  - the player is within 1 building of its ideology trigger building count (factories)
- **Schema (`src/knowledge/schema/`).**
  - Add `FirstTenets` (JSON list), `FirstTenet` and `Ideology` to `PlayerOptions` in `timed.ts` and to the table creation in `setup.ts`.
  - Resumed games reuse their database. Turn the existing `ensureCityUnhappinessSourcesColumn` into a small general helper that adds missing columns, and use it for both tables.
  - Add a mutable-knowledge table `IdeologyChanges` with `Tenet` and `Rationale`, created like `ResearchChanges`, and declare it in `KnowledgeDatabase` in `base.ts`.
- **`src/knowledge/getters/player-options.ts`.** Map `FirstTenets` and `FirstTenet` through `PolicyID` names and `Ideology` through `BranchType` names.
- **`src/tools/knowledge/get-options.ts`.**
  - Append each first tenet to `Options.Policies` with the key `<Tenet> (First Tenet of Ideology <Branch>)`. The help text comes from the existing `getPolicy` summaries, since a tenet is a policy.
  - Add a top-level `Ideology` block and extend `outputSchema`:

    | Field | Shown | Meaning |
    | --- | --- | --- |
    | `Current` | Once the window has opened | The adopted ideology, or `None`. |
    | `FirstTenet` | Only before adoption | The stored pick from the game's slot, or `None`. |
    | `Rationale` | Only with a stored pick | The reason from `IdeologyChanges`, shown only when that row names the same tenet as the game's slot. After a reload the two can differ, and the game's slot wins. |

  - Leave `Policy.Next` and its rationale logic unchanged.
- **`src/tools/actions/set-policy.ts`.**
  - In the Lua script, before the existing `GetPossiblePolicies` check: if the player has no ideology and the resolved policy is in `GetPossibleFirstTenets()`, call `SetFirstTenet` and return the previous first tenet. The normal slot is not touched.
  - Note whether the submitted name carried the first-tenet suffix before the suffix is stripped. If it did and the player already has an ideology, reject the call instead of queuing the tenet in the normal slot. This guards against a submission built from stale options.
  - A first-tenet pick writes `IdeologyChanges` instead of `PolicyChanges`, and pushes an action whose summary shows the previous and new first tenet. Extend `SetPolicyResultSchema` for the new fields.
  - `None` keeps its meaning and clears only the normal slot. To change a first tenet, pick another one.
  - Update the tool description: a first tenet decides the ideology and is held apart from the next policy.

### Vox Agents

- `prompts/shared/goals.md`: add one bullet. Options marked "First Tenet" choose the ideology, the pick is adopted when the ideology unlocks, and it does not replace the queued policy.
- `src/strategist/agents/null-strategist.ts`: make two independent random picks. The normal pick draws from the options that are not first tenets when `Policy.Next` is empty. The first-tenet pick draws from the first-tenet options when `Ideology.FirstTenet` is empty. Without the split, a first tenet drawn for the normal pick would leave the normal queue empty turn after turn.
- `src/strategist/evaluator/evaluator-questions.ts`: ask a separate first-tenet question while first tenets are listed, and leave them out of the policy question. Compare its answer with `Ideology.FirstTenet`, so an unchanged pick is not re-sent.

### Human panel (`civ5-mod/UI/HumanControl/VoxDeorumHumanPanel.lua`)

- Recognize the `(First Tenet of Ideology X)` suffix so these entries are grouped together by ideology instead of sorting with continuing policies. Their icons already resolve, because tenets are in the policy lookup.
- Mark the entry matching `Ideology.FirstTenet` as the stored first tenet, and compare a staged first tenet with it (not with `Policy.Next`) in the change summary. Staging stays single-select and the `HumanDecision` payload is unchanged.

## Documentation

Update these pages with the stage that changes their subject, rewriting the affected sections.

| Page | Change |
| --- | --- |
| `mcp-server/docs/influence/forced-choices.md` | The one-turn wait for `set-research` and `set-policy`, a first-tenet section, and that a queued policy survives a pending free tenet. |
| `mcp-server/docs/tactical-ai-influence.md` | The impact rows for research and policy. |
| `mcp-server/docs/tools.md` | The `set-strategist` tool and the changed `set-policy` behavior. |
| `mcp-server/AGENTS.md` | The statement that the knowledge database has no migrations. |
| `docs/developers/mcp-server/influence.md` | The forced-choices summary. |
| `docs/developers/vox-agents/agents/strategists/overview.md` | Which seats carry the mark, and `none-strategist` as the unmarked baseline. |
| `docs/developers/vox-agents/agents/strategists/game-session.md` and `player-loop.md` | When the mark is set, re-sent and cleared. |
| `docs/developers/vox-agents/agents/strategists/human-control.md` | First tenets in the policy list. |

## Risks

- **A reload leaves one unguarded turn.** The mark is lost on load and returns on the seat's next turn, when the options report it missing. A choice that comes due before then with an empty queue goes to the game AI at once.
- **A choice that comes due late in a turn can expire unseen.** The seat runs when its player finishes a turn. A choice that first comes due after that, for example a free policy granted during another player's turn, can pass its one turn before the seat runs again.
- **A crashed Vox Agents process cannot clear its marks.** They stay in effect until the bridge connection drops. The cost is one turn of delay per pick.
- **The wait delays seats that leave their queue empty.** Each technology and policy then lands one turn late. The evaluator and human seats can do this. The prompt change is the mitigation.
- **Results shift from earlier runs.** Strategists and the null strategist now choose ideologies, and the null strategist's choice is random. `none-strategist` is unchanged.
- **The first tenet beats the team-leader happiness check.** The list is limited to the teammate's ideology, so the pick always follows the team, even where the game AI would have refused for happiness reasons.
- **Vassal and teammate adoptions through a pick run the full adoption tail.** They fire the great person grant and the `PlayerAdoptPolicyBranch` hook, which the direct vassal and team-leader paths skip.
- **The predictor assumes Vox Populi triggers.** A mod with other unlock rules may open the list late. The one-turn wait still gives the strategist the choice.
- **`DoChooseIdeology` can fire mid-turn.** `processPolicies` calls it after any adoption, so a pick can be used, or the wait can start, outside the start of the turn. The rule handles both.

## Verification

- Run `npm run build:all` and `npm run test:all` from the repository root after each stage.
- Vitest, with controlled inputs:
  - `mcp-server/tests/mock/actions/`: `set-strategist` sends the mark for the given player and value.
  - `mcp-server/tests/mock/actions/set-policy.test.ts`: a first tenet calls `SetFirstTenet`, writes `IdeologyChanges` and leaves `PolicyChanges` alone; a tenet outside the valid list is rejected; a normal policy still uses `SetNextPolicy`; `None` leaves the first tenet alone.
  - `mcp-server/tests/mock/knowledge/getters/player-options.test.ts`: the three new fields map to names.
  - `mcp-server/tests/mock/knowledge/get-options.test.ts`: first tenets carry their label and help; the `Ideology` block before a pick, after a pick, and after adoption; a queued policy and a first tenet both appear.
  - A schema test beside the existing one in `city-information.test.ts`: a database with the old `PlayerOptions` columns gains the new ones.
  - `vox-agents/tests/mock/strategist/`: a seat sends the mark at start, after a DLL reconnect, and when the options report it missing; the session clears marks on shutdown; a `none-strategist` seat never sends the mark. A waiting choice forces a decision on a turn pacing would skip. The null strategist fills both slots independently. The evaluator does not re-send an unchanged first tenet.
- Build and deploy the DLL with `build-and-copy.bat`, then check in a late Industrial save with the Lua console or FireTuner:
  - Without the mark, research, policy and ideology picks happen on the same turn as before.
  - With the mark and empty queues, each pick happens one turn later, including the technology pick when a technology completes, and the science from the skipped turn is not lost.
  - With the mark and a queued technology that has become unavailable, the game waits one turn.
  - A first tenet whose ideology is no longer allowed (the master adopted another one) is cleared, and the game waits one turn before the vassal rule applies.
  - `GetPossibleFirstTenets()` lists level 1 tenets of all three ideologies, and of one ideology for a vassal or teammate.
  - After `SetFirstTenet`, ending turns until the unlock adopts that tenet's ideology and the tenet itself.
  - With a normal policy queued and too little culture to buy it, `GetNextPolicy()` still returns it after the adoption.
  - After reloading the save, `IsVoxStrategist()` is false until the seat runs again, and `GetFirstTenet()` still returns the pick.
- After a real game, check telemetry with read-only queries: first tenets appear in `get-options` before the unlock, a `set-policy` call with a first tenet precedes the adoption, and the adopted ideology matches it.

## Out of scope

- Ideology switching, which stays with `DoConsiderIdeologySwitch`.
- Real human players, who keep the game's own ideology popup.
- Custom flavors and their 10-turn expiry.
- Choosing more than one tenet ahead of the unlock. A civilization whose trait grants extra free tenets picks the others through the normal policy queue, under the one-turn wait.
