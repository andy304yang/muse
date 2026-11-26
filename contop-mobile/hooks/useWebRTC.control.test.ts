import { act, renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { useWebRTC } from './useWebRTC';
import useControlStore from '../stores/useControlStore';
import type { PairingPayload } from '../types';

type Handler = (event?: any) => void;
const channel = () => {
  const handlers: Record<string, Handler> = {};
  return { readyState: 'open', send: jest.fn(), close: jest.fn(), handlers,
    addEventListener: jest.fn((name: string, fn: Handler) => { handlers[name] = fn; }) };
};
let mockReliable = channel();
let mockFast = channel();
const mockPC = {
  connectionState: 'connected',
  handlers: {} as Record<string, Handler>,
  addEventListener: jest.fn((name: string, fn: Handler) => { mockPC.handlers[name] = fn; }),
  createDataChannel: jest.fn((label: string) => label === 'contop-fast' ? mockFast : mockReliable),
  addTransceiver: jest.fn(), createOffer: jest.fn(async () => ({ sdp: 'offer' })),
  setLocalDescription: jest.fn(async () => {}), close: jest.fn(), restartIce: jest.fn(),
};
const mockWS = { readyState: 1, OPEN: 1, send: jest.fn(), close: jest.fn(), addEventListener: jest.fn() };
jest.mock('../services/webrtc', () => ({
  createPeerConnection: () => mockPC,
  connectSignalingWithFallback: async () => ({ ws: mockWS, path: 'lan' }),
  createMessageEnvelope: (type: string, payload: unknown) => ({ type, id: 'test-id', payload }),
  MSG_TYPE_SESSION_END: 'session_end', MAX_RECONNECT_ATTEMPTS: 5,
  SILENT_RECONNECT_WINDOW_MS: 2000, RECONNECT_BACKOFF_MS: [1000],
}));
jest.mock('expo-location', () => ({ requestForegroundPermissionsAsync: async () => ({ status: 'denied' }) }));

const pairing = { token: 'test', server_host: 'localhost', server_port: 8080, stun_config: { ice_servers: [] } } as unknown as PairingPayload;
let appChange: (state: AppStateStatus) => void;
const messages = () => mockReliable.send.mock.calls.map(([raw]) => JSON.parse(raw));
const receive = (mode: string, epoch = 1) => mockReliable.handlers.message({ data: JSON.stringify({
  type: 'control_state', id: 'ack', payload: { mode, epoch, reason: '', resumable: true, host_platform: 'darwin' },
}) });

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  mockReliable = channel(); mockFast = channel(); mockPC.handlers = {};
  mockPC.connectionState = 'connected';
  useControlStore.getState().reset();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_name, fn) => {
    appChange = fn;
    return { remove: jest.fn() };
  });
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

async function connected() {
  const hook = renderHook(() => useWebRTC());
  await act(async () => {
    appChange('active');
    await hook.result.current.connect(pairing);
    mockReliable.handlers.open();
  });
  return hook;
}

test('wire handshake gates absolute clicks, tags epochs and keeps edges/keyboard reliable', async () => {
  const { result } = await connected();
  act(() => {
    result.current.sendMessage('manual_control', { action: 'click', x: 300, y: 200 });
    result.current.requestControl('takeover');
    receive('pausing');
    result.current.sendFastMessage('manual_control', { action: 'mouse_move', dx: 2, dy: 3 });
  });
  expect(messages().filter(m => m.type === 'manual_control')).toHaveLength(0);
  expect(mockFast.send).not.toHaveBeenCalled();
  act(() => {
    receive('manual');
    result.current.sendMessage('manual_control', { action: 'click', x: 300, y: 200 });
    result.current.sendFastMessage('manual_control', { action: 'mouse_down' });
    result.current.sendFastMessage('manual_control', { action: 'mouse_up' });
    result.current.sendFastMessage('manual_control', { action: 'key_combo', keys: ['ctrl', 'v'] });
    result.current.sendMessage('manual_control', { action: 'type_text', text: '你好' });
    result.current.sendFastMessage('manual_control', { action: 'mouse_move', dx: 2, dy: 3 });
  });
  const inputs = messages().filter(m => m.type === 'manual_control');
  expect(inputs.map(m => m.payload.action)).toEqual(['click', 'mouse_down', 'mouse_up', 'key_combo', 'type_text']);
  expect(inputs.every(m => m.payload.epoch === 1)).toBe(true);
  expect(inputs[3].payload.keys).toEqual(['command', 'v']);
  expect(JSON.parse(mockFast.send.mock.calls[0][0]).payload).toEqual({ action: 'mouse_move', dx: 2, dy: 3, epoch: 1 });
});

test('heartbeat starts at ACK, repeats at 2s, background releases without session_end or auto resume', async () => {
  const { result } = await connected();
  act(() => { result.current.requestControl('takeover'); receive('manual'); });
  const beats = () => messages().filter(m => m.payload.action === 'heartbeat').length;
  expect(beats()).toBe(1);
  act(() => jest.advanceTimersByTime(4000));
  expect(beats()).toBe(3);
  act(() => {
    appChange('background');
    result.current.sendMessage('manual_control', { action: 'mouse_up' });
    jest.advanceTimersByTime(4000);
    appChange('active'); receive('manual');
  });
  expect(beats()).toBe(3);
  expect(messages().some(m => m.payload.action === 'release')).toBe(true);
  expect(messages().some(m => m.type === 'session_end' || m.payload.action === 'resume')).toBe(false);
  expect(useControlStore.getState().manualAck).toBe(false);
});

test('transport-only disconnect preserves task; explicit session end cancels', async () => {
  const { result } = await connected();
  act(() => { result.current.requestControl('takeover'); receive('manual'); result.current.disconnect({ endSession: false }); });
  expect(messages().some(m => m.type === 'session_end')).toBe(false);
  expect(useControlStore.getState().manualAck).toBe(false);
  await act(async () => { await result.current.connect(pairing); mockReliable.handlers.open(); });
  act(() => result.current.disconnect());
  expect(messages().some(m => m.type === 'session_end')).toBe(true);
});

test('channel loss and control_error revoke input, preserve video and surface error text', async () => {
  const { result } = await connected();
  act(() => { result.current.requestControl('takeover'); receive('manual'); mockReliable.handlers.close(); });
  expect(useControlStore.getState().manualAck).toBe(false);
  act(() => mockReliable.handlers.message({ data: JSON.stringify({ type: 'control_error', payload: { message: '控制权已失效' } }) }));
  expect(useControlStore.getState().notice).toContain('控制权已失效');
  expect(mockPC.close).not.toHaveBeenCalled();
});
