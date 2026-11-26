import json
from types import SimpleNamespace
from unittest.mock import MagicMock, patch, AsyncMock
import pytest
from core.mobile_workspace import workspace_snapshot
from core.webrtc_peer import WebRTCPeerManager


def test_workspace_catalog_is_allowlisted_metadata_only():
    private = {"id": "x", "name": "Example", "state": "unknown", "message": "待确认", "skill": "connect-x", "password": "secret", "qr_id": "secret", "evidence": {"text": "private"}}
    skill = SimpleNamespace(name="connect-x", description="Example skill", enabled=True)
    with patch('core.mobile_workspace.browser.state', return_value=private), patch('core.mobile_workspace.records', return_value=[]), patch('core.mobile_workspace.discover_skills', return_value=[skill]), patch('core.mobile_workspace.settings.get_skills_dir'), patch('core.mobile_workspace.settings.get_enabled_skills', return_value=[]):
        result = workspace_snapshot()
    assert result['skills'] == [{'name': 'connect-x', 'description': 'Example skill', 'enabled': True}]
    assert 'secret' not in json.dumps(result)
    assert set(result['connections'][0]) == {'id', 'name', 'state', 'message', 'skill', 'service_key'}


@pytest.fixture
def peer():
    with patch('core.webrtc_peer.RTCPeerConnection') as pc:
        pc.return_value = MagicMock()
        pc.return_value.close = AsyncMock()
        p = WebRTCPeerManager({'ice_servers': []}, connection_type='permanent')
        p.send_message = MagicMock()
        p._offline = False
        return p


async def test_workspace_reply_and_temporary_session_boundary(peer):
    with patch('core.mobile_workspace.workspace_snapshot', return_value={'connections': [], 'skills': []}):
        await peer._send_workspace_snapshot()
    peer.send_message.assert_called_with('workspace_snapshot', {'connections': [], 'skills': []})
    peer.connection_type = 'temp'
    peer._on_data_channel_message(json.dumps({'type': 'workspace_request', 'payload': {}}))
    assert 'error' in peer.send_message.call_args.args[1]
    await peer.close()


async def test_offline_peer_cannot_read_catalog(peer):
    peer._offline = True
    with patch.object(peer, '_send_workspace_snapshot', new_callable=AsyncMock) as snapshot:
        peer._on_data_channel_message(json.dumps({'type': 'workspace_request', 'payload': {}}))
        snapshot.assert_not_called()
    await peer.close()


async def test_cloud_device_metadata_redacts_worker_fields():
    from core.mobile_workspace import cloud_device_snapshot
    with patch('core.cloud_gateway.configuration', return_value={}), patch('core.cloud_gateway.forward', new_callable=AsyncMock, return_value=(200, {'ready': True, 'name': 'My cloud', 'token': 'secret', 'desktop_url': 'http://127.0.0.1/secret'})):
        assert await cloud_device_snapshot() == {'state': 'ready', 'name': 'My cloud', 'message': '你的云端设备已连接。'}


async def test_cloud_device_unconfigured_and_unavailable():
    from fastapi import HTTPException
    from core.mobile_workspace import cloud_device_snapshot
    with patch('core.cloud_gateway.configuration', side_effect=HTTPException(503, 'secret')):
        assert (await cloud_device_snapshot())['state'] == 'unconfigured'
    with patch('core.cloud_gateway.configuration', return_value={}), patch('core.cloud_gateway.forward', new_callable=AsyncMock, side_effect=RuntimeError('secret')):
        result = await cloud_device_snapshot()
        assert result['state'] == 'unavailable'
        assert 'secret' not in json.dumps(result)


async def test_cloud_device_read_requires_permanent_online_peer(peer):
    peer.connection_type = 'temp'
    peer._on_data_channel_message(json.dumps({'type':'cloud_device_request','payload':{}}))
    assert peer.send_message.call_args.args[0] == 'cloud_device_snapshot'
    assert peer.send_message.call_args.args[1]['state'] == 'unavailable'
    peer._offline = True
    with patch.object(peer, '_send_cloud_device_snapshot', new_callable=AsyncMock) as snapshot:
        peer._on_data_channel_message(json.dumps({'type':'cloud_device_request','payload':{}}))
        snapshot.assert_not_called()
    await peer.close()


def test_custom_pairing_ignores_device_id_and_does_not_expose_url():
    from core.mobile_workspace import connection_metadata
    a = connection_metadata({'id': 'ugc-local', 'name': 'GitHub', 'url': 'https://github.com/'})
    b = connection_metadata({'id': 'ugc-cloud', 'name': 'GitHub', 'url': 'https://github.com'})
    assert a['service_key'] == b['service_key']
    assert 'url' not in a
    assert a['service_key'] != connection_metadata({'id': 'ugc-other', 'name': 'GitHub', 'url': 'https://example.com'})['service_key']
