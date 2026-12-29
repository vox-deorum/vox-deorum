# Pull VP64 and VP32 into Vox Deorum

**Status: Active. Pull VP64 and Pull VP32 are on Upkeep under Upstream pulls.** The owner starts either action from the Sloth portal. Both check for new work before starting an agent. A routine update needs one worker and one independent result review. The owner decides changes to behavior that VD has customized. The command below prepares changes in an isolated worker copy.

```mermaid
flowchart TD
    A[Pull VP64 or Pull VP32] --> B{Upstream advanced?}
    B -->|No| C[Show Up to date]
    B -->|Yes| D[Worker integrates pinned range]
    D --> E{Choice about VD behavior?}
    E -->|Yes| F[One owner handoff]
    F --> D
    E -->|No| G[Verify affected areas]
    G --> H[Independent result review]
    H -->|Revise| D
    H -->|Approved| I[Land locally with checkpoint]
    I --> J[Optional Inbox report]
    D -.-> K[Separate PR candidates]
```

## Build order

| Work | Deliverable | Ready when |
| --- | --- | --- |
| 1. VD integration tooling | Implemented: two checkpoints and one preparation command, with local Git fixtures for both sources. | A second run skips the same range, including when VD already had part of a fix. |
| 2. Sloth workflow support | Done: sloth-4443 added manual preflight, serialized dispatch, the scoped DLL approval exception and configurable completion notices. | An unchanged branch starts no work. An approved integration lands locally. Ordinary DLL tickets still require owner approval. |
| 3. Connect and exercise both actions | Done: vd-2031 installed the shared `pull-vp` workflow, whose brief holds the instructions, and the preparation job; vd-2015 added the two VD source entries with their source policies and portal buttons. | Both paths were exercised against local fixture repositories before the buttons were enabled. |

The first two parts can proceed independently. Reuse Sloth's worker copies, question handoffs, lightweight result review, landing queue and parent gitlink update. Keep source policy in VD and workflow rules. No scheduler or changes to Git commit parentage are needed.

## Check before dispatch

A **checkpoint** is the last upstream commit whose changes have been accounted for, including any pieces already present or superseded. The tracked `civ5-dll/vd-upstreams.json` maps `vp64` and `vp32` to their full commit SHAs. These starting points were checked against the first-parent history through `cd24fc0b4`. The ring fixes are partial backports and do not advance either checkpoint.

