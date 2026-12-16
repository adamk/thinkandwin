'use strict';
// One index point equals 10,000 cents per spread. Clamp intrinsic value at the wing.
function settlement(t, p, spot) {
  const sign = t.side === 'P' ? -1 : 1;
  const wing = t.strike + sign * t.width;
  const low = Math.min(t.strike, wing);
  const high = Math.max(t.strike, wing);
  const intrinsic = Math.min(t.width * 100, Math.max(0,
    sign * (Math.round(spot * 100) - t.strike * 100)));
  const pnl = p.gain - intrinsic * 100 * t.qty;
  const y = value => 12 + 92 * (p.gain - value) / (p.gain + p.risk);
  const x = 110 + 180 * (spot - low) / t.width;
  const left = sign === 1 ? 12 : 104;
  return {pnl, low, high, x, y: y(pnl), zero: y(0),
    curve: 'M8 ' + left + ' H110 L290 ' + (116 - left) + ' H392'};
}
