/**
 * Pure read-only functions for an Alpaca SPXW 0DTE adapter.
 * No network, credentials, execution, or implied fill guarantees.
 */

export const QUOTE_MAX_AGE_MS = 15_000;
const SPXW = /^SPXW(\d{6})([PC])(\d{8})$/;

export function parseSpxwSymbol(symbol) {
  if (typeof symbol !== 'string') return null;
  const m = SPXW.exec(symbol);
  if (!m) return null;
  const strike = Number(m[3]) / 1000;
  if (!Number.isFinite(strike) || strike <= 0) return null;
  return Object.freeze({
    symbol,
    expirationCode: m[1],
    side: m[2],
    strike,
    underlying: 'SPX',
    root: 'SPXW',
  });
}

export function normalizeOptionSnapshot(symbol, snapshot, { feed = 'unknown' } = {}) {
  const contract = parseSpxwSymbol(symbol);
  if (!contract || !snapshot || typeof snapshot !== 'object') return null;
  const q = snapshot.latestQuote ?? snapshot.latest_quote ?? snapshot;
  const rawBid = q.bp ?? q.bid_price ?? q.bid;
  const rawAsk = q.ap ?? q.ask_price ?? q.ask;
  if (rawBid == null || rawAsk == null) return null;
  const bid = Number(rawBid);
  const ask = Number(rawAsk);
  const bidSize = q.bs ?? q.bid_size ?? q.bidSize;
  const askSize = q.as ?? q.ask_size ?? q.askSize;
  const time = Date.parse(q.t ?? q.timestamp ?? q.time);
  if (![bid, ask].every(Number.isFinite) || bid < 0 || ask < 0 || ask < bid || !Number.isFinite(time)) return null;
  const greeks = snapshot.greeks ?? {};
  const rawDelta = greeks.delta ?? snapshot.delta;
  const delta = rawDelta == null ? null : Number(rawDelta);
  const validDelta = Number.isFinite(delta) && Math.abs(delta) <= 1 &&
    ((contract.side === 'P' && delta < 0) || (contract.side === 'C' && delta > 0));
  const validSize = s => s != null && Number.isInteger(Number(s)) && Number(s) >= 0 ? Number(s) : null;
  return Object.freeze({
    ...contract,
    bid, ask, bidSize: validSize(bidSize), askSize: validSize(askSize),
    time,
    delta: validDelta ? delta : null,
    feed,
  });
}

export function isFresh(row, now, maxAgeMs = QUOTE_MAX_AGE_MS) {
  return !!row && Number.isFinite(row.time) && Number.isFinite(now) &&
    now >= row.time && now - row.time < maxAgeMs;
}

export const PAIR_MAX_SKEW_MS = 1_500;
export function synchronizedPair(short, long, now) {
  return isFresh(short, now) && isFresh(long, now) &&
    Math.abs(short.time - long.time) <= PAIR_MAX_SKEW_MS;
}

export function quotePair(short, long, now, width) {
  if (!synchronizedPair(short, long, now)) return null;
  if (!Number.isFinite(width) || width <= 0) return null;
  if (short.symbol === long.symbol || short.expirationCode !== long.expirationCode ||
      short.side !== long.side || short.root !== 'SPXW' || long.root !== 'SPXW') return null;
  const expected = short.side === 'P' ? short.strike - width : short.strike + width;
  if (long.strike !== expected) return null;
  const naturalCredit = short.bid - long.ask;
  const naturalCloseDebit = short.ask - long.bid;
  if (!Number.isFinite(naturalCredit) || naturalCredit <= 0 ||
      !Number.isFinite(naturalCloseDebit) || naturalCloseDebit < naturalCredit ||
      naturalCloseDebit >= width) return null;
  return Object.freeze({
    short: short.symbol,
    long: long.symbol,
    shortStrike: short.strike,
    longStrike: long.strike,
    width,
    side: short.side,
    naturalCredit,
    naturalCloseDebit,
    midpoint: (naturalCredit + naturalCloseDebit) / 2,
    skewMs: Math.abs(short.time-long.time),
    oldestQuoteTime: Math.min(short.time, long.time),
    referenceOnly: short.feed !== 'opra' || long.feed !== 'opra',
  });
}

/**
 * Mirrors thinkandwin's short-leg delta target convention. Returns null when
 * unavailable; 0DTE Alpaca Greeks may be missing, so never synthesize one.
 */
export function matchShortDelta(rows, {side, width, deltaTarget, spot, now}) {
  if (!['P', 'C'].includes(side) || ![5, 10, 15, 20].includes(deltaTarget)) return null;
  const direction = side === 'P' ? -1 : 1;
  const candidates = [];
  for (const short of rows) {
    if (!isFresh(short, now) || short.side !== side || short.delta == null) continue;
    if (Number.isFinite(spot) && (short.strike - spot) * direction <= 0) continue;
    const error = Math.abs(100 * Math.abs(short.delta) - deltaTarget);
    if (error > 3.000001) continue;
    const long = rows.find(x => x.symbol !== short.symbol && x.side === side &&
      x.strike === short.strike + direction * width &&
      x.expirationCode === short.expirationCode);
    const pair = quotePair(short, long, now, width);
    if (pair) candidates.push({short, pair, error});
  }
  candidates.sort((a,b) => a.error - b.error || Math.abs(a.short.delta) - Math.abs(b.short.delta));
  return candidates[0] ?? null;
}

export function selectManualSpread(rows, {side, shortStrike, width, expirationCode, now}) {
  const short = rows.find(x => x.side === side && x.strike === shortStrike && x.expirationCode === expirationCode);
  const wing = side === 'P' ? shortStrike - width : shortStrike + width;
  const long = rows.find(x => x.side === side && x.strike === wing && x.expirationCode === expirationCode);
  return quotePair(short, long, now, width);
}
