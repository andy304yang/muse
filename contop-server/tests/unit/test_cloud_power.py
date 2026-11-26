import asyncio
import importlib.util
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException
from core import cloud_power, cloud_gateway
from tests.unit.test_cloud_execution import worker


def request(**body):
    return SimpleNamespace(json=AsyncMock(return_value=body))


async def test_shutdown_requires_explicit_confirmation_before_any_action(worker, monkeypatch):
    module, chat = worker
    call = AsyncMock()
    monkeypatch.setattr(cloud_power, 'call_power', call)
    with pytest.raises(HTTPException) as e:
        await module.shutdown_cloud(request(confirmed=False, boot_id='one'))
    assert e.value.status_code == 400
    call.assert_not_called()
    module.set_input.assert_not_called()


async def test_stale_dialog_cannot_stop_task_or_shutdown_restarted_windows(worker, monkeypatch):
    module, chat = worker
    chat.stop = Mock()
    call = AsyncMock(return_value={'ok': True, 'boot_id': 'two', 'state': 'running'})
    monkeypatch.setattr(cloud_power, 'call_power', call)
    with pytest.raises(HTTPException) as e:
        await module.shutdown_cloud(request(confirmed=True, boot_id='one'))
    assert e.value.status_code == 409
    chat.stop.assert_not_called()
    module.set_input.assert_not_called()


async def test_shutdown_fences_and_stops_work_before_fixed_power_command(worker, monkeypatch):
    module, chat = worker
    chat.stop = Mock()
    chat._job = None
    async def power(action='status', **args):
        if action == 'shutdown':
            chat.stop.assert_called_once()
            module.set_input.assert_awaited_with(False)
            assert chat.control_lease.snapshot()['mode'] != 'agent'
            assert args == {'confirmed': True, 'boot_id': 'one'}
            return {'ok': True, 'state': 'requested'}
        return {'ok': True, 'boot_id': 'one', 'state': 'running'}
    monkeypatch.setattr(cloud_power, 'call_power', power)
    assert (await module.shutdown_cloud(request(confirmed=True, boot_id='one')))['state'] == 'requested'


async def test_transport_timeout_never_replays_shutdown(worker, monkeypatch):
    module, chat = worker
    chat.stop, chat._job = Mock(), None
    call = AsyncMock(side_effect=[{'ok': True, 'boot_id': 'one', 'state': 'running'}, TimeoutError()])
    monkeypatch.setattr(cloud_power, 'call_power', call)
    with pytest.raises(HTTPException) as e:
        await module.shutdown_cloud(request(confirmed=True, boot_id='one'))
    assert e.value.status_code == 504
    assert call.await_count == 2


def test_power_routes_are_narrowly_allowlisted():
    assert cloud_gateway.permitted('GET', 'api/cloud-worker/power')
    assert cloud_gateway.permitted('POST', 'api/cloud-worker/shutdown')
    assert not cloud_gateway.permitted('GET', 'api/cloud-worker/shutdown')
    assert not cloud_gateway.permitted('POST', 'api/cloud-worker/reboot')


def test_windows_component_never_runs_on_probe_or_cancel_and_deduplicates(monkeypatch):
    monkeypatch.setitem(sys.modules, 'windows_mcp', SimpleNamespace(__main__=SimpleNamespace()))
    path = Path(__file__).parents[3] / 'deployment/cloud/windows/windows-power.py'
    spec = importlib.util.spec_from_file_location('power_component', path)
    component = importlib.util.module_from_spec(spec); spec.loader.exec_module(component)
    timer = Mock(); monkeypatch.setattr(component.threading, 'Timer', timer)
    state = component.power()
    assert component.power('shutdown', False, state['boot_id'])['ok'] is False
    assert component.power('shutdown', True, 'stale')['ok'] is False
    timer.assert_not_called()
    assert component.power('shutdown', True, state['boot_id'])['state'] == 'requested'
    component.power('shutdown', True, state['boot_id'])
    timer.assert_called_once()
    # Invoke captured callback with a mocked subprocess; never shut down a host.
    run = Mock(return_value=SimpleNamespace(returncode=0))
    monkeypatch.setattr(component.subprocess, 'run', run)
    monkeypatch.setenv('SystemRoot', 'C:/Windows')
    timer.call_args.args[1]()
    assert run.call_args.args[0][-3:] == ['/s', '/t', '0']
    assert '/f' not in run.call_args.args[0]

async def test_phone_bridge_preserves_confirmation_and_private_power_endpoint():
    from core.mobile_cloud import MobileCloudDesktop
    forward = AsyncMock(return_value=(200, {'ok': True, 'boot_id': 'one', 'state': 'running'}))
    bridge = MobileCloudDesktop(SimpleNamespace(), forward)
    bridge.send = Mock()
    await bridge.command('cloud_desktop_control', {'action': 'power'}, 'p')
    forward.assert_awaited_with('GET', 'api/cloud-worker/power')
    assert bridge.send.call_args.args[1]['boot_id'] == 'one'
    await bridge.command('cloud_desktop_control', {'action': 'shutdown', 'confirmed': False, 'boot_id': 'one'}, 's')
    forward.assert_awaited_with('POST', 'api/cloud-worker/shutdown', {'confirmed': False, 'boot_id': 'one'})

async def test_windows_http_route_uses_existing_auth_and_read_only_preflight(monkeypatch):
    import httpx
    from starlette.applications import Starlette
    from starlette.routing import Route
    root = Path(__file__).parents[3]
    monkeypatch.setitem(sys.modules, 'windows_mcp', SimpleNamespace(__main__=SimpleNamespace()))
    def load(name, path):
        spec = importlib.util.spec_from_file_location(name, path)
        module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
        return module
    component = load('power_http_component', root / 'deployment/cloud/windows/windows-power.py')
    routes = []
    class MCP:
        def custom_route(self, path, methods):
            def register(fn):
                routes.append(Route(path, fn, methods=methods)); return fn
            return register
    component.register_power(MCP())
    timer = Mock(); monkeypatch.setattr(component.threading, 'Timer', timer)
    monkeypatch.setenv('WINDOWS_MCP_AUTH_KEY', 'x' * 32)
    app = Starlette(routes=routes)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test') as client:
        assert (await client.get('/jerry/power')).status_code == 401
        assert (await client.post('/jerry/power', json={'confirmed': True})).status_code == 401
        headers = {'Authorization': 'Bearer ' + 'x' * 32}
        state = (await client.get('/jerry/power', headers=headers)).json()
        assert state['state'] == 'running'
        assert (await client.post('/jerry/power', headers=headers,
            json={'confirmed': False, 'boot_id': state['boot_id']})).status_code == 409
    timer.assert_not_called()
