# Schwab options buying power — Live account balance correction

The Live account snapshot previously mapped `securitiesAccount.currentBalances.buyingPower`
to the generic **Buying power** field. That number can include equity/margin buying
power and must not be treated as usable SPXW options buying power. For example,
an account with $4,000 cash may report $8,000 in stock buying power.

The Live balance card and the existing internal `power` risk gate now refer
**only** to `securitiesAccount.currentBalances.optionBuyingPower`, where
Schwab supplies that field. The display reads **Options buying power**.
The code does not infer this from `buyingPower`, `stockBuyingPower`,
`availableFunds`, `cashBalance`, or opening-day balances. If it is missing,
null or invalid, the UI shows **—** and new Live entries are blocked by the
existing buying-power validation. Cancel/close management remains available.

This is deliberately fail-closed: Schwab can return different balance shapes
for cash and margin accounts, and option buying power may not be exposed for
every account. Do not equate a missing field with zero, and do not substitute
two-times equity as though it were option buying power.

The per-trade contractual maximum loss plus estimated fees remains subject to
the existing daily-risk, buying-power, and equity guards. A broker-reported
options buying power is still **not** a guarantee that Schwab will accept a
specific credit spread or its margin requirement. Confirm with Schwab directly.

No broker orders, endpoint changes, automated entries, stop behavior,
or quote-processing changes are part of this correction.

## Validation

- A synthetic margin balance with $8,000 stock power and $3,500 options
  buying power must project $3,500.
- Missing optionBuyingPower must never fall back to stock buying power.
- Zero is a valid numeric option buying-power value; invalid and negative
  values must be treated as unavailable.
- Inspect live *non-sensitive* account values in the Schwab UI for agreement
  before relying on the display; do not publish raw account responses.
