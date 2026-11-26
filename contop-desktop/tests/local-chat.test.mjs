import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('chat is navigable and all bound controls exist', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const chat = readFileSync(new URL('../src/local-chat.ts', import.meta.url), 'utf8');
  assert.match(main, /VALID_PAGES = new Set\(\[[^\]]*"chat"/);
  assert.match(html, /id="page-chat"/);
  assert.match(html, /data-page="chat"/);
  for (const [, id] of chat.matchAll(/el(?:<[^>]+>)?\("([^"]+)"\)/g)) {
    const cloudOnly = ['chat-go', 'chat-session', 'chat-new-session'];
    const target = cloudOnly.includes(id) ? `cloud-${id}` : id;
    assert.ok(html.includes(`id="${target}"`), `Missing ${target}`);
  }
  assert.ok(!chat.includes('innerHTML'), 'Model output must be rendered as text');
  assert.match(chat, /isComposing/);
});
