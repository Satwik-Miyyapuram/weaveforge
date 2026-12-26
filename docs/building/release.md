# Releasing WeaveForge

This monorepo ships **four release tracks**, one tag prefix each. Do not mix them.

| | **Desktop app** | **Python SDK** | **Android** | **iOS** |
|---|---|---|---|---|
| Tag | `vX.Y.Z` | `py-vX.Y.Z` | `android-vX.Y.Z` | `ios-vX.Y.Z` |
| Covers | Tauri shell (`apps/shell`) + the offline web build | The `weaveforge` SDK on PyPI | Native app (`apps/android`) | WKWebView shell (`apps/ios`) |
| Artifact | Windows x64 and arm64 MSI and NSIS installers | PyPI wheel + sdist | `WeaveForge-<v>-Android.apk` | `WeaveForge-<v>-iOS.ipa` (unsigned) |
| Workflow | `release-desktop.yml` (draft → check → pre-release; promote to Latest manually) | `publish-python.yml` | `android.yml` | `ios.yml` |
| Changelog | [`../../CHANGELOG.md`](../../CHANGELOG.md) | Same | Same | Same |

## Overview

The desktop app is a Tauri shell. It ships a web export, the MCP bridge and the
ink recogniser helper inside the installer. Pushing a `vX.Y.Z` tag runs
`.github/workflows/release-desktop.yml`, which builds Windows x64 and arm64
installers natively, signs them with the Tauri updater key, writes
`latest-v2.json` and the `0.9.7` `latest.json` bridge, verifies the draft
assets, and publishes a GitHub **pre-release**; promotion to **Latest** remains
manual after smoke verification.

Windows x64 and arm64 are both published for the desktop app (Tauri-updater
signed; not Windows Authenticode signed). macOS and Linux installers are not
built by CI yet; build from source on those platforms. iOS ships as an unsigned
`.ipa` for sideloading.

The Node sidecar shipped in 0.9 only to import old PGlite data, and is now
removed. A user still on the old PGlite database must install 0.9 and open it
once before updating; a newer build refuses to open the database and says so.

## Versioning

**Each track carries its own version number.** They are cut separately and
they move separately: the desktop app going to 0.7.0 does not oblige the SDK to
follow, and an SDK patch does not reissue the app. What a track's number means
is what changed *in that track*.

| Track | Version lives in | 1.0.0 baseline | Free to move |
| --- | --- | --- | --- |
| Desktop app | `apps/shell/tauri.conf.json` `version` | `1.0.0` | independently |
| Python SDK | `python/weaveforge/__init__.py` `__version__` | `1.0.0` | independently |
| Android | `apps/android/app/build.gradle.kts` `versionName` / `versionCode` | `1.0.0` | independently |
| iOS | `apps/ios/project.yml` `MARKETING_VERSION` | `1.0.0` | independently |

`package.json`, `apps/web/package.json`, `packages/core/package.json`,
`packages/mod-api/package.json`, `Cargo.toml` (`[workspace.package]`),
`gemini-extension.json`, and `plugins/**` manifests are aligned to `1.0.0` for
the 1.0.0 cut. `check:mcp-plugin` enforces that `gemini-extension.json` and the
Claude/Codex plugin manifests match root `package.json`.

Nothing enforces agreement between the four release tracks after 1.0.0, because
nothing depends on it: the SDK does not send its version to the server and the
server does not ask for it. The check that *is* enforced is per track — every
release workflow (`release-desktop.yml`, `publish-python.yml`, `android.yml`,
and `ios.yml`) refuses a tag that disagrees with its own version file.

Releases before 0.6.0 were cut in lockstep, so `py-v0.5.1` and `v0.5.1` are the
same commit. From 0.6.0 on they need not be.

All changes still land on `main` via pull request (branch protection). Tags are cut **from `main` after merge**.

## Desktop (Windows) build

The desktop installers are built from the `shell-bundle-windows` job in
`.github/workflows/ci.yml`. Run the same steps locally on Windows. Run them from
the repository root unless a step says otherwise.

Prerequisites: Node 24.14.1, .NET SDK 9 (for the ink recogniser), the Rust
toolchain pinned by the repo (`rustup show` installs it), and PowerShell.

1. Install dependencies and build core (repo root):

   ```powershell
   npm ci
   npm run build:core
   ```

2. Build the web export. The script refuses to run without these three
   variables. Use the same values as CI's secrets (`SUPABASE_URL`,
   `SUPABASE_ANON_KEY`) or your own dev project:

   ```powershell
   $env:NEXT_PUBLIC_SUPABASE_URL = "<supabase url>"
   $env:NEXT_PUBLIC_SUPABASE_ANON_KEY = "<supabase anon key>"
   $env:NEXT_PUBLIC_BACKEND_PROVIDER = "postgrest"
   cd apps/shell
   node scripts/build-web.mjs
   cd ../..
   ```

