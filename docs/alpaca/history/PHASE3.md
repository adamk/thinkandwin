> Historical standalone design record from commit `970e868`. For current setup and behavior see the [integrated Alpaca guide](../README.md). The commands and identifiers below refer to the retired architecture.

# Phase 3 implementation and test boundaries

## Delivered

1. Tauri v2 macOS and Windows native-shell source with separate app identifier
   `com.foxchasetrading.thinkandwin.alpaca` and zero invoke handlers.
2. Static asset bundling that excludes broker clients, account credentials,
   `.env` files and order APIs. Browser preview remains GET-only.
3. Pure local Paper state machine with durable application-isolated storage,
   explicit working orders, strict newer-quote requirement, same-expiration
   two-leg SPXW identity, source and size checks, and full-quantity quote-level
   simulated fills at the observed natural bid/ask.
4. Percentage capture and credit-multiple stop monitoring, with trigger
   **distinct from** later limit fill; unmatched closing limits remain working.
5. Realized and marked P&L, fee estimates, current balance, closed-equity
   series, CSV journal export, explicit next-day manual intrinsic settlement
   estimate (user-supplied official SPX level), and reset with limited prior-account archival.
6. Clearly labeled synthetic demo tick controls and optional import of successive
   authorized OPRA snapshots. No other source can be silently labeled OPRA.
7. Negative tests for storage loss/corruption, ambiguous repeated quotes, wrong
   strikes, no available size, no automatic settlement and risk-budget limits.

## Hard exclusions

- **No Alpaca-hosted Paper orders, live orders, API-key entry in webview, or
  brokerage activity stream.** Collector runs only as separate Node command.
- **Not a realistic execution guarantee.** Displayed leg quotes and sizes are
  necessary inputs, not sufficient evidence of a complex-order fill.
- **No partial fills or exchange queue modeling**; only all-or-nothing model.
- **No automatic settlement or end-of-day valuation**; a position cannot be
  closed without eligible fresh quotes and a later hypothetical fill.
- **No automatic background quote collection** in Tauri; import successive
  snapshots or use bundled manufactured demo ticks. Native Paper does not run
  when the app is closed.
- **No claim of native build success before CI results.** Rust toolchain is not
  available in the local test environment; GitHub macOS/Windows jobs build it.

## Acceptance gates before hosted Paper integration

- Confirm signed MLeg credit/debit conventions, permissions and fees against
  Alpaca's current API and a dedicated Paper account.
- Implement adapter-specific write-ahead intent, ambiguous-write fencing,
  stream-plus-REST reconciliation, balanced leg partial fills and recovery.
- Qualify on macOS/Windows, test process restart, storage errors and connection
  failures; never automatically retry an ambiguous order.
- Keep real trading absent until separately reviewed, explicitly enabled, and
  authorized with trading-specific risk acknowledgment.
