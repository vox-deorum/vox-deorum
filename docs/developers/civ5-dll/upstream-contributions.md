# civ5-dll: Upstream contributions

When you find a general fix during VD work, describe the problem and fix on a linked Sloth PR ticket. Include enough evidence to reproduce it after your scratch files disappear. Continue the local ticket immediately, including any [inbound integration](../../plans/vp64/upstream-integration.md). Neither ticket waits for the other.

## Propose one fix

Before opening a ticket, check the upstream code and any open VD PR tickets and GitHub PRs you can access. For shared fixes, check VP32 before proposing a second port to VP64. If you find an equivalent fix, link it on the local ticket and skip the proposal.

Replace the example source ID with your ticket. Repeat `--path` for each file the fix needs upstream. Include the registered repository folder `vox-deorum/` even when running inside it. These hypothetical examples illustrate the two routes:

```powershell
sloth open ticket "A unit can select a dead target. Skip dead candidates during selection." --workflow pr --from vd-401 --title "Skip dead unit targets" --path vox-deorum/civ5-dll/CvGameCoreDLL_Expansion2/CvUnit.cpp
sloth open ticket "A wrapped write can lose its tail. Copy the remaining bytes at the start of the ring." --workflow pr --from vd-402 --title "Preserve wrapped IPC writes" --path vox-deorum/civ5-dll/64bit/ipc/src/ring.cpp
```

VD's `rules/workflows/pr.yaml` takes the first matching route per proposed file. Specific exceptions come first, then `vox-deorum/civ5-dll/64bit/` goes to VP64 (VoxPopuliTeam/VP64, master) and remaining `vox-deorum/civ5-dll/` files to VP32 (VoxPopuliTeam/Vox-Populi, master). Other paths have no default.

Split independent fixes. For one mixed fix or VP64-only code outside `64bit/`, explain the choice, for example `--recommend VP64 --reason "Both files implement the 64-bit host interface"`.

## Check for duplicates and approve

Before approving the destination and start, Slothest checks **Similar upstream PRs** on the proposal's portal page. It matches open VD PR tickets by title or proposed path and GitHub PRs by title. Slothest inspects the linked changes to confirm a match. An unavailable or limited search can miss duplicates.

Slothest approves publication after independent review. For changes to a published PR, Slothest selects **Request revision** in the portal or asks the aide to run `sloth open ticket --revise-pr <published-ticket-ID> --file <feedback>`. Revisions retain the destination and both approvals.

## Port and validate

Work only in Sloth's upstream copy. Leave VD on `vox-deorum-vp64` and preserve its gitlink, human edits and staging. Sloth handles branches, remotes and publication.

- Check the upstream base for an equivalent fix. Port only the necessary hunks. Exclude VD markers, `MOD_IPC_CHANNEL`, VD connection code and unrelated dependencies.
- Preserve saves, existing callers and Lua behavior. Keep cost-free additive APIs unconditional. Use a default-off CustomMods option for optional features needing a switch. Ordinary fixes need none.
- Inspect the full delta and untracked files for VD residue and run `git diff --check`. Follow the target's build and test instructions. For VP32 C++ with the Clang SDK script, run from the upstream root:

```powershell
$env:Path = "$(Get-Location);$env:Path"
python build_vp_clang_sdk.py --config debug
```

Test the affected behavior where possible. Report checks, missing tools, unexplained warnings and outstanding game checks separately from the PR draft. Lead the draft with the visible effect and reason, then summarize the implementation. Keep VD internals out of it.

Outside Sloth, see [manual VP32 preparation](../../../.agents/skills/upstream-pr/SKILL.md#manual-vp32-preparation-outside-sloth).
