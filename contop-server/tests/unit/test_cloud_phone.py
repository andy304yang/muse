import json
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from core import cloud_phone
from tests.unit.test_cloud_execution import worker


def test_scoped_credentials_persist_rotate_expire_and_revoke(tmp_path, monkeypatch):
    monkeypatch.setattr(cloud_phone, 'data_dir', lambda: tmp_path)
    token = cloud_phone.issue_credential('phone-test-device1')['token']
    assert cloud_phone.credential_valid(token)
    assert token not in (tmp_path / 'cloud-phones.json').read_text()
    assert (tmp_path / 'cloud-phones.json').stat().st_mode & 0o777 == 0o600
    second = cloud_phone.issue_credential('phone-test-device1')['token']
    assert not cloud_phone.credential_valid(token)
    assert cloud_phone.credential_valid(second)
    rows = cloud_phone.registry()
    for row in rows.values(): row['expires_at'] = time.time() - 1
    cloud_phone.save_registry(rows)
    assert not cloud_phone.credential_valid(second)
    assert not cloud_phone.credential_valid('invalid')


def test_direct_socket_scopes_and_disconnect_release(worker, tmp_path, monkeypatch):
    module, chat = worker
    monkeypatch.setenv('JERRY_CLOUD_TOKEN', 'worker-secret-' + 'x'*40)
    monkeypatch.setattr(cloud_phone, 'data_dir', lambda: tmp_path)
    token = cloud_phone.issue_credential('phone-test-device1')['token']
    client = TestClient(module.app)
    assert client.post('/api/cloud-worker/phone-access', json={'device_id':'phone-test-device2'}).status_code == 401
    # No Mac gateway is configured. All calls execute in the cloud worker.
    with client.websocket_connect('/ws/cloud') as socket:
        socket.send_json({'type':'auth','token':token})
        assert socket.receive_json()['type'] == 'cloud_ready'
        monkeypatch.setattr('core.mobile_workspace.workspace_snapshot', lambda: {'connections': [{'id': 'cloud-only', 'name': 'Cloud'}], 'skills': []})
        socket.send_json({'type':'workspace_request','payload':{}})
        catalog = socket.receive_json()
        assert catalog['type'] == 'workspace_snapshot'
        assert catalog['payload']['connections'][0]['id'] == 'cloud-only'
        socket.send_json({'type':'cloud_device_request','payload':{}})
        assert socket.receive_json()['payload']['state'] == 'ready'
        socket.send_json({'type':'cloud_desktop_control','payload':{'request_id':'take','action':'takeover'}})
        ack = socket.receive_json()
        assert ack['payload']['ok'] is True
        assert chat.control_lease.snapshot()['mode'] == 'manual'
        socket.send_json({'type':'api/settings','payload':{}})
        socket.send_json({'type':'ping'})
        assert socket.receive_json()['type'] == 'pong'
    assert chat.control_lease.snapshot()['mode'] == 'waiting_for_human'
    assert module._manual_owner is None


def test_direct_socket_rejects_bad_token(worker, tmp_path, monkeypatch):
    from starlette.websockets import WebSocketDisconnect
    module, _ = worker
    monkeypatch.setattr(cloud_phone, 'data_dir', lambda: tmp_path)
    with TestClient(module.app).websocket_connect('/ws/cloud') as socket:
        socket.send_json({'type':'auth','token':'a'*64})
        with pytest.raises(WebSocketDisconnect) as rejected:
            socket.receive_json()
        assert rejected.value.code == 1008


async def test_cancelled_claim_is_paused_and_input_stays_closed(worker):
    import asyncio
    module, chat = worker
    reached = asyncio.Event()
    async def viewport(owner):
        reached.set()
        await asyncio.Event().wait()
    module.set_viewport = viewport
    task = asyncio.create_task(module.claim_manual('phone-cancelled'))
    await reached.wait()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)
    assert chat.control_lease.snapshot()['mode'] == 'waiting_for_human'
    assert module._manual_owner is None
    module.set_input.assert_awaited_with(False)


def test_rate_limit_reconnects_without_revoking_phone_credentials(worker, tmp_path, monkeypatch):
    from starlette.websockets import WebSocketDisconnect
    module, _ = worker
    monkeypatch.setenv('JERRY_CLOUD_TOKEN', 'worker-secret-' + 'x'*40)
    monkeypatch.setattr(cloud_phone, 'data_dir', lambda: tmp_path)
    token = cloud_phone.issue_credential('phone-rate-device1')['token']
    client = TestClient(module.app)
    with client.websocket_connect('/ws/cloud') as socket:
        socket.send_json({'type':'auth','token':token})
        assert socket.receive_json()['type']=='cloud_ready'
        for _ in range(41):socket.send_json({'type':'ping'})
        with pytest.raises(WebSocketDisconnect) as rejected:
            while True:socket.receive_json()
        assert rejected.value.code==1013
    assert cloud_phone.credential_valid(token)
    with client.websocket_connect('/ws/cloud') as socket:
        socket.send_json({'type':'auth','token':token})
        assert socket.receive_json()['type']=='cloud_ready'
