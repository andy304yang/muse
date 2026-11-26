import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import * as marked from 'marked';
import createDOMPurify from 'dompurify';

class Element {
  constructor(tag = 'div') { this.options = [{textContent: 'DeepSeek Flash'}, {textContent: 'GPT'}]; this.tagName = tag.toUpperCase(); this.children = []; this.value = ''; this.dataset = {}; this.disabled = false; this.hidden = false; this.scrollTop = 0; this.scrollHeight = 100; this.clientHeight = 100; this.className = ''; this._text = ''; this.classList = { add: c => this.className += ` ${c}` }; }
  set textContent(value) { this._text = value; this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
  querySelectorAll(selector) { return this.children.flatMap(c => [...((selector.startsWith('.') ? c.className.split(' ').includes(selector.slice(1)) : c.tagName === selector.toUpperCase()) ? [c] : []), ...c.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  setAttribute(name, value) { (this.attributes ||= {})[name] = String(value); }
  after(...nodes) { if (this.parent) { const i = this.parent.children.indexOf(this); this.parent.children.splice(i + 1, 0, ...nodes); for (const n of nodes) n.parent = this.parent; } }
  focus() { this.focused = true; }
}
class Anchor extends Element { constructor() { super('a'); } }
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function module(name, context) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { ...context, exports });
  return exports;
}
function harness() {
  const elements = new Map(), handlers = {}, requests = [];
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const document = { getElementById: get, createElement: tag => tag === 'a' ? new Anchor() : new Element(tag), createTextNode: text => { const n = new Element('text'); n.textContent = text; return n; }, addEventListener: (name, fn) => handlers[name] = fn, querySelector: () => undefined };
  let state = { configured: true, running: false, stopping: false, control: { mode: 'agent' }, events: [], confirmations: [] };
  let read = () => Promise.resolve(state), post = () => Promise.resolve({ ok: true }), poll;
  const context = { document, HTMLAnchorElement: Anchor, crypto: { randomUUID: () => `request-${requests.length}` }, window: { setInterval: fn => poll = fn, clearInterval() {}, addEventListener() {} } };
  const dom = new JSDOM('');
  const view = module('chat-view', { ...context, document: dom.window.document, HTMLAnchorElement: dom.window.HTMLAnchorElement, require: name => name === 'marked' ? marked : { default: createDOMPurify(dom.window) } });
  const chat = module('local-chat', { ...context, require: name => name === './chat-view' ? view : { invoke: (cmd, args) => { if (cmd === 'proxy_get') return read(); requests.push(args); return post(args); } } });
  chat.setupLocalChat();
  return { get, view, requests, setState: value => { state = { ...state, ...value }; }, read: fn => { read = fn; }, post: fn => { post = fn; }, tick: () => poll(), external: detail => handlers['jerry-chat-submission']({ detail }), submit: () => get('chat-form').onsubmit({ preventDefault() {} }) };
}

test('safe Markdown supports structure without interpreting HTML or unsafe links', () => {
  const h = harness();
  const result = h.view.markdown('# 标题\n**重点**\n- 项目\n<script>alert(1)</script>\n[x](javascript:alert)\n[官网](https://example.com)\n```html\n<img src=x>\n```');
  assert.equal(result.querySelectorAll('h1').length, 1);
  assert.equal(result.querySelectorAll('li').length, 1);
  assert.equal(result.querySelectorAll('script').length, 0);
  assert.equal(result.querySelectorAll('img').length, 0);
  assert.match(result.textContent, /<script>/);
  assert.equal(result.querySelectorAll('a').length, 1);
  assert.equal(result.querySelector('a').rel, 'noopener noreferrer');
});

test('turns group operations separately from replies; disclosure remains expanded', () => {
  const h = harness();
  const records = [{ id: 1, type: 'user', answer: '任务一' }, { id: 2, type: 'agent_progress', tool: 'load_skill', status: 'completed' }, { id: 3, type: 'agent_result', answer: '完成' }, { id: 4, type: 'user', answer: '任务二' }];
  const turns = h.view.groupTurns(records);
  assert.equal(turns.length, 2); assert.equal(turns[0].steps.length, 1); assert.equal(turns[0].replies.length, 1);
  assert.equal(h.view.renderTurns(records, new Set(['1']))[0].querySelector('details').open, true);
});

test('submission immediately shows activity and ignores a stale idle poll', async () => {
  const h = harness(); await flush();
  const stale = deferred(), sent = deferred(); h.read(() => stale.promise); h.post(() => sent.promise);
  h.tick(); h.get('chat-input').value = '测试'; const pending = h.submit();
  assert.equal(h.get('chat-status').textContent, '正在发送任务'); assert.equal(h.get('chat-send').disabled, true);
  await h.submit(); assert.equal(h.requests.length, 1);
  stale.resolve({ configured: true, running: false, stopping: false, control: { mode: 'agent' }, events: [], confirmations: [] }); await flush();
  assert.equal(h.get('chat-status').textContent, '正在发送任务');
  h.read(() => Promise.resolve({ configured: true, running: true, stopping: false, control: { mode: 'agent' }, events: [{ id: 1, type: 'user', answer: '测试' }], confirmations: [] }));
  sent.resolve({ ok: true }); await pending;
  assert.equal(h.get('chat-status').textContent, 'jerry助手 正在执行'); assert.equal(h.get('chat-stop').hidden, false); assert.equal(h.get('chat-input').value, '');
});

test('uncertain send retries retain request ID and input; no duplicate click submission', async () => {
  const h = harness(); await flush(); h.get('chat-input').value = '同一任务';
  h.post(() => Promise.reject(new Error('offline'))); await h.submit();
  assert.equal(h.get('chat-input').value, '同一任务');
  h.post(() => Promise.resolve({ ok: true })); await h.submit();
  assert.equal(h.requests[0].body.request_id, h.requests[1].body.request_id);
  assert.equal(h.get('chat-input').value, '');
});

test('approval and manual takeover are explicit; stopped history can clear after restart', async () => {
  const h = harness(); await flush();
  h.setState({ running: true, confirmations: [{ request_id: 'approval-1', reason: '测试确认' }], events: [{ id: 1, type: 'user', answer: '测试' }] }); h.tick(); await flush();
  assert.equal(h.get('chat-status').textContent, '需要你确认');
  const buttons = h.get('chat-confirmations').querySelectorAll('button'); assert.equal(buttons.length, 2);
  const decision = deferred(); h.post(() => decision.promise); const click = buttons[0].onclick(); assert.ok(buttons.every(b => b.disabled));
  assert.equal(h.requests[0].body.approved, false); decision.resolve({ ok: true }); await click;
  h.setState({ confirmations: [], control: { mode: 'manual' } }); h.tick(); await flush();
  assert.equal(h.get('chat-status').textContent, '当前控制权归你'); assert.equal(h.get('chat-resume').hidden, false);
  h.setState({ running: false, control: { mode: 'agent' }, events: [] }); h.tick(); await flush();
  assert.equal(h.get('chat-status').textContent, '准备好了'); assert.match(h.get('chat-events').textContent, /今天，交给 jerry助手/);
});

test('connection submissions also show immediate feedback and offline never claims task completion', async () => {
  const h = harness(); await flush(); h.external({ pending: true, text: '检查连接' });
  assert.equal(h.get('chat-status').textContent, '正在发送任务'); assert.equal(h.get('chat-send').disabled, true);
  h.read(() => Promise.reject(new Error('offline'))); h.external({ pending: false, text: '检查连接' }); await flush();
  assert.equal(h.get('chat-status').textContent, '本机服务未连接'); assert.equal(h.get('chat-send').disabled, true);
});

test('stopping stays disabled until confirmed and missing credentials cannot submit', async () => {
  const h = harness(); await flush();
  h.setState({ running: true, stopping: true }); h.tick(); await flush();
  assert.equal(h.get('chat-status').textContent, '正在停止任务');
  assert.equal(h.get('chat-stop').disabled, true); assert.equal(h.get('chat-send').disabled, true);
  h.setState({ running: false, stopping: false, configured: false }); h.tick(); await flush();
  assert.equal(h.get('chat-status').textContent, '还需要配置模型');
  h.get('chat-input').value = '不应发送'; await h.submit(); assert.equal(h.requests.length, 0);
});


test('model switch persists, rolls back on failure and locks during execution', async () => {
  const h = harness(); await flush();
  assert.equal(h.get('chat-model').value, 'deepseek');
  h.get('chat-model').value = 'openai';
  h.post(async args => { assert.equal(args.path, '/api/local-chat/model-config'); assert.equal(args.body.provider, 'openai'); h.setState({provider: 'openai', model: 'openai/gpt-6.1-terra'}); return {ok: true}; });
  await h.get('chat-model').onchange();
  assert.equal(h.get('chat-model').value, 'openai');
  assert.equal(h.get('chat-model').options[1].textContent, 'gpt-6.1-terra');
  h.post(async () => ({ok: false, error: 'missing key'}));
  h.get('chat-model').value = 'deepseek'; await h.get('chat-model').onchange();
  assert.equal(h.get('chat-model').value, 'openai');
  assert.match(h.get('chat-error').textContent, /missing key/);
  h.setState({running: true}); h.tick(); await flush();
  assert.equal(h.get('chat-model').disabled, true);
});

test('login QR cards show bounded live images and keep expired images until replacement and remove completed codes', async () => {
  const h=await harness();
  const qr={id:2,type:'agent_login_qr',app:'QQ',status:'waiting',message:'等待扫码',qr_image:'aW1hZ2U=',expires_at:Date.now()/1000+30};
  const live=h.view.renderTurns([qr],new Set())[0];
  assert.equal(live.querySelector('img').alt,'QQ登录二维码');
  assert.match(live.textContent,/等待扫码/);
  assert.ok(!h.view.renderTurns([{...qr,status:'completed'}],new Set())[0].querySelector('img'));
  assert.ok(h.view.renderTurns([{...qr,expires_at:0}],new Set())[0].querySelector('img'));
});


test('GFM tables render actual cells, alignment, escaped pipes and nested formatting', () => {
  const result = harness().view.markdown('# 价格对比\n\n| 型号 | 价格 |\n| --- | ---: |\n| **AirPods** | 999 |\n| A\\|B | [官网](https://apple.com.cn) |\n\n> 来源说明\n\n1. 第一项\n   - 子项');
  assert.equal(result.querySelectorAll('table').length, 1);
  assert.equal(result.querySelectorAll('th').length, 2);
  assert.equal(result.querySelectorAll('tbody tr').length, 2);
  assert.equal(result.querySelector('td strong').textContent, 'AirPods');
  assert.match(result.querySelector('tbody').textContent, /A\|B/);
  assert.equal(result.querySelector('blockquote').textContent.trim(), '来源说明');
  assert.ok(result.querySelector('ol ul li'));
  assert.equal(result.querySelector('.markdown-table-scroll').tabIndex, 0);
});

test('Markdown cannot execute HTML, unsafe URLs or load tracking images', () => {
  const result = harness().view.markdown('<img src=x onerror=alert(1)>\n\n![tracker](https://example.com/pixel)\n\n[bad](javascript:alert%281%29)\n\n[bad](data:text/html,hi)\n\n```html\n<script>alert(1)</script>\n```');
  assert.equal(result.querySelectorAll('img,script,iframe').length, 0);
  assert.equal(result.querySelectorAll('a').length, 0);
  assert.match(result.querySelector('code').textContent, /<script>/);
});
