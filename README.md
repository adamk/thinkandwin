# thinkandwin

A Rust and Tauri 2 desktop app for paper trading same-day SPXW credit spreads. Practice with invented prices or connect your own Schwab market data app for read-only option chain snapshots. **All fills are simulated. The app cannot submit broker orders.**

## Try it without a brokerage account

Download the repository and open [ui/replay.html](ui/replay.html) in a browser. Simulate an entry, narrow the spread twice and simulate an exit. With the default settings, the journal shows $27.50 after fees. Replay has its own journal and an artificial clock.

## Paper desk

- Build a bull put or bear call spread by strike and width. The ticket selects the exact long strike.
- Choose 5Δ, 10Δ, 15Δ or 20Δ to find the closest absolute delta within three delta points. The app filters for OTM strikes when a valid underlying price is available. The strike stays fixed until you change it.
- Compare credit, maximum risk and maximum return on capital. Max ROC is maximum profit after fees divided by maximum risk including fees.
- Monitor unrealized P&L after fees, premium captured before fees and closing debit. Export closed trades to CSV.

## Run on macOS

Install [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) including Xcode command line tools and stable Rust. From the repository root run

```sh
cargo test --manifest-path src-tauri/Cargo.toml
cargo run --manifest-path src-tauri/Cargo.toml
```

The static interface is embedded at build time. Run the interface test separately with Node 20 or newer using `node --test tests/*.mjs`. It uses a mock Tauri bridge. No frontend package install is needed. The first Cargo build needs network access. The repository includes Cargo.lock for reproducible dependency resolution.

## Try a spread

Open **Practice** and start with the synthetic 6800/6780 bull put at a $1.00 credit. One spread shows $100 maximum gain and $1,900 maximum loss before fees. Change quantity to two to exceed both sample caps. Change the scenario to mixed roots to see the preview clear.

The offline practice session is fixed at December 16, 2026. The scenario selector simulates invalid contracts and closed hours. It does not validate real exchange calendars, listings, roots or settlement metadata. The nickel grid and 20-spread ceiling are simulator assumptions. Fees are a flat amount per spread. Open risk is manual. These ticket inputs reset on reload. Paper positions are saved separately.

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
2. Open **Connection details → Connect on macOS** and start sign-in in the default browser. After consenting at Schwab, the browser redirects to the loopback address. There is no local listener. Copy the full address from the browser into the masked app field within five minutes, complete sign-in, then clear the clipboard. Treat the redirect as private. A missing or mismatched state requires restarting sign-in.
3. OAuth tokens are kept in macOS Keychain for that client ID. A snapshot request refreshes the access token when fewer than 90 seconds remain. Refresh is only attempted during a data request, including optional polling. Sign in again if refresh authorization expires. **Forget local tokens** removes this app’s stored tokens for the configured client ID. Revoke authorization separately at Schwab if needed.

On other platforms only the developer-provided THINKANDWIN_MARKET_TOKEN process variable is supported. Native sign-in is macOS-only. The callback and provider-specific fields still need verification with an approved app.

On the **Paper desk**, click **Fetch snapshot**. Each click requests the current Eastern date from the fixed Schwab market-data chains endpoint. There are no account or broker order calls. Optional polling is described below. The Rust command returns only normalized quotes to the webview. The simulator remains synthetic and cannot submit orders.

The parser expects explicit undelayed status, PM settlement, standard whole-point SPXW strikes, matching OCC dates, zero DTE and recent millisecond quote timestamps. It omits zero bids and expires rows after 60 seconds. This is a display filter, not an execution-quality check. The response shape has only been tested against synthetic fixtures. A missing field may cause a valid quote to be omitted.

## Fill assumptions

The paper desk supports one spread at a time. Pick an execution model before entry. The model stays fixed through the close.

| Model | Opening credit | Closing debit |
| --- | --- | --- |
| Natural (default) | Short bid − long ask | Short ask − long bid |
| Midpoint | Average of the two natural prices | Same calculation on updated quotes |
| Custom slippage | Midpoint less slippage | Midpoint plus slippage |

Slippage applies once per spread per fill. At 0.02 points, it costs $2 on entry and $2 on exit relative to midpoint. Modeled prices can fall between ticks. Fees are a separate round-trip estimate. The risk cap includes fees.

### Simulated exits

Open **Risk & exits** to change the default 50% profit target and 2× credit stop or select manual exits. A $1.00 credit with these defaults closes at a modeled debit of 0.50 or less, or 2.00 or more. A gap to 2.40 costs $140 before fees. Actual simulated exits use the observed modeled debit. Triggers exclude fees.

Typing a strike or selecting a matching delta starts 10-second updates. Entry starts monitoring automatically. Both legs must be under 15 seconds old and within three seconds of one another. Both must update after entry to close. Polling stops after exit, failed fetch, sign-out or reload. Re-enable it after reopening a position from the journal. Sleep and network delays can miss crossings. After expiration day (Eastern time) you can manually record settlement.

### Local journal

The app stores open positions and closed trades locally. Keep one window per journal. Local storage is unencrypted and clearing it removes journal data. Export closed trades before clearing site data. CSV timestamps are UTC and dollar amounts are per spread. Older entries use Natural pricing. Simulated results do not establish live execution quality.
