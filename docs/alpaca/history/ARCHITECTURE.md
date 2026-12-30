> Historical standalone design record from commit `970e868`. For current setup and behavior see the [integrated Alpaca guide](../README.md). The commands and identifiers below refer to the retired architecture.

# Phase 1 port architecture

**Intent:** Keep Schwab's thinkandwin app unchanged and develop Alpaca in a separate repo with separate identifiers, journals, and updater.

## Required adapter boundaries

| Interface | Alpaca development target | Source of truth |
|---|---|---|
| `MarketData.listContracts` | Read-only Trading API contracts by underlying `SPX`, root filter `SPXW` | Contract details + expiration/settlement |
| `MarketData.snapshot` | Market Data option chain `SPX` under OPRA entitlement | Bid/ask/size/time/optional delta |
| `MarketData.spot` | Subscription-gated index-value feed (`SPX`) | SPX index, not SPY proxy |
| `Account.snapshot` | Paper Trading API GET | Buying power and option permissions |
| `Order.submit` | **Not implemented** | Later paper MLeg only after sign validation |
| `Order.state` | REST reconciliation + `trade_updates` | Broker-confirmed state |
| `RiskEngine` | Port existing thinkandwin guardrails | Frozen app policy, independent of broker |
| `Simulator` | Existing local Paper rules; evaluate against Alpaca Paper separately | Quotes ≠ fills |

## Core invariants

- Only SPXW PM-settled, same-day 1:1 credit verticals in first release.
- All strikes/expirations must match exact contracts; no substitutions.
- Market-data quotes must be OPRA and <15 seconds old for execution-model comparisons.
- If delta is unavailable, disable auto-select rather than fabricate it.
- Do not use alternative SPY prices for SPX without explicit labeling and validation.
- Write-ahead order journal and idempotency tracking before any network write.
- Never automatically replay a submission after timeout or ambiguous acknowledgment.
- Partial fills, replacement races, and network gaps block additional orders until reconciled.
- Live mode cannot be compiled/enabled in paper-only stage.

## Sign/encoding to verify in Alpaca paper account before order code

1. For a two-leg credit opening, establish the correct sign of `limit_price` in Alpaca's current MLeg API; confirm native paper response and fill fields. Do **not** assume Schwab's positive `NET_CREDIT` convention transfers.
2. Reconcile executed quantity at both legs, not merely aggregate order status.
3. Confirm available OPRA quote timestamps, quality, size fields, Greeks availability on 0DTE, and the spot index entitlement.
4. Confirm full account lifecycle: order accepted, working, partially filled, filled, rejected, replaced, canceled, expired.
5. Confirm fee model with actual Alpaca paper/live account notices; do not carry Schwab's fee defaults over unexamined.

## Acceptance before any live feature

- All failure-injection and simulation tests passing on macOS and Windows.
- Broker-hosted paper-only MLeg successful test and verified recovery from interrupted writes.
- No implicit duplicate submission on timeout, no secret logging, no cross-account leakage.
- Explicit human confirmation, risk disclosure, and separate live-credential opt-in.
