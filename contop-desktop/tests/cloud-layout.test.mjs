import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function harness(saved) {
  const events={}, attrs={}, classes=new Set(), storage=new Map(saved ? [['dodo-cloud-chat-width',saved]]:[]);
  let pixels, captured=null, width=1200, observer;
  const workspace={getBoundingClientRect:()=>({left:100,width}),style:{setProperty(_key,value){pixels=parseFloat(value);}},classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)}};
  const divider={addEventListener:(key,fn)=>events[key]=fn,setAttribute:(key,value)=>attrs[key]=value,focus(){},setPointerCapture:id=>captured=id,hasPointerCapture:id=>captured===id,releasePointerCapture:()=>captured=null};
  const context={exports:{},document:{getElementById:id=>id==='cloud-workspace'?workspace:divider},localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},ResizeObserver:class{constructor(fn){observer=fn;}observe(){}}};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/cloud-layout.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
  context.exports.setupCloudLayout();
  const event=data=>({preventDefault(){},pointerId:1,button:0,...data});
  return {events,attrs,storage,classes,pixels:()=>pixels,resize:w=>{width=w;observer();},send:(name,data={})=>events[name](event(data))};
}

test('drag clamps both panels, captures pointer and saves width on release',()=>{
  const h=harness();
  h.send('pointerdown'); assert.ok(h.classes.has('is-resizing'));
  h.send('pointermove',{clientX:50}); assert.equal(h.pixels(),280);
  h.send('pointermove',{clientX:5000}); assert.equal(h.pixels(),852);
  h.send('pointerup'); assert.equal(h.classes.size,0);
  assert.equal(Number(h.storage.get('dodo-cloud-chat-width')),852/1192);
});

test('restores ratio, handles window resize and keyboard reset',()=>{
  const h=harness('.5'); assert.equal(h.pixels(),596);
  h.resize(1000); assert.equal(h.pixels(),496);
  h.send('keydown',{key:'ArrowLeft'}); assert.equal(h.attrs['aria-valuenow'],'48');
  h.send('keydown',{key:'End'}); assert.equal(h.pixels(),652);
  h.send('dblclick'); assert.equal(h.attrs['aria-valuenow'],'32');
});
