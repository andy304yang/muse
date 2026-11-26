import { invoke } from '@tauri-apps/api/core';
import './work-skills.css';
import { createWorkflowCanvas, type Layout, type WorkflowStep } from './workflow-canvas';
type Spec = { id: string; name: string; instructions: string; connections: string[]; at: string; enabled: boolean; frequency?: 'daily'|'weekly'; weekday?: number; period?: 'today'|'previous_week'; canvas?: Layout; steps?: WorkflowStep[] };
type Connection = { id: string; name: string; enabled: boolean; account: string; scope: string };
type Run = { id: string; skill_id: string; status: string; body: string; error: string; created_at: number };
type Catalog = {template: Spec; templates?: Spec[]; skills: Spec[]; runs: Run[]};
const get = <T>(path: string) => invoke<T>('proxy_get', {path});
const post = (path: string, body: unknown = {}) => invoke('proxy_post', {path, body});
const el = (tag: string, text = '') => { const e = document.createElement(tag); e.textContent = text; return e; };
const button = (text: string, action: () => void) => { const b = el('button',text) as HTMLButtonElement; b.type='button'; b.onclick=action; return b; };
const statusNames: Record<string,string> = {running:'正在读取并对账',delivered:'已投递手机',delivery_pending:'已生成 · 待投递',failed:'执行失败',interrupted:'执行中断'};
export function setupWorkSkills(navigate: (page: string) => void) {
  const connectionHost = document.getElementById('work-connections')!;
  const host = document.getElementById('work-skill-store')!;
  const message = document.getElementById('work-skill-message')!;
  const dialog = document.getElementById('work-skill-editor') as HTMLDialogElement;
  const form = document.getElementById('work-skill-form') as HTMLFormElement;
  const canvas = createWorkflowCanvas(form);
  form.noValidate = true;
  let catalog: Catalog | null = null, connections: Connection[] = [], editing = '', fetching = false, signature = '';
  async function action(fn:()=>Promise<unknown>) {
    try { message.textContent=''; message.dataset.kind=''; await fn(); signature=''; await refresh(); }
    catch(e) { message.dataset.kind='action'; message.textContent=String(e); const note=document.getElementById('work-connection-message')!; note.textContent=String(e); }
  }
  function open(spec?:Spec) {
    editing = spec?.id || `skill-${crypto.randomUUID().slice(0,8)}`;
    (form.elements.namedItem('name') as HTMLInputElement).value = spec?.name || '';
    (form.elements.namedItem('instructions') as HTMLTextAreaElement).value = spec?.instructions || '';
    (form.elements.namedItem('at') as HTMLInputElement).value = spec?.at || '18:00';
    (form.elements.namedItem('enabled') as HTMLInputElement).checked = spec?.enabled || false;
    for (const id of ['feishu','codex']) (form.elements.namedItem(id) as HTMLInputElement).checked = spec?.connections.includes(id) ?? false;
    document.getElementById('work-skill-form-error')!.textContent='';
    for (const [key, value] of Object.entries({frequency: spec?.frequency || 'daily', weekday: String(spec?.weekday ?? 0), period: spec?.period || 'today'})) (form.elements.namedItem(key) as HTMLSelectElement).value=value;
    canvas.load(spec?.canvas, spec?.steps);
    dialog.showModal();
  }
  document.getElementById('work-skill-create')!.onclick=()=>open();
  document.getElementById('work-skill-cancel')!.onclick=()=>dialog.close();
  form.onsubmit=async event=>{
    event.preventDefault();
    if (!canvas.validate()) return;
    const value=(id:string)=>(form.elements.namedItem(id) as HTMLInputElement).value.trim();
    const checked=(id:string)=>(form.elements.namedItem(id) as HTMLInputElement).checked;
    const submit=form.querySelector('button[type=submit]') as HTMLButtonElement; submit.disabled=true;
    try {
      await post('/api/work-skills',{id:editing,name:value('name'),instructions:value('instructions'),connections:['feishu','codex'].filter(checked),at:value('at'),frequency:value('frequency'),weekday:Number(value('weekday')),period:value('period'),enabled:checked('enabled'),canvas:canvas.value(),steps:canvas.steps()});
      dialog.close(); signature=''; await refresh();
    } catch(e) { document.getElementById('work-skill-form-error')!.textContent=String(e); }
    finally {submit.disabled=false;}
  };
  function render() {
    connectionHost.replaceChildren();
    for(const c of connections) {
      const card=el('article'); card.className='work-source';
      card.append(el('h3',c.name),el('p',c.scope),el('p',c.enabled?`已连接 · ${c.account}`:'未连接'));
      card.append(button(c.enabled?'断开连接':'检查并连接',()=>void action(()=>post(`/api/work-skills/connections/${c.id}`,{enabled:!c.enabled}))));
      connectionHost.append(card);
    }
    if(!catalog)return;
    host.replaceChildren();
    for (const preset of catalog.templates || [catalog.template]) {
      if(catalog.skills.some(spec=>spec.id===preset.id)) continue;
      const template=el('article'); template.className='work-skill-card work-template';
      const heading=el('div');heading.className='work-card-heading';
      heading.append(el('h3',preset.name),el('span','推荐模板'));
      template.append(heading,el('p',preset.instructions));
      const use=button('使用模板',()=>open(preset));use.className='work-primary';template.append(use);host.append(template);
    }
    for(const spec of catalog.skills) {
      const card=el('article');card.className='work-skill-card';
      const missing=spec.connections.filter(id=>!connections.find(c=>c.id===id)?.enabled);
      const heading=el('div');heading.className='work-card-heading';
      heading.append(el('h3',spec.name));
      const schedule=el('span',spec.enabled?`${spec.frequency==='weekly'?'每周'+['一','二','三','四','五','六','日'][spec.weekday??0]:'每天'} ${spec.at}`:'手动');schedule.className='work-schedule';schedule.title='北京时间';heading.append(schedule);card.append(heading);
      const descriptionWrap=el('div');descriptionWrap.className='work-description-wrap';
      const description=el('p',spec.instructions);description.className='work-description';description.tabIndex=0;
      description.setAttribute('aria-label','任务描述：'+spec.instructions);
      const fullDescription=el('div',spec.instructions);fullDescription.className='work-description-tooltip';
      fullDescription.setAttribute('aria-hidden','true');
      descriptionWrap.append(description,fullDescription);card.append(descriptionWrap);
      descriptionWrap.addEventListener('keydown',event=>{
        if(event.key==='Escape')descriptionWrap.classList.add('is-dismissed');
      });
      descriptionWrap.addEventListener('mouseleave',()=>descriptionWrap.classList.remove('is-dismissed'));
      description.addEventListener('focus',()=>descriptionWrap.classList.remove('is-dismissed'));
      const chips=el('div');chips.className='work-chips';
      for(const id of spec.connections)chips.append(el('span',id==='feishu'?'飞书':'本地 Codex'));
      card.append(chips);
      if(missing.length){const connect=button('连接未就绪 · 去连接',()=>{navigate('workflows');connectionHost.scrollIntoView({behavior:'smooth',block:'start'});});connect.className='work-connect-link';card.append(connect);}
      const actions=el('div');actions.className='work-skill-actions';
      const run=button('立即运行',()=>void action(()=>post(`/api/work-skills/${spec.id}/run`)));run.className='work-primary';run.disabled=!!missing.length || catalog.runs.some(r=>r.status==='running');
      actions.append(button('打开画布',()=>open(spec)),run);card.append(actions);
      const runs=catalog.runs.filter(r=>r.skill_id===spec.id).slice(0,3);
      if(runs.length){
        const history=el('details');history.className='work-history';
        history.append(el('summary',`运行记录 · ${statusNames[runs[0].status]||runs[0].status}`));
        for(const r of runs) {
          const row=el('details');row.className='work-run'; row.append(el('summary',`${new Date(r.created_at*1000).toLocaleString()} · ${statusNames[r.status]||r.status}`));
          row.append(el('pre',r.body||r.error||'正在读取所需连接，请稍候。'));
          if(r.error&&r.body) row.append(el('p',r.error));
          if(r.status==='delivery_pending')row.append(button('重试投递',()=>void action(()=>post(`/api/work-skills/runs/${r.id}/deliver`))));
          history.append(row);
        }
        card.append(history);
      }
      host.append(card);
    }
  }
  async function refresh() {
    if(fetching)return; fetching=true;
    try {
      const [next, sources]=await Promise.all([get<Catalog>('/api/work-skills'),get<{items:Connection[]}>('/api/work-skills/connections')]);
      if(message.dataset.kind==='connection'){message.textContent='';message.dataset.kind='';}
      const sig=JSON.stringify([next,sources]); if(sig===signature)return;
      catalog=next;connections=sources.items;signature=sig;render();
    } catch { if(message.dataset.kind!=='action'){message.dataset.kind='connection';message.textContent=catalog?'暂时无法同步，正在重连。当前显示上次的数据。':'正在连接这台 Mac…';} }
    finally{fetching=false;}
  }
  void refresh();const timer=setInterval(()=>void refresh(),3000);window.addEventListener('beforeunload',()=>clearInterval(timer));
}
