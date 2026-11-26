import { invoke } from '@tauri-apps/api/core';
type HostState = { running: boolean; stopping: boolean; configured: boolean; model?: string; provider?: string; requires_mac?: boolean; control?: { mode: string } };
let busy = false;
export async function refreshDeviceHosts() {
  const root = document.getElementById('device-hosts');
  if (!root || busy) return;
  busy = true;
  try {
    const hosts = [{name:'本地电脑', path:'/api/local-chat/status', page:'chat'}, {name:'云电脑', path:'/api/cloud/remote/api/local-chat/status', page:'cloud'}];
    const results = await Promise.allSettled(hosts.map(h => invoke<HostState>('proxy_get', {path:h.path})));
    root.replaceChildren(...hosts.map((host, index) => {
      const result = results[index];
      const state = result.status === 'fulfilled' ? result.value : null;
      const card = document.createElement('article'); card.className = 'device-card';
      const header = document.createElement('div'); header.className = 'device-card-header';
      const title = document.createElement('strong'); title.textContent = host.name;
      const badge = document.createElement('span'); badge.className = `device-status-badge ${state ? 'connected' : 'disconnected'}`;
      badge.textContent = state ? '服务在线' : '暂时无法连接'; header.append(title,badge);
      const meta = document.createElement('div'); meta.className = 'device-meta';
      const fields = state ? [
        ['任务状态', state.stopping ? '正在停止' : state.running ? '正在执行' : '空闲'],
        ['任务模型', state.model || state.provider || '未配置'],
        ['控制权', state.control?.mode === 'agent' ? 'Jerry' : state.control?.mode ? '人工控制' : '未返回'],
        ['执行位置', index === 0 ? '这台电脑' : '云端电脑'],
        ['运行条件', index === 0 || state.requires_mac ? '本地电脑需保持开机联网' : '云端执行'],
      ] : [['连接状态', '状态未获取，请检查连接后重试']];
      for (const [label,value] of fields) {
        const row=document.createElement('div');row.className='device-meta-item';
        const key=document.createElement('span');key.className='label';key.textContent=label;
        const val=document.createElement('span');val.className='value';val.textContent=value;
        row.append(key,val);meta.append(row);
      }
      const button=document.createElement('button');button.className='btn-sm';button.textContent='打开聊天';
      button.onclick=()=>document.querySelector<HTMLButtonElement>(`.nav-item[data-page="${host.page}"]`)?.click();
      card.append(header,meta,button);return card;
    }));
  } finally { busy=false; }
}
