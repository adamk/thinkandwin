'use strict';
function contractCost(value){
  if(!/^\d{1,2}(\.\d{1,2})?$/.test(value))throw Error('Enter estimated cost per contract from 0 to 99.99.');
  return Math.round(Number(value)*100);
}
function costPreview(pair,limit,qty,take,fee,extra=0){
  const fees=fee*4*qty+extra;
  const target=take?Math.floor(limit*(100-take)/50000)*500:0;
  const slip=((pair.credit+pair.debit)/2-limit)*qty;
  return 'Est. round trip '+dollars(fees)+' · '+(take?'Net at target ':'Net at zero debit ')+
    (take&&target<500?'unavailable':dollars((limit-target)*qty-fees))+
    ' · '+(slip<0?'Improvement':'Slippage')+' vs quote mid at entry limit '+dollars(Math.abs(slip));
}

// Account cents per spread. Never substitute an automatic limit for invalid input.
function setEntryMode(field){
  const price=field('Price');
  price.readOnly=field('Pricing').value!=='Custom';
  price.placeholder=price.readOnly?'Auto':'Required';
  price.value='';
}
function entryCredit(field,pair){
  const mode=field('Pricing').value, price=field('Price');
  let limit;
  if(mode==='Custom'){
    if(!/^(?:[0-9]+|[0-9]*[.][0-9]{1,2})$/.test(price.value))throw Error('Enter a custom credit in 0.05-point steps.');
    limit=Math.round(Number(price.value)*10000);
  }else{
    if(mode!=='Mid'&&mode!=='Natural')throw Error('Choose entry pricing.');
    const raw=mode==='Mid'?(pair.credit+pair.debit)/2:pair.credit;
    limit=Math.ceil(raw/500)*500;
  }
  if(!Number.isSafeInteger(limit)||limit<500||limit%500||limit>=pair.width)
    throw Error('Use a positive credit below the width in 0.05-point steps.');
  if(mode!=='Custom')price.value=(limit/10000).toFixed(2);
  return limit;
}
