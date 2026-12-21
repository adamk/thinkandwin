# Beta 5.25 — release candidate and signing gate

**Candidate version:** `0.1.1-beta.5.25`  
**Planned tag:** `v0.1.1-beta.5.25`  
**Status:** Source release candidate only; do not treat a passing CI build as an
installable in-app update until a signed GitHub Release exists.

## Included

- Corrected Schwab Live balance to **Options buying power**, using only
  `securitiesAccount.currentBalances.optionBuyingPower`. If Schwab omits
  that field, new Live entries fail closed; cancellation and closing management
  are preserved.
- Read-only, throttled Schwab chain latency diagnostic on Paper.
- Failure-recovery regression coverage and Beta 5.24 execution analytics.

## Preconditions for publishing

1. Both macOS arm64 and Windows x64 release-candidate CI jobs succeed at the
   **exact tag commit**. Verify macOS app bundle starts and Windows NSIS
   installer starts on a desktop, and confirm no broker orders are sent.
2. Verify Schwab optionBuyingPower mapping against a non-sensitive account
   display; missing data must show **—** and block new entry.
3. No active Live orders, local automated exits, or working Paper orders during
   updater testing. Do not test the updater with an open Live position.
4. Private **Tauri updater signing key stays on the owner Mac**, never in
   GitHub repositories, Actions secrets, chat, release notes, or build logs.
5. Confirm the Tauri signing public key in `src-tauri/tauri.conf.json`
   corresponds to the existing installed app. **Do not rotate it.**
6. Publish only after the same package hashes are signed, and verify the
   signatures and versions with the installed updater.

## Exact release assets expected by the existing updater

For tag `v0.1.1-beta.5.25`:

- `thinkandwin-macos-arm64.zip` — manual install
- `thinkandwin-macos-arm64.app.tar.gz` — in-app macOS updater payload
- `thinkandwin-macos-arm64.app.tar.gz.sig` — signature of **the tarball**
- `thinkandwin-windows-x64-setup.exe` — Windows installer and update payload
- `thinkandwin-windows-x64-setup.exe.sig` — signature of **the EXE**
- `SHA256SUMS.txt` — hashes of shipped payloads

Both updater signatures must be **bound to version 0.1.1-beta.5.25**, as
`requireSignedVersion` is enabled. The installed app fetches the GitHub
Releases list, selects versions newer than its compiled-in version, and checks
for the matching platform ZIP/EXE before offering an update. A source merge,
tag alone, CI artifact alone, draft release, or a release without matching
assets will not provide the update.

## Owner-side signing (reference, not automated)

After obtaining the **tested, byte-identical** CI packages on the owner Mac,
extract the macOS ZIP. Build the archive from the verified app bundle and keep
its original app bundle identity. Independently check platform files and their
hashes. Sign using the **existing** local Tauri private key; do not generate a
new key.

Example signer invocation, substituting only the already-held private-key path:

```bash
npx --yes @tauri-apps/cli@2 signer sign \
  --private-key-path "$TAURI_SIGNING_PRIVATE_KEY_PATH" \
  --app-version 0.1.1-beta.5.25 \
  thinkandwin-macos-arm64.app.tar.gz
npx --yes @tauri-apps/cli@2 signer sign \
  --private-key-path "$TAURI_SIGNING_PRIVATE_KEY_PATH" \
  --app-version 0.1.1-beta.5.25 \
  thinkandwin-windows-x64-setup.exe
```

Use the same private-key password mechanism as earlier releases; **never put
the password or key text in shell history**. The `signer sign` output may
require renaming its generated .sig file to the exact expected asset name.
Confirm each signature verifies **before upload**. Do not sign a repacked or
modified executable after taking its checksum.

Only then create the final GitHub Release and upload all assets. Validate
`Check for Updates` from a previously installed signed build and confirm
a clean restart. Avoid forcing in-app installation if credentials, permissions
or local exit activity make the upgrade unsafe.

**No release is automatically published by this document or CI.**
