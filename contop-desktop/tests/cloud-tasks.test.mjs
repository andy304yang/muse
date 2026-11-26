import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const flush = () => new Promise(resolve => setImmediate(resolve));
function harness(port = 8765) {
  const nodes = new Map(), listeners = {}, requests = [], bodies = [];
  const timeouts = new Map(); let timerId = 0;
  let allocationError, availability; let now = 1000;
  let timer, claim = async () => ({ok:true}), heartbeat = true, online = true, control = {mode:'agent',owner:'kk'};
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {textContent:'',hidden:false,disabled:false,dataset:{},showModal(){this.open=true;},addEventListener(name,fn){this.listener=fn;},close(value){this.returnValue=value;this.open=false;this.listener();},contentWindow:{},classList:{add(){},remove(){},toggle(){return true;}}});
    return nodes.get(id);
  };
  const context = {exports:{},URL,Date:class extends Date {static now(){return now;}},CustomEvent:class {constructor(type, options){this.type=type;this.detail=options.detail;}},document:{getElementById:get,querySelector:()=>get('control-pill')},window:{
    dispatchEvent(event){if(event.type==='jerry-cloud-availability')availability=event.detail;listeners[event.type]?.(event);},setTimeout(fn){const id=++timerId;timeouts.set(id,fn);return id;},clearTimeout(id){timeouts.delete(id);},
    addEventListener(name, fn){listeners[name]=fn;},setInterval(fn){timer=fn;return 1;},clearInterval(){},
  },require:()=>({invoke:async (command, {path,body} = {})=>{
    if (command === 'get_server_port') return port;
    requests.push(path); bodies.push({path,body});
    if(path.endsWith('/allocate') && allocationError) throw new Error(allocationError);
    if(path.endsWith('/allocate')) return {ok:true,assigned:true,online,name:'我的云电脑',desktop_url:'http://127.0.0.1:8765/desktop',control};
    if(path.endsWith('/desktop-session')) return {ok:true,path:'/api/cloud/desktop/ticket'};
    if(path.endsWith('/power')) return {ok:true,boot_id:'boot-one',state:'running'};
    if(path.endsWith('/shutdown')) return {ok:true,state:'requested'};
    if(path.endsWith('/desktop-view')) return {ok:true};
    if(path.endsWith('/takeover')) { const result=await claim(); if(result.ok) control={mode:'manual',owner:'desktop'}; return result; }
    if(path.endsWith('/resume')) {control={mode:'agent',owner:'kk'};return {ok:true};}
    if(path.endsWith('/heartbeat')) return {ok:heartbeat};
    throw new Error(path);
  }})};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/cloud-tasks.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
  context.exports.setupCloudTasks(()=>{});
  return {get,requests,bodies,availability:()=>availability,advance:ms=>{now+=ms;},disconnected:()=>listeners.message({origin:`http://127.0.0.1:${port}`,source:get('cloud-viewer').contentWindow,data:{type:'jerry-desktop-state',connected:false}}),failAllocation:value=>{allocationError=value;},timeout:()=>{for(const fn of [...timeouts.values()])fn();},online:value=>{online=value;},control:value=>{control=value;},tick:()=>timer(),claim:fn=>{claim=fn;},heartbeat:value=>{heartbeat=value;},connected:(origin=`http://127.0.0.1:${port}`)=>listeners.message({origin,source:get('cloud-viewer').contentWindow,data:{type:'jerry-desktop-state',connected:true}})};
}

test('desktop viewer uses actual server port and rejects another origin',async()=>{
  const h=harness(8877); await flush();
  assert.match(h.get('cloud-viewer').src,/^http:\/\/127\.0\.0\.1:8877\/api\/cloud\/desktop\/ticket/);
  h.connected('http://127.0.0.1:8765');
  assert.notEqual(h.get('cloud-viewer-status').textContent,'实时查看');
  h.connected();
  assert.equal(h.get('cloud-viewer-status').textContent,'实时查看');
});

