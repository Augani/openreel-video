# OpenReel Desktop — Distribution Guide

How to build, sign, notarize, and ship the desktop app for **macOS, Windows, and Linux**.

Packaging is `electron-builder` (config: `apps/desktop/electron-builder.yml`). The renderer is the `apps/web` build, bundled into the app and served over a hardened `app://` protocol. Native export/transcode use a bundled `ffmpeg` binary per platform.

---

## 1. Build commands

```bash
# from apps/desktop
pnpm build            # builds renderer (apps/web) + main/preload (tsup)
pnpm pack             # electron-builder --dir : unpacked .app, NO signing/notarization (local testing)
pnpm dist             # full installers (dmg/zip, nsis, AppImage/deb) WITH signing + notarization
```

`pnpm pack` is for local smoke-testing; it produces an ad-hoc-signed app that only runs on your machine. `pnpm dist` produces the real, distributable artifacts and requires the credentials below.

---

## 2. ffmpeg binaries (automated)

The app spawns a bundled `ffmpeg` from `resources/bin/<platform>-<arch>/ffmpeg[.exe]` (resolver: `apps/desktop/src/main/sidecar/ffmpeg-path.ts`). Binaries are **gitignored** and fetched on demand:

```bash
pnpm --filter @openreel/desktop fetch:ffmpeg          # host platform's slots
node apps/desktop/scripts/fetch-ffmpeg.mjs --all       # every slot
```

For a Mac release, run `node apps/desktop/scripts/build-plughost.mjs --all` and
`node apps/desktop/scripts/build-vst3host.mjs --all` before packaging. Each installer
includes the FFmpeg, Audio Unit and VST3 helpers for its own CPU. Check both DMGs
for the matching `darwin-arm64` or `darwin-x64` directories and the VST3 notices.
Keep both the MCP shim and Aurora preview host in `app.asar.unpacked/dist` so
their child processes can start. The native Aurora binaries under
`resources/aurora` are for macOS only. Windows and Linux use the portable
renderer and should contain neither the Mac executable nor its dylib.
Run `scripts/smoke-editor.mjs` with
`OPENREEL_SMOKE_EXECUTABLE` pointing at the packaged executable to check the
editor and all six native menu languages.

`fetch-ffmpeg.mjs` downloads the pinned, **statically-linked** GPL builds (OSXExperts 7.1 from the OpenReel mirror for Apple silicon, `eugeneware/ffmpeg-static` release `b6.1.1` for the other targets), verifies each against a hardcoded SHA256, writes them into `resources/bin/<slot>/`, and refreshes `MANIFEST.json`. It is wired into `pnpm pack`/`pnpm dist` and the release CI. The macOS host fetches **both** `darwin-arm64` and `darwin-x64` because the mac runner builds both arches. These builds link only system frameworks (VideoToolbox/AudioToolbox/AVFoundation) and include `libx264`/`libx265`/`prores`/AAC — verified self-contained (`otool -L` shows no `/opt/homebrew`).

**Licensing:** these are **GPL** builds (x264/x265). ffmpeg is invoked as a separate process (not linked), so this is GPL-compatible; ship attribution per `LICENSES/FFMPEG.md` (a product/legal decision to finalize).

> The macOS bundled ffmpeg is **signed** as part of the app bundle when a Developer ID identity is configured (electron-builder signs bundled binaries automatically).

---

## 3. macOS signing + notarization

**Signing identity** — configured in `electron-builder.yml` as
`Developer ID Application: Augustus Otu (864H636QW4)` (Team ID **864H636QW4**),
which is present in this machine's keychain. For CI, install the same Developer ID
cert via `CSC_LINK` (base64/path to a `.p12`) + `CSC_KEY_PASSWORD`.

**Notarization** — `mac.notarize.teamId: 864H636QW4` is set; `notarytool` is
installed (Xcode). Provide credentials ONE of two ways:

```bash
# Option A: saved keychain profile (simplest locally) — run once:
xcrun notarytool store-credentials openreel-notary \
  --apple-id "you@example.com" --team-id 864H636QW4 \
  --password "abcd-efgh-ijkl-mnop"        # app-specific password (appleid.apple.com)
export APPLE_KEYCHAIN_PROFILE=openreel-notary

# Option B: env (CI) — Apple ID:
export APPLE_ID="you@example.com"
export APPLE_APP_SPECIFIC_PASSWORD="abcd-efgh-ijkl-mnop"
export APPLE_TEAM_ID="864H636QW4"

# Option B': env (CI) — App Store Connect API key (preferred for CI):
export APPLE_API_KEY="/path/to/AuthKey_XXXX.p8"
export APPLE_API_KEY_ID="XXXXXXXXXX"
export APPLE_API_ISSUER="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
```

Then `pnpm dist` signs with the Developer ID, staples the notarization ticket, and produces a Gatekeeper-passing dmg/zip. Without credentials, `pnpm dist` fails on the notarize step (use `pnpm pack` for unsigned local builds).

