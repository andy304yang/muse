import { invoke } from '@tauri-apps/api/core';

type Step = {id:string; description:string; action:string; text:string|null};
type Flow = {id:string; name:string; phase:string; message:string; steps:Step[]; revision:string};
const api = <T>(suffix:string, body?:unknown) => invoke<T>(body === undefined ? 'proxy_get' : 'proxy_post', {
  path:'/api/cloud/remote/api/demonstrations'+suffix, ...(body === undefined ? {} : {body})
});
const macApi = <T>(suffix:string, body?:unknown) => invoke<T>(body === undefined ? 'proxy_get' : 'proxy_post', {
  path:'/api/mac-demonstrations'+suffix, ...(body === undefined ? {} : {body})
});
const button = (label:string, action:()=>void) => {
  const b=document.createElement('button'); b.type='button'; b.textContent=label; b.onclick=action; return b;
};
export function setupDemonstrations() {
  const dialog=document.querySelector<HTMLDialogElement>('#demonstration-editor')!;
  const list=dialog.querySelector<HTMLElement>('[data-list]')!;
  const status=dialog.querySelector<HTMLElement>('[data-status]')!;
  const form=dialog.querySelector<HTMLFormElement>('form')!;
  const opener=document.querySelector<HTMLButtonElement>('#demonstration-open')!;
  const active=dialog.querySelector<HTMLElement>('[data-active]')!;
  const device=form.elements.namedItem('device') as HTMLSelectElement;
  const url=form.elements.namedItem('url') as HTMLInputElement;
  const nameField=form.elements.namedItem('name') as HTMLInputElement;
  let view='record', snapshot='', tracking=false;
  function show(next:string){
    view=next; form.hidden=next!=='record'; list.hidden=next!=='library'; editing=false; snapshot='';
    status.textContent='';
    dialog.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.view===next)));
  }
  dialog.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(b=>b.onclick=()=>{show(b.dataset.view!);void act(refresh);});
  function help(){
    const native=device.value==='native';
    form.querySelector<HTMLElement>('[data-web]')!.hidden=native;
    form.querySelector<HTMLButtonElement>('[data-example]')!.hidden=native;
    form.querySelector<HTMLElement>('.demo-foot')!.textContent=native?'记录应用切换。有辅助功能权限时，也会尝试识别点击的按钮。文字输入和遗漏的操作可在编辑时补写。':'结束录制后，操作步骤和网页截图会保存到你的云电脑。';
    dialog.querySelector<HTMLElement>('#demo-url-help')!.textContent=native?'开始后，在 Mac 打开或切换到目标软件，再回到这里结束录制。':device.value==='mac'?'开始后，Mac 会在专用浏览器中打开这个网页。看到「正在录制」后再操作。':'先接管云电脑，在 Chrome 打开目标网页，再把地址栏里的完整网址粘贴到这里。';}
  device.onchange=help;help();
  dialog.querySelector<HTMLButtonElement>('[data-example]')!.onclick=()=>{url.value='https://demo.playwright.dev/todomvc/';if(!nameField.value)nameField.value='填写每日待办';status.textContent='';};
  let busy=false, editing=false, timer=0;
  async function act(fn:()=>Promise<unknown>){
    if(busy)return;
    busy=true;
    try {await fn(); await refresh();}
    catch(error){status.textContent=String(error);}
    finally{busy=false;}
  }
  function edit(flow:Flow){
    editing=true; list.replaceChildren();
    const name=document.createElement('input'); name.value=flow.name;name.maxLength=80;name.ariaLabel='流程名称';list.append(name);
    const steps=structuredClone(flow.steps), rows=document.createElement('ol');list.append(rows);
    function draw(){
      rows.replaceChildren();steps.forEach((step,i)=>{
        const row=document.createElement('li'), label=document.createElement('label'), input=document.createElement('input');
        label.textContent=step.action+' · 步骤说明 ';input.value=step.description;input.maxLength=300;
        input.oninput=()=>step.description=input.value;label.append(input);row.append(label);
        if(step.text!==null){const l=document.createElement('label'),t=document.createElement('textarea');l.textContent='输入内容';t.value=step.text;t.oninput=()=>step.text=t.value;l.append(t);row.append(l);}
        if(i)row.append(button('上移',()=>{[steps[i-1],steps[i]]=[steps[i],steps[i-1]];draw();}));
        row.draggable=true;row.ondragstart=e=>e.dataTransfer?.setData('text/plain',step.id);
        row.ondragover=e=>e.preventDefault();row.ondrop=e=>{e.preventDefault();const from=steps.findIndex(s=>s.id===e.dataTransfer?.getData('text/plain'));if(from>=0&&from!==i){steps.splice(i,0,...steps.splice(from,1));draw();}};
        row.append(button('删除',()=>{steps.splice(i,1);draw();}));rows.append(row);
      });
    }
    draw();list.append(button('保存到手机',()=>void act(async()=>{
      await api('/'+flow.id+'/save',{name:name.value,steps,revision:flow.revision});editing=false;
    })),button('取消编辑',()=>{editing=false;snapshot='';void act(refresh);}));
  }
  async function refresh(){
    const [{items},local]=await Promise.all([api<{items:Flow[]}>(''),macApi<{phase:string;message:string}>('')]);
    if(editing)return;
    const stamp=JSON.stringify([items,local,view]);
    if(snapshot===stamp)return;
    snapshot=stamp;list.replaceChildren();active.replaceChildren();
    const recording=items.find(f=>['recording','starting','compiling'].includes(f.phase));
    opener.textContent=recording?.message||'教电脑一遍';
    const macActive=['starting','recording','uploading'].includes(local.phase);
    if(macActive||local.phase==='failed'){const note=document.createElement('p');note.textContent=local.message;active.append(note);}
    if(macActive)opener.textContent=local.message;
    if(local.phase==='recording')active.append(button('结束本机录制并生成步骤',()=>void act(()=>macApi('/finish',{}))));
    if(!recording && !macActive && tracking){tracking=false;if(!dialog.open){clearInterval(timer);timer=0;}}
    if(recording?.phase==='recording')opener.textContent='● 正在录制 · 结束';
    if(recording?.phase==='recording')active.append(button('结束云端录制并生成步骤',()=>void act(()=>api('/'+recording.id+'/finish',{}))));
    if(view!=='library')return;
    if(!items.length)list.textContent='还没有工作流。录制一次网页操作，就可以在这里编辑步骤。';
    for(const flow of items){
      const row=document.createElement('article');row.className='demo-flow';
      const title=document.createElement('strong'),msg=document.createElement('p');title.textContent=flow.name;msg.textContent=flow.message;
      row.append(title,msg);

      if(flow.steps.length&&flow.phase!=='running')row.append(button('编辑工作流',()=>edit(flow)));
      list.append(row);
    }
  }
  opener.onclick=()=>{show('record');dialog.showModal();void act(refresh);};
  document.querySelector<HTMLButtonElement>('#demonstration-library')!.onclick=()=>{show('library');dialog.showModal();void act(refresh);};
  dialog.querySelector<HTMLButtonElement>('[data-close]')!.onclick=()=>dialog.close();

  dialog.onclose=()=>{editing=false;if(!tracking){clearInterval(timer);timer=0;}};
  async function tick(){if((dialog.open||tracking)&&!editing&&!busy)await act(refresh);}
  dialog.addEventListener('toggle',()=>{if(dialog.open&&!timer)timer=window.setInterval(tick,2200);});
  form.onsubmit=e=>{e.preventDefault();void act(async()=>{
    status.textContent='';
    if(device.value==='native'){
      if(!nameField.value.trim()){nameField.focus();status.textContent='请给流程起个名字';return;}
      await macApi('/desktop',{name:nameField.value.trim()});tracking=true;dialog.close();opener.textContent='正在记录应用切换 · 结束';return;
    }
    let address=url.value.trim();
    if(address&&!address.includes('://'))address='https://'+address;
    try {const parsed=new URL(address);if(!['http:','https:'].includes(parsed.protocol)||!parsed.hostname||/[\s]/.test(address)||(!address.includes('.')&&!url.value.includes('://')))throw Error();}
    catch{url.focus();status.textContent='请粘贴要录制的网页地址，也可以点击「填入待办练习网页」。';return;}
    if(!nameField.value.trim()){nameField.focus();status.textContent='请给流程起个名字，方便在手机上找到它。';return;}
    const fields=new FormData(form);const start=fields.get('device')==='mac'?macApi:api;
    await start('/record',{name:fields.get('name'),url:address});tracking=true;dialog.close();opener.textContent='正在连接标签页…';
  });};
}
