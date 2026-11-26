import asyncio
import base64
from unittest.mock import AsyncMock, MagicMock, patch
import pytest
from core.mobile_artifacts import deliver_file
from core.execution_agent import ExecutionAgent


@pytest.mark.asyncio
async def test_file_waits_for_phone_and_delivers_exact_snapshot(tmp_path):
    data = b'acceptance-file\n' * 3000
    path = tmp_path / 'quote.txt'; path.write_bytes(data)
    agent = MagicMock(); agent._artifact_transfers = {}; gate = asyncio.Future()
    async def receipt(future, timeout):
        future.set_result(True)
        return await future
    agent.control_lease.wait_for = receipt
    agent._await_user_confirmation = AsyncMock(side_effect=lambda *args: gate)
    async def confirm(*args): return await gate
    agent._await_user_confirmation.side_effect = confirm
    with patch('core.settings.get_restricted_paths', return_value=[]):
        task = asyncio.create_task(deliver_file(agent, str(path)))
        while not agent._await_user_confirmation.called: await asyncio.sleep(.001)
        agent._send_or_queue.assert_not_called()
        path.write_text('changed after approval dialog')
        gate.set_result(True)
        result = await task
    chunks = [call.args[1] for call in agent._send_or_queue.call_args_list]
    assert result['status'] == 'success'
    assert base64.b64decode(''.join(c['data'] for c in chunks)) == data
    assert all(len(c['data']) <= 16384 for c in chunks)


@pytest.mark.asyncio
@pytest.mark.parametrize('decision', [False, None])
async def test_rejection_sends_no_file(tmp_path, decision):
    path = tmp_path / 'file.txt'; path.write_text('test')
    agent = MagicMock(); agent._await_user_confirmation = AsyncMock(return_value=decision)
    with patch('core.settings.get_restricted_paths', return_value=[]):
        assert (await deliver_file(agent, str(path)))['status'] == 'rejected'
    agent._send_or_queue.assert_not_called()


@pytest.mark.asyncio
async def test_restricted_symlink_and_oversized_file(tmp_path):
    secret = tmp_path / 'secret'; secret.mkdir(); (secret / 'data').write_text('private')
    link = tmp_path / 'link'; link.symlink_to(secret / 'data')
    agent = MagicMock()
    with patch('core.settings.get_restricted_paths', return_value=[str(secret)]):
        assert (await deliver_file(agent, str(link)))['status'] == 'error'
    large = tmp_path / 'big'; large.write_bytes(b'x' * (1048576 + 1))
    with patch('core.settings.get_restricted_paths', return_value=[]):
        assert (await deliver_file(agent, str(large)))['status'] == 'error'
    agent._send_or_queue.assert_not_called()


@pytest.mark.asyncio
async def test_confirmation_requires_boolean_and_emits_receipt():
    with patch('core.settings.get_gemini_api_key', return_value='test'):
        agent = ExecutionAgent()
    events = []; agent._task_id = 'phone-task'; agent.rebind_transport(lambda kind, p: events.append((kind, p)))
    waiting = asyncio.create_task(agent._await_user_confirmation('send_file_to_phone', {}, 'send file', 'approve'))
    await asyncio.sleep(.01)
    request = events[0][1]['request_id']
    agent.resolve_confirmation(request, 'false')
    assert not waiting.done()
    agent.resolve_confirmation(request, True)
    assert await waiting is True
    assert events[-1][0] == 'agent_confirmation_status'
    assert events[-1][1]['task_id'] == 'phone-task'
    assert events[-1][1]['status'] == 'executed'
    assert not agent._pending_confirmations


@pytest.mark.asyncio
async def test_find_confirm_file_receive_roundtrip(tmp_path):
    """Real file search, confirmation futures and peer message dispatch; simulated phone."""
    import json
    from core.file_tools import find_files
    from core.webrtc_peer import WebRTCPeerManager
    source = tmp_path / '验收报价.txt'; source.write_text('Jerry cross-device acceptance 2026-11-11\n', encoding='utf8')
    found = await find_files(pattern='*报价.txt', path=str(tmp_path))
    assert found['total'] == 1
    with patch('core.settings.get_gemini_api_key', return_value='test'):
        agent = ExecutionAgent()
    peer = object.__new__(WebRTCPeerManager)
    peer._closed = False; peer._offline = False; peer._execution_agent = agent
    agent._task_id = 'roundtrip'
    chunks = {}; events = []
    def phone(kind, payload):
        events.append(kind)
        if kind == 'agent_confirmation_request':
            peer._on_data_channel_message(json.dumps({'type': 'agent_confirmation_response', 'payload': {'request_id': payload['request_id'], 'approved': True}}))
        if kind == 'agent_artifact':
            chunks[payload['index']] = payload['data']
            if len(chunks) == payload['total']:
                received = base64.b64decode(''.join(chunks[i] for i in range(payload['total'])))
                assert received == source.read_bytes()
                peer._on_data_channel_message(json.dumps({'type': 'agent_artifact_received', 'payload': {'task_id': 'wrong-task', 'artifact_id': payload['artifact_id'], 'saved': True}}))
                assert not agent._artifact_transfers[payload['artifact_id']][0].done()
                peer._on_data_channel_message(json.dumps({'type': 'agent_artifact_received', 'payload': {'task_id': 'roundtrip', 'artifact_id': payload['artifact_id'], 'saved': True}}))
    agent.rebind_transport(phone)
    with patch('core.settings.get_restricted_paths', return_value=[]):
        result = await agent.send_file_to_phone(found['matches'][0]['path'])
    assert result['status'] == 'success'
    assert events.index('agent_confirmation_status') < events.index('agent_artifact')
    assert not agent._artifact_transfers
