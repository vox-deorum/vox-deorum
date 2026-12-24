# Releasing

Maintainers publish Vox Deorum as one Windows installer. From the repository root, use Git, Node.js with npm and an authenticated GitHub CLI (`gh`) with permission to run workflows. For a packaging check without GitHub Actions, see [Building the installer locally](#building-the-installer-locally).

**Pending publication:** the committed pin still names the DLL-only release for `e26d6cbf`, so installer builds and Release source installs stop before writing anything. A maintainer needs to [publish and pin the desktop pair](#the-pre-built-desktop-pair) first.

## Checklist for a release

1. Run the [pre-submit checks](../testing.md#before-you-submit) yourself. Push the code to ship to `main`.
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

The npm command manually dispatches [Release Version](../../../.github/workflows/release.yml) on `main`. The Windows 2022 runner checks out the repository and submodules. Both paths update the runner's files and build before anything is pushed.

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

### The pre-built desktop pair

Installer builds and Release [source installs](operations.md#scriptsinstallcmd) use two binaries built from the same `civ5-dll` commit: the gamecore `CvGameCore_Expansion2.dll` and the desktop server `VP64Server.exe`. [The pin](../../../scripts/dll-release-info.json) holds that full commit SHA with both SHA-256 digests (`sha256` for the DLL, `serverSha256` for the server). They download from the `vd-x64-<full commit SHA>` release of `CIVITAS-John/vox-populi`.

A maintainer builds and publishes the pair by hand. The desktop server needs address tables generated from a local copy of the game, which hosted runners lack. The **Build Vox Deorum x64** workflow only checks the code, and its artifact holds a standalone server that cannot serve the desktop client.

#### Publishing the desktop pair

You need the [native Release toolchain](../civ5-dll/building.md), [Civilization V Steam build 4390913](../civ5-dll/building.md#live-deployment), an authenticated `gh` with release write access to `CIVITAS-John/vox-populi`, and a clean clone outside your working checkout. Run these PowerShell steps in one session.

1. From the parent checkout, with `civ5-dll` checked out at the commit you are publishing, push that commit and wait for both **Build Vox Deorum x64** jobs (Debug and Release) to pass on its full SHA. The parent may still point at an older commit until you [pin the pair](#pinning-the-pair):

   ```powershell
   $sha = git -C civ5-dll rev-parse HEAD
   git -C civ5-dll push origin "${sha}:refs/heads/vox-deorum-vp64"
   gh run list --repo CIVITAS-John/vox-populi --workflow build_vd.yml --commit $sha
   gh run watch <run-id> --repo CIVITAS-John/vox-populi --exit-status
   ```

2. Build that revision from a clean clone with a fresh build folder. This deploys nothing:

   ```powershell
   git clone https://github.com/CIVITAS-John/vox-populi.git C:\vd-publish\source
   git -C C:\vd-publish\source checkout --detach $sha
   $env:VD_BUILD_DIR = 'C:\vd-publish\build'
   $env:CIV5_GAME_DIR = 'C:\path\to\Steam 4390913\Sid Meier''s Civilization V'
   C:\vd-publish\source\build_vd.cmd --release --desktop
   ```

3. Check that all three files come from the same folder and are not empty, then record the two hashes. Keep the generated tables, headers and game files on your machine.

   ```powershell
   $bin = 'C:\vd-publish\build\release\desktop\bin'
   $files = "$bin\CvGameCore_Expansion2.dll", "$bin\CvGameCore_Expansion2.pdb", "$bin\VP64Server.exe"
   Get-Item $files | Select-Object Name, Length
   Get-FileHash "$bin\CvGameCore_Expansion2.dll", "$bin\VP64Server.exe" | Format-List Path, Hash
   ```

4. Check that neither the tag nor the release exists. The first command must report `release not found` and the second must print nothing. Then publish exactly the three files:

   ```powershell
   $tag = "vd-x64-$sha"
   gh release view $tag --repo CIVITAS-John/vox-populi
   git ls-remote --tags https://github.com/CIVITAS-John/vox-populi.git $tag
   gh release create $tag --repo CIVITAS-John/vox-populi --target $sha --latest=false --title $tag --notes "VD x64 desktop Release" $files
   ```

   Never change an existing tag or add files to a release that has only the DLL or only part of the pair. If either exists, publish a new checked commit instead. Earlier workflow runs published DLL-only releases, so older commits may already have one.

#### Pinning the pair

With `civ5-dll` checked out at the published commit, run from the parent checkout:

```powershell
npm run update:dll -- --dry-run
```

The [pin updater](../../../scripts/upstream/update-dll-pin.mjs) requires a published release targeting that commit with both binaries, and prints both digests. Compare them with the hashes from step 3. If they match, write the pin and commit it with the submodule pointer:

```powershell
npm run update:dll
git add civ5-dll scripts/dll-release-info.json
git commit -m "Pin the VD x64 desktop pair"
```

The updater refuses a changed binary under an already pinned commit.

#### Verifying before the installer release

From the committed checkout, with a clean `civ5-dll`:

1. Stage the installer files. This needs no game:

   ```powershell
   python -B scripts\packaging\prepare-vp64.py
   ```

   It prints both hashes from the staged manifest. They must match the Release hashes from step 3 of [publishing](#publishing-the-desktop-pair).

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
   Get-FileHash "$pack\$($manifest.x64_dll.file)", "$pack\VP64Server.exe" | Format-List Path, Hash
   ```

   All four values must match the Release hashes from step 3 of [publishing](#publishing-the-desktop-pair): the installed gamecore and `x64_dll.sha256` match the DLL, and the installed server and `files.VP64Server.exe` match the server. Letter case does not matter.

3. Remove the pending-publication notices from this page, [Setup](setup.md#installing-into-your-game) and [Operations](operations.md#scriptsinstallcmd).

These checks cover the files. Play a game from an installed build to verify it live.

## Building the installer locally

Use a clean recursive Windows checkout with Git, Python 3.11+, the [published and pinned desktop pair](#the-pre-built-desktop-pair) and Inno Setup 6.3+ in `%ProgramFiles(x86)%\Inno Setup 6` or `%ProgramFiles%\Inno Setup 6`. **The build can replace `node/` and prunes development dependencies.** Run the same [packaging script](../../../scripts/packaging/build-installer.cmd) as the workflow:

```bat
scripts\packaging\build-installer.cmd
```

1. [VP64 preparation](../../../scripts/packaging/prepare-vp64.py) downloads the pinned pair, or reuses the copy under `scripts/.dll-cache/`, and verifies both SHA-256 digests. It stages the desktop server, proxy, helper and x64 gamecore in `temp/installer-vp64/`, checks them against the manifest and purity list, and includes the standard 22-civ x86 fallback, EUI, Modpack Maker and Vox Deorum. It needs no game and compiles nothing.
2. The script fetches portable Node.js 22.23.3 if absent or different, installs workspace and dashboard dependencies separately including development tools, then acquires the pinned DDS converter.
3. It runs `npm run build:all`, prunes to production dependencies, prepares `scripts/dist/` and compiles [the installer](../../../scripts/installer.iss) with Inno Setup.

Look for `scripts/dist/VoxDeorum-<version>.exe` using the current `MyAppVersion`. A local build leaves the version unchanged. The installer bundles the compiled services and Node.js. Players still need the [supported Steam DirectX 11 build](../../players/getting-started.md), 4390913. Setup refuses other builds before it changes anything.

VP64's `P64InstallCore` installs the proxy at the original DLL path, registers the fallback and records renderer settings. On update, the installer remembers whether VP64 was off and removes the old patch before reinstalling.

## Generated API docs

TypeDoc output lives in each service's `docs/api/` and stays out of the installer. Run `npm run docs` per service or `scripts\maintenance\generate-docs.cmd` for all three. [Generate Documentation](../../../.github/workflows/generate-docs.yml) runs manually or on pushes to `main` touching service `src/` files or `typedoc.json`. It commits changed API output.