---

## 4. Windows installer and signing

The Windows installer uses the NSIS wizard. On a fresh install, choose a destination folder before installing. To smoke-test a release, install to a non-default folder on a second drive, launch OpenReel from the shortcut, then update and confirm the shortcut still points to that folder. The destination applies to app files. Projects, user settings and caches keep their existing locations.

The pinned Windows installer template includes [electron-builder’s per-user folder fix](https://github.com/electron-userland/electron-builder/pull/9769). The unpatched template can crash in `System.dll` before the folder picker opens. When updating the build tools, check that the new version includes the fix before dropping `patches/app-builder-lib@24.13.3.patch`. Test a fresh user profile as well as an upgrade. An existing install can skip the affected lookup.

Provide an OV/EV Authenticode certificate via env (used by electron-builder for the NSIS installer):

```bash
export CSC_LINK="/path/to/win-cert.pfx"   # or base64 of the .pfx
export CSC_KEY_PASSWORD="…"
```

In the release CI these come from the `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD` secrets. (Without them, the Windows installer is unsigned and triggers SmartScreen warnings — acceptable for internal testing only; the release workflow still builds it.)

---

## 5. Downloads and updates

While we restore the OpenReel domain, use the [Cloudflare website](https://open-reel.niiyeboah1996.workers.dev/) and the [latest public desktop release](https://github.com/Augani/openreel-video/releases/latest). The release includes Apple Silicon and Intel DMGs, a Windows x64 installer, and Linux x64 AppImage and Debian packages. Update from an older build that still checks the former domain by installing a current release manually once.

Desktop 1.2.2 and later use the generic electron-updater feed at `https://github.com/Augani/openreel-video/releases/latest/download`. Publish the platform manifests, macOS update ZIPs and blockmaps alongside the installers. The app checks for a newer version on launch, then offers **Download** and **Restart & Install**. The unsaved-changes guard runs before the restart. macOS updates require a signed build. Linux in-app updates use the AppImage.

## 6. Publishing a release

To prepare installers for review before tagging, update the version in the root, web and desktop package manifests. Push the candidate branch, then create a GitHub release draft for `vX.Y.Z` with `--draft --target <full-commit-sha>`. Run **Release Desktop** on that branch with `stage_draft` enabled and `publish` disabled. The workflow checks the draft and commit before uploading. It leaves the public update feed alone and refuses to replace existing draft assets. Complete the Mac signing and installer checks below before publication. With both options off, a manual branch run only checks and builds the installers.

Windows verification installs the packaged executable into a custom folder, compares the installed app archive with the build, and reinstalls it. Import, Inspector, AI, GPU recovery and early MCP requests must pass in the installed app before the installer is uploaded.

When merging a staged candidate, compare its Git tree with the merge commit before changing the draft target. If the trees differ, build and verify the new sources. Publish the verified draft as the latest release. If publication creates the tag, the workflow keeps the reviewed downloads intact.

For a tag-driven release, follow these steps.

1. Bump the version in the root, web and desktop package manifests, commit it, and push the matching `vX.Y.Z` tag to the public repository.
2. The [release workflow](../../.github/workflows/release.yml) builds the platform installers and stages the available assets in a draft GitHub release. With R2 credentials configured, it also maintains the optional mirror.
3. When macOS signing credentials are held locally, build and notarize both Mac architectures, then add their DMGs, update ZIPs, blockmaps and combined `latest-mac.yml` to the draft. Check Gatekeeper acceptance and verify each update manifest against the files in the draft.
4. Publish the completed release as the latest desktop release. The [website download endpoint](https://open-reel.niiyeboah1996.workers.dev/api/downloads) reads the public release and supplies the download buttons. Keep standalone Android and dependency releases outside the latest desktop feed.

The workflow reads the following optional credentials from GitHub Actions secrets.

| Credentials | Purpose |
|---|---|
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | Apple Developer ID signing identity |
| `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | Apple notarization |
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Windows Authenticode signing |
| `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Optional R2 mirror and manifest |

---

## 7. App identity

- Product name: **OpenReel** · appId: `video.openreel.desktop` · version: `apps/desktop/package.json`.
- Note: the GPU bundle id referenced in `src/main/index.ts` (`com.openreel.video`) differs from `video.openreel.desktop` — reconcile if a single identity is desired.

## What we (the product owner) must provide
1. ~~ffmpeg binaries / GPL attribution / auto-update~~ — **done** (§2, §5).
2. **macOS signing**: `MAC_CSC_LINK` / `MAC_CSC_KEY_PASSWORD` + `APPLE_ID` / `APPLE_APP_SPECIFIC_PASSWORD` / `APPLE_TEAM_ID` (§3, §6) — required for mac auto-update to install.
3. **Windows signing**: `WIN_CSC_LINK` / `WIN_CSC_KEY_PASSWORD`, or accept unsigned Windows (§4).
4. Fill in the real support / source-offer contact in `LICENSES/FFMPEG.md`.
