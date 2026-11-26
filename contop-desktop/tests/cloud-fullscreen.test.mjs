import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

function harness(initialFullscreen=false) {
 const classes=new Set(), events={}, docEvents={}, messages=[], changes=[];
 let native=initialFullscreen, resize, mutation, pageActive=true;
 const label={textContent:'全屏'}, button={disabled:false,setAttribute(k,v){this[k]=v;},querySelector:()=>label,focus(){this.focused=true;}};
 const frame={src:'http://127.0.0.1:8877/api/cloud/desktop/same-ticket',contentWindow:{postMessage:(...args)=>messages.push(args)},addEventListener:(k,v)=>events['frame-'+k]=v};
 const page={classList:{contains:()=>pageActive}};
 const appWindow={isFullscreen:async()=>native,setFullscreen:async value=>{native=value;changes.push(value);},onResized:async fn=>{resize=fn;return ()=>{};}};
 const context={exports:{},URL,require:()=>({getCurrentWindow:()=>appWindow}),
  document:{getElementById:id=>({'cloud-fullscreen':button,'cloud-viewer':frame,'page-cloud':page}[id]),body:{classList:{toggle(k,v){v?classes.add(k):classes.delete(k);}}},addEventListener:(k,v)=>docEvents[k]=v},
  window:{addEventListener:(k,v)=>events[k]=v},MutationObserver:class{constructor(fn){mutation=fn;}observe(){}}};
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/cloud-fullscreen.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
 context.exports.setupCloudFullscreen();
 const settle=()=>new Promise(resolve=>setImmediate(resolve));
 return {button,label,frame,classes,changes,messages,settle,
  escape:()=>docEvents.keydown({key:'Escape',preventDefault(){}}),
  message:(source=frame.contentWindow,origin='http://127.0.0.1:8877')=>events.message({source,origin,data:{type:'jerry-desktop-exit-fullscreen'}}),
  nativeExit:async()=>{native=false;await resize();},leavePage:()=>{pageActive=false;mutation();}};
}

test('enter and exit preserves the iframe and restores native window state',async()=>{
 const h=harness(),src=h.frame.src;await h.button.onclick();
 assert.ok(h.classes.has('cloud-desktop-fullscreen'));assert.equal(h.label.textContent,'退出全屏');
 assert.equal(h.frame.src,src);assert.deepEqual(h.changes,[true]);
 assert.equal(h.messages[0][1],'http://127.0.0.1:8877');
 await h.button.onclick();assert.equal(h.classes.size,0);assert.equal(h.label.textContent,'全屏');
 assert.equal(h.frame.src,src);assert.deepEqual(h.changes,[true,false]);
});
test('Escape from host or trusted iframe exits; foreign messages cannot exit',async()=>{
 const h=harness();await h.button.onclick();h.message({},'http://127.0.0.1:8877');h.message(h.frame.contentWindow,'https://other.example');await h.settle();
 assert.equal(h.classes.size,1);h.message();await h.settle();assert.equal(h.classes.size,0);
 await h.button.onclick();h.escape();await h.settle();assert.equal(h.classes.size,0);
});
test('preexisting system fullscreen is retained and native exit restores split view',async()=>{
 const h=harness(true);await h.button.onclick();await h.button.onclick();assert.deepEqual(h.changes,[]);
 const other=harness();await other.button.onclick();await other.nativeExit();assert.equal(other.classes.size,0);
 await other.button.onclick();other.leavePage();await other.settle();assert.equal(other.classes.size,0);
});
