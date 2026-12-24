import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source=names=>names.map(k=>readFileSync('ui/'+k+'.js','utf8')).join('\n');
const base=source(['book','costs','condor','condor-view']);
const time=Date.parse('2026-12-23T15:00Z');
const quotes=[6975,7000,7100,7130].map((strike,i)=>{
  const side=i<2?'P':'C',bid=i===0||i===3?1:2;
  return {strike,side,bid,ask:bid+.05,symbol:'SPXW  261223'+side+'0'+strike+'000',time};
});
const legs=quotes.map(q=>q.symbol);
function desk(script,invoke){
  const node=()=>({children:[],value:'',replaceChildren(){this.children=[];},append(...n){this.children.push(...n);},setAttribute(){}});
  const fields={},el=id=>fields[id]??=node();
  const window={__TAURI__:{core:{invoke}},syncMonitor:async()=>{},loadPortfolio:async()=>{}};
  let now=time;
  runInNewContext(base+'\n'+source([script]),{window,el,Date:class extends Date{static now(){return now;}},
    document:{createElement:node,createElementNS:node},setTimeout(){},clearTimeout(){},dollars:String});
  return {el,window,expire(){now+=16000;}};
}
for(const kind of ['IC','RIC']){
  const reverse=kind==='RIC';
  test(kind+' Live review binds four symbols and prevents stale, changed or duplicate sends',async()=>{
    let reason='Blocked',bad=false;
    const sent=[];
    const {el,window,expire}=desk('ticket',async(cmd,args)=>{
      if(cmd==='schwab_snapshot'){
        assert.deepEqual([...args.strikes],[6975,7000,7100,7130]);
        return {quotes,date:'2026-12-23',received:time};
      }
      if(cmd==='review_condor'){
        assert.equal(args.fundingId,'mock-binding');
        assert.equal(args.kind,kind);assert.equal(args.limit,200);
        assert.deepEqual([...args.legs],legs);assert.equal(args.exits,undefined);
        return {...args,powerSource:'nonMarginable',legs:bad?[...legs].reverse():legs,price:'2.00',expires:time+15000,
          fees:520,risk:reverse?20000:280000,nonce:'mock',reason};
      }
      sent.push([cmd,args]);
    });
    const f=k=>el('lt'+k);
    window.resetTicket('1234','mock-binding');el('liveTicket').open=true;
    Object.entries({Side:kind,Fee:'0.65',Rule:'manual',Put:'7000',Call:'7100',PW:'25',CW:'30',Cap:'3000'})
      .forEach(([k,v])=>f(k).value=v);
    window.ticketBudget={daily:1000000,power:1000000,trades:0};
    await f('Quote').onclick();
    assert.equal(f('Review').disabled,true);
    window.ticketBudget.trades=2;
    window.ticketBudget.power=reverse?20519:280519;
    f('Cap').oninput();assert.equal(f('Review').disabled,true);
    window.ticketBudget.power++;
    f('Cap').oninput();assert.equal(f('Review').disabled,false);
    await f('Review').onclick();assert.equal(f('Confirm').hidden,true);
    reason=null;bad=true;f('Cap').oninput();await f('Review').onclick();
    assert.match(f('Summary').textContent,/mismatch/);
    bad=false;f('Cap').oninput();await f('Review').onclick();
    assert.equal(f('Confirm').hidden,false);
    for(const id of legs)assert.ok(f('Summary').textContent.includes(id));
    const confirm=v=>{f('Text').value=v;f('Text').oninput();};
    confirm('SEND 1234');assert.equal(f('Send').disabled,true);
    confirm('SEND '+kind+' 1234');assert.equal(f('Send').disabled,false);
    f('CW').oninput();await f('Send').onclick();assert.equal(sent.length,0);
    await f('Review').onclick();confirm('SEND '+kind+' 1234');
    await Promise.all([f('Send').onclick(),f('Send').onclick()]);
    assert.equal(sent.length,1);assert.equal(sent[0][0],'send_vertical');
    assert.equal(sent[0][1].confirmation,'SEND '+kind+' 1234');
    f('Cap').oninput();await f('Review').onclick();confirm('SEND '+kind+' 1234');
    expire();await f('Send').onclick();assert.equal(sent.length,1);
  });
  test(kind+' Live close shows four inverse instructions, limits and signed P&L',async()=>{
    const sent=[];
    const {el,window,expire}=desk('position',async(cmd,args)=>{
      if(cmd==='schwab_snapshot'){
        assert.deepEqual([...args.strikes],[6975,7000,7100,7130]);
        return {quotes,date:'2026-12-23',received:time};
      }
      sent.push([cmd,args]);
    });
    const fill={kind,legs,day:'261223',gross:400,width:3000,quantity:2};
    const data={suffix:'1234',management:{fill},complete:true};
    async function load(){
      window.renderPosition(data,{});
      await new Promise(setImmediate);
      const panel=el('spreadPanel').children;
      assert.equal(panel[1].children[0].children[0].textContent,'-2000');
      const [,,qty,label,use,summary,,code,send]=panel.at(-1).children;
      assert.match(label.textContent,reverse?/credit/:/debit/);
      qty.children[0].value='1';use.onclick();
      assert.match(summary.textContent,reverse?/Buy to close 1 SPXW  261223P06975000/:/Sell to close 1 SPXW  261223P06975000/);
      for(const id of legs)assert.ok(summary.textContent.includes(id));
      code.value='CLOSE '+kind+' 1234 1 '+(reverse?'1.90':'2.10');code.oninput();
      assert.equal(send.disabled,false);
      return send;
    }
    const send=await load();
    await Promise.all([send.onclick(),send.onclick()]);
    assert.equal(sent.length,1);assert.equal(sent[0][0],'manual_close');
    assert.equal(sent[0][1].limit,reverse?190:210);assert.equal(sent[0][1].quantity,1);
    const again=await load();expire();await again.onclick();assert.equal(sent.length,1);
    fill.working=true;window.renderPosition(data,{});
    assert.equal(el('spreadPanel').children.some(n=>n.children.some(x=>x.textContent==='Close condor')),false);
  });
}
test('reverse execution analytics use opening ask and closing bid',()=>{
  const fn=runInNewContext(readFileSync('ui/execution.js','utf8').split('(() => {')[0]+'\nexecutionOrder');
  for(const [kind,price] of [['Opening RIC',2.25],['Manual close RIC',1.75]]){
    const r=fn([{data:{event:'dispatch',kind,submitted:{wall:time},market:{bid:1.875,ask:2.125}}},
      {data:{event:'state',price,status:'FILLED',complete:true},at:{wall:time}}]);
    assert.equal(r.slip,.125);
  }
});