3. Build the Windows ink recogniser helpers (repo root). They are staged into
   `apps/shell/target/stage/native/` and ship under `native/`. Build both
   arches once; then stage for each installer you are about to build (step 4).
   The stage step fails if a required exe is missing. An arm64 installer also
   needs the x64 helper, because `ink_recogniser_path` falls back to it:

   ```powershell
   node apps/shell/scripts/build-ink-recogniser.mjs
   # x64 installer
   node apps/shell/scripts/stage-ink-recogniser.mjs apps/shell/target/stage --arch=x64
   # arm64 installer (stages win-arm64 and the win-x64 fallback). Clear
   # apps/shell/target/stage/native/ink-recogniser first so the x64 installer
   # built earlier does not carry win-arm64, and the arm64 one carries only what it needs.
   node apps/shell/scripts/stage-ink-recogniser.mjs apps/shell/target/stage --arch=arm64
   ```

4. Build the installers (from `apps/shell`). Build the x64 installer after
   staging x64 (step 3), and the arm64 installer after staging arm64:

   ```powershell
   cd apps/shell
   npm run tauri -- build --bundles msi,nsis --config tauri.bundle.json
   # arm64 (unverified until the first arm64 build; run after staging arm64)
   npm run tauri -- build --bundles msi,nsis --config tauri.bundle.json --target aarch64-pc-windows-msvc
   cd ../..
   ```

   The output is in `target/release/bundle/` (`msi` and `nsis`
   folders). The MSI is `*.msi`; the NSIS installer is `*-setup.exe`.

5. Delete `apps/shell/target/stage` when done.
   CI deletes it before the cache save.

Bundle resources are set in `apps/shell/tauri.bundle.json`: the MCP bridge
(`app/`, straight from `plugins/`), the ink recogniser (`native/`) and the web
export. No database server is bundled.

## Python SDK (`py-vX.Y.Z`)

1. PR: bump `__version__` in `python/weaveforge/__init__.py` to whatever the
   SDK's own changes call for, and add the entry under `### Python SDK` in
   [`../../CHANGELOG.md`](../../CHANGELOG.md). Do not touch the app's versions.
2. On `main`:
   ```bash
   git pull origin main
   git tag py-vX.Y.Z
   git push origin py-vX.Y.Z
   ```
3. `publish-python.yml` checks the tag against `python/weaveforge/__init__.py`,
   builds, and publishes. Confirm at https://pypi.org/project/weaveforge/ .

Do not re-use a PyPI version — it cannot be replaced or deleted and re-uploaded.
Prefer Trusted Publishing; `PYPI_API_TOKEN` is the fallback.

## Android (`android-vX.Y.Z`)

One file: `WeaveForge-<version>-Android.apk`, the native app in
[`apps/android`](../../apps/android/README.md) (`org.weaveforge.ink`), signed
with the release keystore. The old Bubblewrap TWA has been removed and is no
longer built or released.

1. PR: bump `versionName` (the app version) and `versionCode` (must only ever
   go up, or Android refuses the update) in `apps/android/app/build.gradle.kts`.
2. Merge, then on `main`:
   ```bash
   git pull origin main
   git tag android-vX.Y.Z      # match versionName
   git push origin android-vX.Y.Z
   ```
3. `android.yml` (trigger: tag `android-v*`, or manual run) checks that the
   `android-v<version>` tag matches `versionName` in `apps/android/app/build.gradle.kts`,
   runs unit tests, builds and signs the APK, and attaches it to the GitHub Release.

Manual rebuild without a tag: **Actions → Build Android → Run workflow** (the
APK lands on the run as an artifact, no release).

## iOS (`ios-vX.Y.Z`)

One file: `WeaveForge-<version>-iOS.ipa`, the WKWebView shell in
[`apps/ios`](../../apps/ios/README.md). It is **unsigned**: there is no Apple
developer account behind the project, so it installs only through a sideloading
tool that re-signs it with the user's own Apple ID (AltStore, Sideloadly).

1. PR: bump `MARKETING_VERSION` and `CURRENT_PROJECT_VERSION` in
   `apps/ios/project.yml`.
2. Merge, then tag `ios-vX.Y.Z` on `main` and push it.
3. `ios.yml` (trigger: tag `ios-v*`, or manual run) generates the Xcode project,
   builds on macOS, and attaches the ipa to the GitHub Release.

