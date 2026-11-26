import React from 'react';
import { render, fireEvent, screen, act } from '@testing-library/react-native';
import HumanControlBar from './HumanControlBar';
import useControlStore from '../stores/useControlStore';

beforeEach(() => {
  useControlStore.getState().reset();
  useControlStore.getState().setForeground(true);
  useControlStore.getState().setReady(true);
});

test('CAPTCHA reason and takeover action are visible; text input waits for ACK', () => {
  useControlStore.getState().receive({ mode: 'waiting_for_human', epoch: 1, reason: '请完成验证码', resumable: true, host_platform: 'darwin' });
  const request = jest.fn();
  render(<HumanControlBar onRequest={request} onType={() => true} />);
  expect(screen.getByText('jerry助手')).toBeTruthy();
  expect(screen.getByText(/请完成验证码/)).toBeTruthy();
  expect(screen.queryByTestId('manual-text-input')).toBeNull();
  fireEvent.press(screen.getByTestId('takeover-button'));
  expect(request).toHaveBeenCalledWith('takeover');
  act(() => {
    useControlStore.getState().request('takeover');
    useControlStore.getState().receive({ mode: 'manual', epoch: 2, reason: '', resumable: true, host_platform: 'darwin' });
  });
  fireEvent.press(screen.getByTestId('resume-control-button'));
  expect(request).toHaveBeenLastCalledWith('resume');
  fireEvent.press(screen.getByTestId('release-control-button'));
  expect(request).toHaveBeenLastCalledWith('release');
  act(() => useControlStore.getState().setForeground(false));
  expect(screen.queryByTestId('manual-text-input')).toBeNull();
});
