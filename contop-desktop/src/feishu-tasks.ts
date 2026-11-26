import { invoke } from '@tauri-apps/api/core';
import { markdown } from './chat-view';
import './feishu-tasks.css';
type Message = {message_id?:string; id?:string; [key:string]:unknown};
type Task = {id:string;title:string;status:string;source:Message;turns:{role:string;text:string}[]};
type Catalog = {scan:{status:string;items:Message[];error:string;partial?:boolean;start?:string;end?:string};tasks:Task[]};
const node=(tag:string,text='')=>{const n=document.createElement(tag);n.textContent=text;return n;};
const get=<T>(path:string)=>invoke<T>('proxy_get',{path});
const post=<T>(path:string,body:unknown={})=>invoke<T>('proxy_post',{path,body});
const sourceText=(m:Message|null)=>m ? `${String(m.chat_name||'群聊')} · ${String((m.sender as {name?:string}|undefined)?.name||'')} · ${String(m.create_time||'')}\n${String(m.content||'（非文字消息）')}\n\n消息 ID：${m.message_id||m.id||''}\n${String(m.message_app_link||'')}` : '';
const label:Record<string,string>={running:'执行中',ready:'可继续聊天',failed:'执行失败',stopped:'已停止',interrupted:'执行中断'};
export function setupFeishuTasks(){
 const host=document.getElementById('feishu-task-workflow');if(!host)return;
 host.innerHTML='<h3>飞书消息 → Codex 任务</h3><p>拉取最近 24 小时群聊消息，选择一条交给 Codex，在 Jerry 内继续指挥。使用本机 Codex，Mac 需在线。</p><button type="button" data-scan>拉取最近 24 小时</button><p data-note role="status"></p><input type="search" data-filter aria-label="筛选飞书消息" placeholder="筛选群名、发送人或消息内容"><div class="feishu-task-columns"><div data-messages></div><div data-tasks></div></div>';
 const note=host.querySelector('[data-note]')!;
 const filter=host.querySelector('[data-filter]') as HTMLInputElement;filter.oninput=()=>{signature='';void refresh();};
 const dialog=document.createElement('dialog');dialog.className='feishu-task-dialog';
 dialog.innerHTML='<header><h3>Codex 任务聊天</h3><button type="button" data-close>关闭</button></header><p data-state></p><details><summary>飞书来源</summary><pre data-source></pre></details><div data-turns aria-live="polite"></div><form><textarea aria-label="处理要求" placeholder="告诉 Codex 如何处理这条消息…" required maxlength="12000"></textarea><div><button type="submit">发送给 Codex</button><button type="button" data-stop>停止</button></div><p data-error role="alert"></p></form>';
 document.body.append(dialog);
 let selected:Message|null=null,active='',busy=false,signature='',chatSignature='',refreshing=false,requestId=crypto.randomUUID();
 const input=dialog.querySelector('textarea')!;
 const btn=(text:string,fn:()=>void)=>{const b=node('button',text) as HTMLButtonElement;b.type='button';b.onclick=fn;return b;};
 function show(source:Message|null,id=''){
  selected=source;active=id;chatSignature='';requestId=crypto.randomUUID();input.value='';
  dialog.querySelector('[data-turns]')!.replaceChildren();dialog.querySelector('[data-error]')!.textContent='';
  dialog.querySelector('[data-source]')!.textContent=sourceText(source);
  dialog.querySelector('[data-state]')!.textContent=id?'正在读取任务…':'填写处理要求后开始执行';
  (dialog.querySelector('[data-stop]') as HTMLButtonElement).disabled=!id;
  if(!dialog.open)dialog.showModal();void refresh();
 }
 dialog.querySelector('[data-close]')!.addEventListener('click',()=>dialog.close());
 dialog.querySelector('[data-stop]')!.addEventListener('click',()=>void action(async()=>{await post(`/api/feishu-tasks/${active}/stop`);}));
 async function action(fn:()=>Promise<void>){try{await fn();await refresh();}catch(e){note.textContent=String(e);dialog.querySelector('[data-error]')!.textContent=String(e);}}
 dialog.querySelector('form')!.onsubmit=async e=>{
  e.preventDefault();if(busy||!input.value.trim())return;busy=true;
  const submit=dialog.querySelector('button[type=submit]') as HTMLButtonElement;submit.disabled=true;
  try{
   const text=input.value.trim();
   if(active)await post(`/api/feishu-tasks/${active}/send`,{text});
   else {const result=await post<{id:string}>('/api/feishu-tasks',{message_id:selected?.message_id||selected?.id,text,request_id:requestId});active=result.id;}
   input.value='';dialog.querySelector('[data-error]')!.textContent='';await refresh();
  }catch(e){dialog.querySelector('[data-error]')!.textContent=String(e);}
  finally{busy=false;submit.disabled=false;}
 };
 host.querySelector('[data-scan]')!.addEventListener('click',()=>void action(async()=>{await post('/api/feishu-tasks/scan');}));
 async function refresh(){
  if(refreshing)return;refreshing=true;
  try{
   const data=await get<Catalog>('/api/feishu-tasks');const sig=JSON.stringify(data);
   if(sig!==signature){signature=sig;
    note.textContent=data.scan.status==='running'?'正在拉取飞书消息…':data.scan.error||(data.scan.status==='ready'?`已读取 ${data.scan.items.length} 条群聊消息${data.scan.partial?' · 未读取完整，请缩小范围后重试':''} · 不含单聊`:'');
    (host!.querySelector('[data-scan]') as HTMLButtonElement).disabled=data.scan.status==='running';
    const list=host!.querySelector('[data-messages]')!;list.replaceChildren();
    if(data.scan.start)list.append(node('small',`${data.scan.start} 至 ${data.scan.end}`));
    for(const m of data.scan.items.filter(m=>sourceText(m).toLowerCase().includes(filter.value.trim().toLowerCase()))){const card=node('article');const sender=m.sender as {name?:string}|undefined;const stamp=String(m.create_time||'');const pre=node('pre',String(m.content||'（非文字消息）'));card.append(node('small',`${String(m.chat_name||'群聊')} · ${sender?.name||''} · ${stamp}`),pre,btn('交给 Codex',()=>show(m)));list.append(card);}
    const tasks=host!.querySelector('[data-tasks]')!;tasks.replaceChildren(node('h4','任务聊天'));
    if(!data.tasks.length)tasks.append(node('p','选择消息后，任务聊天会保存在这里。'));
    for(const t of data.tasks)tasks.append(btn(`${t.title} · ${label[t.status]||t.status}`,()=>show(null,t.id)));
   }
   if(active&&dialog.open){const t=await get<Task>(`/api/feishu-tasks/${active}`);const cs=JSON.stringify(t);if(cs!==chatSignature){chatSignature=cs;
    dialog.querySelector('[data-state]')!.textContent=label[t.status]||t.status;
    dialog.querySelector('[data-source]')!.textContent=sourceText(t.source);
    const turns=dialog.querySelector('[data-turns]')!;turns.replaceChildren();
    for(const turn of t.turns){const bubble=node('article');bubble.append(node('small',turn.role==='user'?'你':turn.role==='assistant'?'Codex':'状态'));const body=node('div');body.append(markdown(turn.text));bubble.append(body);turns.append(bubble);}
    (dialog.querySelector('[data-stop]') as HTMLButtonElement).disabled=t.status!=='running';
   }}
  }catch(e){note.textContent=String(e);}finally{refreshing=false;}
 }
 void refresh();const timer=setInterval(()=>void refresh(),2500);window.addEventListener('beforeunload',()=>clearInterval(timer));
}
