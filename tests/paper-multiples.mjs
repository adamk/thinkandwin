import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const api={};
const read=name=>readFileSync('ui/'+name,'utf8');
runInNewContext(['book.js','costs.js','simulated.js'].map(read).join('\n'),api);

test('Paper ticket and exit editor offer the same presets plus custom',()=>{
  for(const id of ['shStop','shExitStop']){
    const options=read('index.html').split('id="'+id+'">')[1].split('</select>')[0];
    assert.deepEqual([...options.matchAll(/value="([^"]+)"/g)].map(m=>m[1]),
      ['1.5','2','2.5','3','3.5','4','custom']);
  }
});
test('Paper stop uses average entry credit and rounds up to a nickel',()=>{
  const values=[1.5,2,2.5,3,3.5,4,2.25];
  assert.deepEqual(values.map(n=>api.paperTrigger(232500,10,api.paperMultiple(n))),
    [35000,46500,58500,70000,81500,93000,52500]);
  assert.equal(api.paperTrigger(50000,1,2.01),100500);
  for(const n of ['','0','-2','1','1.001','NaN','Infinity','2x','2e0'])assert.throws(()=>api.paperMultiple(n));
  assert.match(api.paperExitIssue({limit:25000,width:100000,take:60,stop:4}),/below/);
  assert.match(api.paperExitIssue({limit:25000,width:100000,take:60,stop:3.99,buffer:500}),/below/);
});
test('Loss preview allocates credit and fees only to open spreads',()=>{
  const order=Object.freeze({gross:232500,filled:10,closed:4,paid:10000,fee:65,width:100000,phase:'Open'});
  const loss=api.paperStopLoss(order,46500);
  assert.equal(loss.gross,139500);
  assert.equal(loss.net,141060);
  assert.equal(api.paperStopLoss(order,47000).net-loss.net,3000);
});
