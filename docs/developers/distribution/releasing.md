# Releasing

Maintainers publish Vox Deorum as one Windows installer. From the repository root, use Git, Node.js with npm and an authenticated GitHub CLI (`gh`) with permission to run workflows. For a packaging check without GitHub Actions, see [Building the installer locally](#building-the-installer-locally).

## Checklist for a release

1. Run the [pre-submit checks](../testing.md#before-you-submit) yourself. If `civ5-dll` changed, [publish and pin the desktop bundle](#publishing-the-desktop-bundle). Push the code to ship to `main`.
2. Prepare [release notes](#release-notes). The [release command](../../../scripts/packaging/release.mjs) requires a nonempty file even for a dry run. It fetches `origin/main` and requires local `main` to match. It warns about uncommitted changes, which the remote build won't include.
3. Choose a [version change](#versioning). For example, preview a patch release:

   ```sh
   npm run release -- patch --dry-run
   gh run watch
   ```

   Confirm the version and notes when prompted. Use `--yes` to skip confirmation. Check that the installer builds, the workflow finds the expected file and the dry-run summary shows your notes.
4. Check that `main` and the notes still match the preview. Repeat the same options without `--dry-run` to publish:

   ```sh
   npm run release -- patch
   gh run watch
   ```

5. Check the GitHub release for the installer and your notes.

## Release notes

Ask a coding agent to draft short grouped bullets in the ignored file `out/release-notes.md`. Following the [release notes instructions](../../../AGENTS.md), it reads the previous tag from `release.txt` and reviews the commit log and diff statistics since that tag. Edit the draft by hand without a top-level title. Flag save compatibility changes and changes to the DLL's Vox Populi base version.

For a themed release, you can also keep a [version page](../../versions/) with a version and date heading, a one-line summary and thematic sections. Commit and push it first. To use that page as the message, add `--notes docs/versions/<version>.md` to both release commands.

## The release workflow

The npm command manually dispatches [Release Version](../../../.github/workflows/release.yml) on `main`. The Windows 2022 runner checks out the repository and submodules, then runs `npm run update:dll -- --check` to verify the pin against GitHub before changing any versions. Both paths update the runner's files and build before anything is pushed.

```mermaid
flowchart TD
    A[Update version files and choose message] -->|Publish| B[Commit version files locally]
    A -->|Dry run| C[Set up Python 3.12 and Inno Setup]
    B --> C
    C --> D[Build installer and check it exists]
    D -->|Dry run| E[Print summary]
    D -->|Publish| F[Push main]
    F --> G[Create and push annotated tag]
    G --> H[Publish release with installer]
```

### What ends up in the release body

When dispatching directly, select `main` and set `dry_run` to true for a preview. It defaults to false. If `release_notes` is blank, the workflow takes the last non-merge commit message before its own `Release v<version>` commit. The chosen message goes into the tag annotation and GitHub release body. The body also links to CivFanatics and the commit history and names the installer.

## Versioning

[version.json](../../../version.json) stores `major`, `minor` and `revision`. Choose `version_type`: `patch` increments revision, `minor` increments minor and resets revision, and `major` increments major and resets both lower numbers. `none` keeps the numbers but still attempts a commit and tag when publishing. Check that there are changes to commit and the tag is free.

The workflow writes these formats together. Keep the installer and README patterns intact for its regular expressions.

| File | Format and use |
| --- | --- |
| `release.txt` | `vMAJOR.MINOR.REVISION`, the default [bootstrap](../../../scripts/bootstrap.cmd) tag. The packaging report drops the `v` when printing the installer path. |
| `scripts/installer.iss` | `#define MyAppVersion "MAJOR.MINOR.REVISION"` sets the wizard version and output filename |
| `README.md` | `**Version MAJOR.MINOR.REVISION - Beta**` |

### The pre-built desktop bundle

Installer builds and Release [source installs](operations.md#scriptsinstallcmd) download only `VD64-desktop.zip`. It includes the matching proxy, helper, compositor, gamecore, server, libraries, settings and manifests. The standard x86 fallback DLL and gameplay files come from the same `civ5-dll` commit. [The pin](../../../scripts/dll-release-info.json) records the full commit SHA and the SHA-256 digest for each asset in the `vd-x64-<full commit SHA>` release of `CIVITAS-John/vox-populi`.

| Release asset | Pin field |
| --- | --- |
| `VD64-desktop.zip` | `bundleSha256` |
| `CvGameCore_Expansion2.dll` (x64 gamecore, named `VP64/CvGameCore_Expansion2_x64.dll` inside the ZIP) | `sha256` |
| `VP64Server.exe` | `serverSha256` |
| `shell_composite.dll` | `compositorSha256` |

[Build Vox Deorum x64](../../../civ5-dll/.github/workflows/build_vd.yml) builds the desktop server, renderer and compositor for [Steam 4390913 and 26577625](../civ5-dll/building.md#live-deployment). The standalone server is a separate Actions artifact for headless use.

#### Publishing the desktop bundle

A push to `CIVITAS-John/vox-populi` on `vox-deorum-vp64` publishes the ZIP, three individual binaries and the gamecore PDB after Debug and Release pass. Pull requests and manual builds skip publication. A rerun checks an existing release and keeps its original files.

From the parent checkout, push the intended DLL commit if needed and wait for the `publish` job to pass:

```powershell
$sha = git -C civ5-dll rev-parse HEAD
git -C civ5-dll push origin "${sha}:refs/heads/vox-deorum-vp64"
gh run list --repo CIVITAS-John/vox-populi --workflow build_vd.yml --commit $sha
```

If `update:dll` reports HTTP 404, check the push's `publish` job and repository access. For a missing release after a successful build, maintainers with `gh` write access can run `npm run publish:dll` on Windows with the [Release toolchain](../civ5-dll/building.md). The [local publisher](../../../scripts/upstream/publish-dll.mjs) builds the committed revision in a fresh clone under `temp/`, publishes the five files and pins the verified hashes. Add `-- --dry-run` to build without publishing or pinning. For a partial release or a revision that predates the ZIP, publish a new commit.

#### Pinning the bundle

Read the published hashes, verify the pin and commit it with the matching submodule pointer:

```powershell
npm run update:dll
npm run update:dll -- --check
git add civ5-dll scripts/dll-release-info.json
git commit -m "Pin the VD x64 desktop bundle"
```

The [pin updater](../../../scripts/upstream/update-dll-pin.mjs) rejects changed assets under an already pinned commit. Use `--dry-run` to preview a pin change or `--check` to fail if the committed digests need updating.

#### Verifying before the installer release

From the committed checkout, with a clean `civ5-dll`:

1. Stage the installer files. This needs no game:

   ```powershell
   python -B scripts\packaging\prepare-vp64.py
   ```

   The three printed digests must match the hashes printed during [pinning](#pinning-the-bundle).

2. Deploy into a throwaway copy of an existing VP64 installation, so your own game stays untouched. Use a new PowerShell window and close it afterwards, so the folder overrides don't carry over. Copy these into the new folders: `MODS\(1) Community Patch` and `VP64\install\record.txt` from your Civilization 5 documents folder, and `CivilizationV_DX11.exe` from the game folder.

   ```powershell
   $env:CIV5_MY_GAMES = 'C:\vd-verify\home'
   $env:CIV5_GAME_DIR = 'C:\vd-verify\game'
   New-Item -ItemType Directory -Force "$env:CIV5_GAME_DIR\Assets\DLC\Expansion2\Sounds\XML"
   python -B scripts\packaging\prepare-vp64.py --deploy
   $pack = "$env:CIV5_MY_GAMES\MODS\(1) Community Patch\VP64"
   $manifest = Get-Content "$pack\manifest.json" -Raw | ConvertFrom-Json
   $manifest.x64_dll.sha256
   $manifest.files.'VP64Server.exe'
   Get-FileHash "$pack\$($manifest.x64_dll.file)", "$pack\VP64Server.exe", "$pack\..\shell_composite.dll" | Format-List Path, Hash
   python -B civ5-dll\64bit\proxy\tools\shell_manifest.py check "$pack\.."
   ```

   Compare all three installed binaries to the pin. The gamecore and server hashes must also match the manifest, and the proxy's compositor check must pass.

These checks cover the files. Play a game from an installed build to verify it live.

## Building the installer locally

Use a clean recursive Windows checkout with Git, Python 3.11+, the [published and pinned desktop bundle](#the-pre-built-desktop-bundle) and Inno Setup 6.3+ in `%ProgramFiles(x86)%\Inno Setup 6` or `%ProgramFiles%\Inno Setup 6`. **The build can replace `node/` and prunes development dependencies.** Run the same [packaging script](../../../scripts/packaging/build-installer.cmd) as the workflow:

```bat
scripts\packaging\build-installer.cmd
```

1. [VP64 preparation](../../../scripts/packaging/prepare-vp64.py) downloads the pinned bundle, or reuses the copy under `scripts/.dll-cache/`, and verifies the ZIP digest and all three individual binary digests. It stages the desktop server, compositor, proxy, helper and x64 gamecore in `temp/installer-vp64/`, checks the runtime and purity list against the manifest and the proxy against its compositor, and includes the standard 22-civ x86 fallback, EUI, Modpack Maker and Vox Deorum. It needs no game and compiles nothing.
2. The script fetches portable Node.js 22.23.3 if absent or different, installs workspace and dashboard dependencies separately including development tools, then acquires the pinned DDS converter.
3. It runs `npm run build:all`, prunes to production dependencies, prepares `scripts/dist/` and compiles [the installer](../../../scripts/installer.iss) with Inno Setup.

Look for `scripts/dist/VoxDeorum-<version>.exe` using the current `MyAppVersion`. A local build leaves the version unchanged. The installer bundles the compiled services and Node.js. Players still need the [supported Steam DirectX 11 game](../../players/getting-started.md), build 4390913 or 26577625. Setup refuses other builds before it changes anything. An upgrade replaces the Community Patch folder even if a local build changed the proxy. It keeps the previous installer’s backups for changed replacements.

VP64's `P64InstallCore` installs the proxy at the original DLL path, registers the fallback and records renderer settings. On update, the installer remembers whether VP64 was off and removes the old patch before reinstalling.

## Generated API docs

TypeDoc output lives in each service's `docs/api/` and stays out of the installer. Run `npm run docs` per service or `scripts\maintenance\generate-docs.cmd` for all three. [Generate Documentation](../../../.github/workflows/generate-docs.yml) runs manually or on pushes to `main` touching service `src/` files or `typedoc.json`. It commits changed API output.
