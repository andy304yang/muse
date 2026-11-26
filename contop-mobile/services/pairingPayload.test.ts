import { expandPayload, DEFAULT_STUN_CONFIG } from './pairingPayload';

describe('private relay pairing', () => {
  const compact = { t: 'test', d: 'AABB', h: '192.168.1.2', p: 8765, e: '2099-01-01' };
  test('preserves TURN usernames, credentials, URL arrays and stable WSS', () => {
    const ice = [{ urls: ['turn:relay.example:3478?transport=udp', 'turn:relay.example:3478?transport=tcp'], username: 'test', credential: 'synthetic' }];
    expect(expandPayload({ ...compact, ice, s: 'wss://relay.example:9443/ws/signaling' })).toMatchObject({
      stun_config: { ice_servers: ice }, signaling_url: 'wss://relay.example:9443/ws/signaling',
    });
  });
  test('preserves explicit LAN-only empty ICE config', () => {
    expect(expandPayload({ ...compact, ice: [] }).stun_config).toEqual({ ice_servers: [] });
  });
  test('keeps backwards compatible defaults only when ice is absent', () => {
    expect(expandPayload(compact).stun_config).toEqual(DEFAULT_STUN_CONFIG);
  });
  test.each([null, 'secret', [{}], [{ urls: 'https://example.com' }], [{ urls: 'turn:relay', credential: 2 }]])('rejects malformed ICE without exposing credentials', ice => {
    expect(() => expandPayload({ ...compact, ice })).toThrow("ICE 配置无效");
  });
});
