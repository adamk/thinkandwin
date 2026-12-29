import { parseSpxwSymbol, isFresh, matchShortDelta, quotePair } from './market.mjs';

/** Pure UI-side calculations. No broker write paths. SPXW multiplier: 100. */
const round = (n, places = 2) => Number(n.toFixed(places));

export function buildSpreads(rows, {side, width, spot = null, now, expirationCode = null} = {}) {
  if (!['P', 'C'].includes(side) || !Number.isSafeInteger(width) || width <= 0) return [];
  const quotes = rows.filter(q => q && q.side === side &&
    (!expirationCode || q.expirationCode === expirationCode));
  const map = new Map(quotes.map(q => [q.symbol, q]));
  const byStrike = new Map(quotes.map(q => [q.strike, q]));
  const result = [];
  const direction = side === 'P' ? -1 : 1;
  for (const short of quotes) {
    const long = byStrike.get(short.strike + direction * width);
    if (!long || !map.has(long.symbol)) continue;
    const p = quotePair(short, long, now, width);
    if (!p) continue;
    const otm = Number.isFinite(spot) ? (short.strike - spot) * direction > 0 : null;
    if (otm === false) continue;
    const fillModelUsable = !p.referenceOnly && [short.bidSize, long.askSize]
      .every(n => Number.isSafeInteger(n) && n > 0);
    result.push({ ...p, shortDelta: short.delta, longDelta: long.delta,
      distance: Number.isFinite(spot) ? round(Math.abs(short.strike - spot)) : null,
      otm, feed: short.feed, fillModelUsable, maxDisplayedLots: fillModelUsable ?
        Math.min(short.bidSize, long.askSize) : null });
  }
  return result.sort((a, b) => a.shortStrike - b.shortStrike);
}

export function chooseDelta(spreads, deltaTarget) {
  if (![5, 10, 15, 20].includes(deltaTarget)) return null;
  const suitable = spreads.filter(p => Number.isFinite(p.shortDelta) &&
    Math.abs(Math.abs(p.shortDelta) * 100 - deltaTarget) <= 3.000001);
  suitable.sort((a, b) =>
    Math.abs(Math.abs(a.shortDelta) * 100 - deltaTarget) - Math.abs(Math.abs(b.shortDelta) * 100 - deltaTarget)
    || Math.abs(a.shortDelta) - Math.abs(b.shortDelta));
  return suitable[0] || null;
}

export function spreadRisk(spread, {credit, quantity = 1, feePerContractPerSide = 0} = {}) {
  if (!spread || !Number.isInteger(quantity) || quantity < 1 || quantity > 30 ||
      !Number.isFinite(credit) || credit <= 0 || credit >= spread.width ||
      !Number.isFinite(feePerContractPerSide) || feePerContractPerSide < 0) return null;
  const grossCredit = credit * 100 * quantity;
  const grossMaxLoss = (spread.width - credit) * 100 * quantity;
  const estimatedRoundTripFees = feePerContractPerSide * quantity * 4;
  return Object.freeze({
    credit: round(credit), quantity, grossCredit: round(grossCredit),
    grossMaxLoss: round(grossMaxLoss), estimatedRoundTripFees: round(estimatedRoundTripFees),
    feeAdjustedMaxLoss: round(grossMaxLoss + estimatedRoundTripFees),
    breakEvenAtExpiration: round(spread.shortStrike + (spread.side === 'P' ? -credit : credit)),
    maxProfitAfterEstimatedFees: round(grossCredit - estimatedRoundTripFees),
  });
}

export function expirationPnl(spread, {credit, quantity = 1, feePerContractPerSide = 0, spotAtExpiration} = {}) {
  const risk = spreadRisk(spread, {credit, quantity, feePerContractPerSide});
  if (!risk || !Number.isFinite(spotAtExpiration) || spotAtExpiration < 0) return null;
  const short = spread.side === 'P' ? Math.max(0, spread.shortStrike - spotAtExpiration) :
    Math.max(0, spotAtExpiration - spread.shortStrike);
  const long = spread.side === 'P' ? Math.max(0, spread.longStrike - spotAtExpiration) :
    Math.max(0, spotAtExpiration - spread.longStrike);
  return round((credit - (short - long)) * 100 * quantity - risk.estimatedRoundTripFees);
}

export function eligibleAtQuote(spread, rows, {limitCredit, quantity = 1, afterTime = -Infinity, now} = {}) {
  // Conservative model feasibility check, NOT evidence of complex-order fill.
  const short = rows.find(r => r.symbol === spread?.short), long = rows.find(r => r.symbol === spread?.long);
  if (!short || !long || !isFresh(short, now) || !isFresh(long, now)) return {eligible: false, reason: 'Stale or missing quotes'};
  if (short.feed !== 'opra' || long.feed !== 'opra') return {eligible: false, reason: 'Indicative feed not eligible for execution modeling'};
  if (short.time <= afterTime || long.time <= afterTime) return {eligible: false, reason: 'No newer quote after order'};
  if (![short.bidSize, long.askSize].every(n => Number.isSafeInteger(n) && n >= quantity && quantity > 0)) {
    return {eligible: false, reason: 'Insufficient or unknown displayed leg size'};
  }
  if (!Number.isFinite(limitCredit) || limitCredit <= 0) return {eligible: false, reason: 'Invalid credit limit'};
  if (short.bid - long.ask + 1e-9 < limitCredit) return {eligible: false, reason: 'Natural credit below limit'};
  return {eligible: true, reason: 'Quote-level feasible only; complex-order fill unverified'};
}

export function normalizeWorkbenchFile(data) {
  if (!data || data.kind !== 'thinkandwin-Alpaca-readonly-v1' || !Array.isArray(data.rows) ||
      typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
      !Number.isFinite(Date.parse(data.capturedAt)) ||
      data.expirationCode !== data.date.slice(2).replaceAll('-', '')) {
    throw Error('Not a consistent thinkandwin-Alpaca read-only snapshot.');
  }
  if (!['opra','indicative','synthetic'].includes(data?.source?.feedRequested)) throw Error('Unknown snapshot source.');
  const feed=data.source.feedRequested;
  if ((Object.hasOwn(data,'broker') && data.broker!=='alpaca') ||
      (feed==='synthetic' ? !/^SYNTHETIC/.test(data.source.provider) : data.source.provider!=='Alpaca'))
    throw Error('Unexpected snapshot provider.');
  const seen = new Set();
  const rows = [];
  for (const r of data.rows) {
    if (!r || !/^SPXW\d{6}[PC]\d{8}$/.test(r.symbol) || !r.symbol.startsWith('SPXW'+data.expirationCode) || seen.has(r.symbol)) {
      throw Error('Invalid, mismatched, or duplicated contract.');
    }
    const contract=parseSpxwSymbol(r.symbol);
    if(!contract || Object.keys(contract).some(k=>contract[k]!==r[k]) || r.feed!==feed ||
       (Object.hasOwn(r,'broker') && r.broker!=='alpaca'))throw Error('Quote identity or feed mismatch.');
    seen.add(r.symbol);
    if (!Number.isFinite(r.bid) || !Number.isFinite(r.ask) || r.bid < 0 || r.ask < r.bid || !Number.isFinite(r.time)) continue;
    rows.push(r);
  }
  return {...data, rows, spot: Number.isFinite(data.spot) ? data.spot : null};
}
