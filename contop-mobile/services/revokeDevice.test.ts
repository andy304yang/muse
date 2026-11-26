import { Alert } from 'react-native';
import { revokeDevice, revokeDeviceOrNotify } from './revokeDevice';
import type { PairingPayload } from '../types';

const payload = { token: 'test-device-token', server_host: '192.168.1.2', server_port: 8080 } as PairingPayload;
beforeEach(() => { global.fetch = jest.fn(); });

test('uses bearer self-revoke and never sends a key/body or token URL', async () => {
  (fetch as jest.Mock).mockResolvedValue({ ok: true });
  expect(await revokeDevice(payload)).toBe(true);
  expect(fetch).toHaveBeenCalledWith('http://192.168.1.2:8080/api/device/revoke', expect.objectContaining({
    method: 'POST', headers: { Authorization: 'Bearer test-device-token' }, redirect: 'error',
  }));
  expect((fetch as jest.Mock).mock.calls[0][1].body).toBeUndefined();
});

test('HTTP failure is not remote revocation; instructs desktop revocation', async () => {
  (fetch as jest.Mock).mockResolvedValue({ ok: false, status: 403 });
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  expect(await revokeDevice(payload)).toBe(false);
  await revokeDeviceOrNotify(payload);
  expect(alert).toHaveBeenCalledWith('电脑端撤销未确认', expect.stringContaining('请在电脑端撤销'));
  alert.mockRestore();
});

test('unreachable LAN falls back to paired HTTPS host', async () => {
  (fetch as jest.Mock).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ok: true });
  expect(await revokeDevice({ ...payload, signaling_url: 'wss://paired.example/ws/signaling' })).toBe(true);
  expect((fetch as jest.Mock).mock.calls[1][0]).toBe('https://paired.example/api/device/revoke');
});
