import React from 'react';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react-native';
import ConnectScreen from './connect';

// --- Mocks ---

const mockPush = jest.fn();
const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  useLocalSearchParams: () => ({}),
}));

jest.mock('expo-camera', () => ({
  Camera: { requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }) },
}));

jest.mock('../../services/biometrics', () => ({
  checkBiometricAvailability: jest.fn().mockResolvedValue({ available: true, enrolled: true }),
  authenticateWithBiometrics: jest.fn().mockResolvedValue(true),
}));

jest.mock('../../services/secureStorage', () => ({
  savePairingToken: jest.fn().mockResolvedValue(undefined),
  saveGeminiApiKey: jest.fn().mockResolvedValue(undefined),
  saveApiKeysFromPayload: jest.fn().mockResolvedValue(undefined),
  clearAllApiKeys: jest.fn().mockResolvedValue(undefined),
  clearPairingToken: jest.fn().mockResolvedValue(undefined),
  getPairingToken: jest.fn().mockResolvedValue(null),
}));

jest.mock('../../components/QRScanner', () => 'QRScanner');

jest.mock('../../components', () => ({
  ScreenContainer: ({ children }: { children: React.ReactNode }) =>
    require('react').createElement(require('react-native').View, { testID: 'screen-container' }, children),
  Text: ({ children, testID, ...props }: any) =>
    require('react').createElement(require('react-native').Text, { testID, ...props }, children),
  ContopIcon: () =>
    require('react').createElement(require('react-native').View, { testID: 'contop-icon' }),
}));

describe('ConnectScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.requireMock('../../services/secureStorage').getPairingToken.mockResolvedValue(null);
  });

  it('reconnects using existing pairing without Face ID', async () => {
    const biometrics = jest.requireMock('../../services/biometrics');
    biometrics.checkBiometricAvailability.mockResolvedValue({ available: false, enrolled: false });
    jest.requireMock('../../services/secureStorage').getPairingToken.mockResolvedValue({ token: 'existing-test-token', connection_type: 'permanent' });
    render(<ConnectScreen />);
    await waitFor(() => expect(screen.getByTestId('reconnect-button')).toBeTruthy());
    await act(async () => fireEvent.press(screen.getByTestId('reconnect-button')));
    expect(mockReplace).toHaveBeenCalledWith('/(connect)/reconnecting');
    expect(biometrics.checkBiometricAvailability).not.toHaveBeenCalled();
    expect(biometrics.authenticateWithBiometrics).not.toHaveBeenCalled();
  });

  it.each(['qr-select-button', 'temp-connect-button'])('opens %s without biometric authentication', async button => {
    render(<ConnectScreen />);
    await act(async () => fireEvent.press(screen.getByTestId(button)));
    expect(screen.UNSAFE_getByType(jest.requireMock('../../components/QRScanner'))).toBeTruthy();
    expect(jest.requireMock('../../services/biometrics').authenticateWithBiometrics).not.toHaveBeenCalled();
  });

  it('does NOT render a connection method badge (AC-17)', () => {
    render(<ConnectScreen />);
    expect(screen.queryByTestId('connection-method-badge')).toBeNull();
  });

  it('pairs a keyless QR without requiring model configuration', async () => {
    render(<ConnectScreen />);
    await waitFor(() => expect(screen.getByTestId('qr-select-button')).toBeTruthy());
    await act(async () => fireEvent.press(screen.getByTestId('qr-select-button')));
    const scanner = screen.UNSAFE_getByType(jest.requireMock('../../components/QRScanner'));
    await act(async () => scanner.props.onScanSuccess({
      token: 'keyless-test-token', dtls_fingerprint: 'AA:BB', server_host: '192.168.1.2',
      server_port: 8080, expires_at: '2099-01-01T00:00:00Z', stun_config: { ice_servers: [] },
    }));
    expect(mockReplace).toHaveBeenCalledWith('/(connect)/reconnecting');
    expect(screen.queryByText(/no API keys configured/)).toBeNull();
  });

  it('refreshes permanent pairing keys without clearing the existing pairing', async () => {
    const storage = jest.requireMock('../../services/secureStorage');
    const payload = {
      token: 'refresh-test-token', dtls_fingerprint: 'AA:BB', server_host: '192.168.1.2',
      server_port: 8765, expires_at: '2099-01-01T00:00:00Z',
      stun_config: { ice_servers: [{ urls: 'turn:relay.example:3478', username: 'test', credential: 'synthetic' }] },
      signaling_url: 'wss://relay.example:9443/ws/signaling', connection_type: 'permanent',
    };
    storage.getPairingToken.mockResolvedValue(payload);
    render(<ConnectScreen />);
    await waitFor(() => expect(screen.getByTestId('refresh-pairing-button')).toBeTruthy());
    await act(async () => fireEvent.press(screen.getByTestId('refresh-pairing-button')));
    expect(storage.clearPairingToken).not.toHaveBeenCalled();
    const scanner = screen.UNSAFE_getByType(jest.requireMock('../../components/QRScanner'));
    const refreshed = { ...payload, deepseek_api_key: 'test-only-deepseek-key' };
    await act(async () => scanner.props.onScanSuccess(refreshed));
    expect(storage.savePairingToken).toHaveBeenCalledWith(refreshed);
    expect(storage.saveApiKeysFromPayload).toHaveBeenCalledWith(refreshed);
    expect(storage.clearPairingToken).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/(connect)/reconnecting');
  });

  it('leaves stored credentials intact when cancelling a refresh scan', async () => {
    const storage = jest.requireMock('../../services/secureStorage');
    storage.getPairingToken.mockResolvedValue({ token: 'existing-test-token', connection_type: 'permanent' });
    render(<ConnectScreen />);
    await waitFor(() => expect(screen.getByTestId('refresh-pairing-button')).toBeTruthy());
    await act(async () => fireEvent.press(screen.getByTestId('refresh-pairing-button')));
    fireEvent.press(screen.getByTestId('back-button'));
    expect(screen.getByTestId('reconnect-button')).toBeTruthy();
    expect(storage.savePairingToken).not.toHaveBeenCalled();
    expect(storage.saveApiKeysFromPayload).not.toHaveBeenCalled();
    expect(storage.clearPairingToken).not.toHaveBeenCalled();
  });

  it('preserves the public relay on first permanent pairing too', async () => {
    const storage = jest.requireMock('../../services/secureStorage');
    render(<ConnectScreen />);
    await act(async () => fireEvent.press(screen.getByTestId('qr-select-button')));
    const scanner = screen.UNSAFE_getByType(jest.requireMock('../../components/QRScanner'));
    const payload = {
      token: 'synthetic-token', dtls_fingerprint: 'AA:BB', server_host: '192.168.1.2',
      server_port: 8765, expires_at: '2099-01-01T00:00:00Z',
      signaling_url: 'wss://relay.example:9443/ws/signaling',
      stun_config: { ice_servers: [{ urls: 'turn:relay.example:3478', username: 'test', credential: 'synthetic' }] },
    };
    await act(async () => scanner.props.onScanSuccess(payload));
    expect(storage.savePairingToken).toHaveBeenCalledWith({ ...payload, connection_type: 'permanent' });
    expect(mockReplace).toHaveBeenCalledWith('/(connect)/reconnecting');
  });
});
