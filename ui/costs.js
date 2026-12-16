'use strict';
function contractCost(value){
  if(!/^\d{1,2}(\.\d{1,2})?$/.test(value))throw Error('Enter estimated cost per contract from 0 to 99.99.');
  return Math.round(Number(value)*100);
}
function costPreview(pair,limit,qty,take,fee){
  const fees=fee*4*qty;
  const target=take?Math.floor(limit*(100-take)/50000)*500:0;
  const slip=((pair.credit+pair.debit)/2-limit)*qty;
  return 'Est. round trip '+dollars(fees)+' · '+(take?'Net at target ':'Net at zero debit ')+
    (take&&target<500?'unavailable':dollars((limit-target)*qty-fees))+
    ' · '+(slip<0?'Improvement':'Slippage')+' vs quote mid at entry limit '+dollars(Math.abs(slip));
}
