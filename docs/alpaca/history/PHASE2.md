> Historical standalone design record from commit `970e868`. For current setup and behavior see the [integrated Alpaca guide](../README.md). The commands and identifiers below refer to the retired architecture.

# Phase 2 — implemented read-only workbench (December 20, 2026)

## Delivered

- Browser-based desktop-style spread board (local static web preview) with a synthetic sample.
- SPXW 0DTE bull put and bear call verticals; 5-, 10-, and 20-point widths; 5/10/15/20 short delta targeting where real Greeks are available; manual strike fallback.
- Local spread payoff and expiration P&L scenarios, natural and midpoint references, explicit fees, max profit/loss and break-even.
- **Alpaca read-only API client**: paper account GET; European-style SPXW contract GET; targeted option-snapshot GET batches of at most 100, requested OPRA or indicative; separate subscription-gated SPX spot GET.
- Explicit failure when chain pagination is incomplete; no automatic OPRA to indicative fallback; no fake delta.
- Read-only command that creates a sanitized local JSON snapshot for import into the workbench. Account response is minimized (no account numbers, keys, or raw response bodies) and account fetch is opt-in.
- Loopback-only static server with no order endpoints, no broker proxy, no local-data serving, no cookies, and strict asset whitelist.
- Cross-platform Node test suite and GitHub Actions workflow source.

## How to run

`npm test` and `npm run dev` (opens loopback URL printed by Node, no dependencies installed).

To collect current quotes with your own paper credentials (never commit `.env`):

```
export ALPACA_KEY_ID='...'
export ALPACA_SECRET_KEY='...'
node src/collect.mjs --date YYYY-MM-DD --feed opra
```

By default, contracts/quotes are **read-only**, no paper or live orders. Use `--feed indicative` *only* for reference-level exploration. The full chain requires all pages before returning. On a weekend there may be no 0DTE contracts for the requested date. Actual OPRA entitlement and `SPX` index feed access can be separate and may return HTTP 403. The terminal never silently substitutes SPY for SPX.

## Not yet done

- Not a Tauri app bundle; this is a portable local browser-based interactive workbench.
- No automatic trading, order submissions, order management or P&L journal, even to Alpaca Paper.
- No raw exchange fill/queue simulation; the feasibility calculation does not assert an actual complex-order fill.
- No custody of brokerage secrets in a browser. Credentials are used in the Node CLI process only.
- No Alpaca streaming, reconnect cursor, verified market-data entitlement, or real-time broker-paper lifecycle.
- No installed CI run until the new repository is created and code is pushed.

## Proposed Phase 3

Port this read-only workbench to Tauri with a distinct identifier and secure credential storage. Then add market-data streaming and a locally simulated paper journal, using shared test fixtures from the Schwab project. Keep broker-hosted paper order submission as a **later**, independently audited milestone, not an automatic follow-on.

## Security considerations

- `local-data/` is gitignored and local snapshots omit credentials and account identifiers. Avoid uploading snapshots publicly because quote data/subscription restrictions can still apply.
- Snapshot JSON can be fabricated or altered; `feedRequested: opra` represents the requested API feed, not independently verified exchange provenance. Use explicit validation before any execution-sensitive claim.
- This tool is not a trading account control surface; quotes, option pricing and payoff are research aids only.
