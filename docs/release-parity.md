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
