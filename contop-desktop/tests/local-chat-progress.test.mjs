import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
test('progress follows pending and running replies and disappears after completion', async()=>{
 class Element {
  constructor(){this.children=[];this.dataset={};this.classList={add(){}};this.textContent='';this.value='';this.options=[{},{}];this.scrollHeight=100;this.scrollTop=100;this.clientHeight=100;}
  append(...nodes){for(const n of nodes){n.remove?.();n.parent=this;this.children.push(n);}}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  querySelector(selector){return this.children.find(n=>n.className===selector.slice(1))||null;}
  focus(){}
  setAttribute(){}
  after(){}
  add(option){this.options.push(option);}
 }
 const elements=new Map(); const get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);};
 let tick, finish;
 let state={configured:true,running:false,stopping:false,control:{mode:'agent'},events:[],confirmations:[]};
 const context={exports:{},require:name=>name.includes('api/core')?{invoke:async(command)=>command==='proxy_get'?state:new Promise(resolve=>{finish=()=>resolve({ok:true});})}:{renderTurns:()=>[new Element()],progressLabel:()=> '操作浏览器'},document:{getElementById:get,createElement:()=>new Element(),addEventListener(){}},window:{setInterval(fn){tick=fn;},addEventListener(){}},crypto:{randomUUID:()=> 'test'}};
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/local-chat.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
 context.exports.setupLocalChat();const settle=()=>new Promise(r=>setImmediate(r));await settle();
 const activity=get('chat-activity'),events=get('chat-events');assert.equal(activity.hidden,true);
 get('chat-input').value='hello';const sending=get('chat-form').onsubmit({preventDefault(){}});
 assert.equal(activity.hidden,false);assert.equal(events.children.at(-1),activity);assert.equal(get('chat-status').textContent,'正在思考…');
 state={...state,running:true,events:[{id:1,type:'user',answer:'hello'}]};finish();await sending;
 assert.equal(activity.hidden,false);assert.equal(events.children.at(-1),activity);
 state={...state,events:[...state.events,{id:2,type:'agent_progress',status:'running',tool:'execute_browser'}]};tick();await settle();
 assert.equal(get('chat-status').textContent,'操作浏览器…');
 state={...state,running:false,events:[...state.events,{id:3,type:'answer',answer:'done'}]};tick();await settle();assert.equal(activity.hidden,true);
});
