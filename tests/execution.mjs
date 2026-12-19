import test from 'node:test';
import assert from 'node:assert/strict';
import model from '../ui/execution.js';
const stamp=(tick,run='a')=>({tick,wall:1000+tick,run});
const event=(tick,event,more={},run)=>({at:stamp(tick,run),data:{event,...more}});
const dispatch=event(5,'dispatch',{submitted:stamp(0),kind:'Opening',limit:1,market:{bid:1.1,ask:1.3}});
const http=event(25,'http',{code:201});
const state=(t,status,filled,complete,price)=>event(t,'state',{status,filled,complete,price});
test('separates dispatch, HTTP, partial fills, and delayed confirmed fill',()=>{
 const rows=[dispatch,http,state(5025,'WORKING',0,false),state(10025,'PARTIALLY_FILLED',1,false,1.2)];
 assert.equal(model.executionOrder(rows).fill,null);
 const o=model.executionOrder([...rows,state(15025,'FILLED',2,true,1)]);
 assert.deepEqual([o.dispatch,o.ack,o.update,o.fill,o.final],[5,20,5000,15025,15025]);
 assert.ok(Math.abs(o.slip-.1)<1e-9);
});
test('timeouts remain ambiguous, rejection requires broker evidence',()=>{
 const r=model.executionOrder([dispatch,event(500,'transport',{reason:'timeout'})]);
 assert.equal(r.ack,null);assert.equal(r.rejected,false);assert.equal(r.terminal,false);
 assert.equal(model.executionOrder([dispatch,http,state(100,'REJECTED',0,true)]).rejected,true);
});
test('missing prices, cross-process duration and unavailable distribution remain missing',()=>{
 assert.equal(model.executionOrder([dispatch]).slip,null);
 assert.equal(model.executionDelay(stamp(4),stamp(100,'b')),null);
 assert.deepEqual(model.latency([null]),[null,null,null]);
 assert.deepEqual(model.latency([10,null,20,30]),[20,30,30]);
});
test('connection failure, stale monitored orders and missing quotes',()=>{
 assert.deepEqual(model.executionHealth({api:1000,connect:2000,monitor:1000},30000,true),
 {api:'Disconnected',monitor:'Degraded',quote:'Unknown'});
});
