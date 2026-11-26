import { invoke } from '@tauri-apps/api/core';
import { markdown } from './chat-view';
import './inbox.css';

type Scope = 'local' | 'cloud';
type Message = { id: string; title: string; body: string; source: string; status: string; created_at: number; seen_at: number | null };
type Snapshot = { ok: boolean; messages: Message[]; unread_count: number; as_of: number; next: [number, string] | null };
const labels: Record<string, string> = { returned: '已返回结果', needs_review: '需要检查', waiting_for_user: '需要处理', interrupted: '执行中断', cancelled: '已停止' };
const scopeLabel = (scope: Scope) => scope === 'cloud' ? '云电脑' : '本地电脑';
const attention = (m: Message) => ['needs_review', 'waiting_for_user', 'interrupted'].includes(m.status);
const date = (n: number) => new Date(n * 1000).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
const sourceLabels: Record<string, string> = { schedule: '定时任务', report: '工作汇报', workflow: '本地工作流' };
function sourceIcon(source: string) {
  const paths: Record<string, string> = {
    schedule: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
    report: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8zM14 3v5h5M9 12h6M9 16h6"/>',
    workflow: '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="15" y="15" width="6" height="6" rx="1.5"/><path d="M6 9v7a2 2 0 0 0 2 2h7M9 6h7a2 2 0 0 1 2 2v7"/>',
    chat: '<path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l-3 2V11.5A7.5 7.5 0 0 1 9.5 4h3a7.5 7.5 0 0 1 7.5 7.5Z"/><path d="M7 10h8M7 14h5"/>',
  };
  const icon = document.createElement('span'); icon.className = 'inbox-kind'; icon.ariaHidden = 'true';
  // Only static SVG paths enter this markup; message content uses textContent.
  icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${paths[source] || paths.chat}</svg>`;
  return icon;
}
export function setupInbox(navigate: (page: string) => void) {
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const page = get('page-inbox'), list = get('inbox-list'), error = get('inbox-error');
  const dialog = get<HTMLDialogElement>('inbox-detail');
  const states: Partial<Record<Scope, Snapshot>> = {}, errors: Partial<Record<Scope, string>> = {};
  let filter = 'all', busy = false, initialized = false, actionError = '', lastRender = '';
  const api = async <T>(scope: Scope, action: string, body = {}): Promise<T> => {
    const result = await invoke<T & { ok?: boolean }>('proxy_post', { path: `${scope === 'cloud' ? '/api/cloud/remote' : ''}/api/inbox/${action}`, body });
    if (!result?.ok) throw new Error('Inbox unavailable');
    return result;
  };
  function render() {
    const count = Object.values(states).reduce((n, s) => n + s.unread_count, 0);
    const badge = get('inbox-badge'); badge.hidden = !count; badge.textContent = count > 99 ? '99+' : String(count);
    get('inbox-count').textContent = count ? `${count} 条未读` : '任务结果与异常提醒，都在这里';
    get<HTMLButtonElement>('inbox-read-all').disabled = busy || !count;
    error.textContent = [actionError, ...Object.values(errors)].filter(Boolean).join(' ');
    const all = (['local', 'cloud'] as Scope[]).flatMap(scope => (states[scope]?.messages || []).map(message => ({ scope, message })))
      .sort((a, b) => b.message.created_at - a.message.created_at);
    const items = all.filter(({ message: m }) => filter === 'unread' ? !m.seen_at : filter === 'attention' ? attention(m) : true);
    const signature = JSON.stringify({ filter, items, initialized });
    if (signature === lastRender) return;
    lastRender = signature;
    list.replaceChildren();
    if (!items.length) { const p = document.createElement('p'); p.className = 'inbox-empty'; p.textContent = !initialized ? '正在读取消息…' : filter === 'unread' ? '当前没有未读消息' : filter === 'attention' ? '当前没有异常提醒' : '还没有消息，任务返回结果后会显示在这里'; list.append(p); }
    let day = '';
    for (const { scope, message: m } of items) {
      const current = new Date(m.created_at * 1000).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' });
      if (day !== current) { day = current; const h = document.createElement('h2'); h.className = 'inbox-day'; h.textContent = day; list.append(h); }
      const row = document.createElement('button'); row.type = 'button'; row.className = `inbox-row ${m.seen_at ? '' : 'is-unread'}`;
      row.setAttribute('aria-label', `${m.seen_at ? '' : '未读，'}${m.title}，${labels[m.status] || m.status}，${date(m.created_at)}`);
      const icon = sourceIcon(m.source);
      const content = document.createElement('span'); content.className = 'inbox-row-content';
      const heading = document.createElement('span'); heading.className = 'inbox-row-heading';
      const title = document.createElement('strong'); title.textContent = m.title;
      const time = document.createElement('time'); time.className = 'inbox-time'; time.dateTime = new Date(m.created_at * 1000).toISOString(); time.title = date(m.created_at);
      time.textContent = new Date(m.created_at * 1000).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
      heading.append(title, time);
      const preview = document.createElement('span'); preview.className = 'inbox-preview';
      preview.textContent = m.body.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*`]/g, '').replace(/\s+/g, ' ').trim();
      const meta = document.createElement('span'); meta.className = 'inbox-meta';
      const origin = document.createElement('span'); origin.textContent = `${scopeLabel(scope)} · ${sourceLabels[m.source] || '聊天任务'}`;
      const status = document.createElement('span'); status.className = `inbox-status ${attention(m) ? 'is-alert' : ''}`; status.textContent = labels[m.status] || m.status;
      meta.append(origin, status);
      content.append(heading, preview, meta); row.append(icon, content); row.onclick = () => void open(scope, m); list.append(row);
    }
    get<HTMLButtonElement>('inbox-more').hidden = !Object.values(states).some(s => s.next);
  }
  async function refresh(more = false) {
    if (busy) return;
    busy = true;
    try {
      await Promise.allSettled((['local', 'cloud'] as Scope[]).map(async scope => {
        if (more && !states[scope]?.next) return;
        try {
          const result = await api<Snapshot>(scope, 'list', more ? { before: states[scope]?.next } : {});
          const previous = states[scope];
          if (more) result.messages = [...new Map([...(previous?.messages || []), ...result.messages].map(m => [m.id, m])).values()];
          else if (previous && previous.messages.length > result.messages.length) {
            result.messages = [...new Map([...previous.messages, ...result.messages].map(m => [m.id, m])).values()];
            result.next = previous.next;
          }
          states[scope] = result; delete errors[scope];
        } catch { errors[scope] = `${scopeLabel(scope)}消息暂未同步，请确认连接和服务版本。`; }
      }));
      initialized = true;
    } finally { busy = false; render(); }
  }
  async function open(scope: Scope, message: Message) {
    if (busy) return;
    busy = true; actionError = '';
    try {
      const result = await api<{message: Message}>(scope, 'detail', { id: message.id });
      const original = result.message.title;
      const heading = result.message.body.match(/^#{1,2}\s+(.+)$/m)?.[1];
      get('inbox-detail-title').textContent = heading && heading.length <= 60 ? heading : original.length <= 40 ? original : '任务结果';
      get('inbox-original-text').textContent = original;
      get<HTMLDetailsElement>('inbox-original').open = false;
      get('inbox-original').hidden = original === get('inbox-detail-title').textContent;
      get('inbox-detail-meta').textContent = `${scopeLabel(scope)} · ${labels[result.message.status] || result.message.status} · ${date(result.message.created_at)}`;
      get('inbox-detail-body').replaceChildren(markdown(result.message.body || '暂无正文'));
      get('inbox-detail-error').textContent = '';
      get('inbox-go-task').onclick = () => { dialog.close(); navigate(message.source === 'schedule' ? 'schedules' : message.source === 'workflow' ? 'workflows' : scope === 'cloud' ? 'cloud' : 'chat'); };
      dialog.showModal();
      get('inbox-reader-scroll').scrollTop = 0;
      try {
        await api(scope, 'read', { ids: [message.id] });
        if (!message.seen_at) { message.seen_at = Date.now() / 1000; if (states[scope]) states[scope]!.unread_count = Math.max(0, states[scope]!.unread_count - 1); }
      } catch { get('inbox-detail-error').textContent = '正文已读取，已读状态未同步，请稍后重试。'; }
    } catch { actionError = '消息详情暂未加载，请重试。'; }
    finally { busy = false; render(); }
  }
  get('inbox-close').onclick = () => dialog.close();
  get('inbox-refresh').onclick = () => void refresh();
  get('inbox-more').onclick = () => void refresh(true);
  get('inbox-read-all').onclick = async () => {
    if (busy) return;
    busy = true;
    await Promise.allSettled((['local', 'cloud'] as Scope[]).map(async scope => {
      if (!states[scope] || errors[scope]) return;
      try { await api(scope, 'read', { through: states[scope]!.as_of }); }
      catch { actionError = `${scopeLabel(scope)}已读状态未同步，请重试。`; }
    }));
    busy = false; await refresh();
  };
  page.querySelectorAll<HTMLButtonElement>('[data-inbox-filter]').forEach(b => b.onclick = () => {
    filter = b.dataset.inboxFilter || 'all';
    page.querySelectorAll('[data-inbox-filter]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); render();
  });
  new MutationObserver(() => { if (page.classList.contains('active')) void refresh(); }).observe(page, { attributes: true, attributeFilter: ['class'] });
  setInterval(() => { if (!document.hidden && !dialog.open) void refresh(); }, 15000);
  void refresh();
}
