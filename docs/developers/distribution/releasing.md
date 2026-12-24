# Releasing

Maintainers publish Vox Deorum as one Windows installer. From the repository root, use Git, Node.js with npm and an authenticated GitHub CLI (`gh`) with permission to run workflows. For a packaging check without GitHub Actions, see [Building the installer locally](#building-the-installer-locally).

**Packaging blocker at `79119ee9`:** hold releases and local installer builds. The DLL pin differs from the submodule commit. Updating the pin alone won't fix staging: [VP64 preparation](../../../scripts/packaging/prepare-vp64.py) supplies a single DLL where [the desktop build helper](../../../civ5-dll/build_vd.py) expects a build folder with both the desktop server and gamecore. The source install script also uses outdated build and deployment arguments. For local development, use [native deployment](../civ5-dll/building.md).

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

### The pre-built DLL

After pushing a DLL change to `vox-deorum-vp64`, wait for **Build Vox Deorum x64** to publish `vd-x64-<full commit SHA>`. With `civ5-dll` at that commit, run these commands from the parent checkout:

```sh
npm run update:dll -- --dry-run
npm run update:dll
```

The [pin updater](../../../scripts/upstream/update-dll-pin.mjs) checks the published Release DLL asset and its SHA-256 digest. Commit [the pin](../../../scripts/dll-release-info.json) and submodule pointer together. Packaging and [source Release deployment](operations.md#scriptsinstallcmd) require a clean submodule matching the committed pointer and pin. They verify the binary even on cache hits. MCP reads the VP version and DLL tag from `scripts/.dll-cache/`.

## Building the installer locally

Use a clean recursive Windows checkout with Python 3.11+ and Inno Setup 6.3+ in `%ProgramFiles(x86)%\Inno Setup 6` or `%ProgramFiles%\Inno Setup 6`. **The build can replace `node/` and prunes development dependencies.** Run the same [packaging script](../../../scripts/packaging/build-installer.cmd) as the workflow:

```bat
scripts\packaging\build-installer.cmd
```

1. VP64 preparation must stage the desktop server, proxy, helper and x64 gamecore in `temp/installer-vp64/`. The standalone server cannot serve a live client. The desktop helper verifies the standard 22-civ x86 fallback and updates the manifest and purity hashes. Preparation checks live files against the manifest and includes the fallback, EUI, Modpack Maker and Vox Deorum.
2. The script fetches portable Node.js 22.23.3 if absent or different, installs workspace and dashboard dependencies separately including development tools, then acquires the pinned DDS converter.
3. It runs `npm run build:all`, prunes to production dependencies, prepares `scripts/dist/` and compiles [the installer](../../../scripts/installer.iss) with Inno Setup.

Look for `scripts/dist/VoxDeorum-<version>.exe` using the current `MyAppVersion`. A local build leaves the version unchanged. The installer bundles the compiled services and Node.js. Players still need a [supported Steam DirectX 11 game](../../players/getting-started.md).

VP64's `P64InstallCore` installs the proxy at the original DLL path, registers the fallback and records renderer settings. On update, the installer remembers whether VP64 was off and removes the old patch before reinstalling.

## Generated API docs

TypeDoc output lives in each service's `docs/api/` and stays out of the installer. Run `npm run docs` per service or `scripts\maintenance\generate-docs.cmd` for all three. [Generate Documentation](../../../.github/workflows/generate-docs.yml) runs manually or on pushes to `main` touching service `src/` files or `typedoc.json`. It commits changed API output.
