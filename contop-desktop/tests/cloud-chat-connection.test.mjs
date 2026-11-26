import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const settle=()=>new Promise(r=>setImmediate(r));
function harness(){
 class Element{
  constructor(){this.children=[];this.dataset={};this.classList={add(){}};this.textContent='';this.value='';this.options=[{},{}];this.scrollHeight=100;this.scrollTop=100;this.clientHeight=100;}
  append(...nodes){for(const n of nodes){n.remove?.();n.parent=this;this.children.push(n);}}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  querySelector(selector){return this.children.find(n=>n.className===selector.slice(1))||null;}
  setAttribute(){} after(){} focus(){}
 }
 const elements=new Map(),listeners={}; const get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 let tick,failed=false;
 const state={configured:true,running:false,stopping:false,control:{mode:'agent'},events:[{id:1,type:'agent_result',answer:'已完成'}],confirmations:[]};
 const context={exports:{},require:name=>name.includes('api/core')?{invoke:async()=>{if(failed)throw Error('read timeout');return state;}}:{renderTurns:()=>[new Element()],progressLabel:()=> '操作浏览器'},document:{getElementById:get,createElement:()=>new Element(),addEventListener(){}},window:{setInterval(fn){tick=fn;},addEventListener(name,fn){listeners[name]=fn;}},crypto:{randomUUID:()=> 'test'}};
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/local-chat.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
 context.exports.setupLocalChat('cloud-chat','/api/cloud/remote/api/local-chat',true);
 return {get,tick:()=>tick(),fail:value=>{failed=value;},availability:status=>listeners['jerry-cloud-availability']({detail:{online:status==='online',status}})};
}
test('unknown availability preserves draft/history without reporting cloud offline, then recovers',async()=>{
 const h=harness(); await settle(); h.availability('online'); await settle();
 h.get('cloud-chat-input').value='继续';
 const reply=h.get('cloud-chat-events').children[0];
 h.availability('unknown'); await settle();
 assert.equal(h.get('cloud-chat-status').textContent,'正在重新连接云电脑…');
 assert.equal(h.get('cloud-chat-send').disabled,true);
 assert.equal(h.get('cloud-chat-input').value,'继续');
 assert.equal(h.get('cloud-chat-events').children[0],reply);
 h.availability('online'); await settle();
 assert.equal(h.get('cloud-chat-send').disabled,false);
 assert.equal(h.get('cloud-chat-activity').hidden,true);
 h.availability('offline'); await settle();
 assert.equal(h.get('cloud-chat-status').textContent,'云电脑离线');
});
test('chat status timeout is reconnecting, not proof of power off',async()=>{
 const h=harness(); await settle(); h.availability('online'); await settle();
 h.fail(true); await h.tick(); await settle();
 assert.equal(h.get('cloud-chat-status').textContent,'正在重新连接云电脑…');
 assert.equal(h.get('cloud-chat-send').disabled,true);
 h.fail(false); await h.tick(); await settle();
 assert.equal(h.get('cloud-chat-send').disabled,false);
});
