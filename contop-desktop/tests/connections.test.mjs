import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const flush = () => new Promise(resolve => setImmediate(resolve));
class Element {
  constructor(tag = 'div') { this.tag = tag; this.children = []; this.textContent = ''; this.disabled = false; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
}
function harness(initial, cloudInitial = initial) {
  const nodes = new Map(), requests = [], navigations = [];
  let state = initial;
  const get = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  const context = {
    exports: {}, Date, crypto: {randomUUID: () => "request-test"}, CustomEvent: class { constructor(type, options) {this.type=type;this.detail=options.detail;} }, queueMicrotask, setTimeout, clearTimeout, setInterval() {}, clearInterval() {},
    document: { getElementById: get, createElement: tag => new Element(tag), addEventListener() {}, dispatchEvent() {} },
    window: { addEventListener() {}, dispatchEvent() {} },
    require: name => name === './cloud-tasks' ? { targetPath: (path, target) => target === 'cloud' ? '/api/cloud/remote' + path : path } : name === './custom-connections' ? { setupCustomConnections() {} } : {
      invoke: async (cmd, args) => {
        if (cmd === 'proxy_get') { if(args.path.startsWith('/api/cloud/remote')) {if(cloudInitial instanceof Error) throw cloudInitial;return {services:[cloudInitial]};} return { services: [state] }; }
        requests.push(args);
        state = { ...state, state: 'checking', message: '正在连接小红书 MCP…' };
        return { status: 'success', ok: true };
      },
    },
  };
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/connections.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  context.exports.setupConnections(page => navigations.push(page));
  return { get, requests, navigations, platform: index => get('connection-services').children[0].children[1].children[index].children[0] };
}
const service = { id: 'xiaohongshu', name: '小红书', skill: 'connect-xiaohongshu', browser_mode: 'xiaohongshu_mcp', state: 'pending_verification', message: '待验证 · 上次已登录', checked_at: 1792245540, qr_id: null };

test('restored result shows pending verification and timestamp', async () => {
  const h = harness(service); await flush();
  const content = h.platform(0);
  assert.equal(content.children[1].textContent, '待验证');
  assert.match(content.children[3].textContent, /上次检查.*当前状态待重新验证/);
});

test('MCP login stays on connections page, calls local endpoint and shows progress', async () => {
  const h = harness(service); await flush();
  const actions = h.platform(0).children[4];
  assert.equal(actions.children[0].textContent, 'MCP 扫码登录');
  await actions.children[0].onclick();
  assert.equal(h.requests[0].path, '/api/connections/xiaohongshu/mcp/open');
  assert.deepEqual(h.navigations, []);
  const updated = h.platform(0);
  assert.equal(updated.children[1].textContent, '正在检查');
  assert.ok(updated.children[4].children.every(b => b.disabled));
});

test('one service shows independent local and cloud login states together', async () => {
  const h=harness({...service,state:'connected'}, {...service,state:'needs_user',browser_mode:'current_chrome'}); await flush();
  assert.equal(h.platform(0).children[0].textContent,'本地电脑');
  assert.equal(h.platform(0).children[1].textContent,'已检测到登录');
  assert.equal(h.platform(1).children[0].textContent,'云电脑');
  assert.equal(h.platform(1).children[1].textContent,'需要你处理');
  h.platform(1).children[4].children[1].onclick(); await flush();
  assert.equal(h.requests[0].path,'/api/cloud/remote/api/local-chat/send');
  assert.deepEqual(h.navigations,['cloud']);
});
test('cloud outage does not erase verified local status or imply cloud logout', async () => {
  const h=harness({...service,state:'connected'},new Error('offline')); await flush();
  assert.equal(h.platform(0).children[1].textContent,'已检测到登录');
  const unavailable=h.get('connection-services').children[0].children[1].children[1];
  assert.match(unavailable.children[1].textContent,/暂不可用.*未确认/);
});
