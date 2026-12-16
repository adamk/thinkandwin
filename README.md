# thinkandwin

An offline SPXW credit spread simulator built with Rust and Tauri 2.
This early source preview has no brokerage connection, live quotes or order submission.

## Run on macOS

Install [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) including Xcode command line tools and stable Rust. From the repository root run

```sh
cargo test --manifest-path src-tauri/Cargo.toml
cargo run --manifest-path src-tauri/Cargo.toml
```

The static interface is embedded at build time. Run the interface test separately with Node 20 or newer using `node --test tests/*.mjs`. It uses a mock Tauri bridge. No frontend package install is needed. The first Cargo build needs network access. Review and commit Cargo.lock after the first successful build.

## Try a spread

Start with the synthetic 6800/6780 bull put at a $1.00 credit. One spread shows $100 maximum gain and $1,900 maximum loss before fees. Change quantity to two to exceed both sample caps. Change the scenario to mixed roots to see the preview clear.

The session is fixed at December 16, 2026. The scenario selector simulates invalid contracts and closed hours. It does not validate real exchange calendars, listings, roots or settlement metadata. The nickel grid and 20-spread ceiling are simulator assumptions. Fees are a flat amount per spread. Open risk is manual. No inputs persist.

## Contributing

Keep calculations in src-tauri/src/risk.rs and add regression tests for boundary cases. Use synthetic fixtures only. Keep private data, brokerage credentials and account exports out of issues and commits. Before any live integration, validate contract metadata, session hours, quotes and order reconciliation independently.

MIT licensed. Independent project with no broker affiliation.

## macOS test build

Open the **Actions** tab and select a successful Desktop checks run. Download the macOS artifact matching your architecture and unzip both archives. This is a development build without Apple notarization. If macOS blocks it, use the source instructions above. The workflow tests only the runner's architecture.

## Expiration payoff

Enter a hypothetical SPX settlement to inspect the simulated net P&L. The chart shows the two strike boundaries and the linear transition between them. It assumes both legs settle together and deducts the entered fee once per spread. It does not estimate intraday marks, fill prices or stop execution.

## Synthetic chain picker

Open **Choose a simulated spread** with Same day selected. Each row uses the short bid minus the long ask, with no fill assumption. Picking a row copies its strike and credit into the editable ticket. Select again after changing the side or width. Prices are invented for UI testing and do not model option value. The fixed fixture is not a validated Schwab response. No login or network access is involved.
