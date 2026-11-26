import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import ComputerActivityCard from './ComputerActivityCard';
import type { ExecutionEntry } from '../types';
const step = (metadata = {}): ExecutionEntry => ({ id: 'step', type: 'agent_progress', content: 'screen', timestamp: 1, metadata: { tool: 'observe_screen', status: 'running', ...metadata } });
const result = (metadata = {}): ExecutionEntry => ({ id: 'result', type: 'agent_result', content: 'done', timestamp: 2, metadata });
test('real activity shows latest task image and opens device without requesting control', () => {
  const open = jest.fn();
  render(<ComputerActivityCard entries={[step({ image_b64: 'actual-screen' })]} isActive connected onOpenComputer={open} />);
  expect(screen.getByText('jerry助手 正在使用电脑')).toBeTruthy();
  expect(screen.getByTestId('computer-task-screenshot').props.source.uri).toBe('data:image/jpeg;base64,actual-screen');
  fireEvent.press(screen.getByLabelText('查看电脑'));
  expect(open).toHaveBeenCalledTimes(1);
});
test('absence of screenshot never fabricates a screen', () => {
  render(<ComputerActivityCard entries={[step()]} isActive connected />);
  expect(screen.queryByTestId('computer-task-screenshot')).toBeNull();
  expect(screen.getByText('电脑上的进展，会显示在这里')).toBeTruthy();
});
test.each([
  [[step({ status: 'cancelled' }), result()], true, undefined, '电脑任务已停止'],
  [[step({ status: 'completed' }), result({ error_code: 'timeout' })], true, undefined, '电脑任务遇到问题'],
  [[step({ status: 'completed' }), result()], true, undefined, '电脑任务已结束'],
  [[step({ status: 'failed' }), step({ status: 'completed' }), result()], true, undefined, '电脑任务已结束'],
  [[step({ status: 'completed' }), step({ status: 'failed' }), result()], true, undefined, '电脑任务遇到问题'],
  [[step()], false, undefined, '电脑连接已断开'],
  [[step()], true, 'manual', '等待你处理'],
] as const)('real state takes precedence over a stale active flag', (entries, connected, controlMode, title) => {
  render(<ComputerActivityCard entries={[...entries]} isActive connected={connected} controlMode={controlMode} />);
  expect(screen.getByText(title)).toBeTruthy();
  expect(screen.queryByText('jerry助手 正在使用电脑')).toBeNull();
});
test('confirmation keeps an explicit waiting state', () => {
  render(<ComputerActivityCard entries={[step(), { id: 'confirm', type: 'agent_confirmation', content: 'confirm', timestamp: 2, metadata: { status: 'pending' } }]} isActive connected />);
  expect(screen.getByText('需要你确认')).toBeTruthy();
});
