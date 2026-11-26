import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
import pytest
from fastapi import HTTPException
from core import mobile_cloud, cloud_desktop
from tests.unit.test_cloud_execution import worker

async def test_legacy_empty_takeover_body_does_not_steal_phone_control(worker):
    from starlette.requests import Request
    module, chat = worker
    def empty_request():
        return Request({'type': 'http'}, AsyncMock(return_value={'type': 'http.request', 'body': b''}))
    assert (await module.takeover(empty_request()))['ok']
    await module.claim_manual('phone-one', replace=True)
    with pytest.raises(HTTPException) as error:
        await module.takeover(empty_request())
    assert error.value.status_code == 409
    assert module.public_control()['owner'] == 'phone'
    module._watchdog.cancel()
    await asyncio.gather(module._watchdog, return_exceptions=True)

async def test_phone_ownership_fences_desktop_and_old_epoch(worker, monkeypatch):
    module, chat = worker
    await module.claim_manual('phone-one')
    module.set_input.assert_awaited_with(False)
    assert not (await module.heartbeat())['ok']
    with pytest.raises(HTTPException):
        await module.takeover()
    with pytest.raises(HTTPException):
        await module.resume_agent(chat)
    input_mock = Mock()
    monkeypatch.setattr(cloud_desktop, 'apply_input', input_mock)
    state = chat.control_lease.snapshot()
    body = {'owner':'phone-one', 'epoch':state['epoch'], 'action':'key','key':'enter'}
    await module.mobile_input(SimpleNamespace(json=AsyncMock(return_value=body)))
    input_mock.assert_called_once_with(body)
    for change in ({'owner':'phone-two'}, {'epoch':state['epoch']-1}):
        with pytest.raises(HTTPException):
            await module.mobile_input(SimpleNamespace(json=AsyncMock(return_value={**body, **change})))
    await module.mobile_control(SimpleNamespace(json=AsyncMock(return_value={'owner':'phone-one','action':'release'})))
    assert chat.control_lease.snapshot()['mode'] != 'agent'
    with pytest.raises(HTTPException):
        await module.mobile_input(SimpleNamespace(json=AsyncMock(return_value=body)))
    module._watchdog.cancel()
    await asyncio.gather(module._watchdog, return_exceptions=True)

async def test_bridge_chunks_frames_and_releases_after_close(monkeypatch):
    sent=[]
    peer=SimpleNamespace(_data_channel=SimpleNamespace(readyState='open',bufferedAmount=0,send=lambda raw: sent.append((json.loads(raw)['type'],json.loads(raw)['payload']))),_closed=False,_offline=False,connection_type='permanent',send_message=lambda k,p:sent.append((k,p)),_on_tool_call_task_done=lambda t:None)
    forward=AsyncMock(return_value=(200, {'jpeg':'a'*50001,'width':1280,'height':720}))
    monkeypatch.setattr(mobile_cloud,'forward',forward)
    bridge=mobile_cloud.MobileCloudDesktop(peer)
    await bridge.frame('f1')
    assert [len(p['jpeg']) for _,p in sent] == [24000,24000,2001]
    assert all(p['total']==3 and p['request_id']=='f1' for _,p in sent)
    bridge.claimed=True
    await bridge.close()
    assert forward.call_args.args == ('POST','api/cloud-worker/control',{'action':'release','owner':bridge.owner})

async def test_temporary_peer_cannot_request_cloud(monkeypatch):
    bridge=mobile_cloud.MobileCloudDesktop(SimpleNamespace(connection_type='temporary'))
    bridge.handle('cloud_desktop_frame_request',{'request_id':'x'})
    assert not bridge.tasks

@pytest.mark.parametrize('payload',[{'action':'key','key':'ctrl+alt+delete'}, {'action':'click','x':float('nan'),'y':0}, {'action':'text','text':'x'*1001}])
def test_unbounded_input_rejected(payload):
    with pytest.raises(ValueError):
        cloud_desktop.apply_input(payload)

async def test_explicit_switch_moves_control_both_ways_and_fences_old_client(worker, monkeypatch):
    module, chat = worker
    request = lambda body: SimpleNamespace(json=AsyncMock(return_value=body))
    await module.takeover()
    desktop_epoch = chat.control_lease.snapshot()['epoch']
    with pytest.raises(HTTPException):
        await module.mobile_control(request({'owner':'phone-one','action':'takeover'}))
    switched = await module.mobile_control(request({'owner':'phone-one','action':'switch'}))
    phone_epoch = switched['control']['epoch']
    assert switched['control']['owner'] == 'phone' and phone_epoch > desktop_epoch
    module.set_input.assert_awaited_with(False)
    assert not (await module.heartbeat())['ok']
    with pytest.raises(HTTPException):
        await module.resume_agent(chat)
    apply = Mock()
    monkeypatch.setattr(cloud_desktop, 'apply_input', apply)
    body = {'owner':'phone-one','epoch':phone_epoch,'action':'key','key':'enter'}
    await module.mobile_input(request(body))
    apply.assert_called_once()
    # Explicit Mac action is required; neither polling nor ordinary takeover steals it.
    with pytest.raises(HTTPException):
        await module.takeover()
    await module.takeover(request({'switch':True}))
    assert module.public_control()['owner'] == 'desktop'
    assert chat.control_lease.snapshot()['epoch'] > phone_epoch
    module.set_input.assert_awaited_with(True)
    assert not (await module.keep_manual('phone-one'))['ok']
    with pytest.raises(HTTPException):
        await module.mobile_input(request(body))
    await module.mobile_control(request({'owner':'phone-one','action':'release'}))
    assert module.public_control()['owner'] == 'desktop'
    # Switching back gives even this same phone a new epoch: old queued input fails.
    await module.mobile_control(request({'owner':'phone-one','action':'switch'}))
    with pytest.raises(HTTPException):
        await module.mobile_input(request(body))
    assert module.public_control()['owner'] == 'phone'
    module._watchdog.cancel()
    await asyncio.gather(module._watchdog, return_exceptions=True)

async def test_bridge_forwards_explicit_switch_and_releases_claim_on_disconnect():
    sent=[]
    peer=SimpleNamespace(_data_channel=SimpleNamespace(readyState='open',bufferedAmount=0,send=lambda raw:sent.append(json.loads(raw))),_closed=False,_offline=False)
    forward=AsyncMock(return_value=(200,{'ok':True,'control':{'mode':'manual','epoch':5,'owner':'phone'}}))
    bridge=mobile_cloud.MobileCloudDesktop(peer,forward)
    await bridge.command('cloud_desktop_control',{'action':'switch'},'r1')
    assert bridge.claimed and sent[-1]['payload']['ok']
    assert forward.call_args.args[2]['action']=='switch'
    await bridge.close()
    assert forward.call_args.args[2]['action']=='release'
