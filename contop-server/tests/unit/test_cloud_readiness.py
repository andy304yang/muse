import asyncio
from unittest.mock import AsyncMock
import pytest
from core import cloud_readiness, cloud_power, cloud_gateway, cloud_desktop
from tests.unit.test_cloud_execution import worker

@pytest.fixture(autouse=True)
def fresh(monkeypatch):
    def no_rdp():
        raise RuntimeError('no connected RDP window')
    monkeypatch.setattr(cloud_desktop, 'require_desktop', no_rdp)
    monkeypatch.setenv('JERRY_CLOUD_DESKTOP_KIND','windows-rdp')
    monkeypatch.setenv('JERRY_CLOUD_ID','test-cloud')
    monkeypatch.setattr(cloud_readiness,'_cache',None)
    monkeypatch.setattr(cloud_readiness,'_checked_at',0)
    monkeypatch.setattr(cloud_readiness,'_lock',asyncio.Lock())

@pytest.mark.parametrize('power',[
    {'ok':True,'state':'running','boot_id':'one'},
    {'ok':True,'state':'requested','boot_id':'one'},
    {'ok':True,'state':'running'},
    None,
])
async def test_worker_readiness_depends_on_windows_not_relay(worker,monkeypatch,power):
    call=AsyncMock(return_value=power,side_effect=ConnectionError() if power is None else None)
    monkeypatch.setattr(cloud_power,'call_power',call)
    module,_=worker
    state=await module.status()
    online=power is not None and power.get('state')=='running' and bool(power.get('boot_id'))
    assert state['ready'] is online
    assert state['service_online'] is True
    assert state['desktop']['online'] is online
    if not online: assert state['control'] is None
    call.assert_awaited_once_with()  # read-only status; no action argument
    await module.status()
    assert call.await_count==1  # polling shares the short liveness cache

async def test_readiness_timeout_is_bounded_and_later_recovers(monkeypatch):
    monkeypatch.setattr(cloud_power,'call_power',AsyncMock(side_effect=TimeoutError()))
    assert (await cloud_readiness.desktop_state())['online'] is False
    monkeypatch.setattr(cloud_readiness,'_checked_at',0)
    call=AsyncMock(return_value={'ok':True,'state':'running','boot_id':'new'})
    monkeypatch.setattr(cloud_power,'call_power',call)
    assert (await cloud_readiness.desktop_state())['online'] is True

async def test_old_worker_fixed_ready_is_not_online_without_windows(monkeypatch):
    monkeypatch.setattr(cloud_gateway,'configuration',lambda:{})
    service={'ready':True,'name':'Windows','computer_id':'one'}
    forward=AsyncMock(side_effect=[(200,service),(503,{})])
    monkeypatch.setattr(cloud_gateway,'forward',forward)
    state=await cloud_gateway.allocate()
    assert state['online'] is False and state['assigned'] is True
    assert state['service_online'] is True
    assert '离线' in state['message']
    assert 'control' not in state
    assert forward.call_args_list[-1].args==('GET','api/cloud-worker/power')

async def test_new_worker_offline_and_recovery(monkeypatch):
    monkeypatch.setattr(cloud_gateway,'configuration',lambda:{})
    service={'ready':False,'desktop':{'online':False},'name':'Windows','computer_id':'one'}
    forward=AsyncMock(return_value=(200,service))
    monkeypatch.setattr(cloud_gateway,'forward',forward)
    assert (await cloud_gateway.allocate())['status']=='offline'
    service.update(ready=True,desktop={'online':True},control={'mode':'agent'})
    assert (await cloud_gateway.allocate())['status']=='online'
    assert forward.await_count==2  # no extra power probe for upgraded workers

async def test_failed_probe_is_unknown_not_confirmed_offline(monkeypatch):
    monkeypatch.setattr(cloud_power, 'call_power', AsyncMock(side_effect=TimeoutError()))
    state = await cloud_readiness.desktop_state()
    assert state['status'] == 'unknown'
    assert state['online'] is False

async def test_live_rdp_survives_power_probe_timeout(monkeypatch):
    monkeypatch.setattr(cloud_power, 'call_power', AsyncMock(side_effect=TimeoutError()))
    monkeypatch.setattr(cloud_desktop, 'require_desktop', lambda: None)
    state = await cloud_readiness.desktop_state()
    assert state['online'] is True
    assert state['power_status'] == 'unknown'

async def test_gateway_propagates_unknown_without_claiming_power_off(monkeypatch):
    monkeypatch.setattr(cloud_gateway, 'configuration', lambda: {})
    monkeypatch.setattr(cloud_gateway, 'forward', AsyncMock(return_value=(200, {
        'ready': False, 'desktop': {'online': False, 'status': 'unknown'}})))
    with pytest.raises(cloud_gateway.HTTPException) as error:
        await cloud_gateway.allocate()
    assert error.value.status_code == 503
