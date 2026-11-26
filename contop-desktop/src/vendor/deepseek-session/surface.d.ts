// Browser surface from @deepseek-ai/dsh-session 0.0.1-rc.1.
// Jerry uses only text messages. The published package has unavailable peers.
type TextMessage = { role: 'user' | 'assistant'; content: { type: 'text'; text: string }[] };
export type SessionEvent = { seq: number; time: number; surfaceOp: 'append' } & (
  { type: 'user/message'; data: TextMessage }
  | { type: 'assistant/message'; data: { turn: number; step: number; message: TextMessage } }
);
export function deriveEventMessage(event: SessionEvent): TextMessage | null;
export function foldSurface(events: SessionEvent[]): { nodes: number[] };
