import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const api={};
const read=k=>readFileSync('ui/'+k+'.js','utf8');
runInNewContext(['costs','book','simulated'].map(read).join('\n')+'\n'+read('manage').split('(() => {')[0],api);

test('SPXW times use the ET expiration close, including summer and winter',()=>{
  for(const [day,end] of [['260720','2026-07-20T20:00Z'],['261221','2026-12-21T21:00Z'],
    ['261127','2026-11-27T18:00Z'],['261224','2026-12-24T18:00Z'],['271126','2027-11-26T18:00Z']]){
    for(const minutes of [30,20,15,10]){
      const due=Date.parse(end)-minutes*60000,plan={day,minutes,cap:125};
      assert.equal(api.scheduleDue(plan,due-1),false);
      assert.equal(api.scheduleDue(plan,due),true);
      assert.equal(api.scheduleDue(plan,Date.parse(end)),false);
      assert.equal(api.scheduleDue(plan,due+86400000),false);
    }
  }
  for(const day of ['261225','261226','271224'])assert.equal(api.spxwClose(day),0);
  assert.equal(api.spxwClose('280103'),null);
});
test('An optional manual ceiling is independent and bound to the session',()=>{
  const fields={Schedule:{value:'20'},TimeCap:{value:''}},field=k=>fields[k];
  for(const v of ['0','1.01','10','0.051','-0.05','1e0']){
    fields.TimeCap.value=v;
    assert.throws(()=>api.readSchedule(field,100,1000,'261224'));
  }
  fields.TimeCap.value='1.25';
  const plan=api.readSchedule(field,100,1000,'261224');
  assert.equal(plan.cap,125);
  assert.match(api.scheduleText(plan),/12:40 PM ET.*1.25/);
  assert.throws(()=>api.readSchedule(field,100,1000,'261225'));
  assert.equal(api.readSchedule(field,75,1000,'261224'),null);
  fields.Schedule.value='0';
  assert.equal(api.readSchedule(field,100,1000,'261224').cap,0);
});
const due=Date.parse('2026-12-24T17:40:00Z');
const open=()=>({short:'S',long:'L',date:'2026-12-24',phase:'Open',gross:30000,width:100000,
  st:0,lt:0,qty:3,batch:1,filled:3,closed:1,paid:5000,slip:0,take:100,stop:2,
  schedule:{day:'261224',minutes:20,cap:125}});
function tick(o,now,debit=12200,offset=0){
  api.shadowTick(o,{shortId:'S',longId:'L',width:o.width,shortTime:now,longTime:now-offset,credit:debit-500,debit},now);
}
test('One remaining-quantity scheduled limit, no immediate fill, no duplicate after restart',()=>{
  const order=open();
  tick(order,due-1,500);
  assert.equal(order.phase,'Open');
  tick(order,due,15000);
  assert.equal(order.reason,'Scheduled');
  assert.equal(order.maxDebit,12500);
  assert.equal(order.closeMarket,false);
  assert.equal(order.closeTo-order.closeStart,2);
  const restored=JSON.parse(JSON.stringify(order));
  tick(restored,due+2000,13000);
  assert.equal(restored.closed,1);
  assert.equal(restored.quoteLog.length,1);
  tick(restored,due+4000,12000);
  assert.equal(restored.closed,2);
  assert.equal(restored.phase,'Closing');
  assert.equal(restored.quoteLog.filter(e=>e.kind==='Scheduled trigger').length,1);
});
test('Bad pairs suspend timed exits. First fresh pair rounds up to a nickel within cap',()=>{
  const o=open();o.schedule.cap=180;
  assert.throws(()=>tick(o,due,12100,1501));
  assert.equal(o.phase,'Open');
  tick(o,due+2000,12100);
  assert.equal(o.maxDebit,12500);
});
test('Stop wins simultaneous triggers. Legacy hold and explicit hold never add a timer',()=>{
  for(const schedule of [undefined,{minutes:0,day:'261224',cap:0}]){
    const o={...open(),schedule};
    tick(o,due);
    assert.equal(o.phase,'Open');
    tick(o,due+2000,20500);
    assert.equal(o.reason,'Stop');
  }
  const o=open();tick(o,due,20500);
  assert.equal(o.reason,'Stop');
  assert.equal(o.maxDebit,20000);
  assert.equal(o.quoteLog.length,1);
});
test('Live schedule visible while monitoring, past-due and pending fills raise alarms',()=>{
  const rules={take:100,schedule:open().schedule};
  assert.match(api.monitorHealth({rules},due-1).text,/12:40 PM ET/);
  assert.ok(api.monitorHealth({rules},due).warning);
  assert.ok(api.monitorHealth({busy:true,message:'Fill unconfirmed'},due).warning);
});

