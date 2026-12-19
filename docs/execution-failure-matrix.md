# Beta 5.25 candidate — execution failure-recovery test matrix

This branch adds deterministic Rust regression tests for **existing** fail-closed
order-recovery predicates. It does not add background trading, broker requests,
retry behavior, or automatic actions, and it does not change release/version
identifiers. Its purpose is to make a future Beta 5.25 safety review evidence-based.

## What the automated tests actually exercise

| Failure class | Production gate exercised | Expected result |
| --- | --- | --- |
| Delayed broker updates, pending cancel/replace | `recovery::phase` | Remains pending rather than claiming fill/no-fill |
| Conflicting partial execution evidence and terminal status | `recovery::phase` | Remains partial; never treated as clean no-fill |
| Lost acknowledgment, two matching candidates | `recovery::unique_candidate` | Refuses to pick one |
| Lost acknowledgment, stale/old/foreign candidate | `recovery::unique_candidate` | Refuses recovery |
| Broker order detail with changed legs, duration, price or strategy | `Order::matches` | Rejects candidate |
| Restart with unresolved replacement journal | `Journal` serialization and `change` | Previous ID preserved; new edit refused |
| Cancel/replace while working quantity no longer matches | `recovery::change` | Mutation rejected |
| Filled/rejected/canceled order or ambiguous execution | `recovery::change` | Mutation rejected |
| Missing positions, missing orders, or incomplete account snapshot | `recovery::flat` | Flat account not confirmed |
| Uneven or duplicate leg executions | `recovery::execution_price` | No verified fill price produced |

These checks complement the existing live-management, partial-close,
position-reconciliation, risk-budget, and UI confirmation tests.

## Important gaps — **not** simulated or proven

The tests are pure fixtures. They **do not** emulate Schwab OAuth expiry, TLS
connection drops, 201/Location response transport failure, real REST polling,
local secure-storage corruption, process termination, or an actual automated exit
after restart. Those cases need injectable broker and storage interfaces plus
process-level integration tests. They must not be described as passed stress
tests based on this suite alone.

The source's order journal is written before order submissions; ambiguous
writes are reconciled rather than blindly retried. The current REST reconciler
does not use qualified Schwab account-activity streaming. Do not infer live
execution guarantees from the fixture test outcomes.

## Next integration-test phase

1. Introduce a broker read/write mock behind the current API transport, without
   changing production authorization and write semantics.
2. Support deterministic injected 401, 429, 5xx, connection reset, 12-second
   write timeout, malformed Location, duplicate/delayed order-state responses,
   and expired token refresh; assert no implicit second POST/PUT.
3. Use an isolated mock journal for crash/restart boundaries immediately
   before write, after remote acceptance but before local acknowledgment, and
   during cancel/replace.
4. Test that entries and exits are fenced whenever broker state or both legs
   cannot be established; test manual recovery and subsequent safe resumption.
5. Run CI on macOS and Windows, then controlled Schwab paper-account validation.
   Any live account test must be separately approved, supervised and documented.

**Rule:** CI green means these fixture assertions pass; it does not certify
real-money safety or that a remote order can always be recovered.
