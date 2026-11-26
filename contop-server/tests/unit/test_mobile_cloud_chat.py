import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch
import pytest
from core.mobile_cloud_chat import MobileCloudChat


def bridge():
    return MobileCloudChat(SimpleNamespace(connection_type='permanent', _offline=False, _closed=False, send_message=MagicMock(), _on_tool_call_task_done=MagicMock()))


def result(b):
    return json.loads(''.join(call.args[1]['data'] for call in b.peer.send_message.call_args_list))


async def test_send_uses_cloud_worker_only_and_worker_request_id_is_preserved():
    b=bridge()
    with patch('core.mobile_cloud_chat.forward',new_callable=AsyncMock,side_effect=[(200,{'ok':True}),(200,{'ok':True,'events':[],'confirmations':[],'token':'secret'})]) as f:
        await b.request({'action':'send','text':'test','request_id':'same-id'})
    assert f.call_args_list[0].args == ('POST','api/local-chat/send',{'text':'test','request_id':'same-id'})
    assert result(b)['target']=='cloud'
    assert 'secret' not in json.dumps(result(b))


async def test_failure_reports_uncertainty_without_any_local_fallback():
    b=bridge()
    with patch('core.mobile_cloud_chat.forward',new_callable=AsyncMock,side_effect=RuntimeError('secret')) as f:
        await b.request({'action':'send','text':'test','request_id':'same-id'})
    assert f.call_count==1
    assert 'secret' not in result(b)['error']
    assert '不会转到本地' in result(b)['error']


async def test_send_ack_survives_later_status_failure():
    b=bridge()
    with patch('core.mobile_cloud_chat.forward',new_callable=AsyncMock,side_effect=[(200,{'ok':True}),RuntimeError()]):
        await b.request({'action':'send','text':'test','request_id':'same-id'})
    assert result(b)['accepted'] is True


def test_temporary_and_offline_peers_cannot_read_or_execute_cloud_chat():
    b=bridge(); b.peer.connection_type='temp'; b.handle({'action':'status','request_id':'1'}); assert not b.tasks
    b.peer.connection_type='permanent'; b.peer._offline=True;b.handle({'action':'send','text':'task','request_id':'2'});assert not b.tasks


def test_large_responses_are_bounded_data_channel_chunks():
    b=bridge();b.reply('id',{'events':[{'answer':'中'*10000}]*6})
    for call in b.peer.send_message.call_args_list:
        assert len(json.dumps(call.args[1],ensure_ascii=False).encode()) < 60000
    assert len(result(b)['events'])==6


async def test_reports_reach_phone_without_management_credentials():
    b = bridge()
    report = {'id': 'daily-1', 'title': '待办', 'body': '真实汇总', 'created_at': 1}
    with patch('core.mobile_cloud_chat.forward', new_callable=AsyncMock, return_value=(200, {'ok': True, 'events': [], 'confirmations': [], 'reports': [report], 'token': 'secret'})):
        await b.request({'action': 'status', 'request_id': 'read-report'})
    assert result(b)['reports'] == [report]
    assert 'secret' not in json.dumps(result(b))

async def test_phone_can_choose_cloud_subscription_without_forwarding_keys():
    b = bridge()
    with patch('core.mobile_cloud_chat.forward', new_callable=AsyncMock, side_effect=[(200, {'ok': True}), (200, {'ok': True, 'provider': 'codex', 'model': 'openai/gpt-5.6-sol', 'events': [], 'confirmations': []})]) as f:
        await b.request({'action': 'model-config', 'provider': 'codex', 'request_id': 'cli', 'openai_api_key': 'must-not-forward'})
    assert f.call_args_list[0].args == ('POST', 'api/local-chat/model-config', {'provider': 'codex'})
    assert result(b)['provider'] == 'codex'
    assert 'must-not-forward' not in str(f.call_args_list)
