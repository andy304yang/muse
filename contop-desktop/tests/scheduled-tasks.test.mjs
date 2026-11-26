import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
const flush = () => new Promise(resolve=>setImmediate(resolve));
function harness(snapshot={tasks:[],runs:[],unseen_count:0}, computer={running:false,stopping:false,control:{mode:'agent'}}) {
 const nodes=new Map(), requests=[];let fail=false;
 class Element {
  constructor(tag='div'){this.tagName=tag.toUpperCase();this.children=[];this.value='';this.checked=false;this.hidden=false;this.disabled=false;this._text='';}
  set textContent(value){this._text=value;this.children=[];}
  get textContent(){return this._text+this.children.map(n=>n.textContent).join('');}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this._text='';this.children=items;}
  querySelectorAll(tag){return this.children.flatMap(n=>[...(n.tagName===tag.toUpperCase()?[n]:[]),...n.querySelectorAll(tag)]);}
  showModal(){this.open=true;}
  close(){this.open=false;}
  set innerHTML(v){throw Error('Unsafe innerHTML');}
 }
 const get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 class Anchor extends Element{constructor(){super('a');}}
 const context={exports:{},Date,Number,String,HTMLAnchorElement:Anchor,document:{getElementById:get,createElement:tag=>tag==='a'?new Anchor():new Element(tag),createTextNode:text=>{const n=new Element('text');n.textContent=text;return n;}},window:{setInterval(){return 1;},clearInterval(){},addEventListener(){}},require:name=>name==='./chat-view'?view:name.endsWith('.css')?{}:{invoke:async(command,args)=>{
  requests.push({command,...args});if(fail)throw Error('offline');
  if(command==='proxy_get' && args.path.endsWith('/api/local-chat/status'))return computer;
  if(command==='proxy_get' && /\/runs\//.test(args.path))return {run:{id:'r',name:'汇报',status:'returned',created_at:1,answer:'## 邮件汇报\n- **5 封**邮件\n1. 核对时间\n<script>不执行</script>\n[危险链接](javascript:alert)'}};
  if(command==='proxy_get')return snapshot;
  return {ok:true};
 }}};
 const view={};
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/chat-view.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{...context,exports:view});
 vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/scheduled-tasks.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
 context.exports.setupScheduledTasks(()=>{});
 return {get,requests,fail:()=>{fail=true;},setComputer:value=>{computer=value;}};
}
const submit=h=>h.get('schedule-form').onsubmit({preventDefault(){}});
function task(){return {id:'a'.repeat(32),name:'邮件',prompt:'只读',kind:'daily',timezone:'Asia/Shanghai',at:'09:00',weekday:0,interval_minutes:60,run_at:null,enabled:true,next_run_at:1};}

test('all schedule traffic stays on cloud bridge',async()=>{
 const h=harness();await flush();assert.equal(h.requests[0].path,'/api/cloud/remote/api/schedules');assert.match(h.get('schedule-list').children[0].textContent,/还没有/);
});
test('QQ template is not enabled until explicitly chosen',async()=>{
 const h=harness();await flush();h.get('schedule-mail-template').onclick();assert.equal(h.get('schedule-enabled').checked,false);assert.match(h.get('schedule-prompt').value,/不回复/);await submit(h);
 const write=h.requests.find(r=>r.command==='proxy_post');assert.equal(write.body.enabled,false);assert.equal(write.body.timezone,'Asia/Shanghai');assert.equal(write.body.at,'09:00');
});
test('one-time input is interpreted in Beijing time independent of host zone',async()=>{
 const h=harness();await flush();h.get('schedule-new').onclick();h.get('schedule-kind').value='once';h.get('schedule-once').value='2027-01-01T09:00';h.get('schedule-name').value='test';h.get('schedule-prompt').value='read';await submit(h);
 assert.equal(h.requests.find(r=>r.command==='proxy_post').body.run_at,'2027-01-01T01:00:00.000Z');
});
test('editing uses update and pause uses toggle',async()=>{
 const t=task(),h=harness({tasks:[t],runs:[],unseen_count:0});await flush();let actions=h.get('schedule-list').children[0].children.at(-1).children;await actions[0].onclick();await submit(h);
 assert.ok(h.requests.some(r=>r.path.endsWith(`/${t.id}/update`)));actions=h.get('schedule-list').children[0].children.at(-1).children;await actions[1].onclick();assert.ok(h.requests.some(r=>r.path.endsWith('/toggle')&&r.body.enabled===false));
});
test('reports render Markdown safely and only explicit opening marks read',async()=>{
 const h=harness({tasks:[],runs:[{id:'r',name:'<img onerror=bad>',status:'returned',created_at:1,finished_at:2}],unseen_count:1});await flush();assert.equal(h.get('schedule-badge').textContent,'1');assert.ok(!h.requests.some(r=>r.path.endsWith('/read')));
 await h.get('schedule-history').querySelectorAll('button').find(b=>b.textContent==='查看汇报').onclick();
 const body=h.get('schedule-result-body');
 assert.equal(body.querySelectorAll('h3')[0].textContent,'邮件汇报');
 assert.equal(body.querySelectorAll('strong')[0].textContent,'5 封');
 assert.equal(body.querySelectorAll('ul').length,1);assert.equal(body.querySelectorAll('ol').length,1);
 assert.match(body.textContent,/<script>不执行<\/script>/);assert.equal(body.querySelectorAll('script').length,0);assert.equal(body.querySelectorAll('a').length,0);
 assert.equal(h.get('schedule-result').open,true);assert.ok(h.requests.some(r=>r.path.endsWith('/runs/r/read')));
});
test('uncertain writes keep editor open and report failure',async()=>{
 const h=harness();await flush();h.get('schedule-new').onclick();h.fail();await submit(h);assert.equal(h.get('schedule-editor').open,true);assert.match(h.get('schedule-form-error').textContent,/保存未确认/);assert.equal(h.get('schedule-save').disabled,false);
});

