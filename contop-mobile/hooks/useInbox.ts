import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { DataChannelMessage } from '../types';
export type InboxMessage = { id: string; title: string; body: string; source: string; status: string; created_at: number; seen_at: number | null };
export type InboxSnapshot = { messages: InboxMessage[]; unread_count: number; as_of: number; next: [number, string] | null };
type Send = (type: any, payload: Record<string, unknown>) => unknown;
export function useInbox(send: Send, connected: boolean, active: boolean) {
  const [state, setState] = useState<InboxSnapshot | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const transport = useRef({ send, connected }); transport.current = { send, connected };
  const current = useRef(state); current.current = state;
  const loading = useRef(false);
  const requests = useRef(new Map<string, { chunks: string[]; total?: number; resolve: (r: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>());
  const request = useCallback((action: string, body: Record<string, unknown> = {}): Promise<any> => new Promise((resolve, reject) => {
    if (!transport.current.connected) { reject(new Error('设备未连接，消息暂未同步。')); return; }
    const id = `inbox-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const timer = setTimeout(() => { requests.current.delete(id); reject(new Error('消息同步超时，请刷新重试。')); }, 12000);
    requests.current.set(id, { chunks: [], resolve, reject, timer });
    if (transport.current.send('inbox_request', { request_id: id, action, body }) === false) {
      clearTimeout(timer); requests.current.delete(id); reject(new Error('设备连接已断开。'));
    }
  }), []);
  const handleMessage = useCallback((message: DataChannelMessage) => {
    if (message.type !== 'inbox_snapshot') return;
    const p = message.payload, id = String(p.request_id || ''), req = requests.current.get(id);
    if (!req) return;
    const index = Number(p.index), total = Number(p.total);
    if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 30 || index < 0 || index >= total || typeof p.data !== 'string' || p.data.length > 10000 || (req.total !== undefined && req.total !== total)) return;
    req.total = total; req.chunks[index] = p.data;
    if (Array.from({ length: total }, (_, i) => req.chunks[i]).some(x => x === undefined)) return;
    clearTimeout(req.timer); requests.current.delete(id);
    try { const result = JSON.parse(req.chunks.join('')); if (!result.ok) throw new Error(result.error || '消息同步失败。'); req.resolve(result); }
    catch (e) { req.reject(e instanceof Error ? e : new Error('消息数据不完整。')); }
  }, []);
  const refresh = useCallback(async (more = false) => {
    if (loading.current || !transport.current.connected || (more && !current.current?.next)) return;
    loading.current = true; setPending(true);
    try {
      const result = await request('list', more ? { before: current.current?.next } : {});
      if (!Array.isArray(result.messages) || !Number.isFinite(result.unread_count)) throw new Error('消息数据不完整。');
      setState(previous => ({ ...result, messages: more ? [...new Map([...(previous?.messages || []), ...result.messages].map(m => [m.id, m])).values()] : result.messages })); setError('');
    } catch (e) { setError((e as Error).message); }
    finally { loading.current = false; setPending(false); }
  }, [request]);
  const read = useCallback(async (id?: string) => {
    await request('read', id ? { ids: [id] } : { through: current.current?.as_of || 0 });
    setState(previous => previous ? { ...previous, unread_count: id ? Math.max(0, previous.unread_count - (previous.messages.some(m => m.id === id && !m.seen_at) ? 1 : 0)) : 0,
      messages: previous.messages.map(m => !id || m.id === id ? { ...m, seen_at: m.seen_at || Date.now() / 1000 } : m) } : previous);
  }, [request]);
  const detail = useCallback(async (id: string): Promise<InboxMessage> => (await request('detail', { id })).message, [request]);
  useEffect(() => {
    if (!connected) { for (const req of requests.current.values()) { clearTimeout(req.timer); req.reject(new Error('设备连接已断开。')); } requests.current.clear(); return; }
    void refresh();
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, active ? 15000 : 60000);
    return () => clearInterval(timer);
  }, [connected, active, refresh]);
  useEffect(() => () => { for (const req of requests.current.values()) { clearTimeout(req.timer); req.reject(new Error('消息页面已关闭。')); } requests.current.clear(); }, []);
  return { state, error: connected ? error : state ? '设备未连接，显示上次同步的消息。' : '设备未连接，消息暂未同步。', pending, refresh, read, detail, handleMessage, connected };
}
export type InboxController = ReturnType<typeof useInbox>;
