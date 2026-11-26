import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../src/custom-connections.ts', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

function harness(post, items = [], run = async () => {}) {
  const elements = new Map();
  let created = 0;
  const get = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', open: false, disabled: false, hidden: false,
      querySelector() { return {}; }, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; },
      focus() { this.focused = true; }, showModal() { this.open = true; },
      close() { this.open = false; this.listeners.close?.(); },
      reset() { for (const el of elements.values()) el.value = ''; get('custom-login-mode').value = 'manual'; },
      children: [], append(...nodes) { this.children.push(...nodes); },
      reportValidity() { return true; }, replaceChildren(...nodes) { this.children = nodes; },
    });
    return elements.get(id);
  };
  get('custom-login-mode').value = 'manual';
  const context = {
    exports: {}, require: name => name === './cloud-tasks' ? { targetPath: (path, target) => target === 'cloud' ? '/api/cloud/remote' + path : path } : ({ invoke: (cmd, args) => cmd === 'proxy_get' ? (typeof items === "function" ? items(args.path) : Promise.resolve({ items })) : post(args) }),
    document: { addEventListener() {}, getElementById: get, createElement: () => get(`created-${++created}`) }, window: { addEventListener() {} }, setInterval() {}, clearInterval() {}, URL,
  };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context);
  context.exports.setupCustomConnections(run);
  return get;
}

