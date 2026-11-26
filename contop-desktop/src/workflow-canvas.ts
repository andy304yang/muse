export type Layout = Record<string, {x:number;y:number}>;
export type WorkflowStep = {id:string; name:string; description:string};
const fixed:Record<string,string>={trigger:'触发方式',feishu:'飞书消息',codex:'Codex 工作记录',summary:'最终汇总',output:'手机汇报'};
export function createWorkflowCanvas(form:HTMLFormElement) {
  const field=(id:string)=>form.elements.namedItem(id) as HTMLInputElement;
  const root=document.createElement('div');root.className='wf-editor';
  root.innerHTML=`<div class="wf-toolbar"><strong>流程画布</strong><span>点击节点查看完整描述 · 拖动调整位置</span><button type="button" data-add>＋ 添加步骤</button><button type="button" data-arrange>自动整理</button></div><div class="wf-palette"><span>资料来源</span><button type="button" data-source="feishu">＋ 飞书消息</button><button type="button" data-source="codex">＋ Codex 记录</button></div><div class="wf-workspace"><div class="wf-viewport"><div class="wf-stage"><svg aria-hidden="true" class="wf-edges"></svg><div class="wf-nodes"></div></div></div><aside class="wf-inspector"><h3>节点详情</h3><div data-details></div></aside></div><p class="wf-caption">新增步骤按编号依次处理已有资料，结果传给下一步。拖动只调整位置；在节点详情中调整执行顺序。</p>`;
  form.querySelector('h2')!.after(root);
  const viewport=root.querySelector('.wf-viewport') as HTMLElement,stage=root.querySelector('.wf-stage') as HTMLElement,nodes=root.querySelector('.wf-nodes')!,svg=root.querySelector('svg')!,details=root.querySelector('[data-details]')!;
  const original=field('instructions').parentElement!;
  original.childNodes.forEach(n=>{if(n.nodeType===Node.TEXT_NODE)n.textContent='原始文本 / 全局执行要求（完整保留）';});
  const originalNote=document.createElement('p');originalNote.className='work-notice';originalNote.textContent='这份文本独立保存，新增、删除节点不会覆盖它；每一步和最终汇总都会参考。';original.after(originalNote);
  const schedule=form.querySelector('.work-schedule-fields') as HTMLElement,sources=form.querySelector('fieldset') as HTMLElement;
  const parking=document.createElement('div');parking.hidden=true;form.append(parking);
  schedule.hidden=true;sources.hidden=true;
  let layout:Layout={},steps:WorkflowStep[]=[],selected='summary';
  const active=()=>['trigger',...['feishu','codex'].filter(id=>field(id).checked),...steps.map(s=>s.id),'summary','output'];
  const index=(id:string)=>steps.findIndex(s=>s.id===id);
  const title=(id:string)=>fixed[id]||steps[index(id)]?.name||'未命名步骤';
  const description=(id:string)=>id==='trigger'?(field('enabled').checked?`${field('frequency').value==='weekly'?'每周'+['一','二','三','四','五','六','日'][Number(field('weekday').value)]:'每天'} ${field('at').value} · 北京时间`:'手动运行'):id==='summary'?field('instructions').value||'按照下方原始文本生成最终汇报':id==='output'?'保存汇报并投递到手机；失败后可重试投递。':id==='feishu'?'读取所选统计期飞书群消息中 @我及我发送的内容。':id==='codex'?'读取本机所选统计期 Codex 聊天记录，不执行 Codex 任务。':steps[index(id)]?.description||'点击填写这一步的处理要求';
  function pos(id:string){if(layout[id])return layout[id];if(id==='trigger')return{x:30,y:150};if(id==='feishu')return{x:270,y:30};if(id==='codex')return{x:270,y:260};return{x:510+240*(id==='summary'?steps.length:id==='output'?steps.length+1:index(id)),y:150};}
  function btn(label:string,fn:()=>void){const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;return b;}
  function select(id:string){
    selected=id;parking.append(schedule,sources);details.replaceChildren();schedule.hidden=true;sources.hidden=true;
    nodes.querySelectorAll<HTMLElement>('[data-node]').forEach(n=>n.classList.toggle('selected',n.dataset.node===id));
    const h=document.createElement('h4');h.textContent=title(id);details.append(h);
    if(index(id)>=0){
      const step=steps[index(id)];
      const nameLabel=document.createElement('label');nameLabel.textContent='节点名称';const input=document.createElement('input');input.value=step.name;input.maxLength=100;nameLabel.append(input);
      const descLabel=document.createElement('label');descLabel.textContent='完整描述 / 执行要求';const text=document.createElement('textarea');text.value=step.description;text.maxLength=6000;text.placeholder='例如：从资料中提取明确交办给我的事项，逐条保留原文来源；没有证据的标为待核实。';descLabel.append(text);
      input.oninput=()=>{step.name=input.value;h.textContent=input.value||'未命名步骤';paint();};text.oninput=()=>{step.description=text.value;paint();};
      const actions=document.createElement('div');actions.className='wf-step-actions';
      const move=(delta:number)=>{const i=index(id),to=i+delta;if(to<0||to>=steps.length)return;[steps[i],steps[to]]=[steps[to],steps[i]];layout={};render();};
      const up=btn('前移',()=>move(-1)),down=btn('后移',()=>move(1));up.disabled=index(id)===0;down.disabled=index(id)===steps.length-1;
      actions.append(up,down,btn('复制',()=>add(step)),btn('删除节点',()=>{steps=steps.filter(s=>s.id!==id);delete layout[id];selected='summary';render();}));details.append(nameLabel,descLabel,actions);
      const note=document.createElement('p');note.className='work-notice';note.textContent='AI 资料处理步骤：可以提取、分类、核对或改写已有资料；此节点不会打开网页或操作电脑。';details.append(note);
    }else{
      const p=document.createElement('p');p.className='wf-full-description';p.textContent=description(id);details.append(p);
      if(id==='trigger'){schedule.hidden=false;details.append(schedule);}else if(id==='feishu'||id==='codex'){sources.hidden=false;details.append(sources);}else if(id==='summary'){details.append(btn('编辑原始文本',()=>{original.scrollIntoView({block:'center',behavior:'smooth'});field('instructions').focus();}));}
    }
  }
  function edges(){
    svg.replaceChildren();const pipeline=[...steps.map(s=>s.id),'summary','output'];const sourceIds=['feishu','codex'].filter(id=>field(id).checked);
    const links=[...sourceIds.map(id=>['trigger',id]),...sourceIds.map(id=>[id,pipeline[0]]),...pipeline.slice(0,-1).map((id,i)=>[id,pipeline[i+1]])];
    for(const [a,b] of links){const p=pos(a),q=pos(b),path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',`M ${p.x+190} ${p.y+55} C ${p.x+230} ${p.y+55}, ${q.x-40} ${q.y+55}, ${q.x} ${q.y+55}`);path.setAttribute('fill','none');path.setAttribute('stroke','#9baec4');path.setAttribute('stroke-width','2');svg.append(path);}
  }
  function paint(){
    for(const node of nodes.querySelectorAll<HTMLElement>('[data-node]')){const id=node.dataset.node!;node.querySelector('strong')!.textContent=(index(id)>=0?`${index(id)+1}. `:'')+title(id);node.querySelector('small')!.textContent=description(id);node.title=description(id);node.setAttribute('aria-label',title(id)+'：查看完整描述');}
    edges();
  }
  function render(){
    nodes.replaceChildren();const width=Math.max(1050,...active().map(id=>pos(id).x+230));stage.style.width=width+'px';stage.style.height='520px';svg.setAttribute('width',String(width));svg.setAttribute('height','520');
    for(const id of active()){
      const node=document.createElement('div');node.className='wf-node';node.dataset.node=id;node.tabIndex=0;node.setAttribute('role','button');node.setAttribute('aria-label',title(id)+'：查看完整描述');node.append(document.createElement('strong'),document.createElement('small'));
      const p=pos(id);node.style.left=p.x+'px';node.style.top=p.y+'px';
      node.onclick=()=>select(id);node.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();select(id);}};
      node.onpointerdown=e=>{select(id);const start=pos(id),x=e.clientX,y=e.clientY;node.setPointerCapture(e.pointerId);node.onpointermove=m=>{layout[id]={x:Math.max(10,Math.min(width-200,start.x+m.clientX-x)),y:Math.max(10,Math.min(380,start.y+m.clientY-y))};node.style.left=layout[id].x+'px';node.style.top=layout[id].y+'px';edges();};node.onpointerup=()=>node.onpointermove=null;node.onpointercancel=()=>node.onpointermove=null;};nodes.append(node);
    }
    root.querySelectorAll<HTMLButtonElement>('[data-source]').forEach(b=>b.disabled=field(b.dataset.source!).checked);paint();select(selected);
  }
  function add(copy?:WorkflowStep){if(steps.length>=20){document.getElementById('work-skill-form-error')!.textContent='单个流程最多 20 个处理步骤。';return;}const step={id:'step-'+crypto.randomUUID().slice(0,8),name:copy?copy.name+' 副本':'新处理步骤',description:copy?.description||''};steps.push(step);selected=step.id;layout={};render();viewport.scrollLeft=Math.max(0,pos(selected).x-100);}
  (root.querySelector('[data-add]') as HTMLButtonElement).onclick=()=>add();
  (root.querySelector('[data-arrange]') as HTMLButtonElement).onclick=()=>{layout={};render();viewport.scrollLeft=0;viewport.scrollTop=0;};
  root.querySelectorAll<HTMLButtonElement>('[data-source]').forEach(b=>b.onclick=()=>{field(b.dataset.source!).checked=true;selected=b.dataset.source!;render();});
  ['feishu','codex','enabled','at','frequency','weekday','period'].forEach(id=>field(id).addEventListener('change',()=>{if(!active().includes(selected))selected='summary';render();}));
  field('instructions').addEventListener('input',()=>{paint();if(selected==='summary')select(selected);});
  return {
    validate(){const bad=steps.find(s=>!s.name.trim()||!s.description.trim());if(bad){select(bad.id);document.getElementById('work-skill-form-error')!.textContent='请填写节点名称和完整描述。';return false;}if(!form.reportValidity())return false;if(!field('feishu').checked&&!field('codex').checked){document.getElementById('work-skill-form-error')!.textContent='请至少添加一个资料来源。';return false;}return true;},
    load(saved?:Layout,savedSteps?:WorkflowStep[]){layout=structuredClone(saved||{});steps=structuredClone(savedSteps||[]);selected='summary';render();viewport.scrollLeft=0;viewport.scrollTop=0;},
    value(){return Object.fromEntries(active().map(id=>[id,{...pos(id)}]));}, steps(){return structuredClone(steps);}
  };
}
