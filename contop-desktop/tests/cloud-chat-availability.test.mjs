import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

test('relay conversation status cannot re-enable cloud tasks while the desktop is offline', async()=>{
 class Element {
  constructor(){this.children=[];this.dataset={};this.classList={add(){}};this.value='';this.options=[{},{}];this.scrollHeight=100;this.scrollTop=100;this.clientHeight=100;}
  append(...items){this.children.push(...items);}
  after(){} setAttribute(){} querySelector(){return null;} replaceChildren(...items){this.children=items;}
 }
 const nodes=new Map(),listeners={};
 const get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 let tick;
 const state={configured:true,running:false,stopping:false,control:{mode:'agent'},events:[],confirmations:[]};
 const context={exports:{},require:name=>name.includes('api/core')?{invoke:async()=>state}:{renderTurns:()=>[],progressLabel:()=>''},
  document:{getElementById:get,createElement:()=>new Element(),addEventListener(){}},
  window:{setInterval(fn){tick=fn;},clearInterval(){},addEventListener(name,fn){listeners[name]=fn;}},crypto:{randomUUID:()=> 'test'}};
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/local-chat.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
 context.exports.setupLocalChat('cloud-chat','/api/cloud/remote/api/local-chat',true);
 const settle=()=>new Promise(resolve=>setImmediate(resolve));await settle();
 assert.equal(get('cloud-chat-send').disabled,true); // no desktop check yet
 listeners['jerry-cloud-availability']({detail:{online:false}});await settle();
 assert.equal(get('cloud-chat-status').textContent,'云电脑离线');
 tick();await settle();
 assert.equal(get('cloud-chat-send').disabled,true);
 assert.equal(get('cloud-chat-status').textContent,'云电脑离线');
 listeners['jerry-cloud-availability']({detail:{online:true}});await settle();
 assert.equal(get('cloud-chat-send').disabled,false);
 assert.equal(get('cloud-chat-activity').hidden,true);
});