test('takeover and return reflect real ownership',async()=>{
  const h=harness(); await flush(); h.connected();
  assert.equal(h.get('cloud-assignment-title').textContent,'jerry助手 正在控制电脑');
  await h.get('cloud-takeover').onclick();
  assert.equal(h.get('cloud-takeover').textContent,'归还控制权');
  assert.equal(h.get('cloud-assignment-title').textContent,'你正在控制电脑');
  assert.equal(h.get('cloud-takeover').textContent,'归还控制权');
  await h.get('cloud-takeover').onclick();
  assert.equal(h.get('cloud-assignment-title').textContent,'jerry助手 正在控制电脑');
  assert.ok(h.requests.some(p=>p.endsWith('/resume')));
});
test('polling cannot reenable control while acknowledgement is pending',async()=>{
  const h=harness(); await flush();
  let resolve; h.claim(()=>new Promise(r=>{resolve=r;}));
  const pending=h.get('cloud-takeover').onclick(); h.tick(); await flush();
  assert.equal(h.get('cloud-takeover').disabled,true);
  resolve({ok:true}); await pending;
});
test('expired lease cannot keep claiming manual input',async()=>{
  const h=harness(); await flush(); h.connected();
  await h.get('cloud-takeover').onclick(); h.heartbeat(false); h.tick(); await flush();
  assert.equal(h.get('cloud-takeover').disabled,true);
  assert.equal(h.get('cloud-assignment-title').textContent,'控制权暂未确认');
  assert.equal(h.get('cloud-viewer-status').textContent,'实时查看');
});
test('phone owner is only displaced by an explicit Mac switch',async()=>{
  const h=harness(); await flush(); h.control({mode:'manual',owner:'phone'}); h.tick(); await flush();
  assert.equal(h.get('cloud-assignment-title').textContent,'手机正在控制电脑');
  assert.equal(h.get('cloud-takeover').disabled,false);
  assert.equal(h.get('cloud-takeover').textContent,'切换到电脑控制');
  assert.equal(h.requests.filter(p=>p.endsWith('/takeover')).length,0);
  await h.get('cloud-takeover').onclick();
  assert.equal(h.requests.filter(p=>p.endsWith('/takeover')).length,1);
  assert.deepEqual(JSON.parse(JSON.stringify(h.bodies.find(r=>r.path.endsWith('/takeover')).body)),{switch:true});
  assert.equal(h.get('cloud-assignment-title').textContent,'你正在控制电脑');
});
test('paused human help offers takeover and return',async()=>{
  const h=harness(); await flush(); h.control({mode:'waiting_for_user',owner:'user'}); h.tick(); await flush();
  assert.equal(h.get('cloud-assignment-title').textContent,'电脑已暂停');
  assert.equal(h.get('cloud-takeover').textContent,'获取控制权');
  await h.get('cloud-takeover').onclick();
  assert.equal(h.get('cloud-takeover').textContent,'归还控制权');
  await h.get('cloud-takeover').onclick();
  assert.equal(h.get('cloud-assignment-title').textContent,'jerry助手 正在控制电脑');
});

test('worker outage preserves assignment while disabling remote input',async()=>{
  const h=harness(); await flush();
  h.online(false); h.tick(); await flush();
  assert.equal(h.get('cloud-assignment-title').textContent,'云电脑离线');
  assert.equal(h.get('cloud-viewer-status').textContent,'云电脑离线');
  assert.equal(h.get('cloud-viewer').src,'about:blank');
  assert.equal(h.get('cloud-viewer-reconnect').textContent,'刷新状态');
  assert.equal(h.get('cloud-takeover').disabled,true);
  assert.equal(h.get('cloud-viewer-message').hidden,false);
  h.online(true); h.tick(); await flush();
  assert.equal(h.get('cloud-assignment-title').textContent,'jerry助手 正在控制电脑');
  assert.equal(h.get('cloud-takeover').disabled,false);
});

