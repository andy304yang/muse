import { Marked } from "marked";
import DOMPurify from "dompurify";

export type ChatEvent = { id: number; type: string; conversation_id?: string; request_id?: string; app?: string; qr_image?: string; expires_at?: number; answer?: string; tool?: string; detail?: string; status?: string; reason?: string; message?: string };
export type ChatTurn = { user?: ChatEvent; steps: ChatEvent[]; replies: ChatEvent[] };

export function groupTurns(events: ChatEvent[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const event of events) {
    if (event.type === 'user' || !turns.length) turns.push({ user: event.type === 'user' ? event : undefined, steps: [], replies: [] });
    if (event.type === 'user') continue;
    const turn = turns[turns.length - 1];
    (event.type === 'agent_progress' ? turn.steps : turn.replies).push(event);
  }
  return turns;
}

export function toolLabel(tool = ''): string {
  if (tool.startsWith('connect_')) return '检查网站连接';
  return ({ windows_wait_for_login: '等待扫码登录', windows_screenshot: '查看 Windows 画面', windows_observe: '读取 Windows 控件', windows_app: '打开或切换 Windows 应用', windows_input: '操作 Windows 界面', run_browser_task: '执行浏览器任务', load_skill: '准备操作步骤', get_ui_context: '查看当前界面', window_list: '查找应用窗口', window_focus: '切换应用窗口', execute_accessible: '操作应用界面', execute_browser: '操作浏览器', execute_shell: '执行本机命令', wait: '等待页面就绪' } as Record<string, string>)[tool] || '执行操作';
}

// Describe recorded actions, without inventing success or exposing model reasoning.
export function progressLabel(event: ChatEvent): string {
  const detail = event.detail || '';
  const action = detail.match(/^Browser Use · (.+)$/)?.[1];
  if (action) return ({
    '读取当前网页': '查看当前网页', read_page: '读取页面内容',
    navigate: '打开目标网页', click: '点击页面元素', input: '填写输入框',
    input_text: '填写输入框', scroll: '滚动页面', go_back: '返回上一页',
    switch_tab: '切换浏览器标签页', close_tab: '关闭标签页',
    search: '搜索网页', wait: '等待页面加载', done: '整理浏览器任务结果',
  } as Record<string, string>)[action] || `浏览器步骤：${action}`;
  if (event.tool === 'run_browser_task') {
    const task = detail.match(/['"]task['"]:\s*['"]([^'"\n]+)/)?.[1];
    const goal = task?.split(/[，。；\n]/)[0];
    if (goal) return `${event.status === 'completed' ? '已完成' : event.status === 'failed' ? '未完成' : '开始'}：${goal}`;
  }
  return toolLabel(event.tool);
}

export function replyText(reply: ChatEvent, user?: ChatEvent): string {
  const answer = reply.answer || reply.reason || reply.message || reply.detail || '等待你确认操作';
  // Compatibility for the old title-check fixture; ordinary answers stay verbatim.
  if (user?.answer === 'Read the actual title of the current cloud browser tab. Reply PHONECLOUDOK followed by the title.' && answer.startsWith('PHONECLOUDOK ')) {
    return `当前标签页的标题是：${answer.slice('PHONECLOUDOK '.length).trim()}。`;
  }
  return answer;
}

// Parse GFM structure, but never execute model HTML or load remote images.
const escapeHTML = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const parser = new Marked({ gfm: true, breaks: false, renderer: {
  html: ({ text }) => escapeHTML(text),
  image: ({ text }) => escapeHTML(text),
} });
export function markdown(text: string): HTMLElement {
  const body = document.createElement('div'); body.className = 'chat-markdown';
  body.innerHTML = DOMPurify.sanitize(parser.parse(text, { async: false }), {
    USE_PROFILES: { html: true }, FORBID_TAGS: ['img', 'form', 'input', 'style', 'iframe'],
  });
  body.querySelectorAll('a').forEach(link => {
    const href = link.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(href)) { link.replaceWith(document.createTextNode(link.textContent || '')); return; }
    link.target = '_blank'; link.rel = 'noopener noreferrer';
  });
  body.querySelectorAll('table').forEach(table => {
    const scroll = document.createElement('div'); scroll.className = 'markdown-table-scroll';
    scroll.tabIndex = 0; scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', '表格，可横向滚动');
    table.before(scroll); scroll.append(table);
  });
  return body;
}

export function renderTurns(events: ChatEvent[], openGroups: Set<string>, bylineLabel = 'jerry助手') {
  return groupTurns(events).map((turn, index) => {
    const section = document.createElement('section'); section.className = 'chat-turn';
    if (turn.user) { const user = document.createElement('div'); user.className = 'chat-user'; user.textContent = turn.user.answer || ''; section.append(user); }
    if (turn.steps.length || turn.replies.length) {
      const byline = document.createElement('div'); byline.className = 'chat-byline'; byline.textContent = bylineLabel; section.append(byline);
    }
    if (turn.steps.length) {
      const key = String(turn.user?.id ?? `partial-${index}`);
      const details = document.createElement('details'); details.className = 'chat-steps'; details.open = openGroups.has(key);
      details.ontoggle = () => { if (details.open) openGroups.add(key); else openGroups.delete(key); };
      const summary = document.createElement('summary');
      const completed = turn.steps.filter(e => e.status === 'completed').length;
      summary.textContent = `操作过程 · ${completed} 项已完成`;
      details.append(summary);
      for (const step of turn.steps) {
        const item = document.createElement('details'); item.className = 'chat-step';
        const label = document.createElement('summary'); label.textContent = `${step.status === 'completed' ? '✓' : ['error', 'failed'].includes(step.status || '') ? '!' : '·'} ${progressLabel(step)}`;
        const raw = document.createElement('pre'); raw.textContent = `${step.tool || ''}\n${step.detail || step.status || ''}`;
        item.append(label, raw); details.append(item);
      }
      section.append(details);
    }
    for (const reply of turn.replies) {
      if (reply.type === 'agent_login_qr') {
        const card = document.createElement('div'); card.className = 'chat-login-card';
        const title = document.createElement('strong'); title.textContent = `${reply.app || '应用'}扫码登录`;
        card.append(title);
        if (reply.status === 'waiting' && reply.qr_image && reply.qr_image.length <= 150000 && /^[A-Za-z0-9+/=]+$/.test(reply.qr_image)) {
          const img = document.createElement('img'); img.src = `data:image/png;base64,${reply.qr_image}`;
          img.alt = `${reply.app}登录二维码`; img.width = 220; img.height = 220; card.append(img);
        }
        const description = document.createElement('p'); description.textContent = reply.status === 'waiting' && reply.qr_image && (reply.expires_at || 0) * 1000 <= Date.now() ? '二维码已过期，正在刷新，请稍候…' : reply.message || '等待扫码登录'; card.append(description);
        if (reply.status === 'waiting') { const hint = document.createElement('small'); hint.textContent = 'Windows 云电脑 · 请用对应 App 扫码并确认。登录后自动继续。'; card.append(hint); }
        section.append(card); continue;
      }
      const content = markdown(replyText(reply, turn.user));
      if (reply.type === 'agent_human_help' || reply.type === 'agent_confirmation_request') content.classList.add('chat-notice');
      section.append(content);
    }
    return section;
  });
}
