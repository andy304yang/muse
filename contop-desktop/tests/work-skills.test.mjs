import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
function harness(){
  class Element{constructor(){this.dataset={};this.children=[];this.textContent='';}append(...nodes){this.children.push(...nodes);}replaceChildren(...nodes){this.children=nodes;}}
  const elements=new Map();let tick,offline=true;
  const spec={id:'daily',name:'每日工作对账',instructions:'说明',connections:[],at:'18:00',enabled:true};
  const context={exports:{},require:name=>name.includes('api/core')?{invoke:async(_,{path})=>{if(offline)throw Error('offline');return path.endsWith('connections')?{items:[]}:{template:spec,skills:[spec],runs:[]};}}:{},document:{getElementById:id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);},createElement:()=>new Element()},setInterval:fn=>{tick=fn;return 1;},clearInterval(){},window:{addEventListener(){}},crypto:{randomUUID:()=> 'test-id'}};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/work-skills.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
  context.exports.setupWorkSkills(()=>{});
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  return {elements,settle,refresh:async(value)=>{offline=value;tick();await settle();}};
}
test('connection warning clears after recovery including identical catalog snapshots',async()=>{
 const h=harness();await h.settle();const note=h.elements.get('work-skill-message');assert.equal(note.dataset.kind,'connection');assert.ok(note.textContent);
 await h.refresh(false);assert.equal(note.textContent,'');assert.equal(h.elements.get('work-skill-store').children.length,1,'installed template is not duplicated');
 await h.refresh(true);assert.ok(note.textContent.includes('上次'));await h.refresh(false);assert.equal(note.textContent,'');
});
test('background refresh does not erase actionable operation errors',async()=>{const h=harness();await h.settle();const note=h.elements.get('work-skill-message');note.dataset.kind='action';note.textContent='运行失败';await h.refresh(false);assert.equal(note.textContent,'运行失败');});
