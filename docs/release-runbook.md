# Desktop release runbook

## Runtime and update qualification gates

After-pack writes and verifies an `assembled` inventory from the actual ASAR/unpacked resources before signing. After the last signature/notarization/staple operation, CI creates an external `.runtime.json` sidecar from final resource bytes and verifies it without changing the signed application. The sidecar travels with its matching installers. Missing production dependencies, unlocked versions, wrong dependency resolution, absent native payloads or required execution bits fail qualification. See [the source/build contract](source-build-contract.md).

Windows installers retain package signing, final artifact hash checks and runtime Authenticode verification. Native update transport and signed-payload rejection checks are available as optional manual diagnostics; publication and recovery do not require a separate qualification job, artifact or proof record. See [manual update verification commands and materials](../scripts/verify/update-qualification.md).

These repository gates do not themselves publish anything. Local macOS transport/integrity results do not substitute for native Windows Authenticode verification.

## Actions does not create any runs

Check the repository's **Actions** page before changing workflow triggers. GitHub can disable workflows on a fork even while the repository permissions API reports `enabled: true` and individual workflows report `active`. A manual dispatch returning `422: Actions has been disabled for this repository` and the page banner **Workflows on this fork have been disabled** identify this state.

After reviewing the configured workflows, use **I understand my workflows, go ahead and re-enable them** on that page. Confirm **Actions Enabled**, then retrigger the missing check through a new PR update or a workflow's supported manual dispatch. Verify a new run actually starts; the settings value alone does not prove recovery. Missed events are not evidence of a successful build or release. A PR build does not publish the main-channel installer.

The fork's GitHub Actions CI and release workflows currently target Windows x64 only (`windows-latest` / `windows-2022`). Hosted macOS jobs (`macos-15` / `macos-15-intel`) are disabled in `ci.yml`, `release.yml`, `ppt-font-layout.yml`, and `chat-handoff.yml`, while upstream macOS source code, packaging configuration, and manual verification scripts remain in the repository to minimize upstream sync conflicts.

## macOS manual packaging notes (disabled in CI)

This fork does not build or publish macOS installers in GitHub Actions. Its retained local macOS packaging configuration sets `identity: "-"` for explicit ad-hoc signing and disables hardened runtime, which otherwise rejects Electron frameworks carrying a different Team ID. Ad-hoc signing gives every executable a coherent local code signature and prevents producing an accidentally unsigned or structurally invalid app, but it does not establish a trusted publisher and cannot be submitted for Apple notarization.

If someone runs local macOS packaging manually, `scripts/verify-macos-package.mjs` validates strict deep `codesign` on the unpacked app, extracts the ZIP and validates its app, mounts the DMG read-only and validates its app, and invokes `spctl` to record Gatekeeper's result. An ad-hoc package is expected to be rejected by Gatekeeper; any malformed or missing signature fails verification.

After the first blocked launch of a manually packaged ad-hoc app, choose **System Settings → Privacy & Security → Open Anyway**. Do not remove quarantine attributes with `xattr` or disable Gatekeeper. If Developer ID credentials become available later, replace ad-hoc signing with Developer ID signing and Apple notarization before describing any macOS download as normally Gatekeeper-approved.

## Local Windows UKey signing runner

Windows packaging and signing run as separate jobs. The GitHub-hosted Windows runner builds an unsigned NSIS installer, checks the unpacked native runtime and real Harness client, and uploads a workflow artifact. The local macOS ARM64 runner downloads that installer and signs the installer container using Jsign and the SafeNet UKey, then regenerates its blockmap and `latest.yml`. This workflow does not call the retained `sign-windows-unpacked.mjs` tool and does not claim that every embedded PE was newly signed. Tag and prerelease publication depend only on the Windows UKey signing job; main development publication depends only on the `Windows x64` job and publishes unsigned Windows Dev packages. There is no separate post-signing installed-app job in the current fork workflow. Qualify the final installer, same-directory upgrades, rollback and Profile preservation before treating a release as ready.

The pinned Windows NSIS template stages the application in a sibling directory before closing the old app, then renames the old directory to a backup and promotes the staged directory. A failed extraction or rename restores the previous installation. The signed installer smoke also locks the old executable to verify that a failed upgrade leaves it runnable. A user-selected different directory is an independent installation: the installer does not automatically uninstall the previous directory, which remains available until the user removes it. Keep the user-selected installation directory when changing this template; the build adapter rejects unexpected upstream template changes.

JavaScript dependencies load from `app.asar`: Harness, pnpm and package commands all run on the Electron runtime, which reads the archive. `asarUnpack` keeps only what the OS loads or executes beside it (native addons and libraries, node-pty's `spawn-helper`, ripgrep, the LibreOffice engine and sherpa-onnx platform packages). node-pty and ripgrep map their binaries to `app.asar.unpacked` themselves; `build/office-engine-resolution.mjs` resolves the LibreOffice engine package there. The exact package size must be measured for the target artifact.  Neither platform ships an independent Node: Windows uses the packaged Electron executable in Node mode, and macOS runs package commands through the app's Helper in Node mode. This fork pins Electron 44.7.0 and qualifies its native-loader fingerprint through the target probe and real Harness startup; an earlier Electron 43.4.0 attempt failed during Harness boot even though the Koffi probe passed ([Windows CI evidence](https://github.com/dataelement/dsh-desktop/actions/runs/35972303467)). Qualify any Electron or native-loader change with packaged Windows Harness and final signed-installer gates.

Prepare the local runner once:

1. Register it with the `self-hosted`, `macOS`, and `ARM64` labels.
2. Install SafeNet Authentication Client and confirm `/usr/local/lib/libeTPkcs11.dylib` is readable.
3. Connect the UKey before pushing a release tag.
4. In the GitHub repository, open **Settings → Secrets and variables → Actions** and create a repository secret named `DESKTOP_WINDOWS_SIGNING_PIN` containing the UKey PIN. For stronger release controls, use an environment secret and add the matching `environment` to the `sign-windows` job.
5. Restrict release tag creation and workflow changes to trusted maintainers. A self-hosted runner can access any secret injected into its job.

The current UKey job uses `actions/setup-node` with `cache: npm`, then installs release tooling with `npm ci --ignore-scripts`. GitHub-hosted jobs also use the Actions npm cache. Clearing a runner's cache changes download work, not the requirement to use the locked release tooling and verify the artifact before signing.

The workflow pins Jsign 7.5 by SHA-256 and uses the SafeNet `ETOKEN` store, SHA-256 signing, and a DigiCert RFC 3161 timestamp. GitHub injects the PIN only into the signing step. The step copies it to a mode-`600` temporary file, removes it from the shell environment, and deletes the file when the step exits. The workflow never prints the PIN or passes it as a command-line argument.

The current Windows builder explicitly sets `verifyUpdateCodeSignature: false` and does not pin `signtoolOptions.publisherName`. Check the actual final installer's certificate and timestamp after UKey signing; an archive hash, a successful package build or a valid outer installer signature does not establish signatures for every embedded executable. Enabling publisher verification later requires a separately tested update migration, including the existing unsigned development channel. Never reuse a published tag; fix the issue and release a new version.