| Action | Source | Starting checkpoint on VD revision `cd24fc0b4` |
| --- | --- | --- |
| Pull VP64 | [VP64](https://github.com/VoxPopuliTeam/VP64), `master` | `074d7654d`, second parent of `5979a21ff` |
| Pull VP32 | [Vox Populi](https://github.com/VoxPopuliTeam/Vox-Populi), `master` | `1301e9ec5`, incorporated by `0dbf39aeb` |

1. The owner clicks either button without writing a description. Compare the remote branch tip with the landed checkpoint. An exact match returns **Up to date** immediately, with no ticket, worker or Inbox item. A failed lookup reports the error.
2. Serialize the two actions. Repeated clicks should show the pending integration. When both are requested together, process VP64 first, then check VP32 against the updated VD tree. Let ordinary development continue.
3. For an advance, pin the source, old checkpoint and target SHA in the ticket. Verify the old revision is an ancestor of the target on that upstream. Stop on a missing or rewritten baseline. Later upstream commits belong to the next run.

## Try an incoming pull request

In the clean isolated Evaluate PR copy, save the request as `.tmp/request.json` and run `sloth run vd-prepare-pr --slot request=.tmp/request.json`. Use the master and PR head pins from selection time. Replace the placeholders with full lowercase commit SHAs:

```json
{
  "source": "vp32",
  "master": "<master SHA>",
  "pulls": [
    { "number": 123, "head": "<PR 123 SHA>" },
    { "number": 124, "head": "<PR 124 SHA>" }
  ]
}
```

Set `source` from the repository the PRs target:

| PRs opened against | `source` | Prepared in |
| --- | --- | --- |
| VoxPopuliTeam/Vox-Populi | `vp32` | `civ5-dll` |
| VoxPopuliTeam/VP64 | `vp64` | `civ5-dll` |
| vox-deorum/vox-deorum | `vd` | the VD root |

Keep the submitted order, dependencies first. `master` is the pinned base commit, which is on `main` for VD PRs. Sloth supplies a local bare repository in `SLOTH_INCOMING_REPO`. The helper checks each numbered `refs/incoming/<n>/base` and `head` against the pins, starting at 1. The prepared base branch tip (`refs/incoming/1/branch`) may have advanced but must still contain the pinned commit. Missing or mismatched history stops preparation without a GitHub fetch.

The helper applies only changes since the merge base with the pinned master and any earlier heads. It leaves HEAD, the index and both checkpoints alone. Exit 2 leaves conflicts for manual resolution and lists any remaining PRs. Exit 1 means preparation failed. Inspect the checkout before retrying in a clean copy.

After resolving a conflict, apply the remaining PRs manually in order. For each, run `git merge-base --all <head> <master> <earlier heads...>` with the pinned SHAs and apply only the diff from that base to the PR head. If Git lists several bases, combine their trees first with `git merge-tree --write-tree`, using the first output line as the tree even on conflicts.

### Verify a VD pull request

A VD PR can come from any fork, and the checks run its code with your user's access. Read the whole diff before running anything from it.

The helper does not apply a moved `civ5-dll` pointer and prints a warning instead. Bring in those DLL commits in `civ5-dll` yourself.

Verify what the PR touches, using the table under [Review and land](#review-and-land) and the [component tests](../../developers/testing.md#running-the-tests). For example, a change to a `vox-agents` provider needs its mock tests and a type check, with no DLL build or Duel.

### Verify a VP32 or VP64 pull request

Verify a changed candidate in this order. A change VD already has in full needs none of these.

1. Run `sloth run vd-downstream` after reconciliation and wait for the result. The [downstream check](../../../../vox-deorum-rl/docs/commands.md#check_downstreampy) updates the generated simulator copies and runs the matching checks. Build and test any other simulator edit yourself.
2. Build the candidate with `sloth run vd-build-release`.
3. Play the [complete Duel](../../developers/testing.md#complete-candidate-duel).

Submission runs the downstream check again on the proposal. Review the path inventory for inputs the Duel cannot exercise. Report those gaps even when play succeeds.

## Integrate once

Use the explicit upstream checkpoint as the three-way base, the worker's current VD tree as ours and the pinned upstream revision as theirs. Sloth lands a single-parent commit, so Git's common ancestor with upstream can predate an entire integration. Prepare the resulting file changes without moving the managed copy's HEAD. Keep existing restrictions on publishing and outbound PR scripts.

| Situation | Worker action |
| --- | --- |
| VP64 advanced | Integrate applicable changes across the tree. Preserve newer VP32 changes already incorporated in VD. |
| VP32 advanced | Take all applicable merged changes now. Prefer newer VP32 gameplay while retaining VP64's host, architecture and compatibility adaptations. |
| Both branches contain a fix | Compare the actual code. VP64 can take part of a VP32 PR. Apply only the missing behavior, even when commit IDs and comments differ. |
| Equivalent VD implementation | Prefer upstream code and naming. Remove redundant VD comments, temporary backports and obsolete documentation in the affected area. Retain attribution for surviving VD edits. |
| Mechanical conflict or ordinary upstream behavior change | Resolve independently. Check even a clean application for interactions with VD customizations. |
| A choice would change behavior VD deliberately modified | Finish independent work, then send one numbered question handoff with concrete effects, options and recommendations. Resume the same ticket after the answers. |

Start with [who owns what in an upstream merge](../../developers/civ5-dll/merge-ownership.md). It lists the files and regions where VD's version wins even after a clean merge, the checks for every pull, and the upstream changes left out so far. Add a row to its decision log for each new choice. Problems found but not fixed in the 0.1b10 pull are in the [merge review findings](merge-review-findings.md). Use the [VD differences](../../developers/civ5-dll/vp-differences.md), code history and current integration points to identify local intent. For example, an equivalent survivor cap can replace VD's fix immediately. A change that would remove victory bonuses from agent-negotiated peace deals needs an owner decision.

For a general fix, skip known duplicates and open a [linked PR ticket](../../developers/civ5-dll/upstream-contributions.md) with the problem, fix and proposed files. Slothest checks similar tickets and GitHub PRs before approving work. Continue integration without waiting.

### Worker command

Use Git 2.53 (the Windows worker version supports the explicit `merge-tree` base) and Node in the isolated VD worker copy. Start with a clean, initialized DLL checkout. Save the three values from preflight as `.tmp/upstream-request.json` in the VD root. For example, this request would verify the initialized VP32 checkpoint with no advance:

```json
{
  "source": "vp32",
  "previous": "1301e9ec563e6e325cbd6c7212a73aa18ac753ec",
  "target": "1301e9ec563e6e325cbd6c7212a73aa18ac753ec"
}
```

For an actual advance, `target` is the full pinned SHA supplied by preflight. Use `vp64` for VP64. Run from the VD root:

```powershell
node scripts/upstream/vp-pull.mjs .tmp/upstream-request.json
```

The command fetches only the selected repository's `master` into `FETCH_HEAD`, without adding a remote. It verifies the request against HEAD's checkpoint, checks that both objects are commits, checks ancestry and master membership, and prepares the pinned range even if master has advanced. It prints the incoming commits and paths and the proposed paths against VD HEAD. It uses Git's three-way merge with the explicit upstream base, then checks out the proposed tree using a disposable index. The real index and HEAD stay unchanged, and existing ignored files are protected from collisions.

| Exit status | Meaning and next step |
| --- | --- |
| 0 | Up to date, or a clean proposal. Inspect every incoming change, including cleanly merged ones. |
| 2 | Conflicts prepared. The output includes conflict paths, stage entries and messages. Inspect and reconcile the proposed files manually. |
| 1 | Preparation failed. Read the error, inspect the DLL status, and resolve the problem before preparing again. |

There is no live merge to continue or abort. Conflict markers are available for text conflicts, but Git may leave one version of a binary or delete/modify conflict in the worktree. Review the stage entries (1 is the explicit base, 2 is VD, 3 is upstream) and compare the versions with `git show <SHA>:<path>` in `civ5-dll` using the previous SHA, VD HEAD and pinned target. Compare `git diff <previous> <target>` with the proposal and local intent. Keep the request and output for review.

Use `git status --untracked-files=all` and `git diff` in `civ5-dll` to inspect the proposed changes. The command warns about newly added paths hidden by local ignore rules. Account for each addition, adding a narrow ignore exception if a required new file is hidden. Advance only the selected checkpoint after all changes have been reconciled, including when the whole range was already present. Leave the two checkpoint values unchanged on any incomplete range. Submit the complete unstaged proposal for review. If the managed base changes, prepare again against the refreshed copy.

Run the local fixture checks from the VD root:

```powershell
node --test scripts/tests/vp-pull.test.mjs
```

The fixtures use local histories and URL rewrites, without contacting upstream. They cover both pull orders, a repeated range, a pinned target behind master, conflicts, checkpoint-only advances and invalid requests, as well as safe checkout of new, deleted, ignored, binary and CRLF files.

### Sloth rule and activation inputs

The installed `vd-prepare-upstream` and `vd-prepare-pr` patterns in VD's `rules/resource-patterns.yaml` are the named routes to `node scripts/upstream/vp-pull.mjs`. Sloth bars direct `node scripts/upstream/` commands, and `--command` stays refused even with these patterns in place. Both patterns have one file slot, `request`, run directly with a 30 minute limit, and `reviewed_candidate: true` allows them only in a clean landed copy or a reviewed candidate. Both use the server user's access to write Git objects and `FETCH_HEAD`. Only checkpoint requests fetch from the fixed upstream URLs.

The `vd-prepare-upstream` pattern prepares only a checkpoint request and takes no `--pr` option:

```powershell
sloth run vd-prepare-upstream --slot request=.tmp/upstream-request.json
```

The `vd-prepare-pr` pattern passes `--pr {request}` and prepares the incoming PR request above:

```powershell
sloth run vd-prepare-pr --slot request=.tmp/request.json
```

Wait for the job result before examining or resolving files. The installed `pull-vp` workflow in VD's `rules/workflows/pull-vp.yaml` is shared by both sources. Its brief holds the worker steps: prepare the pinned range, inspect every incoming hunk, reconcile only affected code, route decisions about customized VD behavior to the owner, advance only the selected checkpoint, verify what changed with the named check patterns and open linked upstream candidates, then open the Abstract with the completion report. One independent result review follows. Keep `vp-diff`, `vp-pr` and `update:dll` for their existing outbound contribution and release-pin purposes.

## Review and land

Update only the selected checkpoint in the same proposed DLL change as the integration. If all incoming changes were already present, submit the checkpoint alone with supporting evidence. Every advance receives independent result review, including clean and checkpoint-only updates. The reviewer checks the range, adaptations, owner decisions and verification evidence.

| Affected area | Verification |
| --- | --- |
| Documentation or checkpoint only | Inspect the diff and evidence for the range. |
| Native gameplay | [Build the DLL](../../developers/civ5-dll/building.md). |
| Extracted tactical logic | Inspect the affected rules and inputs. The [downstream check](../../../../vox-deorum-rl/docs/commands.md#check_downstreampy) runs at submission, and its result and job note are the simulator evidence at review. |
| Simulator edits the downstream check does not cover | Build the affected targets and run their tests. |
| Server or connection | Build and run the [isolated headless check](../../developers/testing.md#isolated-windows-headless-checks). |
| Desktop integration | Run relevant builds and automated checks. List any remaining manual checks. |

Record the manual checks you ran. For a pull, run `sloth run vd-downstream` yourself only when you need evidence or updated generated copies before testing.

Apply the DLL approval exception only to these preflight-created workflows after result review and resolution of owner questions. Preserve other protected paths and explicit approval holds. If concurrent work invalidates the result, refresh the integration and repeat affected checks and review. Failed or abandoned work leaves the landed checkpoint intact.

Land locally. Do not push, publish a release, deploy to a game or submit a PR. Record the range, notable changes, VD differences removed or retained, decisions, checks and candidate links in the completed ticket. By default, show a dismissible Inbox report linked to it. The `report` setting for each source in VD's `rules/upstream-pulls.yaml` turns the Inbox report on or off. Dismissal has no effect on landing.

## Acceptance examples

- Click twice with an unchanged tip: no tickets. Click twice during one update: one integration.
- Pull VP32 after VP64 took half a fix. Verify the missing half lands once and the VP64 adaptation survives. Repeat with the order reversed.
- Resolve a naming conflict without owner input. Route a conflicting agent deal rule to the owner. Both outcomes still require review.
- Exercise a checkpoint-only advance, a failed check and a concurrent edit that invalidates review. Confirm only approved results advance the checkpoint.
- Turn off a source's `report` setting and confirm the landed result remains readable. Confirm an ordinary DLL ticket still waits for approval.