test('paused idle computer explains queue and resumes only on explicit click',async()=>{
 const run={id:'r',name:'邮件',status:'queued',created_at:1};
 const h=harness({tasks:[{...task(),last_run:run}],runs:[run],unseen_count:0},{running:false,stopping:false,control:{mode:'waiting_for_human'}});
 await flush();
 assert.match(h.get('schedule-control').textContent,/当前没有任务运行/);
 assert.match(h.get('schedule-history').textContent,/已暂停，等待恢复/);
 assert.match(h.get('schedule-list').textContent,/已暂停，等待恢复/);
 assert.equal(h.requests.filter(r=>r.command==='proxy_post').length,0);
 await h.get('schedule-control').querySelectorAll('button')[0].onclick();
 assert.equal(h.requests.filter(r=>r.path.endsWith('/resume')).length,1);
 assert.equal(h.requests.filter(r=>r.path.endsWith('/run')).length,0);
});
test('manual control or paused running task never offers direct scheduling resume',async()=>{
 for(const state of [{running:false,stopping:false,control:{mode:'manual'}},{running:true,stopping:false,control:{mode:'waiting_for_human'}}]){
  const h=harness(undefined,state);await flush();
  assert.equal(h.get('schedule-control').querySelectorAll('button')[0].textContent,'前往云电脑处理');
  assert.equal(h.requests.filter(r=>r.command==='proxy_post').length,0);
 }
});
test('resume rechecks control and refuses when a controller has since taken over',async()=>{
 const h=harness(undefined,{running:false,stopping:false,control:{mode:'waiting_for_human'}});await flush();
 const resume=h.get('schedule-control').querySelectorAll('button')[0];
 h.setComputer({running:false,stopping:false,control:{mode:'manual'}});
 await resume.onclick();
 assert.equal(h.requests.filter(r=>r.path.endsWith('/resume')).length,0);
 assert.match(h.get('schedule-error').textContent,/状态已变化/);
 assert.match(h.get('schedule-control').textContent,/人工接管/);
});
test('computer status refresh updates even when schedule records have not changed',async()=>{
 const h=harness();await flush();assert.match(h.get('schedule-control').textContent,/空闲/);
 h.setComputer({running:true,stopping:false,control:{mode:'agent'}});
 h.get('schedule-refresh').onclick();await flush();
 assert.match(h.get('schedule-control').textContent,/正在执行任务/);
});

test('history groups runs by schedule, keeps latest visible and expands older records without marking read',async()=>{
 const runs=[{id:'old',schedule_id:'a',name:'邮件',status:'returned',created_at:1,finished_at:2},{id:'new',schedule_id:'a',name:'邮件',status:'needs_review',created_at:3},{id:'other',schedule_id:'b',name:'邮件',status:'queued',created_at:2}];
 const h=harness({tasks:[],runs,unseen_count:1});await flush();
 const groups=h.get('schedule-history').children;assert.equal(groups.length,2);
 assert.match(groups[0].textContent,/2 次记录.*1 条未读.*1 次需处理/);
 const more=groups[0].querySelectorAll('details')[0];assert.equal(more.open,false);
 assert.match(more.children[0].textContent,/其余 1 次/);
 more.open=true;more.ontoggle();
 assert.equal(h.requests.filter(r=>r.command==='proxy_post').length,0);
 h.setComputer({running:true,stopping:false,control:{mode:'agent'}});h.get('schedule-refresh').onclick();await flush();
 assert.equal(h.get('schedule-history').children[0].querySelectorAll('details')[0].open,true);
});
