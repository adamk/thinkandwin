# Shared release inputs

Use one reviewed commit from the public main branch for every edition. All
execution, UI, provider interfaces, tests and dependency changes enter through
public review. Keep connection details, routing data, signing and update trust
outside the source checkout, release logs and public CI. A private adapter that
needs to rewrite app sources blocks a release until a shared interface lands.

## Release gate

In a trusted fresh checkout, pin the approved full main commit independently
of the candidate directory. Check the public remote and CI for that commit.
Never accept an ID supplied by a private build folder as proof of approval.
Run the checker from the trusted checkout using Node 22 or newer.

```sh
set -eu
test "$(git rev-parse HEAD)" = "$APPROVED_SHA"
test "$(git rev-parse refs/remotes/origin/main)" = "$APPROVED_SHA"
work=$(mktemp -d)
node tools/parity.mjs "$APPROVED_SHA" . --export "$work/source" >"$work/source.json"
cat "$work/source.json"
cd "$work/source"
node --test tests/*.mjs
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

The exported directory has no Git metadata. Use it as the only source for
the native build. A prior build tree, ignored file, extra input, symlink,
submodule, mode mismatch on Unix, or missing file stops the gate. Use a fresh
directory on failure. Never sign a partial export. Windows checkouts should
disable automatic line-ending conversion for byte comparison.

To audit an existing clean candidate, replace the dot above with its path.
Keep the checker in the trusted checkout. The JSON receipt identifies the
source commit, tree, byte digest and application version. The Git blob IDs
match the repository's native object format. The SHA-256 digest covers
sorted relative paths and length-delimited file contents.

## What the receipt proves

The gate compares source inputs. It does not attest to a binary, prove a
commit was reviewed, measure socket reuse or certify external integrations.
Public CI exercises the gate before the desktop jobs. Require these jobs
in repository rules and make the same gate mandatory in the private signer.
Never accept a pre-existing receipt without verifying its inputs.

Before signing any configured build, verify that the private profile contains
only approved data, cannot override broker targets, exits, limits or journaling,
and uses the intended updater trust and signing identity. Review the actual
profile schema and native interfaces before enabling it. The current public
tree alone is insufficient to recreate a separately maintained local adapter.

Test legacy journal loading with sanitized fixtures, including missing trace
IDs, pending or ambiguous orders, partial fills, replacements, and scheduled
plans. Compare deterministic trade decisions for both configurations with
the same recorded quotes. Compare both legs, quantities, fee reserves,
rounding, trigger type, caps, recovery state and order count. Keep Paper
and Live trigger policy differences explicit. Never contact a broker in CI.

For each local release bind the source receipt, dependency lock, toolchain,
effective features, approved profile digest and signed artifact digest in the
local signing record. Check app and detached update signatures against the
installed trust material and verify update detection on an isolated copy.
The marketing version alone does not prove compatibility across release
channels. Keep the previous signed artifact and original journals until
verification and rollback rehearsal succeed.

## Optional managed macOS build

The default build uses direct quotes and the public updater. The opt-in
`managed-mac` Cargo feature selects signed bundle resources named `provider`
and `updater`. The former returns a Unix socket path on stdout and exits at
stdin EOF. The latter supports version checks and verified updates only from
the installed app. Neither adapter accepts executable paths from the WebView.
Missing adapters disable their respective operations. The managed build
uses snapshot GEX when present and the same instrument, age, account,
order and risk validation as the default build. Set MANAGED_VERSION at
compile time to the bundle's display version when using a distinct channel.
Keep adapters and signing inputs external to the verified export.

For pre-merge testing, record the exact PR head and base separately. A
candidate built from a PR does not establish that main has been updated.

## Optional managed premium reference

Keep licensed data, digests, local normalization code and receipts outside the repository and source export. Public builds require no reference. A managed build with no configured digest uses only locally observed credits. No external data request or writable database import is needed.

Use a trusted private source manifest and independently check the original file's hash. Export a separate normalized JSON array of rows in ascending date and slot order. Each row contains the ISO session date, five-minute start as integer minutes since midnight Eastern (570 through 955), then one block of nine natural credits per width. Legacy single-width input uses only the 20pt block.

```text
[date, slot, P5, C5, I5, P10, C10, I10, P15, C15, I15]
```

For both widths use an independently pinned source object with `schema` set to `spxw-dual-source-v2` and a `rows` array. The normalized file is a bare array. The tool requires exact row equality between the two files. Each dual row has 20 fields, with the nine **10pt** credits first and the nine **20pt** credits second. Both blocks use the order above. If a width has no samples, preserve its nine nulls. The generated `spxw-10-20-natural-cents-v2` resource keeps both distributions separate. The original `spxw-20-natural-cents-v1` remains readable for 20pt only.

Use integer hundredths of an SPX point, with null for missing values. Include at most 60 full sessions. Omit completely empty rows. Each series is the first eligible sample in its window. Preserve actual sampled four-leg credits independently of the two stored verticals. Compare every normalized date, slot, series and amount to the original data with an independent check. Never substitute, impute or synthesize observations. The packaging tool validates the original digest, structure and coverage, but cannot verify an external format conversion.

From the trusted checkout, use a new destination outside the checkout. The last argument is a trading date after the final sample for measuring eligibility.

```sh
node tools/prepare-premium.mjs "$ARCHIVE" "$SOURCE_SHA256" "$ROWS" "$PRIVATE_DIR/premium-reference.json" "$AS_OF"
```

Check the receipt against the approved manifest, including both entries in `byWidth` for dual resources. Verify the legacy projection and every new sample independently. Set PREMIUM_REFERENCE_SHA256 at managed compile time to the **output** digest. Include the exact generated file at Contents/Resources/premium-reference.json before code signing. Verify the extracted signed bundle and exercise the managed resource command offline. A missing, corrupted or invalid configured resource leaves ordinary local comparisons available and should fail release verification. Record both digests and source limitations privately. Never bundle the original data or enable this configuration in public CI.