for(const kind of ['IC','RIC']){
  const reverse=kind==='RIC';
  const expected={target:reverse?300:100,stop:reverse?100:300,sideStop:reverse?null:250,minutes:20};
  test(kind+' automated plan requires an exact review echo and separate confirmation',async()=>{
    const calls=[];
    let changed=true;
    const {el,window}=desk('ticket',async(cmd,args)=>{
      if(cmd==='schwab_snapshot'){
        assert.deepEqual([...args.strikes],[6975,7000,7100,7130]);
        return {quotes,date:'2026-12-23',received:time};
      }
      if(cmd==='review_condor'){
        assert.deepEqual({...args.exits},expected);
        return {...args,exits:changed?{...args.exits,stop:150}:args.exits,
          nonce:'mock',price:'2.00',expires:time+15000,fees:520,risk:reverse?20000:280000};
      }
      calls.push([cmd,args]);
    });
    window.resetTicket('1234');el('liveTicket').open=true;
    const f=k=>el('lt'+k);
    Object.entries({Side:kind,Fee:'0.65',Rule:'manual',Put:'7000',Call:'7100',PW:'25',CW:'30',
      Cap:'3000',After:'auto',Goal:reverse?'3':'1',Barrier:reverse?'1':'3',WingStop:'2.50'})
      .forEach(([k,v])=>f(k).value=v);
    window.ticketBudget={daily:1000000,power:1000000,trades:2};
    await f('Quote').onclick();
    assert.equal(f('WingRow').hidden,reverse);
    await f('Review').onclick();
    assert.match(f('Summary').textContent,/mismatch/);
    assert.equal(f('Confirm').hidden,true);
    changed=false;f('After').oninput();
    await f('Review').onclick();
    assert.match(f('Summary').textContent,reverse?/Target credit ≥ 3.00.*Stop credit ≤ 1.00/:/Target debit ≤ 1.00.*Stop debit ≥ 3.00.*Either side/);
    assert.match(f('Summary').textContent,/3:40 PM ET/);
    const code=text=>{f('Text').value=text;f('Text').oninput();};
    code('SEND '+kind+' 1234');assert.equal(f('Send').disabled,true);
    const authorization='SEND '+kind+' AUTO 1234';
    code(authorization);assert.equal(f('Send').disabled,false);
    f('Timer').oninput();
    await f('Send').onclick();assert.equal(calls.length,0);
    await f('Review').onclick();code(authorization);
    await Promise.all([f('Send').onclick(),f('Send').onclick()]);
    assert.equal(calls.length,1);
    assert.equal(calls[0][1].confirmation,authorization);
    f('Goal').value='2';f('Goal').oninput();
    assert.equal(f('Review').disabled,true);
    f('Goal').value=f('WingStop').value=f('Barrier').value='';f('Timer').value='0';f('Timer').oninput();
    assert.equal(f('Review').disabled,true);
    f('Timer').value='10';f('Timer').oninput();assert.equal(f('Review').disabled,false);
    f('Side').oninput();assert.equal(f('After').value,'manual');
  });
  test(kind+' editor authorizes only the current remainder and invalidates stale edits',async()=>{
    let monitor={};
    const sent=[];
    const node=()=>({children:[],value:'',append(...v){this.children.push(...v);},replaceChildren(){this.children=[];}});
    const fields={},el=id=>fields[id]??=node();
    const invoke=async(name,args)=>{
      if(name==='monitor_status')return monitor;
      sent.push([name,args]);
    };
    const window={__TAURI__:{core:{invoke}}};
    runInNewContext(base+'\n'+source(['manage']),{el,window,document:{createElement:node},Option:class{},
      Date:class extends Date{static now(){return time;}},setTimeout(){},clearTimeout(){}});
    const fill={kind,legs,id:'42',quantity:1,opened:2,gross:400,width:3000,day:'261224'};
    const data={suffix:'1234',complete:true,management:{fill,cancel:[]}};
    window.manageOrders(data);
    const editor=()=>el('exitPanel').children[0].children;
    const [,,grid,summary,label,arm]=editor();
    assert.match(summary.textContent,/12:40 PM ET/);
    const [code]=label.children;
    const enter=v=>{code.value=v;code.oninput();};
    enter('ARM '+kind+' 1234 2');assert.equal(arm.disabled,true);
    enter('ARM '+kind+' 1234 1');assert.equal(arm.disabled,false);
    const goal=grid.children[0].children[0];
    goal.value=reverse?'3':'1';goal.oninput();assert.equal(arm.disabled,true);
    enter('ARM '+kind+' 1234 1');
    await Promise.all([arm.onclick(),arm.onclick()]);
    assert.equal(sent.length,1);
    assert.equal(sent[0][0],'arm_condor');
    assert.equal(sent[0][1].exits.target,expected.target);
    monitor={armed:true,key:'old',rules:{package:expected,id:fill.id,day:fill.day}};
    await window.syncMonitor();
    const [,,tools,,prompt,update]=editor();
    assert.equal(tools.children[1].children[0].value,reverse?'1.00':'3.00');
    const input=prompt.children[0];
    input.value='UPDATE '+kind+' 1234 1';input.oninput();await update.onclick();
    assert.equal(sent[1][1].key,'old');
    assert.deepEqual({...sent[1][1].exits},expected);
    fill.working=true;window.manageOrders(data);
    assert.equal(el('exitPanel').children.length,0);
    fill.working=false;data.management.unresolved=true;window.manageOrders(data);
    assert.equal(el('exitPanel').children.length,0);
  });
}
