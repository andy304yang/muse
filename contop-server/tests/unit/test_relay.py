import json
from unittest.mock import Mock, patch

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from core import pairing
from core.relay import load_relay_config, signaling_only_app, ssh_command


@pytest.fixture
def config(tmp_path, monkeypatch):
    data = {
        'signaling_url': 'wss://relay.example:9443/ws/signaling',
        'ice_servers': [{'urls': 'turn:relay.example:3478', 'username': 'test', 'credential': 'synthetic'}],
        'ssh': {'host': '203.0.113.1', 'user': 'jerry-tunnel', 'local_port': 18766,
                'remote_port': 18765, 'identity_file': '/private/test-key', 'known_hosts_file': '/private/known_hosts'},
    }
    path = tmp_path / 'relay.json'
    path.write_text(json.dumps(data))
    path.chmod(0o600)
    monkeypatch.setenv('CONTOP_RELAY_CONFIG', str(path))
    monkeypatch.delenv('CONTOP_ICE_SERVERS', raising=False)
    return data, path


def test_private_config_and_ssh_pinning(config):
    data, _ = config
    assert load_relay_config() == data
    command = ssh_command(data)
    assert 'StrictHostKeyChecking=yes' in command
    assert 'IdentitiesOnly=yes' in command
    assert '127.0.0.1:18765:127.0.0.1:18766' in command
    assert '-N' in command and '-T' in command
    assert pairing.get_stun_config() == {'ice_servers': data['ice_servers']}


def test_world_readable_config_rejected(config):
    _, path = config
    path.chmod(0o644)
    with pytest.raises(ValueError, match='private'):
        load_relay_config()


@pytest.mark.parametrize('url', ['ws://relay/ws/signaling', 'wss://user:secret@relay/ws/signaling', 'wss://relay/api/settings', 'wss://relay/ws/signaling?secret=bad'])
def test_untrusted_public_endpoint_rejected(config, url):
    data, path = config
    data['signaling_url'] = url
    path.write_text(json.dumps(data))
    with pytest.raises(ValueError, match='Invalid private relay'):
        load_relay_config()


def test_signaling_listener_has_no_admin_routes():
    async def reject(websocket):
        await websocket.close(code=4001)
    client = TestClient(signaling_only_app(reject))
    for path in ['/api/settings', '/api/decrypted-keys', '/api/pair', '/api/qr-image', '/docs', '/openapi.json']:
        assert client.get(path, headers={'host': 'localhost'}).status_code == 404
        assert client.post(path, headers={'host': 'localhost'}).status_code == 404
    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect('/api/settings'):
            pytest.fail('Admin websocket must be unavailable')


async def test_permanent_qr_carries_stable_relay_and_ice(config, monkeypatch):
    data, _ = config
    monkeypatch.setattr(pairing, '_get_tailscale_ip', lambda: None)
    monkeypatch.setattr(pairing, '_get_local_ip', lambda: '192.168.1.2')
    token = await pairing.generate_token()
    with patch.object(pairing.qrcode, 'QRCode') as qr_class:
        qr_class.return_value.make_image.return_value = Mock()
        pairing._generate_qr_code_sync(token, '', None)
        payload = json.loads(qr_class.return_value.add_data.call_args.args[0])
    assert payload['s'] == data['signaling_url']
    assert payload['ice'] == data['ice_servers']
    assert payload['c'] == 'permanent'


async def test_connection_info_reports_running_private_tunnel(config, monkeypatch):
    from types import SimpleNamespace
    import main
    data, _ = config
    monkeypatch.setattr(main, '_get_tailscale_ip', lambda: None)
    monkeypatch.setattr(main, '_get_local_ip', lambda: '192.168.1.2')
    monkeypatch.setattr(main, 'get_tunnel_url', lambda: None)
    runtime = SimpleNamespace(config=data, process=SimpleNamespace(returncode=None))
    monkeypatch.setattr(main.app.state, 'private_relay', runtime, raising=False)
    result = json.loads((await main.get_connection_info()).body)
    assert result['tunnel_active'] is True
    assert result['tunnel_url'] == 'https://relay.example:9443'
    runtime.process.returncode = 255
    assert json.loads((await main.get_connection_info()).body)['tunnel_active'] is False
