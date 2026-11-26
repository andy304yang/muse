import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import type { DataChannelMessage } from '../types';
export type CloudFrame = { jpeg: string; editable?: boolean; width: number; height: number; pointer?: { x: number; y: number } };
type Send = (type: string, payload: Record<string, unknown>) => boolean | void;
const id = () => `cloud-${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function useCloudDesktop(active: boolean, send: Send) {
  const [frame, setFrame] = useState<CloudFrame | null>(null);
  const [manual, setManual] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [frameError, setFrameError] = useState('');
  const [controller, setController] = useState('');
  const powerState = useRef<'idle' | 'checking' | 'confirming' | 'sending' | 'requested' | 'unknown'>('idle');
  const [powerMessage, setPowerMessage] = useState('');
  const statusEpoch = useRef(-1);
  const [foreground, setForeground] = useState(AppState.currentState !== 'background');
  const live = useRef(false), owner = useRef(false), epoch = useRef(-1);
  const lastFrame = useRef(0), lastAck = useRef(0), frameRequest = useRef('');
  const chunks = useRef<{ parts: string[]; total: number } | null>(null);
  const inputQueue = useRef<Record<string, unknown>[]>([]), inputBusy = useRef(false);
  const lastInput = useRef(0), inputTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pumpRef = useRef<() => void>(() => {});
  const commands = useRef(new Map<string, { action: string; time: number }>());
  const command = useCallback((action: string, extra: Record<string, unknown> = {}) => {
    const request_id = id(); commands.current.set(request_id, { action, time: Date.now() });
    const sent = send('cloud_desktop_control', { ...extra, action, request_id });
    if (sent === false) { commands.current.delete(request_id); return false; }
    return true;
  }, [send]);
  const release = useCallback(() => {
    const hadControl = owner.current || [...commands.current.values()].some(c => c.action === 'takeover' || c.action === 'switch');
    owner.current = false; inputQueue.current = []; inputBusy.current = false; setManual(false); setPending(false); commands.current.clear();
    if (inputTimer.current) clearTimeout(inputTimer.current);
    inputTimer.current = null;
    if (hadControl) command('release');
  }, [command]);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') { live.current = false; release(); }
      setForeground(state === 'active');
    });
    return () => subscription.remove();
  }, [release]);
  useEffect(() => {
    live.current = active && foreground;
    statusEpoch.current = -1; setController('');
    setFrame(null); frameRequest.current = ''; chunks.current = null; lastFrame.current = 0;
    if (!live.current) { release(); return; }
    let requestedAt = 0, heartbeatAt = 0;
    const tick = () => {
      if (!live.current || ['sending', 'requested', 'unknown'].includes(powerState.current)) return;
      const now = Date.now();
      if (powerState.current === 'idle' && lastFrame.current && now - lastFrame.current > 6000) { setFrame(null); setFrameError('画面已中断，请检查连接。'); release(); }
      for (const [key, entry] of commands.current) {
        if (entry.action === 'power') continue;
        if (now - entry.time > 8000) { commands.current.delete(key); setError('云电脑暂未确认，请重试。'); release(); break; }
      }
      if (!frameRequest.current || now - requestedAt > 8000) {
        frameRequest.current = id(); requestedAt = now; chunks.current = null;
        send('cloud_desktop_frame_request', { request_id: frameRequest.current });
      }
      if (owner.current && now - heartbeatAt > 2000) { heartbeatAt = now; command('heartbeat'); }
    };
    tick(); const timer = setInterval(tick, 200);
    return () => { live.current = false; clearInterval(timer); release(); frameRequest.current = ''; };
  }, [active, foreground, send, release, command]);
  const onMessage = useCallback((message: DataChannelMessage) => {
    const p = message.payload;
    if (!live.current) return;
    const updateController = (control: { mode?: string; epoch?: number; owner?: string } | undefined) => {
      if (control && Number.isInteger(control.epoch) && control.epoch! >= statusEpoch.current) {
        statusEpoch.current = control.epoch!;
        setController(control.mode === 'manual' ? control.owner || '' : '');
      }
    };
    if (message.type === 'cloud_desktop_frame' && ['sending', 'requested', 'unknown'].includes(powerState.current)) return;
    if (message.type === 'cloud_desktop_frame' && p.request_id === frameRequest.current) {
      if (p.error) { frameRequest.current = ''; setFrame(null); setFrameError(String(p.error)); release(); return; }
      const { total, index, jpeg, width, height } = p;
      if (!Number.isInteger(total) || Number(total) < 1 || Number(total) > 24 || !Number.isInteger(index) || Number(index) < 0 || Number(index) >= Number(total) || typeof jpeg !== 'string' || jpeg.length > 24000) return;
      if (!chunks.current) chunks.current = { parts: Array(Number(total)).fill(''), total: Number(total) };
      if (chunks.current.total !== total) return;
      chunks.current.parts[Number(index)] = jpeg;
      if (chunks.current.parts.every(Boolean)) {
        if (typeof width !== 'number' || typeof height !== 'number' || width <= 0 || height <= 0 || width > 4096 || height > 4096) return;
        const pointer = p.pointer as {x:number;y:number} | undefined;
        setFrame({ editable: p.editable === true, jpeg: chunks.current.parts.join(''), width, height, pointer: pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y) ? pointer : undefined });
        lastFrame.current = Date.now(); frameRequest.current = ''; chunks.current = null; setFrameError('');
        const control = p.control as { mode?: string; epoch?: number; owner?: string } | undefined;
        updateController(control);
        // A frame requested before takeover can arrive after its ACK. Older
        // epochs cannot revoke a newer lease; the next frame/heartbeat checks it.
        if (owner.current && (control?.epoch === undefined || control.epoch >= epoch.current)
            && (control?.mode !== 'manual' || control.epoch !== epoch.current)) {
          setError(control?.owner === 'desktop' ? '控制权已切换到电脑，可点击上方按钮切回手机。' : '控制权已变化，可重新接管。');
          release();
        }
      }
    } else if (message.type === 'cloud_desktop_result') {
      const key = String(p.request_id), request = commands.current.get(key);
      if (!request) return;
      commands.current.delete(key);
      if (['sending', 'requested', 'unknown'].includes(powerState.current) && request.action !== 'shutdown') return;
      updateController(p.control as any);
      if (request.action !== 'heartbeat' && request.action !== 'input') setPending(false);
      if (request.action === 'power') {
        setPending(false);
        if (p.ok !== true || typeof p.boot_id !== 'string') { powerState.current = 'idle'; setError(String(p.error || '关机服务尚未连接')); return; }
        powerState.current = 'confirming';
        Alert.alert('关闭云电脑？', '这会关闭 Windows 并停止正在运行的任务。请先保存工作。关机后需要到云服务商控制台重新开机。', [
          {text: '取消', style: 'cancel', onPress: () => { powerState.current = 'idle'; }},
          {text: '确认关机', style: 'destructive', onPress: () => {
            if (!live.current || powerState.current !== 'confirming') { powerState.current = 'idle'; return; }
            powerState.current = 'sending'; owner.current = false; inputQueue.current = []; setManual(false); setPending(true);
            if (!command('shutdown', {confirmed: true, boot_id: p.boot_id})) { powerState.current = 'idle'; setPending(false); setError('连接已断开，未发送关机请求。'); return; }
            setTimeout(() => {
              if (powerState.current === 'sending') { powerState.current = 'unknown'; setPending(false); setFrame(null); setPowerMessage('关机结果尚未确认，请检查云电脑状态。'); }
            }, 50000);
          }},
        ], {cancelable: false});
        return;
      }
      if (request.action === 'shutdown') {
        setPending(false); setFrame(null); powerState.current = p.ok === true ? 'requested' : 'unknown';
        setPowerMessage(p.ok === true ? '已请求 Windows 关机，重新开机请前往云服务商控制台。' : String(p.error || '关机结果尚未确认，请检查云电脑状态。'));
        return;
      }
      if (p.ok !== true) { setError(String(p.error || '接管已失效，请重试。')); release(); return; }
      if (request.action === 'input') { inputBusy.current = false; pumpRef.current(); return; }
      const control = p.control as { mode?: string; epoch?: number } | undefined;
      if ((request.action === 'takeover' || request.action === 'switch') && control?.mode === 'manual' && Number.isInteger(control.epoch)) {
        epoch.current = control.epoch!; owner.current = true; lastAck.current = Date.now(); setManual(true); setError('');
      } else if (request.action === 'heartbeat') lastAck.current = Date.now();
      else if (request.action === 'resume' || request.action === 'release') { owner.current = false; setManual(false); }
    }
  }, [release, command]);
  const control = useCallback((action: 'takeover' | 'resume' | 'release' | 'switch') => {
    if (!live.current || powerState.current !== 'idle') return;
    if (action === 'release') { release(); return; }
    // Ref-backed fencing also covers two presses before React has rendered pending.
    if (pending || [...commands.current.values()].some(c => ['takeover', 'switch', 'resume', 'release'].includes(c.action))) return;
    if ((action === 'takeover' || action === 'switch') && (!lastFrame.current || Date.now() - lastFrame.current > 6000)) return;
    setPending(true); setError('');
    if (action === 'resume') { owner.current = false; inputQueue.current = []; setManual(false); }
    if (!command(action)) { setPending(false); setError('连接已断开。'); }
  }, [command, pending, release]);
  const pump = useCallback(() => {
    if (inputBusy.current || !live.current || !owner.current || !inputQueue.current.length) return;
    // Keep rapid pointer gestures below the shared socket's rate limit, leaving
    // room for frames and lease heartbeats. Queued movement remains coalesced.
    const delay = 50 - (Date.now() - lastInput.current);
    if (delay > 0) {
      if (!inputTimer.current) inputTimer.current = setTimeout(() => { inputTimer.current = null; pumpRef.current(); }, delay);
      return;
    }
    const payload = inputQueue.current.shift()!;
    lastInput.current = Date.now();
    const request_id = id(); inputBusy.current = true;
    commands.current.set(request_id, { action: 'input', time: Date.now() });
    if (send('cloud_desktop_input', { ...payload, epoch: epoch.current, request_id }) === false) release();
  }, [send, release]);
  pumpRef.current = pump;
  const input = useCallback((payload: Record<string, unknown>) => {
    if (powerState.current !== 'idle' || !live.current || !owner.current || pending || Date.now() - lastFrame.current > 6000 || Date.now() - lastAck.current > 8000) return false;
    // Coalesce movement, but preserve the final position before each click.
    const queue = inputQueue.current;
    if (payload.action === 'move' && queue.at(-1)?.action === 'move') queue[queue.length - 1] = payload;
    else if (queue.length < 8) queue.push(payload);
    else return false;
    pump(); return true;
  }, [pump, pending]);
  const shutdown = useCallback(() => {
    if (!live.current || pending || powerState.current !== 'idle') return;
    powerState.current = 'checking'; setPending(true); setError('');
    if (!command('power')) { powerState.current = 'idle'; setPending(false); setError('连接已断开。'); }
    setTimeout(() => { if (powerState.current === 'checking') { powerState.current = 'idle'; setPending(false); setError('关机服务暂未响应，尚未发送关机指令。'); } }, 15000);
  }, [command, pending]);
  const onSwitchControl = useCallback(() => control('switch'), [control]);
  return { frame, manual, pending, shutdown, powerMessage, controller, onSwitchControl, error: error || frameError, control, input, onMessage };
}