test('creation is a labelled modal with all bound controls present', () => {
  assert.match(html, /<button id="custom-create"[^>]*aria-haspopup="dialog"/);
  assert.match(html, /<dialog id="custom-connection-editor"[^>]*aria-labelledby="custom-editor-title"/);
  assert.doesNotMatch(html, /<details id="custom-connection-editor"/);
  for (const [, id] of source.matchAll(/el(?:<[^>]+>)?\("([^"]+)"\)/g)) assert.ok(html.includes(`id="${id}"`), id);
});

test('open, cancel and native Escape close clear credentials and return focus', () => {
  const get = harness(async () => ({ ok: true }));
  get('custom-create').onclick();
  assert.equal(get('custom-connection-editor').open, true);
  get('custom-password').value = 'test-only';
  get('custom-cancel').onclick();
  assert.equal(get('custom-password').value, '');
  assert.equal(get('custom-connection-editor').open, false);
  assert.equal(get('custom-create').focused, true);
  get('custom-create').onclick();
  let prevented = false;
  get('custom-connection-editor').listeners.cancel({ preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  get('custom-connection-editor').close();
  assert.equal(get('custom-password').value, '');
});

test('pending submission prevents dismissal, success closes and shows page status', async () => {
  let resolve;
  const get = harness(() => new Promise(r => { resolve = r; }));
  get('custom-create').onclick();
  const pending = get('custom-connection-form').onsubmit({ preventDefault() {} });
  assert.equal(get('custom-save').disabled, true);
  let prevented = false;
  get('custom-connection-editor').listeners.cancel({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  get('custom-close').onclick();
  assert.equal(get('custom-connection-editor').open, true);
  resolve({ ok: true, item: { name: 'Demo' } });
  await pending;
  assert.equal(get('custom-connection-editor').open, false);
  assert.match(get('custom-form-status').textContent, /Demo/);
  assert.equal(get('custom-save').disabled, false);
});

test('failure stays inside modal, preserves non-secret input and clears password', async () => {
  const get = harness(async () => ({ ok: false, error: '名称已存在' }));
  get('custom-create').onclick();
  get('custom-name').value = 'Demo';
  get('custom-password').value = 'test-only';
  await get('custom-connection-form').onsubmit({ preventDefault() {} });
  assert.equal(get('custom-connection-editor').open, true);
  assert.equal(get('custom-editor-status').textContent, '名称已存在');
  assert.equal(get('custom-name').value, 'Demo');
  assert.equal(get('custom-password').value, '');
  assert.equal(get('custom-close').disabled, false);
});

test('custom open and check dispatch agent assessment and render returned status', async () => {
  const prompts = [];
  const item = { id: 'ugc-test', name: 'Demo', aliases: [], url: 'https://example.com/', skill: 'connect-demo', enabled: true, has_credentials: false, message: 'Agent 已确认登录', browser_mode: 'current_chrome' };
  const get = harness(async () => ({ ok: true }), [item], async text => prompts.push(text));
  await new Promise(resolve => setImmediate(resolve));
  const content = get('custom-connections').children[0].children[1].children[0].children[0];
  assert.equal(content.children[2].textContent, item.message);
  const buttons = content.children[4].children;
  assert.equal(buttons.length, 2);
  buttons[0].onclick(); buttons[1].onclick();
  assert.match(prompts[0], /action=open.*判断登录.*action=report/);
  assert.match(prompts[1], /action=check.*判断登录.*action=report/);
  assert.match(prompts[1], /unknown.*不重新打开或刷新/);
});

test('creation destination routes cloud save without changing existing list actions', async () => {
  const requests=[],runs=[];
  const item={id:'same-id',name:'Demo',aliases:[],url:'https://example.com',skill:'connect-demo',enabled:true,has_credentials:false,message:'待检查'};
  const get=harness(async args=>{requests.push(args);return {ok:true,item};},[item],async(text,target)=>runs.push(target));
  await new Promise(resolve=>setImmediate(resolve));
  get('custom-environment').value='cloud';get('custom-environment').onchange();
  const rows=get('custom-connections').children;
  rows[0].children[1].children[0].children[0].children[4].children[0].onclick();
  rows[0].children[1].children[1].children[0].children[4].children[0].onclick();
  assert.deepEqual(runs,['local','cloud']);
  await get('custom-connection-form').onsubmit({preventDefault(){}});
  assert.equal(requests[0].path,'/api/cloud/remote/api/custom-connections');
  assert.equal(get('custom-environment').disabled,false);
});

const connection = { id: 'local-id', name: 'GitHub', aliases: ['代码库'], url: 'https://github.com/', skill: 'connect-local', enabled: true, has_credentials: false, message: '本地状态' };
const tick = () => new Promise(resolve => setImmediate(resolve));
test('different target IDs pair into one card and keep target-specific actions and status', async () => {
  const runs = [];
  const get = harness(async () => ({}), path => Promise.resolve({ items: [path.includes('/cloud/') ? { ...connection, id: 'cloud-id', skill: 'connect-cloud', url: 'https://github.com', message: '云端状态' } : connection] }), async (text, target) => runs.push({ text, target }));
  await tick();
  const cards = get('custom-connections').children;
  assert.equal(cards.length, 1);
  const panels = cards[0].children[1].children;
  assert.equal(panels.length, 2);
  assert.equal(panels[0].children[0].children[2].textContent, '本地状态');
  assert.equal(panels[1].children[0].children[2].textContent, '云端状态');
  panels[1].children[0].children[4].children[0].onclick();
  assert.equal(runs[0].target, 'cloud');
  assert.match(runs[0].text, /connect-cloud/);
});
test('missing counterpart prefills creation on correct target without copying credentials', async () => {
  const get = harness(async () => ({}), path => Promise.resolve({ items: path.includes('/cloud/') ? [] : [connection] }));
  await tick();
  const cloud = get('custom-connections').children[0].children[1].children[1];
  cloud.children[2].children[0].onclick();
  assert.equal(get('custom-environment').value, 'cloud');
  assert.equal(get('custom-name').value, 'GitHub');
  assert.equal(get('custom-url').value, connection.url);
  assert.equal(get('custom-password').value, '');
  assert.equal(get('custom-login-mode').value, 'manual');
  assert.equal(get('custom-connection-editor').open, true);
});
test('unavailable target is not presented as an absent connection', async () => {
  const get = harness(async () => ({}), path => path.includes('/cloud/') ? Promise.reject(new Error('offline')) : Promise.resolve({ items: [connection] }));
  await tick();
  const cloud = get('custom-connections').children[0].children[1].children[1];
  assert.match(cloud.children[1].textContent, /暂不可用/);
  assert.equal(cloud.children.length, 2);
});