test('Paper and Live translate a blank cap into the same native ceiling',()=>{
  const fields={Schedule:{value:'20'},TimeCap:{value:''}},field=k=>fields[k];
  const read=()=>api.readSchedule(field,100,1000,'261224');
  assert.equal(read().cap,995);
  assert.match(api.scheduleText(read()),/12:40 PM ET.*Auto limit/);
  assert.equal(api.scheduledCapInput(read(),1000),'');
  for(const width of [0,-100,5,NaN,Infinity,undefined,1000.5])
    assert.throws(()=>api.readSchedule(field,100,width,'261224'));
  for(const width of [100,500,1000,2000,5000]){
    const plan=api.readSchedule(field,100,width,'261224');
    assert.equal(plan.cap,width-5);
    assert.match(api.scheduleText(plan),/Max/);
  }
  assert.throws(()=>api.readSchedule(field,100,1000,'261225'));
  fields.TimeCap.validity={badInput:true};
  assert.throws(read);
  fields.TimeCap.validity.badInput=false;
  for(const v of ['0','1.01','10','0.051','-0.05','1e0']){
    fields.TimeCap.value=v;
    assert.throws(read);
  }
  fields.TimeCap.value='1.25';
  assert.equal(read().cap,125);
  assert.equal(api.scheduledCapInput(read(),1000),'1.25');
  fields.Schedule.value='0';
  assert.equal(read().minutes,0);
});

test('automatic Paper price uses one fresh quote and stays a limit through reload',()=>{
  const o=open();o.schedule=api.readSchedule(k=>({value:k==='Schedule'?'20':''}),100,o.width/100,'261224');
  assert.throws(()=>tick(o,due,12100,1501));
  assert.equal(o.phase,'Open');
  const restored=JSON.parse(JSON.stringify(o));
  tick(restored,due+2000,12100);
  assert.equal(restored.maxDebit,12500);
  assert.equal(restored.closeMarket,false);
  assert.equal(restored.closed,1);
  tick(restored,due+4000,12600);
  assert.equal(restored.closed,1);
  assert.equal(restored.maxDebit,12500);
  tick(restored,due+6000,12500);
  assert.equal(restored.closed,2);
});

test('Paper auto respects stop priority, fails on corrupt caps and stays below width',()=>{
  const stop=open();stop.schedule.cap='auto';
  tick(stop,due,20500);
  assert.equal(stop.reason,'Stop');
  for(const cap of [undefined,null,false,'','AUTO']){
    const bad=open();bad.schedule.cap=cap;
    assert.throws(()=>tick(bad,due,12500));
    assert.equal(bad.phase,'Open');
  }
  const near=open();near.schedule.cap='auto';
  near.triggerMode='Mid';near.gross=120000; // 4 points per spread, 8-point stop.
  api.shadowTick(near,{shortId:'S',longId:'L',width:near.width,shortTime:due,longTime:due,
     credit:10000,debit:99900},due);
  assert.equal(near.reason,'Scheduled');assert.equal(near.maxDebit,99500);
});
