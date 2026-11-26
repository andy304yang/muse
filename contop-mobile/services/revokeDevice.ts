import { Alert } from 'react-native';
import type { PairingPayload } from '../types';

/** Revoke only this device. Never place the token in a URL, log or request body. */
export async function revokeDevice(payload: PairingPayload | null): Promise<boolean> {
  if (!payload?.token) return false;
  const hosts = [
    `http://${payload.server_host}:${payload.server_port}`,
    ...(payload.tailscale_host ? [`http://${payload.tailscale_host}:${payload.server_port}`] : []),
  ];
  if (payload.signaling_url) {
    try {
      const url = new URL(payload.signaling_url);
      if (url.protocol === 'wss:' || url.protocol === 'https:') hosts.push(`https://${url.host}`);
    } catch { /* Invalid optional endpoint: try the pairing's LAN hosts. */ }
  }
  for (const base of new Set(hosts)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      const response = await fetch(`${base}/api/device/revoke`, {
        method: 'POST', headers: { Authorization: `Bearer ${payload.token}` },
        signal: controller.signal, redirect: 'error',
      });
      if (response.ok) return true;
    } catch { /* A failed request is not proof of revocation. */ }
    finally { clearTimeout(timer); }
  }
  return false;
}

export async function revokeDeviceOrNotify(payload: PairingPayload | null): Promise<void> {
  if (!await revokeDevice(payload)) {
    Alert.alert('电脑端撤销未确认', '本次仅忘记本机连接。请在电脑端撤销这台手机的访问权限。');
  }
}
