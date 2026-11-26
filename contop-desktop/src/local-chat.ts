import { invoke } from '@tauri-apps/api/core';
import { renderTurns, progressLabel, type ChatEvent } from './chat-view';
import type { CloudAvailability } from './cloud-tasks';
import { projectSession, type ChatSession } from './chat-sessions';

type Confirmation = { request_id: string; tool?: string; command?: string; reason?: string };
type State = { sessions_supported?: boolean; requires_mac?: boolean; provider?: string; model?: string; configured: boolean; running: boolean; stopping: boolean; control: { mode: string; reason?: string }; events: ChatEvent[]; confirmations: Confirmation[] };

export function setupLocalChat(prefix = "chat", api = "/api/local-chat", cloud = false) {
  const el = <T extends HTMLElement>(id: string) => document.getElementById(id.replace(/^chat-/, `${prefix}-`)) as T;
  const input = el<HTMLTextAreaElement>("chat-input");
  const send = el<HTMLButtonElement>("chat-send");
  const go = cloud ? el<HTMLInputElement>("chat-go") : null;
  const sessionPicker = cloud ? el<HTMLSelectElement>("chat-session") : null;
  const newSession = cloud ? el<HTMLButtonElement>("chat-new-session") : null;
  let conversation = '';
  if (cloud) {
    try { conversation = window.localStorage.getItem('jerry-cloud-chat-session') || ''; } catch { /* Storage can be unavailable in private windows. */ }
  }
  let sessionSignature = '', historyKey = '', history: ChatEvent[] = [];
  const modelSelect = el<HTMLSelectElement>("chat-model");
  const refreshModelsButton = document.createElement('button');
  refreshModelsButton.type = 'button'; refreshModelsButton.className = 'btn-sm'; refreshModelsButton.textContent = '刷新';
  refreshModelsButton.setAttribute('aria-label', '刷新任务模型');
  if (modelSelect) modelSelect.after(refreshModelsButton);
  const stop = el<HTMLButtonElement>("chat-stop");
  const resume = el<HTMLButtonElement>("chat-resume");
  const status = el("chat-status");
  const error = el("chat-error");
  const events = el("chat-events");
  const approvals = el("chat-confirmations");
  const activity = el("chat-activity");
  const detail = el("chat-status-detail");
  // Keep progress with the assistant reply instead of a separate status card.
  activity.classList.add('chat-inline-progress');
  activity.hidden = true;
  events.append(activity);
  const openGroups = new Set<string>();
  let fetching = false, posting = false, externalPosting = false;
  let cloudOnline: boolean | null = null;
  if (cloud) window.addEventListener('jerry-cloud-availability', event => {
    const availability = (event as CustomEvent<CloudAvailability>).detail;
    cloudOnline = availability.status === 'unknown' ? null : availability.online;
    if (cloudOnline !== true) {
      showCloudConnection(); send.disabled = true;
    }
    void refresh();
  });
  let generation = 0, lastEvents = '', lastApprovals = '', pendingText = '';
  let attempt: { text: string; request_id: string; go_mode: boolean; conversation_id?: string } | null = null;

  function showStatus(kind: string, title: string, description: string) {
    activity.hidden = kind === 'idle'; activity.dataset.state = kind; status.textContent = title; detail.textContent = description;
  }
  function showCloudConnection() {
    showStatus(cloudOnline === false ? 'offline' : 'waiting',
      cloudOnline === false ? '云电脑离线' : '正在重新连接云电脑…',
      cloudOnline === false ? '云电脑暂不可用，请检查服务器状态' : '连接状态暂未确认，正在自动重试；云端任务可能仍在执行。');
  }
  function pending(text: string) {
    generation++; pendingText = text; send.disabled = true; error.textContent = '';
    showStatus('running', '正在思考…', '');
    const node = document.createElement('div'); node.className = 'chat-user chat-pending'; node.textContent = text;
    events.querySelector('.chat-welcome')?.remove(); events.querySelector('.chat-pending')?.remove(); events.append(node, activity);
    events.scrollTop = events.scrollHeight;
  }
  function empty() {
    const welcome = document.createElement('div'); welcome.className = 'chat-welcome';
    const mark = document.createElement('span'); mark.className = 'chat-welcome-mark'; mark.textContent = cloud ? '云' : 'jerry助手';
    const title = document.createElement('h2'); title.textContent = cloud ? '想在云电脑上做什么？' : '今天，交给 jerry助手 做点什么？';
    const text = document.createElement('p'); text.textContent = '直接说出目标，执行到哪一步，随时看得见。';
    const suggestions = document.createElement('div'); suggestions.className = 'chat-suggestions';
    for (const prompt of cloud ? [] : ['检查我的网站连接', '打开 iPhone 镜像', '你可以帮我做什么？']) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = prompt;
      button.onclick = () => { input.value = prompt; input.focus(); }; suggestions.append(button);
    }
    welcome.append(mark, title, text); if (!cloud) welcome.append(suggestions); return welcome;
  }
  async function action(name: string, body: object = {}) {
    const result = await invoke<{ ok: boolean; error?: string }>('proxy_post', { path: `${api}/${name}`, body });
    if (!result.ok) throw new Error(result.error || '操作未完成。');
  }
  async function refreshSessions() {
    if (!sessionPicker) return;
    const result = await invoke<{ sessions: ChatSession[] }>('proxy_get', { path: `${api}/sessions` });
    if (!Array.isArray(result.sessions)) throw new Error('云端会话服务尚未就绪。');
    const signature = JSON.stringify(result.sessions);
    if (signature !== sessionSignature) {
      sessionPicker.replaceChildren(new Option('原有对话', ''), ...result.sessions.map(s => new Option(s.title, s.id)));
      sessionSignature = signature;
    }
    sessionPicker.value = conversation;
  }

  function selectSession(id: string) {
    conversation = id;
    try { window.localStorage.setItem('jerry-cloud-chat-session', id); } catch { /* The selection still works until reload. */ }
    historyKey = ''; history = []; lastEvents = ''; pendingText = ''; attempt = null;
    generation++;
    openGroups.clear();
    events.replaceChildren(empty(), activity);
    error.textContent = '';
    send.disabled = true;
    void refresh();
  }

  if (sessionPicker) {
    sessionPicker.onchange = () => selectSession(sessionPicker.value);
    sessionPicker.onfocus = () => { void refreshSessions().catch(() => {}); };
  }
  if (newSession) newSession.onclick = async () => {
    newSession.disabled = true;
    try {
      const created = await invoke<{ ok: boolean; id?: string }>('proxy_post', { path: `${api}/sessions`, body: {} });
      if (!created.ok || !created.id) throw new Error('云端会话服务尚未就绪。');
      selectSession(created.id);
      input.value = '';
      input.focus();
    } catch (e) { error.textContent = String(e); }
    finally { newSession.disabled = false; }
  };

  const modelRefreshError = '模型列表刷新失败，请检查本机服务后重试。';
  async function refreshModels() {
    if (cloud || !modelSelect) return;
    refreshModelsButton.disabled = true;
    try {
      const result = await invoke<{workbuddy: {available: boolean; model?: string; reason?: string}}>('proxy_get', {path: `${api}/models`});
      let option = modelSelect.querySelector<HTMLOptionElement>('option[value="workbuddy"]');
      if (!option) { option = new Option('WorkBuddy 订阅', 'workbuddy'); modelSelect.add(option); }
      option.disabled = !result.workbuddy.available;
      option.textContent = result.workbuddy.available ? `WorkBuddy · ${result.workbuddy.model || '自动'}` : 'WorkBuddy（请先连接）';
      option.title = result.workbuddy.reason || '使用本机 WorkBuddy 账号额度';
      if (error.textContent === modelRefreshError) error.textContent = '';
    } catch { error.textContent = modelRefreshError; }
    finally { refreshModelsButton.disabled = false; }
  }
  refreshModelsButton.onclick = async () => { await refreshModels(); await refresh(); };
  if (cloud) refreshModelsButton.onclick = () => void refresh();
  document.addEventListener('jerry-models-refresh', () => void refreshModels());
  async function refresh() {
    if (fetching) return;
    fetching = true;
    const requestedGeneration = generation;
    try {
      const state = await invoke<State>('proxy_get', { path: `${api}/status` });
      if (requestedGeneration !== generation || posting || externalPosting) return;
      if (sessionPicker) sessionPicker.disabled = state.running || state.stopping;
      if (newSession) {
        newSession.disabled = !state.sessions_supported || state.running || state.stopping;
        newSession.title = state.sessions_supported ? '' : '云端服务需要更新后才能新建会话';
      }
      let displayed = cloud && state.sessions_supported ? state.events.filter(e => (e.conversation_id || '') === conversation) : state.events;
      if (cloud && state.sessions_supported) {
        const key = JSON.stringify([conversation, displayed.filter(e => e.type === 'user' || e.type === 'agent_result')]);
        if (key !== historyKey) {
          try {
            await refreshSessions();
            if (conversation) {
              const data = await invoke<{ events: ChatEvent[] }>('proxy_get', { path: `${api}/sessions/${conversation}` });
              history = projectSession(data.events);
            }
            historyKey = key;
          } catch {
            if (conversation) throw new Error('无法读取当前会话。');
          }
        }
        if (requestedGeneration !== generation || posting || externalPosting) return;
        if (conversation) {
          const lastUser = displayed.map(e => e.type).lastIndexOf('user');
          const live = displayed.slice(Math.max(0, lastUser + 1))
            .filter(e => e.type !== 'user' && e.type !== 'agent_result');
          const reply = history[history.length - 1];
          displayed = reply?.type === 'agent_result'
            ? [...history.slice(0, -1), ...live, reply] : [...history, ...live];
        }
      }
      if (modelSelect) {
        modelSelect.value = state.provider || 'deepseek';
        modelSelect.disabled = state.running || state.stopping;
        modelSelect.options[1].textContent = state.provider === 'openai' && state.model ? state.model.replace('openai/', '') : 'GPT';
        const subscription = modelSelect.querySelector<HTMLOptionElement>('option[value=codex]');
        if (subscription) subscription.textContent = state.provider === 'codex' && state.model ? `${state.model.replace('openai/', '')} · CLI 订阅${state.requires_mac ? '（Mac 须在线）' : ''}` : 'Codex 订阅（免 API Key）';
      }
      if (cloud && cloudOnline !== true) showCloudConnection();
      else if (state.stopping) showStatus('waiting', '正在停止任务', '等待已经发出的操作结束，请稍候');
      else if (state.confirmations.length) showStatus('waiting', '需要你确认', '操作已暂停，只有你允许后才会继续');
      else if (state.running && state.control.reason?.startsWith('等待扫码登录')) showStatus('waiting', '等待你扫码登录…', '登录成功后会自动继续');
      else if ((state.running || cloud) && state.control.mode !== 'agent') showStatus('waiting', cloud ? '云电脑已暂停' : '当前控制权归你', '手动操作完成后，可恢复自动执行');
      else if (state.running) {
        const current = [...state.events].reverse().find(e => e.type === 'agent_progress');
        showStatus('running', current?.status === 'running' ? progressLabel(current) + '…' : '正在思考…', '');
      } else if (!state.configured) showStatus('offline', '还需要配置模型', cloud ? '云端模型尚未配置，请检查云电脑服务配置' : '到设置启动 CLI 订阅代理，或配置所选 API 模型');
      else showStatus('idle', '', '');
      send.disabled = state.running || !state.configured || (cloud && !!conversation && !state.sessions_supported) || (cloud && (cloudOnline !== true || state.control.mode !== 'agent'));
      if (go) go.disabled = state.running || state.stopping;
      stop.disabled = !state.running || state.stopping; stop.hidden = !state.running;
      resume.hidden = state.stopping || (cloud
        ? cloudOnline !== true || state.running || state.control.mode !== 'waiting_for_human'
        : !state.running || state.control.mode === 'agent');
      const signature = JSON.stringify(displayed);
      if (signature !== lastEvents || pendingText) {
        const nearBottom = events.scrollHeight - events.scrollTop - events.clientHeight < 80;
        events.replaceChildren(...(displayed.length ? renderTurns(displayed, openGroups, cloud ? '云电脑' : 'jerry助手') : [empty()]));
        events.append(activity);
        pendingText = '';
        if (nearBottom) events.scrollTop = events.scrollHeight;
      }
      lastEvents = signature;
      const approvalSignature = JSON.stringify(state.confirmations);
      if (approvalSignature !== lastApprovals) {
        approvals.replaceChildren();
        for (const confirmation of state.confirmations) {
          const panel = document.createElement('div'); const text = document.createElement('p');
          text.textContent = `需要确认：${confirmation.tool || '操作'}\n${confirmation.reason || ''}\n${confirmation.command || ''}`;
          panel.append(text);
          for (const approved of [false, true]) {
            const button = document.createElement('button'); button.textContent = approved ? '允许这次操作' : '拒绝';
            button.onclick = async () => {
              panel.querySelectorAll('button').forEach(b => b.disabled = true);
              await perform('confirm', { request_id: confirmation.request_id, approved });
              panel.querySelectorAll('button').forEach(b => b.disabled = false);
            };
            panel.append(button);
          }
          approvals.append(panel);
        }
        lastApprovals = approvalSignature;
      }
    } catch {
      if (requestedGeneration !== generation || posting || externalPosting) return;
      if (cloud && cloudOnline === false) showCloudConnection();
      else if (cloud) showStatus('waiting', '正在重新连接云电脑…', '暂时无法读取任务状态，正在自动重试；已有任务可能仍在执行。');
      else showStatus('offline', '本机服务未连接', '请在 Home 启动或检查服务；当前任务状态暂时无法确认');
      send.disabled = true; stop.disabled = false; resume.hidden = true;
    } finally { fetching = false; }
  }
  async function perform(name: string, body: object = {}) {
    generation++;
    error.textContent = '';
    if (name === 'stop') { stop.disabled = true; showStatus('waiting', '正在请求停止', cloud ? '等待云端服务确认' : '等待本机服务确认'); }
    try { await action(name, body); } catch (e) { error.textContent = String(e); }
    await refresh();
  }
  el<HTMLFormElement>("chat-form").onsubmit = async event => {
    event.preventDefault(); const text = input.value.trim();
    if (!text || send.disabled || posting || externalPosting) return;
    posting = true; pending(text);
    // Keep the request ID after an uncertain response, so a retry cannot execute twice.
    const goMode = go?.checked === true;
    if (!attempt || attempt.text !== text || attempt.go_mode !== goMode) {
      attempt = { text, request_id: crypto.randomUUID(), go_mode: goMode, ...(conversation ? {conversation_id: conversation} : {}) };
    }
    try { await action('send', attempt); input.value = ''; attempt = null; }
    catch (e) { error.textContent = `发送未确认：${String(e)}。请查看任务状态；重试相同指令不会重复执行。`; }
    finally { posting = false; await refresh(); }
  };
  if (modelSelect) modelSelect.onchange = async () => {
    posting = true; modelSelect.disabled = true; send.disabled = true; generation++;
    error.textContent = '';
    try { await action('model-config', {provider: modelSelect.value, ...(cloud && modelSelect.value === 'codex' ? {codex_model: 'gpt-6.2-sol'} : {})}); }
    catch (e) { error.textContent = String(e); }
    finally { posting = false; await refresh(); }
  };
  input.onkeydown = event => {
    if (event.key === 'Enter' && event.metaKey && !event.isComposing) {
      event.preventDefault(); el<HTMLFormElement>("chat-form").requestSubmit();
    }
  };
  document.addEventListener(cloud ? 'jerry-cloud-chat-submission' : 'jerry-chat-submission', event => {
    const value = (event as CustomEvent<{ pending: boolean; text: string }>).detail;
    externalPosting = value.pending;
    if (value.pending) pending(value.text); else void refresh();
  });
  const services = el("chat-services");
  if (services) services.onclick = () => (document.querySelector('[data-page="connections"]') as HTMLButtonElement)?.click();
  stop.onclick = () => void perform('stop'); resume.onclick = () => void perform('resume');
  void refreshModels();
  void refresh();
  const timer = window.setInterval(() => void refresh(), 1000);
  window.addEventListener('beforeunload', () => window.clearInterval(timer));
}
