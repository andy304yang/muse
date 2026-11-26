import { deriveEventMessage, foldSurface, type SessionEvent } from './vendor/deepseek-session/surface.js';
import type { ChatEvent } from './chat-view';

export type ChatSession = { id: string; title: string; updated: number };

/** Adapt the worker's durable transcript to the DeepSeek Harness session surface. */
export function projectSession(events: ChatEvent[]): ChatEvent[] {
  const transcript = events.filter(event =>
    (event.type === 'user' || event.type === 'agent_result') && event.answer);
  const log: SessionEvent[] = transcript.map((event, seq) => {
    const base = { seq, time: 0, surfaceOp: 'append' as const };
    const content = [{ type: 'text' as const, text: event.answer! }];
    if (event.type === 'user') return { ...base, type: 'user/message', data: { role: 'user', content } };
    return { ...base, type: 'assistant/message', data: { turn: seq + 1, step: 1, message: { role: 'assistant', content } } };
  });
  return foldSurface(log).nodes.flatMap(seq => {
    const message = deriveEventMessage(log[seq]);
    return message ? [transcript[seq]] : [];
  });
}
