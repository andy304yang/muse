import { create } from 'zustand';
import type { ControlAction, ControlState } from '../types';

export function isControlState(value: unknown): value is ControlState {
  if (!value || typeof value !== 'object') return false;
  const p = value as Record<string, unknown>;
  return ['agent', 'pausing', 'manual', 'waiting_for_human'].includes(p.mode as string)
    && Number.isSafeInteger(p.epoch) && (p.epoch as number) >= 0
    && typeof p.reason === 'string' && typeof p.resumable === 'boolean'
    && typeof p.host_platform === 'string' && p.host_platform.length > 0;
}

type ControlStore = {
  state: ControlState | null;
  pending: ControlAction | null;
  manualAck: boolean;
  ready: boolean;
  foreground: boolean;
  minimumManualEpoch: number;
  notice: string;
  reset: () => void;
  setReady: (ready: boolean) => void;
  setForeground: (foreground: boolean) => void;
  invalidate: (notice: string) => void;
  request: (action: ControlAction) => boolean;
  receive: (payload: unknown) => void;
};

const initial = {
  state: null, pending: null, manualAck: false, ready: false,
  foreground: true, minimumManualEpoch: 0, notice: '',
};

const useControlStore = create<ControlStore>((set, get) => ({
  ...initial,
  reset: () => set({ ...initial, foreground: get().foreground }),
  setReady: (ready) => set(ready ? { ready } : { ready, manualAck: false, pending: null }),
  setForeground: (foreground) => set(foreground
    ? { foreground }
    : { foreground, manualAck: false, pending: null }),
  invalidate: (notice) => set({ manualAck: false, pending: null, notice }),
  request: (action) => {
    const s = get();
    if (action !== 'release' && (!s.ready || !s.foreground || s.pending)) return false;
    if (action === 'resume' && !s.state?.resumable) return false;
    set({
      pending: action, manualAck: false, notice: '',
      // A released/disconnected lease must never be revived by a delayed ACK.
      minimumManualEpoch: action === 'takeover' ? (s.state?.epoch ?? -1) + 1 : s.minimumManualEpoch,
    });
    return true;
  },
  receive: (payload) => {
    if (!isControlState(payload)) return;
    const s = get();
    if (s.state && payload.epoch < s.state.epoch) return;
    const manualAck = payload.mode === 'manual' && s.ready && s.foreground
      && (s.pending === 'takeover' || s.manualAck)
      && payload.epoch >= s.minimumManualEpoch;
    const settled = manualAck
      || (s.pending === 'resume' && payload.mode === 'agent')
      || (s.pending === 'release' && payload.mode !== 'manual' && payload.mode !== 'pausing')
      || payload.mode === 'waiting_for_human';
    set({ state: payload, manualAck, pending: settled ? null : s.pending, notice: '' });
  },
}));

export function canSendManual(): boolean {
  const s = useControlStore.getState();
  return s.ready && s.foreground && s.manualAck && s.state?.mode === 'manual' && !s.pending;
}

/** Read at send time: stale UI callbacks cannot carry an expired lease. */
export function leaseManualPayload(payload: Record<string, unknown>): Record<string, unknown> | null {
  if (!canSendManual()) return null;
  const state = useControlStore.getState().state!;
  // Never relabel input explicitly captured under an older lease.
  if (payload.epoch !== undefined && payload.epoch !== state.epoch) return null;
  if (payload.action === 'type_text'
    && (typeof payload.text !== 'string' || !payload.text.length || payload.text.length > 4096)) return null;
  const keys = Array.isArray(payload.keys)
    ? payload.keys.map((key) => state.host_platform === 'darwin' && key === 'ctrl' ? 'command' : key)
    : undefined;
  return { ...payload, ...(keys ? { keys } : {}), epoch: state.epoch };
}

export default useControlStore;
