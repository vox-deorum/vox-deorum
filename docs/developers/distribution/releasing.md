# Releasing

A Vox Deorum release is a single Windows installer that bundles everything a player needs: the three compiled services, a portable Node.js runtime, the pre-built game DLL, and the mod. Installing is a wizard, not a build.

Releases are made by a GitHub Actions workflow, not by hand. This page explains what that workflow does, where the version lives, how release notes are written, and how to build an installer locally when you need one. For the short version, jump to [Checklist for a release](#checklist-for-a-release).

## The release workflow

`.github/workflows/release.yml` (named **Release Version**) is the canonical path. It only runs on manual dispatch, usually through `npm run release` (see [Release notes](#release-notes)), and it takes three inputs:

| Input | Meaning |
| --- | --- |
| `version_type` | `patch`, `minor`, `major`, or `none`. Chooses how `version.json` is bumped. |
| `dry_run` | When true, the job builds and verifies the installer but makes no commit, tag, or release. |
| `release_notes` | Optional Markdown used as the release message. When empty, the last commit message is used instead. |

The job runs on `windows-2022` and checks out the repository and its submodules. From there it:

1. **Bumps the version** in `version.json`, then updates `release.txt`, the `MyAppVersion` define in `scripts/installer.iss`, and the version line in `README.md`.
2. **Commits the version updates** locally as `Release v<version>`, without pushing yet.
3. **Installs Inno Setup 6** and runs `scripts/packaging/build-installer.cmd`, then verifies that `scripts/dist/VoxDeorum-<version>.exe` exists. A missing installer fails the run before anything is published.
4. **Pushes the commit to `main`**, creates an annotated tag `v<version>`, and pushes it.
5. **Publishes the GitHub release** with the installer attached.

Because step 4 pushes straight to `main`, run the workflow from a `main` that is already in the state you want to ship.

### What ends up in the release body

The workflow picks one release message and uses it for both the tag annotation and the GitHub release body. A fixed template wraps it, linking the CivFanatics forum thread, naming the installer file, and linking the commit history. A dry run prints the chosen message in its summary.

The message is the `release_notes` input when one is given. Otherwise the workflow falls back to the last non-merge commit already on `main` when you dispatch the run, read before the workflow makes its own `Release v<version>` commit. Tags from before this fallback existed are annotated exactly `Release v<version>`.

### The pre-built DLL

The installer and source setup share `scripts/dll-release-info.json`. It pins the full `civ5-dll` commit and the SHA-256 of its x64 Release gamecore. Setup verifies the checkout and binary, including cache hits. MCP reads the VP version and DLL release tag from `scripts/.dll-cache/`.

To promote a successful **Build Vox Deorum x64** push on `vox-deorum-vp64`, check out its exact commit in `civ5-dll`. From the parent checkout, run the following in PowerShell. Use a fresh output folder. The `gh release create` step publishes the DLL and matching symbols on GitHub.

```powershell
$repo = 'CIVITAS-John/vox-populi'
$sha = git -C civ5-dll rev-parse HEAD
$run = gh run list -R $repo --workflow build_vd.yml --branch vox-deorum-vp64 --event push --commit $sha --status success --limit 1 --json databaseId --jq '.[0].databaseId'
if (!$run) { throw 'Missing successful x64 build' }
$dir = "temp/pin-$run"
gh run download $run -R $repo -n vd-x64-release -D $dir
if ($LASTEXITCODE) { throw 'Download failed' }
gh release create "vd-x64-$sha" -R $repo --target $sha --latest=false --notes "VD x64 Release from run $run" "$dir/CvGameCore_Expansion2.dll" "$dir/CvGameCore_Expansion2.pdb"
if ($LASTEXITCODE) { throw 'Publication failed' }
npm run update:dll
```

Use `npm run update:dll -- --dry-run` to inspect a published release without writing the pin. Commit the pin and the submodule pointer together. Ordinary CI runs do not publish releases.

`scripts/packaging/prepare-vp64.py` uses the submodule deployment helpers to stage the official live server, proxy, helper and supporting files with the VD x64 gamecore. It updates the manifest and purity hashes, checks the live libraries and stages EUI assets and the mod. The standard 22-civ VP DLL from the submodule supplies the verified x86 fallback. The standalone server cannot serve a live client.

Inno Setup calls VP64's own `P64InstallCore` and removal routines for the proxy, fallback, renderer settings and install record. On a fresh installation the proxy takes the original DLL path. On update VP64 retains the player's selected mode and options.

## Versioning

The version of record is `version.json` at the repo root. Its `major`, `minor`, and `revision` fields form `MAJOR.MINOR.REVISION`.

The version also appears in these files:

| File | Form it takes |
| --- | --- |
| `release.txt` | the latest published tag, which `scripts/bootstrap.cmd` reads when no tag is given |
| `scripts/installer.iss` | `#define MyAppVersion "MAJOR.MINOR.REVISION"`, which names the installer and its wizard |
| `README.md` | the `**Version MAJOR.MINOR.REVISION - Beta**` line near the top |

The workflow matches the installer define and README version line by regular expression, so keep their formats when editing nearby text. Use the workflow to bump the version files together.

Releases are tagged `vMAJOR.MINOR.REVISION`. The DLL is a submodule with its own upstream history, so it tracks its own Vox Populi base version independently of the project version. The release notes call that out when it changes.

## Release notes

Per-release changelogs live in [`docs/versions/`](../../versions/), one Markdown file per version. Each opens with a headline giving the version and date plus a one-line summary of the release's theme, then groups changes under short thematic headings such as Diplomacy & Deals, Under the Hood, or Not Yet Done. Any savegame-compatibility or DLL-base change is called out there. These are the canonical changelogs and the only release documentation in the standing doc tree.

Every release, themed or not, goes through the same three steps:

1. **Draft.** Ask a coding agent to draft the release notes. Following the root `AGENTS.md`, it reads the last tag from `release.txt`, surveys `git log` and `git diff --stat` since that tag, and writes short grouped bullets to `.tmp/release-notes.md`. That folder is gitignored, so nothing half-finished lands in the repo.
2. **Edit.** Revise the file by hand. Leave out a top-level title, since the release is already named after its version.
3. **Publish.** Run `npm run release -- <patch|minor|major|none>` from the repository root, adding `--dry-run` to test first. The command is `scripts/packaging/release.mjs`. It requires that you are on `main` and that local `main` matches `origin/main`, because the workflow builds from the remote. It warns about uncommitted changes, shows the next version and the notes, asks for confirmation (`--yes` skips this), and dispatches the workflow through GitHub CLI with the file as `release_notes`. Use `--notes <path>` to send a different file. Follow the run with `gh run watch`.

For a themed release that deserves a page under `docs/versions/`, commit `docs/versions/<version>.md` and push it first, then pass it with `--notes`.

## Building the installer locally

`scripts/packaging/build-installer.cmd` is the same script the workflow calls, and you can run it directly to test packaging without publishing anything. Use a clean checkout because packaging prunes development dependencies. It needs Python 3.11+ and **Inno Setup 6.3+** installed in `%ProgramFiles(x86)%\Inno Setup 6` or `%ProgramFiles%\Inno Setup 6`, the default install folders. In order, it:

1. **Downloads and verifies the pinned Release DLL** and stages the live game files in `temp/installer-vp64/`.
2. **Fetches a portable Node.js** (v22.23.3) into `node/` if it is missing or holds a different version, so the installer can ship a self-contained runtime and no player needs system Node.
3. **Installs all dependencies** from the root via npm workspaces, including dev dependencies needed to compile, plus the `vox-agents/ui` dependencies separately.
4. **Builds the services** with `npm run build:all`, then **prunes to production dependencies** so only what's needed to run is bundled.
5. **Compiles the installer** from `scripts/installer.iss` with Inno Setup.

The result is `scripts/dist/VoxDeorum-<version>.exe`, versioned from `release.txt`. That single file is what gets attached to a GitHub release. Inno Setup resolves its output directory relative to the `.iss` file, which is why an `OutputDir=dist` in `scripts/installer.iss` means `scripts/dist/` rather than a repo-root folder.

Running this by hand does not bump any version, so a local build reuses whatever version the working tree currently carries. Use it to check that packaging succeeds, and use the workflow's `dry_run` to check the same thing on a clean machine.

## Generated API docs

Separate from release packaging, each TypeScript service publishes a generated TypeDoc API reference: `npm run docs` per service, or `scripts/maintenance/generate-docs.cmd` for all three at once. `.github/workflows/generate-docs.yml` regenerates and commits them whenever service source changes land on `main`. They are reference material in the components' own `docs/api/` folders, not part of the prose documentation and not bundled into the installer.

## Checklist for a release

1. Get `main` into the state you want to ship, and confirm the [pre-submit checks](../testing.md#before-you-submit) pass. Nothing in CI runs the tests for you.
2. Have the notes drafted into `.tmp/release-notes.md` and edit them. For a themed release, also commit them as `docs/versions/<version>.md` and push.
3. Run `npm run release -- <type> --dry-run`. Confirm that the installer builds and verifies, and that the summary shows your notes.
4. Run `npm run release -- <type>`. The workflow bumps the version files, commits, tags, builds, and publishes.
5. Check the published release: the installer is attached, and the body carries your notes.
