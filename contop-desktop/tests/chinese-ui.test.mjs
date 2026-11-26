import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(import.meta.dirname, '../..');
const knownTerms = new Set(['jerry助手', 'Gemini', 'OpenAI', 'Anthropic', 'OpenRouter', 'Tailscale', 'Token', 'SKILL.md', 'Agent', 'App Store', 'Play Store', 'tailscale.com', 'tailscale.com/download']);
const english = text => /[a-zA-Z]/.test(text.replace(/&[a-z]+;/g, '')) && !/[\u4e00-\u9fff]/.test(text) && !knownTerms.has(text.trim());

test('desktop visible static copy is Chinese except product names and technical examples', () => {
  for (const file of ['index.html', 'away-overlay.html']) {
    const html = readFileSync(path.join(root, 'contop-desktop', file), 'utf8')
      .replace(/<!--[^]*?-->/g, '').replace(/<(script|style|pre|code)\b[^>]*>[^]*?<\/\1>/g, '');
    const leftovers = [...html.matchAll(/>([^<>]+)</g)].map(m => m[1].trim()).filter(english);
    assert.deepEqual(leftovers, [], file);
  }
});

test('mobile rendered JSX text stays Chinese while technical names remain unchanged', () => {
  const leftovers = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (file.endsWith('.tsx') && !file.includes('.test.')) {
        const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
        function visit(node) {
          if (ts.isJsxText(node) && english(node.text.trim())) leftovers.push(`${path.relative(root, file)}: ${node.text.trim()}`);
          ts.forEachChild(node, visit);
        }
        visit(source);
      }
    }
  }
  walk(path.join(root, 'contop-mobile/app'));
  walk(path.join(root, 'contop-mobile/components'));
  assert.deepEqual(leftovers, []);
});

test('native menu translates labels without replacing default commands', () => {
  const source = readFileSync(path.join(root, 'contop-desktop/src-tauri/src/chinese_menu.rs'), 'utf8');
  assert.match(source, /Menu::default\(app\)/);
  for (const label of ['文件', '编辑', '查看', '窗口', '帮助', '全选']) assert.ok(source.includes(label));
});