test('viewer timeout ends loading and offers a retry without claiming desktop offline',async()=>{
 const h=harness(); await flush(); h.timeout();
 assert.equal(h.get('cloud-viewer-status').textContent,'画面连接中断，正在自动重连…');
 assert.equal(h.get('cloud-viewer-message').hidden,false);
 assert.equal(h.get('cloud-viewer-reconnect').hidden,false);
 assert.equal(h.get('cloud-viewer-reconnect').disabled,false);
});

test('offline does not accept a late viewer connected message or open another viewer',async()=>{
 const h=harness(); await flush(); h.connected();
 h.online(false); await h.tick(); await flush(); h.connected();
 assert.equal(h.get('cloud-viewer-status').textContent,'云电脑离线');
 const opens=h.requests.filter(p=>p.endsWith('/desktop-session')).length;
 await h.get('cloud-viewer-reconnect').onclick(); await flush();
 assert.equal(h.requests.filter(p=>p.endsWith('/desktop-session')).length,opens);
 assert.equal(h.get('cloud-viewer-status').textContent,'云电脑离线');
});

test('local configuration failure is not labelled a powered off cloud desktop', async()=>{
  const h=harness(); await flush();
  h.failAllocation('本机 jerry 无法读取云连接配置'); await h.tick(); await flush();
  assert.equal(h.get('cloud-assignment-title').textContent,'正在重新连接云电脑…');
  assert.match(h.get('cloud-assignment-detail').textContent,/本机 jerry 无法读取/);
  assert.equal(h.get('cloud-takeover').disabled,true);
  h.failAllocation(undefined); await h.tick(); await flush();
  assert.equal(h.get('cloud-assignment-title').textContent,'jerry助手 正在控制电脑');
});

test('transient health failure preserves existing viewer while disabling input', async()=>{
  const h=harness(); await flush(); h.connected();
  const source=h.get('cloud-viewer').src;
  h.failAllocation('status timeout'); await h.tick(); await flush();
  assert.equal(h.get('cloud-viewer').src,source);
  assert.equal(h.get('cloud-viewer-message').hidden,true);
  assert.equal(h.availability().status,'unknown');
  assert.equal(h.get('cloud-takeover').disabled,true);
  h.failAllocation(undefined); await h.tick(); await flush();
  assert.equal(h.get('cloud-viewer').src,source);
});


test('dropped viewer reconnects automatically with backoff and keeps ownership',async()=>{
  const h=harness(); await flush(); h.connected();
  const opens=()=>h.requests.filter(p=>p.endsWith('/desktop-session')).length;
  h.disconnected();
  assert.equal(h.get('cloud-viewer').src,'about:blank');
  assert.equal(h.get('cloud-viewer-message').hidden,false);
  await h.tick(); await flush(); assert.equal(opens(),1);
  h.advance(3000); await h.tick(); await flush(); assert.equal(opens(),2);
  h.timeout(); h.advance(3000); await h.tick(); await flush(); assert.equal(opens(),2);
  h.advance(3000); await h.tick(); await flush(); assert.equal(opens(),3);
  h.connected(); assert.equal(h.get('cloud-viewer-message').hidden,true);
  assert.equal(h.get('cloud-viewer-status').textContent,'实时查看');
  assert.equal(h.requests.filter(p=>p.endsWith('/takeover')||p.endsWith('/resume')).length,0);
});

test('viewer disconnect during unknown health is retried after health recovers',async()=>{
  const h=harness(); await flush(); h.connected();
  h.failAllocation('timeout'); await h.tick(); h.disconnected();
  h.advance(3000); await h.tick(); await flush();
  assert.equal(h.requests.filter(p=>p.endsWith('/desktop-session')).length,1);
  h.failAllocation(undefined); await h.tick(); await flush();
  assert.equal(h.requests.filter(p=>p.endsWith('/desktop-session')).length,2);
  assert.equal(h.availability().status,'online');
});
