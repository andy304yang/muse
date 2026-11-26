import useControlStore, { canSendManual, leaseManualPayload } from './useControlStore';
import type { ControlState } from '../types';

const ack = (mode: ControlState['mode'], epoch = 1, extra = {}) =>
  useControlStore.getState().receive({ mode, epoch, reason: '', resumable: true, host_platform: 'darwin', ...extra });

beforeEach(() => {
  useControlStore.getState().reset();
  useControlStore.getState().setForeground(true);
  useControlStore.getState().setReady(true);
});

test('takeover requires manual ACK; pausing and legacy AI state cannot enable input', () => {
  ack('agent', 0);
  useControlStore.getState().request('takeover');
  expect(leaseManualPayload({ action: 'click', x: 100, y: 80 })).toBeNull();
  ack('pausing');
  expect(canSendManual()).toBe(false);
  ack('manual');
  expect(leaseManualPayload({ action: 'click', x: 100, y: 80 })).toEqual({ action: 'click', x: 100, y: 80, epoch: 1 });
});

test('stale and malformed ACKs fail closed', () => {
  ack('agent', 5);
  useControlStore.getState().request('takeover');
  ack('manual', 4);
  ack('manual', 6, { resumable: 'yes' });
  ack('manual', 6, { epoch: -1 });
  expect(canSendManual()).toBe(false);
  ack('manual', 6);
  expect(canSendManual()).toBe(true);
  expect(leaseManualPayload({ action: 'mouse_up', epoch: 5 })).toBeNull();
});

test.each(['resume', 'release'] as const)('%s revokes immediately and a delayed manual ACK cannot revive it', (action) => {
  useControlStore.getState().request('takeover');
  ack('manual');
  useControlStore.getState().request(action);
  expect(canSendManual()).toBe(false);
  ack('manual');
  expect(canSendManual()).toBe(false);
});

test('foreground and transport recovery never restore the lease', () => {
  useControlStore.getState().request('takeover');
  ack('manual');
  useControlStore.getState().setForeground(false);
  ack('manual', 2);
  useControlStore.getState().setForeground(true);
  ack('manual', 2);
  expect(canSendManual()).toBe(false);
  useControlStore.getState().setReady(false);
  useControlStore.getState().setReady(true);
  ack('manual', 3);
  expect(canSendManual()).toBe(false);
  useControlStore.getState().request('takeover');
  ack('manual', 4);
  expect(canSendManual()).toBe(true);
});

test('waiting_for_human preserves reason and never grants input', () => {
  ack('waiting_for_human', 2, { reason: '请完成人机验证' });
  expect(canSendManual()).toBe(false);
  expect(useControlStore.getState().state?.reason).toBe('请完成人机验证');
});

test('release of a manual-only session returns to agent without inventing a resumable task', () => {
  useControlStore.getState().request('takeover');
  ack('manual', 1, { resumable: false });
  expect(useControlStore.getState().request('resume')).toBe(false);
  useControlStore.getState().request('release');
  ack('agent', 2, { resumable: false });
  expect(useControlStore.getState().pending).toBeNull();
  expect(canSendManual()).toBe(false);
  expect(useControlStore.getState().request('takeover')).toBe(true);
});

test.each(['darwin', 'win32'])('shortcuts use the host platform %s, and text respects the limit', (host_platform) => {
  useControlStore.getState().request('takeover');
  ack('manual', 1, { host_platform });
  expect(leaseManualPayload({ action: 'key_combo', keys: ['ctrl', 'v'] })?.keys)
    .toEqual([host_platform === 'darwin' ? 'command' : 'ctrl', 'v']);
  expect(leaseManualPayload({ action: 'type_text', text: '验证：你好 🌏' })?.epoch).toBe(1);
  expect(leaseManualPayload({ action: 'type_text', text: 'a'.repeat(4096) })).not.toBeNull();
  expect(leaseManualPayload({ action: 'type_text', text: 'a'.repeat(4097) })).toBeNull();
});
