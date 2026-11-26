import type { NdjsonEvent, NormalizedEventType } from '../types.js';
import type { ProviderConfig } from './base.js';

/** Subscription requests run through the authenticated official CLI. */
export const codexProvider: ProviderConfig = {
  binary: 'codex',
  displayName: 'Codex CLI',
  defaultModel: 'gpt-6.1-terra',
  models: [
    'gpt-6.2-sol',
    'gpt-6.1-terra',
    'gpt-6.1-sol',
    'gpt-6-astra',
    'gpt-6-sol',
    'gpt-6-luna',
    'gpt-5.6-sol',
    'gpt-5.6-terra',
    'gpt-5.6-luna',
  ],
  mode: 'per-request',
  emitsInit: false,
  usesStdinPipe: true,

  useResume: false,
  buildSpawnArgs(_resumeSessionId: string): string[] {
    return ['exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '--skip-git-repo-check', '--sandbox', 'read-only', '--disable', 'shell_tool',
      '--disable', 'apps', '-c', 'web_search="disabled"', '-c', 'project_doc_max_bytes=0', '-'];
  },

  buildStdinMessage(content: string): string {
    return content;
  },

  normalizeEventType(rawType: string): NormalizedEventType {
    // Codex JSONL event types (verified via testing)
    if (rawType === 'item.completed') return 'text_delta';     // Contains item.text
    if (rawType === 'turn.completed') return 'result';          // Completion with usage
    if (rawType === 'thread.started') return 'init';            // Session start with thread_id
    if (rawType === 'turn.started') return 'unknown';           // Informational, ignore
    if (rawType === 'error' || rawType === 'turn.failed') return 'error';
    return 'unknown';
  },

  extractTextContent(event: NdjsonEvent): string {
    const e = event as Record<string, unknown>;
    // Codex item.completed: { type: "item.completed", item: { text: "..." } }
    const item = e.item as Record<string, unknown> | undefined;
    if (!item) return '';

    // Only extract agent_message items (skip tool calls, etc.)
    if (item.type && item.type !== 'agent_message') return '';

    return (item.text as string) || '';
  },

  extractSessionId(event: NdjsonEvent): string | null {
    const e = event as Record<string, unknown>;
    // Codex thread.started: { type: "thread.started", thread_id: "..." }
    if (e.type === 'thread.started' && e.thread_id) {
      return e.thread_id as string;
    }
    return null;
  },
};
