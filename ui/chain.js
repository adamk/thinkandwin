'use strict';
// Fixed replay only. Never infer a series from its strike or expiration alone.
function vertical(snapshot, side, strike, width) {
  if (snapshot.symbol !== '$SPX' || !['P','C'].includes(side) ||
      !Number.isInteger(width) || width <= 0) throw Error('Invalid chain selection');
  function leg(k) {
    const symbol = 'SPXW  261216' + side + String(k * 1000).padStart(8, '0');
    const rows = snapshot[side === 'P' ? 'putExpDateMap' : 'callExpDateMap']
      ?.['2026-12-16:0']?.[k.toFixed(1)];
    const matches = rows?.filter(q => q.symbol === symbol);
    if (matches?.length !== 1) throw Error('Missing or ambiguous SPXW contract');
    const q = matches[0];
    if (q.strikePrice !== k || q.settlementType !== 'P' || q.multiplier !== 100 ||
        q.nonStandard !== false || q.daysToExpiration !== 0 ||
        ![q.bid,q.ask].every(v => Number.isFinite(v) && v > 0 && v < 10000 &&
          Math.abs(v * 100 - Math.round(v * 100)) < 1e-7) || q.bid > q.ask)
      throw Error('Invalid contract or quote');
    return q;
  }
  const short = leg(strike);
  const long = leg(strike + (side === 'P' ? -width : width));
  const credit = Math.round(short.bid * 100) - Math.round(long.ask * 100);
  if (credit <= 0 || credit >= width * 100 || credit % 5)
    throw Error('No eligible natural credit');
  return {short, long, credit};
}

function demoChain() {
  const data = {symbol:'$SPX'};
  for (const side of ['P','C']) {
    const strikes = {};
    for (let k = 6660; k <= 6940; k += 5) {
      const d = (k - 6800) * (side === 'P' ? 1 : -1);
      const bid = Math.max(5, 220 + (d > 0 ? 80 : 6) * d);
      strikes[k.toFixed(1)] = [{
        symbol:'SPXW  261216' + side + String(k * 1000).padStart(8, '0'),
        strikePrice:k, multiplier:100, settlementType:'P', nonStandard:false,
        daysToExpiration:0, bid:bid / 100, ask:(bid + 20) / 100
      }];
    }
    data[side === 'P' ? 'putExpDateMap' : 'callExpDateMap'] = {'2026-12-16:0':strikes};
  }
  return data;
}
