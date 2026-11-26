import { invoke } from '@tauri-apps/api/core';

export type ExecutionTarget = 'local' | 'cloud';
export type CloudAvailability = {online: boolean; status: 'online' | 'offline' | 'unknown'; message?: string};
export function targetPath(path: string, target: ExecutionTarget = 'cloud') {
  return target === 'cloud' ? `/api/cloud/remote${path}` : path;
}

export function setupCloudTasks(navigate: (page: string) => void) {
  const title = document.getElementById('cloud-assignment-title')!;
  const detail = document.getElementById('cloud-assignment-detail')!;
  const takeover = document.getElementById('cloud-takeover') as HTMLButtonElement;
  const frame = document.getElementById('cloud-viewer') as HTMLIFrameElement;
  const viewerStatus = document.getElementById('cloud-viewer-status')!;
  const message = document.getElementById('cloud-viewer-message')!;
  const reconnect = document.getElementById('cloud-viewer-reconnect') as HTMLButtonElement;
  const pill = document.querySelector('.cloud-control-pill') as HTMLElement;
  document.getElementById('local-cloud')!.onclick = () => navigate('cloud');
  let opening = false, opened = false, viewerConnected = false, viewerOrigin = '';
  let busy = false, assigned = false, online = false, manual = false, takingOver = false;
  let controlNotice = '', controlVersion = 0, connectionIssue = false, checked = false;
  let statusError = '';
  let viewerGeneration = 0, viewerTimer: number | undefined;
  let viewerRetryAt = 0, viewerRetries = 0;
  function clearViewerTimer() { if (viewerTimer !== undefined) window.clearTimeout(viewerTimer); viewerTimer = undefined; }
  function closeViewer() {
    viewerGeneration++; clearViewerTimer(); opening = false; opened = false; viewerConnected = false; viewerOrigin = '';
    if (frame.src && frame.src !== 'about:blank') frame.src = 'about:blank';
  }
  function retryViewer() {
    closeViewer(); connectionIssue = true;
    viewerRetryAt = Date.now() + Math.min(30000, 3000 * 2 ** Math.min(viewerRetries++, 4));
  }
  let control: {mode: string; owner?: string} | undefined;

  function renderControl() {
    const phoneOwns = control?.owner === 'phone';
    const paused = control && control.mode !== 'agent';
    const known = online && !!control;
    title.textContent = !online ? checked ? statusError ? '正在重新连接云电脑…' : '云电脑离线' : '正在检测云电脑…' : !known ? '控制权暂未确认'
      : phoneOwns ? '手机正在控制电脑' : manual ? '你正在控制电脑'
      : paused ? '电脑已暂停' : 'jerry助手 正在控制电脑';
    pill.dataset.owner = known ? control?.owner || 'user' : 'unknown';
    takeover.textContent = takingOver ? '正在切换…' : manual ? '归还控制权' : phoneOwns ? '切换到电脑控制' : '获取控制权';
    takeover.disabled = !known || takingOver;
    detail.textContent = !online && checked ? statusError || '可能已关机或连接中断，请检查云服务器实例状态。' : controlNotice;
    detail.hidden = !detail.textContent;
    message.hidden = viewerConnected && (online || !!statusError);
    viewerStatus.textContent = !online ? checked ? statusError ? '正在重新连接云电脑…' : '云电脑离线' : '正在检测云电脑…' : connectionIssue ? '画面连接中断，正在自动重连…'
      : viewerConnected ? '实时查看' : '正在连接云电脑画面…';
    reconnect.textContent = online ? '重新连接' : '刷新状态';
    // WebView reloads can replace the viewer with an expired entry page
    // without a disconnect event from the previous viewer.
    reconnect.hidden = !checked;
    reconnect.disabled = opening || busy;
  }
  window.addEventListener('message', event => {
    if (!viewerOrigin || event.origin !== viewerOrigin || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'jerry-desktop-state') {
      clearViewerTimer();
      viewerConnected = event.data.connected === true;
      connectionIssue = !viewerConnected;
      if (viewerConnected) { viewerRetries = 0; viewerRetryAt = 0; }
      else retryViewer();
      renderControl();
    }
  });

  async function openDesktop(force = false) {
    if (!online || opening || (opened && !force)) return;
    const generation = ++viewerGeneration; clearViewerTimer();
    viewerTimer = window.setTimeout(() => {
      if (generation !== viewerGeneration || viewerConnected) return;
      retryViewer(); renderControl();
    }, 15000);
    opening = true; viewerConnected = false; connectionIssue = false; renderControl();
    try {
      await invoke('proxy_post', {path: '/api/cloud/remote/api/cloud-worker/desktop-view', body: {}});
      const session = await invoke<{ok: boolean; path: string}>('proxy_post', {path: '/api/cloud/desktop-session', body: {}});
      if (!session.ok || !/^\/api\/cloud\/desktop\/[A-Za-z0-9_-]+$/.test(session.path)) throw new Error('云桌面入口不可用');
      const port = await invoke<number>('get_server_port');
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('云桌面服务端口无效');
      viewerOrigin = `http://127.0.0.1:${port}`;
      if (generation !== viewerGeneration || !online) return;
      frame.src = `${viewerOrigin}${session.path}?embedded=1`;
      opened = true;
    } catch { if (generation === viewerGeneration) { retryViewer(); renderControl(); } }
    finally { if (generation === viewerGeneration) { opening = false; renderControl(); } }
  }
  reconnect.onclick = async () => { viewerRetryAt = 0; viewerRetries = 0; await refresh(); if (online) await openDesktop(true); };
  takeover.onclick = () => changeControl(manual);
  async function changeControl(returning: boolean) {
    if (takingOver || !online || !control) return;
    const switching = !returning && control.owner === 'phone';
    controlVersion++;
    takingOver = true; controlNotice = ''; renderControl();
    try {
      const result = await invoke<{ok: boolean}>('proxy_post', {path: `/api/cloud/remote/api/local-chat/${returning ? 'resume' : 'takeover'}`, body: switching ? {switch: true} : {}});
      if (!result.ok) throw new Error('切换未确认');
      manual = !returning;
      control = {mode: manual ? 'manual' : 'agent', owner: manual ? 'desktop' : 'kk'};
      if (manual) await openDesktop();
    } catch { controlNotice = '控制权切换未确认，请刷新状态后重试。'; }
    finally { takingOver = false; renderControl(); }
  }
  async function refresh() {
    if (busy) return;
    busy = true;
    const requestedVersion = controlVersion;
    try {
      const result = await invoke<{ok: boolean; assigned: boolean; online: boolean; control?: {mode: string; owner?: string}}>('proxy_post', {path: '/api/cloud/allocate', body: {}});
      if (requestedVersion !== controlVersion) return;
      statusError = '';
      assigned = result.ok && result.assigned;
      online = assigned && result.online;
      if (!online) {
        manual = false; control = undefined; closeViewer();
        return;
      }
      if (!takingOver) {
        control = result.control;
        if (control) controlNotice = '';
        manual = control?.mode === 'manual' && control?.owner === 'desktop';
      }
      if (!opened && Date.now() >= viewerRetryAt) void openDesktop();
      if (manual && !takingOver) {
        const ack = await invoke<{ok: boolean}>('proxy_post', {path: '/api/cloud/remote/api/local-chat/heartbeat', body: {}});
        if (requestedVersion !== controlVersion || takingOver) return;
        manual = ack.ok;
        if (!manual) { control = undefined; controlNotice = '正在重新确认控制权，请稍候。'; }
      }
    } catch (error) {
      if (requestedVersion !== controlVersion || takingOver) return;
      statusError = String(error).includes("本机 jerry 无法读取") ? "本机 jerry 无法读取云连接配置，请从应用目录重新启动。云服务器是否在线尚未确认。" : "连接状态暂未确认，正在自动重试；云端任务可能仍在执行。";
      online = false; manual = false; control = undefined;
      // Keep the existing stream alive during a failed health probe.
      // Input stays disabled until ownership is confirmed again.
    } finally {
      checked = true; busy = false; renderControl();
      const availability: CloudAvailability = {online, status: statusError ? 'unknown' : online ? 'online' : 'offline', message: statusError};
      window.dispatchEvent(new CustomEvent('jerry-cloud-availability', {detail: availability}));
    }
  }
  void refresh();
  const timer = window.setInterval(() => void refresh(), 3000);
  window.addEventListener('beforeunload', () => { window.clearInterval(timer); clearViewerTimer(); });
}
