import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Keep provider identity stable, but use the desktop app's current official CLI. */
export function resolveCliBinary(binary: string): string {
  if (binary !== 'codex') return binary;
  if (process.env.JERRY_CODEX_BINARY) return process.env.JERRY_CODEX_BINARY;
  if (process.platform === 'darwin') {
    for (const root of ['/Applications', join(homedir(), 'Applications')]) {
      for (const app of ['ChatGPT.app', 'Codex.app']) {
        const candidate = join(root, app, 'Contents/Resources/codex-cli/bin/codex');
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return binary;
}
