import * as SecureStore from 'expo-secure-store';
import { CONTOP_PAIRING_TOKEN } from '../constants';
import { validateIceServers } from './pairingPayload';
import type { PairingPayload } from '../types';

export async function redeemConnectionCode(code: string): Promise<PairingPayload> {
  if (!/^[0-9]{8}$/.test(code)) throw new Error('请输入 8 位数字连接码。');
  let paired: Partial<PairingPayload> | null = null;
  try { paired = JSON.parse(await SecureStore.getItemAsync(CONTOP_PAIRING_TOKEN) || 'null'); } catch { /* Do not delete old credentials while resolving a code. */ }
  let cloud: {url?: string} = {};
  try { cloud = JSON.parse(await SecureStore.getItemAsync('jerry_cloud_access_v1') || '{}'); } catch { /* Existing pairing can supply the relay. */ }
  const address = cloud.url || paired?.signaling_url || process.env.EXPO_PUBLIC_PAIRING_RELAY_URL;
  if (!address) throw new Error('尚未保存连接服务地址。首次连接请先扫码；已配对手机可直接使用连接码。');
  const origin = new URL(address);
  if (!['https:', 'wss:'].includes(origin.protocol) || origin.username || origin.password || origin.search || origin.hash) throw new Error('连接服务地址无效。');
  origin.protocol = 'https:'; origin.pathname = '/pairing/code/redeem';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(origin.toString(), {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({code}), signal:controller.signal});
    if (response.status === 429) throw new Error('尝试过于频繁，请一分钟后重试。');
    if (response.status === 410) throw new Error('连接码已过期或使用过，请在电脑重新生成。');
    if (response.status === 400) throw new Error('连接码不正确，请检查电脑上显示的 8 位数字。');
    if (!response.ok) throw new Error('连接服务暂不可用，请确认 Mac 在线并启动 jerry助手。');
    const value = await response.json();
    if (!value || typeof value.token !== 'string' || !/^[a-f0-9-]{36}$/i.test(value.token) || typeof value.server_host !== 'string' || !Number.isInteger(value.server_port) || value.server_port < 1 || value.server_port > 65535 || typeof value.dtls_fingerprint !== 'string' || !value.dtls_fingerprint || !Number.isFinite(Date.parse(value.expires_at)) || Date.parse(value.expires_at) <= Date.now() || value.connection_type !== 'permanent') throw new Error('连接服务返回的配置不完整，原配对未改动。');
    const signaling = new URL(value.signaling_url);
    if (signaling.protocol !== 'wss:' || signaling.host !== origin.host || signaling.pathname !== '/ws/signaling' || signaling.search || signaling.hash || signaling.username || signaling.password) throw new Error('返回的连接地址不匹配，原配对未改动。');
    validateIceServers(value.stun_config?.ice_servers);
    // Only connection fields cross this boundary; never import model API keys.
    return {token:value.token,server_host:value.server_host,server_port:value.server_port,dtls_fingerprint:value.dtls_fingerprint,expires_at:value.expires_at,connection_type:'permanent',signaling_url:value.signaling_url,stun_config:value.stun_config,pa:value.pa};
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('连接服务响应超时，请确认 Mac 在线后重新生成连接码。');
    throw error;
  } finally { clearTimeout(timer); }
}

export function describeConnectionFailure(payload: PairingPayload, error?: unknown): string {
  const paths = [`局域网 ${payload.server_host}:${payload.server_port}`];
  if (payload.signaling_url) {
    try { paths.push(`中继 ${new URL(payload.signaling_url).host}`); } catch { paths.push('中继地址格式无效'); }
  } else paths.push('未保存远程中继地址（蜂窝网络无法直连局域网）');
  const stage = error instanceof Error && error.message.includes('All connection paths failed') ? '连接地址均未接通' : '连接未完成';
  return `${stage}。${paths.join('；')}。原配对已保留，可输入电脑上的连接码更新地址。`;
}