## Nightly

`nightly.yml` runs property tests (`wf-core`, 10k cases, plus a fresh seed) and
fuzzes the sync parsers for 20 minutes. Its schedule is commented out, so it
runs only when started by hand (**Actions → Nightly → Run workflow**). Failing
inputs are kept as artifacts (`proptest-regressions`, `fuzz-artifacts`).

## Publishing a release

### Desktop app (`vX.Y.Z`)

Pushing a `vX.Y.Z` tag runs `release-desktop.yml`. It builds the signed x64
installers on `windows-latest` and the arm64 ones natively on `windows-11-arm`,
signs them with the `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repo secrets, writes `latest-v2.json` and `latest.json`, and
creates the GitHub **pre-release** with the tag's CHANGELOG entry as notes
(steps 4 to 6 below). To rebuild an existing tag, run it by hand
(**Actions → Release desktop → Run workflow**) after deleting the old release.
The manual steps below remain the fallback. A release goes out as a **pre-release first** and becomes
**Latest** only after the release gate passes. The in-app updater reads
`latest-v2.json` from the Latest release (`releases/latest/download/latest-v2.json`),
so a pre-release is invisible to updaters until it is promoted.

**Two manifests.** Each release writes `latest-v2.json` (this release) and `latest.json`
(a bridge). The 0.9.7 release writes both as 0.9.7. From 0.9.8 on, `latest.json` stays
pinned to the 0.9.7 manifest, because 0.9.6 and older builds can only read that name.
Builds 0.9.6 and older read only `latest.json`, so they must update to 0.9.7 first, never straight to a newer release.

The workflow step that fetches the 0.9.7 bridge (`gh release download v0.9.7 --pattern latest.json`
in `release-desktop.yml`) fails while `v0.9.7` is unpublished or still a draft. That is deliberate
(fail-safe): without the bridge the workflow refuses to write `latest.json`, so no 0.9.6 client is
pointed at a newer release. Publish v0.9.7 first, then re-run the release.

**The 0.9.7 gate.** The install gate (`claim_install` in `apps/shell/src/app_update.rs`) lives
only in the shipped 0.9.7 binary, and it holds a newer release until local data is exported
and verified. 0.9.8 has no gate and opens the data folder directly.
The draft is checked by `apps/shell/scripts/check-release-assets.mjs` in `release-desktop.yml`
before it is published, and the published release is checked again after publish, so no manual
check is needed. The draft's assets may use `untagged-<hash>` download URLs; a published release
may not.
Recovery when a run fails after the draft exists: the workflow deletes any leftover draft for
the same tag (never a published release) before it creates a new one, so re-run the workflow.
To clear a draft by hand, delete it on the GitHub releases page (the git tag is kept); a
published release cannot be recreated under the same tag, so publish a new version instead.
The release workflow also rejects any tag that is not `vX.Y.Z` (for example `v0.9.7-rc1`)
in its `validate` job, before anything is built.

1. PR: set the release version in `version` in `apps/shell/tauri.conf.json`. The
   release scripts read that file. The shell crate's `apps/shell/Cargo.toml`
   inherits its version (`version.workspace = true`); if it ever sets its own
   `[package] version`, the scripts fail when it differs from the tag. Add the entry under `### Desktop` in
   [`../../CHANGELOG.md`](../../CHANGELOG.md). Leave
   `python/weaveforge/__init__.py` alone unless the SDK itself changed.
2. Merge when CI is green.
3. On `main`:
   ```bash
   git pull origin main
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```
4. Set the updater signing variables before any build. The private key stays on
   the release machine. Never print it, paste it, or commit it:
   ```powershell
   $env:TAURI_SIGNING_PRIVATE_KEY = "$env:USERPROFILE\.tauri\weaveforge-updater.key"
   $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<key password>"
   ```
   Build the installers with the steps in
   [Desktop (Windows) build](#desktop-windows-build) for x64. Then build arm64
   (**unverified until first arm64 build**: these steps have not yet produced a
   signed arm64 installer): stage and build the ink recogniser with
   `--arch=arm64`, and build the installer with `--target aarch64-pc-windows-msvc`.
   Build one architecture at a
   time and delete `apps/shell/target/stage` between them. With
   `createUpdaterArtifacts` on (`tauri.bundle.json`), each NSIS build writes a
   `*-setup.exe.sig` beside the installer. Keep it.
5. Write `latest-v2.json` and `latest.json` from the two signed installers. The script
   reads each `.sig` file, takes the URLs from the tag, and writes both manifests into
   the same folder. For a release after 0.9.7, pass the 0.9.7 `latest.json` as the
   third argument (the workflow downloads it from v0.9.7). It fails if a `.sig` is
   missing or not a minisign signature, or if a version differs from the tag. Set
   `RELEASE_NOTES_FILE` to the release's CHANGELOG section (the same file as `<notes.md>`
   in step 6) so the update notice shows it as "What's new":
   ```powershell
   $env:RELEASE_NOTES_FILE = "<notes.md>"
   node apps/shell/scripts/write-latest-json.mjs vX.Y.Z <folder-with-both-setup-exe-and-sig> [bridge-latest.json]
   ```
