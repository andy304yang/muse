import { useCallback, useEffect, useRef, useState } from 'react';
import type { DataChannelMessage } from '../types';

export type CloudEvent = { id: number; type: string; app?: string; qr_image?: string; expires_at?: number; answer?: string; detail?: string; tool?: string; status?: string; reason?: string; command?: string; message?: string; request_id?: string };
export type CloudChatState = { configured: boolean; requires_mac?: boolean; provider?: string; model?: string; running: boolean; stopping: boolean; control?: { mode?: string }; confirmations: CloudEvent[]; events: CloudEvent[]; device_name?: string; reports?: { id: string; title: string; body: string; created_at: number }[] };
type Send = (type: any, payload: Record<string, unknown>) => unknown;
export function useCloudChat(send: Send, connected: boolean, active: boolean) {
  const [state, setState] = useState<CloudChatState | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(new Map<string, { sequence: number; action: string; text?: string; chunks: string[]; total?: number; timer: ReturnType<typeof setTimeout> }>());
  const sequence = useRef(0), appliedSequence = useRef(0);
  const uncertainSend = useRef<{id:string;text:string}|null>(null);
  const sendRef = useRef(send); sendRef.current = send;
  const connectedRef = useRef(connected); connectedRef.current = connected;
  const request = useCallback((action: string, payload: Record<string, unknown> = {}) => {
    if (!connectedRef.current) { setError('云电脑暂未连接，请检查网络后重试。'); return; }
    if (action === 'status' && pendingRef.current.size) return;
    if (action !== 'status' && [...pendingRef.current.values()].some(p => p.action !== 'status')) return;
    const id = action === 'send' && uncertainSend.current && uncertainSend.current.text === payload.text ? uncertainSend.current.id : `cloud-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    if (action === 'send' && typeof payload.text === 'string') uncertainSend.current = {id,text:payload.text};
    const timer = setTimeout(() => {
      pendingRef.current.delete(id);
      if (action !== 'status') setPending(false);
      setError('云端响应超时。任务可能仍在执行，请刷新查看后再操作。');
    }, 12000);
    pendingRef.current.set(id, { sequence: ++sequence.current, action, text: typeof payload.text === 'string' ? payload.text : undefined, chunks: [], timer });
    if (action !== 'status') setPending(true);
    setError('');
    if (sendRef.current('cloud_chat_request', { ...payload, action, request_id: id }) === false) { clearTimeout(timer); pendingRef.current.delete(id); if(action !== 'status') setPending(false); setError('连接已断开，请重新连接后发送。'); }
  }, []);
  const handleMessage = useCallback((message: DataChannelMessage) => {
    if (message.type !== 'cloud_chat_snapshot') return;
    const p = message.payload;
    const id = String(p.request_id ?? '');
    const req = pendingRef.current.get(id);
    if (!req) return;
    let result: any;
    if (typeof p.error === 'string') result = { error: p.error };
    else {
      const index = Number(p.index), total = Number(p.total);
      if (!Number.isInteger(index) || !Number.isInteger(total) || total < 1 || total > 100 || index < 0 || index >= total || typeof p.data !== 'string' || p.data.length > 12000 || (req.total !== undefined && req.total !== total)) return;
      req.total = total; req.chunks[index] = p.data;
      if (Array.from({length:total}, (_, i) => req.chunks[i]).some(part => part === undefined)) return;
      try { result = JSON.parse(req.chunks.join('')); } catch { result = {error:'云端返回内容不完整，请刷新。'}; }
    }
    clearTimeout(req.timer); pendingRef.current.delete(id);
    if (req.action !== 'status') setPending(false);
    if (req.action === 'send' && (result?.ok || result?.accepted)) { uncertainSend.current=null; setDraft(current => current.trim() === req.text ? '' : current); }
    if (req.sequence < appliedSequence.current) return;
    appliedSequence.current = req.sequence;
    if (result?.error) { setError(String(result.error)); return; }
    if (result?.target !== 'cloud' || !Array.isArray(result.events) || !Array.isArray(result.confirmations)) { setError('云端会话数据不可用，请刷新。'); return; }
    setState(result); setError('');

  }, []);
  useEffect(() => {
    if (!connected) {
      for (const item of pendingRef.current.values()) clearTimeout(item.timer);
      pendingRef.current.clear(); setPending(false);
    }
    if (!active || !connected) return;
    request('status');
    const timer = setInterval(() => request('status'), 2000);
    return () => clearInterval(timer);
  }, [connected, active, request]);
  useEffect(() => () => { for (const item of pendingRef.current.values()) clearTimeout(item.timer); pendingRef.current.clear(); }, []);
  return { state, draft, setDraft, error, pending, request, handleMessage };
}
