import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import type { DataChannelMessage } from '../types';

const ACCESS_KEY = 'jerry_cloud_access_v1', DEVICE_KEY = 'jerry_cloud_device_v1';
type Access = { url: string; token: string; expires_at: number };
type Send = (kind: any, payload: Record<string, unknown>) => unknown;
export function validCloudAccess(value: any): value is Access {
  if (!value || !/^[a-f0-9]{64}$/.test(value.token) || typeof value.expires_at !== 'number' || value.expires_at * 1000 <= Date.now()) return false;
  try {
    const u = new URL(value.url);
    return u.protocol === 'wss:' && !!u.hostname && !u.username && !u.password && !u.search && !u.hash && u.pathname === '/ws/cloud';
  } catch { return false; }
}

/** Independent cloud socket; the local data channel is used only for enrollment. */
export function useCloudConnection(localReady: boolean, localSend: Send) {
  const [access, setAccess] = useState<Access | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState('');
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const socket = useRef<WebSocket | null>(null), ready = useRef(false);
  const receive = useRef<(message: DataChannelMessage) => void>(() => {});
  const sendLocal = useRef(localSend); sendLocal.current = localSend;
  const device = useRef('');
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [raw, savedDevice] = await Promise.all([SecureStore.getItemAsync(ACCESS_KEY), SecureStore.getItemAsync(DEVICE_KEY)]);
        device.current = savedDevice || `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
        if (!savedDevice) await SecureStore.setItemAsync(DEVICE_KEY, device.current);
        let value; try { value = raw ? JSON.parse(raw) : null; } catch { value = null; }
        if (live && validCloudAccess(value)) setAccess(value);
      } catch { if (live) setError('无法读取云端授权，请重试。'); }
      finally { if (live) setLoaded(true); }
    })();
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => { live = false; subscription.remove(); };
  }, []);

  useEffect(() => {
    if (!loaded || access || !localReady) return;
    const provision = () => sendLocal.current('cloud_access_request', { device_id: device.current });
    provision();
    const timer = setInterval(provision, 35000);
    return () => clearInterval(timer);
  }, [loaded, access, localReady]);

  const onEnrollment = useCallback((message: DataChannelMessage) => {
    if (message.type !== 'cloud_access') return;
    const value = message.payload;
    if (!validCloudAccess(value)) { setError(String(value.error || '云端连接配置不可用。')); return; }
    void SecureStore.setItemAsync(ACCESS_KEY, JSON.stringify(value)).then(() => {
      setAccess(value); setError('');
    }).catch(() => setError('云端连接配置保存失败，请重试。'));
  }, []);

  useEffect(() => {
    if (!access || !foreground) return;
    let disposed = false, retry: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const open = () => {
      if (disposed) return;
      const ws = new WebSocket(access.url);
      socket.current = ws;
      let lastResponse = Date.now();
      deadline = setTimeout(() => ws.close(), 10000);
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: access.token }));
      ws.onmessage = event => {
        if (disposed || socket.current !== ws || typeof event.data !== 'string' || event.data.length > 131072) return;
        let message: any;
        try { message = JSON.parse(event.data); } catch { return; }
        if (!message || typeof message !== 'object') return;
        lastResponse = Date.now();
        if (message.type === 'cloud_ready') {
          if (ready.current) return;
          clearTimeout(deadline); failures = 0; ready.current = true; setConnected(true); setError('');
          heartbeat = setInterval(() => {
            if (Date.now() - lastResponse > 35000) ws.close();
            else if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
          }, 10000);
        } else if (ready.current && message.type !== 'pong' && message.payload && typeof message.payload === 'object') {
          receive.current(message);
        }
      };
      ws.onerror = () => ws.close();
      ws.onclose = event => {
        clearTimeout(deadline); clearInterval(heartbeat);
        if (socket.current !== ws) return;
        ready.current = false; setConnected(false);
        if (disposed) return;
        if (event.code === 1008) {
          setError('云端授权已失效，请连接已配对的电脑更新授权。');
          void SecureStore.deleteItemAsync(ACCESS_KEY).then(() => setAccess(null));
          return;
        }
        setError('云电脑正在重新连接。');
        retry = setTimeout(open, Math.min(1000 * 2 ** failures++, 10000));
      };
    };
    open();
    return () => {
      disposed = true; clearTimeout(retry); clearTimeout(deadline); clearInterval(heartbeat);
      ready.current = false; setConnected(false); socket.current?.close(); socket.current = null;
    };
  }, [access, foreground]);

  const send = useCallback((type: string, payload: Record<string, unknown>) => {
    const ws = socket.current;
    if (!ready.current || ws?.readyState !== WebSocket.OPEN || ws.bufferedAmount > 150000) return false;
    try { ws.send(JSON.stringify({type, payload})); return true; } catch { return false; }
  }, []);
  const setOnMessage = useCallback((callback: (message: DataChannelMessage) => void) => { receive.current = callback; }, []);
  return { connected, configured: !!access, loaded, error, send, setOnMessage, onEnrollment };
}