6. Create the GitHub release as a **pre-release** (not Latest). Attach the MSI
   and `*-setup.exe` for x64 and arm64, their `.sig` files, `latest-v2.json` and `latest.json`:
   ```bash
   gh release create vX.Y.Z --prerelease --title "WeaveForge vX.Y.Z" --notes-file <notes.md> <assets...>
   ```
7. Run the upgrade smoke checklist on a real x64 and a real arm64 machine. Install
   the pre-release over an installed 0.8.14 build:
   - Upgrading over 0.8.14 keeps all data (workspaces, papers, notes).
   - Google sign-in works after the upgrade.
   - The installer is branded WeaveForge (name and icon).
   - Ink works on x64 and on arm64 (arm64 unverified until the first arm64 build).
   - The taskbar icon is visible.
   - The update notice appears. Before promotion, check it with a WeaveForge Dev
     build whose updater endpoint points at this pre-release's `latest-v2.json`.
     Confirm it again on a real install after promotion.
8. Promote to Latest only after the gate passes and the checklist is done:
   ```bash
   npm run check:release-assets -- vX.Y.Z
   gh release edit vX.Y.Z --prerelease=false --latest
   ```
   The gate is read-only. It fails if either setup.exe, its `.sig`, `latest-v2.json`
   or `latest.json` is missing, or if `latest-v2.json` does not have version `X.Y.Z`,
   or its URLs or signatures do not match this tag's assets. On a release after 0.9.7
   it also fails if `latest.json` is not the 0.9.7 bridge. Do not promote on a
   failed gate.
9. Write the notes on the release.
10. Publish the in-app release notice. The `## [X.Y.Z]` section (no `v`) must exist in
   [`../../CHANGELOG.md`](../../CHANGELOG.md) first. Preview, then insert:
   ```bash
   WF_OCI_SSH=<user@host> npm run release:notice -- X.Y.Z
   WF_OCI_SSH=<user@host> npm run release:notice -- X.Y.Z --apply
   ```
   See [Release notices](core/release-notices.md).

**Users on 0.9.0 must install 0.9.1 by hand, once.** 0.9.0 shipped without the
updater, so it cannot update itself. From 0.9.1 on, updates are one click.

The installers are **not code-signed**, so Windows warns on first run. Updates
are verified differently: the app installs an update only when its `.sig` matches
the public key in `apps/shell/tauri.conf.json`. Do not describe the installers as
verified by Windows.

## Web app & user docs (no product tag)

- **Web app:** Merge to `main` → deploy (`apps/web`). Document breaking schema changes in `db/migrations/`, and add user-visible changes to [`../../CHANGELOG.md`](../../CHANGELOG.md) under `[Unreleased]`.
- **Pitch site (`www.weaveforge.org`):** `.github/workflows/pages.yml` automatically deploys `apps/pitch` (and `/docs/*` redirects) to GitHub Pages on push to `main`.
- **User help site (`docs.weaveforge.org`):** Trigger `.github/workflows/docs-site.yml` manually with `deploy=true` (requires the `docs-hosting` environment) as part of a release cut.

## Checklist

- [ ] Version bumped in the track's version file (see [Versioning](#versioning)).
- [ ] CHANGELOG entry added under the track's heading.
- [ ] Nightly proptest/fuzz pass (`nightly.yml` via `workflow_dispatch`) run for major/minor cuts.
- [ ] PR merged to `main` with CI green.
- [ ] Tag matches the version file exactly (`vX.Y.Z`, `py-vX.Y.Z`, `android-vX.Y.Z`, `ios-vX.Y.Z`).
- [ ] Tag pushed from `main` after `git pull`.
- [ ] Desktop: installers built, attached to a GitHub release, notes written, promoted after smoke test.
- [ ] User docs site deployed (`docs-site.yml` with `deploy=true`) if user docs changed.
- [ ] Python: `publish-python.yml` run passed; PyPI version confirmed.
- [ ] Android and iOS: artifact attached to the release.
- [ ] No PyPI version reused.
