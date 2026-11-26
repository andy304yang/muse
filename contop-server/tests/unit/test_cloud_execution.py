import asyncio
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, HTTPException
from core import cloud_gateway
from core.control_lease import ControlLease


def test_cloud_missing_binding_fails_closed(tmp_path, monkeypatch):
    monkeypatch.setattr(cloud_gateway, 'data_dir', lambda: tmp_path)
    with pytest.raises(HTTPException) as error:
        cloud_gateway.configuration()
    assert error.value.status_code == 503
    (tmp_path / 'cloud.json').write_text(json.dumps({'endpoint': 'http://example.com', 'token': 'a'*32}))
    with pytest.raises(HTTPException):
        cloud_gateway.configuration()


@pytest.mark.parametrize('path', ['api/settings', 'api/offer', 'api/custom-connections/x/fill', 'api/local-chat/delete'])
async def test_cloud_proxy_rejects_unrelated_or_credential_routes(path):
    with pytest.raises(HTTPException) as error:
        await cloud_gateway.forward('POST', path)
    assert error.value.status_code == 403


@pytest.fixture
def worker(monkeypatch):
    import sys
    monkeypatch.setitem(sys.modules, 'main', SimpleNamespace(app=FastAPI()))
    spec = importlib.util.spec_from_file_location('test_cloud_worker', Path(__file__).parents[2] / 'cloud_worker.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    chat = SimpleNamespace(control_lease=ControlLease(), _claim_desktop=lambda: True, snapshot=lambda: {'running': False})
    monkeypatch.setattr(module, 'get_chat', lambda: chat)
    module.set_input = AsyncMock()
    module.real_set_viewport = module.set_viewport
    module.set_viewport = AsyncMock()
    return module, chat


async def test_takeover_and_resume_gate_order(worker):
    module, chat = worker
    async def gate(enabled):
        assert chat.control_lease.snapshot()['mode'] == 'manual'
    module.set_input.side_effect = gate
    assert (await module.takeover())['ok']
    assert (await module.heartbeat())['ok']
    await module.resume_agent(chat)
    assert chat.control_lease.snapshot()['mode'] == 'agent'
    assert not (await module.heartbeat())['ok']
    assert [call.args[0] for call in module.set_input.call_args_list] == [False, True, False]
    module._watchdog.cancel()
    await asyncio.gather(module._watchdog, return_exceptions=True)


async def test_failed_input_gate_never_resumes_agent(worker):
    module, chat = worker
    await chat.control_lease.acquire_manual()
    module.set_input.side_effect = HTTPException(503)
    with pytest.raises(HTTPException):
        await module.resume_agent(chat)
    assert chat.control_lease.snapshot()['mode'] == 'manual'


async def test_cancelled_handoff_releases_only_its_own_wait(worker):
    module, chat = worker
    first = await chat.control_lease.request_human('验证码')
    second = await chat.control_lease.request_human('另一项验证')
    await module.release_cancelled_handoff(chat, first['epoch'])
    module.set_input.assert_not_called()
    await module.release_cancelled_handoff(chat, second['epoch'])
    module.set_input.assert_awaited_once_with(False)
    assert chat.control_lease.snapshot()['mode'] == 'agent'

async def test_desktop_ticket_single_use_and_credentials_not_in_url(tmp_path, monkeypatch):
    secret = tmp_path / 'vnc'; secret.write_text('test-password')
    monkeypatch.setattr(cloud_gateway, 'configuration', lambda: {'viewer_port': 16083, 'desktop_password_file': str(secret)})
    monkeypatch.setattr(cloud_gateway, 'ensure_tunnel', AsyncMock())
    result = await cloud_gateway.desktop_session()
    assert 'test-password' not in result['path']
    ticket = result['path'].rsplit('/', 1)[1]
    response = await cloud_gateway.desktop_page(ticket)
    assert response.headers['cache-control'] == 'no-store'
    assert b'credentials:{password:' in response.body
    with pytest.raises(HTTPException) as error:
        await cloud_gateway.desktop_page(ticket)
    assert error.value.status_code == 410


async def test_expired_desktop_ticket_rejected():
    cloud_gateway._desktop_tickets['expired'] = 0
    with pytest.raises(HTTPException) as error:
        await cloud_gateway.desktop_page('expired')
    assert error.value.status_code == 410


async def test_viewport_follows_owner_and_viewing_does_not_steal(worker):
    module, chat = worker
    await module.claim_manual('phone-test')
    module.set_viewport.assert_awaited_with('phone-test')
    module.set_viewport.reset_mock()
    await module.desktop_view()
    module.set_viewport.assert_not_awaited()
    assert module.public_control()['owner'] == 'phone'
    await module.resume_agent(chat, 'phone-test')
    await module.takeover()
    module.set_viewport.assert_awaited_with('desktop')
    assert module.public_control()['owner'] == 'desktop'
    await module.resume_agent(chat)
    assert module.public_control()['owner'] == 'kk'
    module._watchdog.cancel()
    await asyncio.gather(module._watchdog, return_exceptions=True)


async def test_desktop_view_keeps_running_task_geometry(worker):
    module, chat = worker
    chat.snapshot = lambda: {'running': True}
    await module.desktop_view()
    module.set_viewport.assert_not_awaited()
    chat.snapshot = lambda: {'running': False}
    await module.desktop_view()
    module.set_viewport.assert_awaited_once_with('desktop')


async def test_frame_timeout_reuses_pending_browser_connection(monkeypatch):
    from core import cloud_browser
    gate = asyncio.Event()
    result = object()
    async def connect():
        await gate.wait()
        return result
    pending = AsyncMock(side_effect=connect)
    monkeypatch.setattr(cloud_browser, '_browser', None)
    monkeypatch.setattr(cloud_browser, '_context_task', None)
    monkeypatch.setattr(cloud_browser, '_retry_after', 0)
    monkeypatch.setattr(cloud_browser, '_connect', pending)
    with pytest.raises(TimeoutError):
        await asyncio.wait_for(cloud_browser.context(), .01)
    assert not cloud_browser._context_task.cancelled()
    waiter = asyncio.create_task(cloud_browser.context())
    gate.set()
    assert await waiter is result
    assert pending.await_count == 1


async def test_cloud_worker_outage_preserves_existing_assignment(monkeypatch):
    monkeypatch.setattr(cloud_gateway, 'configuration', lambda: {'desktop_url': 'http://127.0.0.1/desktop'})
    monkeypatch.setattr(cloud_gateway, 'forward', AsyncMock(side_effect=HTTPException(503)))
    with pytest.raises(HTTPException) as error:
        await cloud_gateway.allocate()
    assert error.value.status_code == 503
    assert '不能据此判断关机' in error.value.detail
    monkeypatch.setattr(cloud_gateway, 'forward', AsyncMock(return_value=(200, {'ready': True, 'desktop': {'online': True}, 'name': '我的云电脑', 'computer_id': 'test-id', 'control': {'mode': 'agent'}})))
    state = await cloud_gateway.allocate()
    assert state['assigned'] is True
    assert state['online'] is True


async def test_phone_viewport_uses_available_portrait_mode(worker, monkeypatch):
    module, _ = worker
    processes = [SimpleNamespace(wait=AsyncMock(return_value=0))]
    spawn = AsyncMock(side_effect=processes)
    monkeypatch.setattr(module.asyncio, 'create_subprocess_exec', spawn)
    assert await module.real_set_viewport('phone-test') is True
    assert spawn.call_args.args == ('xrandr', '--output', 'VNC-0', '--mode', '900x1600')


async def test_unavailable_viewport_keeps_phone_control_and_actual_geometry(worker, monkeypatch):
    module, chat = worker
    spawn = AsyncMock(return_value=SimpleNamespace(wait=AsyncMock(return_value=1)))
    monkeypatch.setattr(module.asyncio, 'create_subprocess_exec', spawn)
    module.set_viewport = module.real_set_viewport
    assert (await module.claim_manual('phone-test'))['ok']
    assert chat.control_lease.snapshot()['mode'] == 'manual'
    assert module.public_control()['owner'] == 'phone'
    assert (await module.keep_manual('phone-test'))['ok']
    module._watchdog.cancel()
    await asyncio.gather(module._watchdog, return_exceptions=True)


def test_cloud_permission_error_identifies_local_configuration(monkeypatch):
    def denied(*args, **kwargs):
        raise PermissionError('denied')
    monkeypatch.setattr(Path, 'read_text', denied)
    with pytest.raises(HTTPException) as error:
        cloud_gateway.configuration()
    assert error.value.status_code == 503
    assert '本机 jerry 无法读取' in error.value.detail
    assert '尚未分配' not in error.value.detail
