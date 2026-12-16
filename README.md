# thinkandwin

An offline SPXW credit spread simulator built with Rust and Tauri 2.
The default ticket uses invented prices. A separate experimental panel can request read-only market data and simulate fills. There is no broker order submission.

## Run on macOS

Install [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) including Xcode command line tools and stable Rust. From the repository root run

```sh
cargo test --manifest-path src-tauri/Cargo.toml
cargo run --manifest-path src-tauri/Cargo.toml
```

The static interface is embedded at build time. Run the interface test separately with Node 20 or newer using `node --test tests/*.mjs`. It uses a mock Tauri bridge. No frontend package install is needed. The first Cargo build needs network access. Review and commit Cargo.lock after the first successful build.

## Try a spread

Start with the synthetic 6800/6780 bull put at a $1.00 credit. One spread shows $100 maximum gain and $1,900 maximum loss before fees. Change quantity to two to exceed both sample caps. Change the scenario to mixed roots to see the preview clear.

The session is fixed at December 16, 2026. The scenario selector simulates invalid contracts and closed hours. It does not validate real exchange calendars, listings, roots or settlement metadata. The nickel grid and 20-spread ceiling are simulator assumptions. Fees are a flat amount per spread. Open risk is manual. These ticket inputs reset on reload. Paper positions are saved separately.

## Contributing

Keep calculations in src-tauri/src/risk.rs and add regression tests for boundary cases. Use synthetic fixtures only. Keep private data, brokerage credentials and account exports out of issues and commits. Before any live integration, validate contract metadata, session hours, quotes and order reconciliation independently.

MIT licensed. Independent project with no broker affiliation.

## macOS test build

Open the **Actions** tab and select a successful Desktop checks run. Download the macOS artifact matching your architecture and unzip both archives. This is a development build without Apple notarization. If macOS blocks it, use the source instructions above. The workflow tests only the runner's architecture.

## Expiration payoff

Enter a hypothetical SPX settlement to inspect the simulated net P&L. The chart shows the two strike boundaries and the linear transition between them. It assumes both legs settle together and deducts the entered fee once per spread. It does not estimate intraday marks, fill prices or stop execution.

## Synthetic chain picker

Open **Choose a simulated spread** with Same day selected. Each row uses the short bid minus the long ask, with no fill assumption. Picking a row copies its strike and credit into the editable ticket. Select again after changing the side or width. Prices are invented for UI testing and do not model option value. The fixed fixture is not a validated Schwab response. No login or network access is involved.

## Optional Schwab snapshot (experimental)

The default simulator needs no credentials. Use your own approved Schwab market-data application, separate from other tools. Never put keys, tokens or redirect URLs in source files, chat, shell history, screenshots or issues.

### macOS sign-in

1. Register the exact callback `https://127.0.0.1:8182` for the dedicated app. Load THINKANDWIN_APP_KEY and THINKANDWIN_APP_SECRET privately into the desktop process environment through a secure launcher. Do not embed credentials in a shared binary.
2. Open **Connect on macOS** and start sign-in in the default browser. After consenting at Schwab, the browser redirects to the loopback address. There is no local listener. Copy the full address from the browser into the masked app field within five minutes, complete sign-in, then clear the clipboard. Treat the redirect as private. A missing or mismatched state requires restarting sign-in.
3. OAuth tokens are kept in macOS Keychain for that client ID. A snapshot request refreshes the access token when fewer than 90 seconds remain. Refresh is only attempted during a data request, including optional polling. Sign in again if refresh authorization expires. **Forget local tokens** removes this app’s stored tokens for the configured client ID. Revoke authorization separately at Schwab if needed.

On other platforms only the developer-provided THINKANDWIN_MARKET_TOKEN process variable is supported. Native sign-in is macOS-only. The callback and provider-specific fields still need verification with an approved app.

Expand **Schwab · Read-only SPXW chain** and click **Fetch snapshot**. Each click requests the current Eastern date from the fixed Schwab market-data chains endpoint. There are no account or broker order calls. Optional polling is described below. The Rust command returns only normalized quotes to the webview. The simulator remains synthetic and cannot submit orders.

The parser expects explicit undelayed status, PM settlement, standard whole-point SPXW strikes, matching OCC dates, zero DTE and recent millisecond quote timestamps. It omits zero bids and expires rows after 60 seconds. This is a display filter, not an execution-quality check. The response shape has only been tested against synthetic fixtures. A missing field may cause a valid quote to be omitted.

## Paper desk

Choose a short contract and a matching long wing from a snapshot. One spread at a time, no broker orders. Entry uses short bid minus long ask. A later snapshot closes at short ask minus long bid. The fee is a round-trip estimate deducted once. The cap includes the full spread loss and fees. Only quotes younger than 15 seconds and within three seconds of each other are accepted. Missing or stale exit quotes leave the position open.

### Simulated exits

Manual exits are the default. Before entering, choose a profit target (25%, 50% or 75% of credit) and stop debit (1.5×, 2× or 3× credit). The pair locks at entry. For a $1.00 credit with 50% and 2×, a fresh closing debit at or below $0.50 triggers the target and at or above $2.00 triggers the stop. Both use the observed natural debit, not the threshold. A gap to $2.40 costs $140 before fees. The first exit ends monitoring for that spread. Thresholds exclude fees.

In the Schwab panel, fetch manually or enable 10-second refresh after entry. Polling is off after reload, sign-out, failed fetch or exit. Only the running page can evaluate snapshots. Sleep, navigation and network delays can miss crossings. Both quotes must update after entry. After expiration day (Eastern time), record a manual simulated settlement using the final index level. No automated settlement, order routing, fill guarantee or liquidity model is provided.

### Journal and dashboard

Replay and Schwab paper trades use separate versioned localStorage keys. Use one window per ledger. Saved entries include contract symbols, times, fees, thresholds and simulated fills. The journal stores no OAuth values. Local storage is not encrypted, backed up or synced. Browser file storage can vary by browser and path. Export CSV before clearing site data or switching devices. The UI warns if storage cannot be read, and a failed write does not commit a fill. Positions from earlier in-memory builds cannot be recovered.

Net P&L and the line chart accumulate closed trades after fees. Win rate counts strictly profitable closes over all closes. Open risk is maximum contractual loss plus fees. CSV timestamps are UTC, with simulated timestamps for replay. Monetary amounts are dollars per spread. Replay and paper results do not establish actual execution quality.

## Try an offline trade

Open [ui/replay.html](ui/replay.html) locally in a browser or follow the practice link in the desktop app. No Rust installation or credentials are needed for the browser version. The constructed prices and click-driven clock are for testing mechanics only. At the default settings, simulate entry, narrow the spread twice and simulate exit. The ledger should show $27.50 after fees. Reload restores the ledger and any open replay at its entry quote.
