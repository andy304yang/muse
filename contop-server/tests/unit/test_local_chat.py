import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

import main
from core import local_chat, webrtc_peer


@pytest.fixture
def chat(monkeypatch):
    pc = MagicMock()
    pc.close = AsyncMock()
    monkeypatch.setattr(webrtc_peer, "RTCPeerConnection", lambda **kw: pc)
    monkeypatch.setattr(webrtc_peer, "_desktop_owner", None)
    monkeypatch.setattr(local_chat.settings, "get_deepseek_api_key", lambda: "test-private-secret")
    instance = local_chat.DesktopChat()
    monkeypatch.setattr(local_chat, "_chat", instance)
    return instance


async def test_real_peer_path_model_and_ownership(chat, monkeypatch):
    entered, finish = asyncio.Event(), asyncio.Event()
    async def run(**kwargs):
        assert kwargs["model"] == local_chat.MODEL
        assert kwargs["computer_use_backend"] == "accessibility"
        assert kwargs["use_subscription"] is False
        entered.set()
        await finish.wait()
    agent = MagicMock()
    agent.run_intent = run
    agent._confirmation_futures = {}
    monkeypatch.setattr(webrtc_peer, "ExecutionAgent", lambda: agent)
    message = local_chat.ChatInput(text="打开 iPhone 镜像", request_id="one")
    assert chat.start(message)["ok"]
    other = webrtc_peer.WebRTCPeerManager({})
    assert not other._claim_desktop()  # Reserved even before coroutine enters.
    assert not chat.start(local_chat.ChatInput(text="second", request_id="two"))["ok"]
    assert chat.start(message)["ok"]  # Idempotent, not a second execution.
    await asyncio.wait_for(entered.wait(), 1)
    assert not other._claim_desktop()
    finish.set()
    await chat._job
    assert other._claim_desktop()
    await chat.close()
    await other.close()


async def test_stop_reserves_desktop_until_cleanup(chat, monkeypatch):
    entered, cleanup, drained = asyncio.Event(), asyncio.Event(), asyncio.Event()
    async def run(**kwargs):
        entered.set()
        try:
            await asyncio.Event().wait()
        finally:
            cleanup.set()
            await drained.wait()
    agent = MagicMock()
    agent.run_intent = run
    monkeypatch.setattr(webrtc_peer, "ExecutionAgent", lambda: agent)
    chat.start(local_chat.ChatInput(text="test", request_id="one"))
    await entered.wait()
    chat.stop()
    await cleanup.wait()
    other = webrtc_peer.WebRTCPeerManager({})
    assert chat.snapshot()["stopping"]
    assert not other._claim_desktop()
    chat.stop()  # Repeated cancellation must not interrupt draining.
    drained.set()
    await chat._job
    assert not chat.snapshot()["running"]
    assert other._claim_desktop()
    await chat.close()
    await other.close()


async def test_missing_key_and_phone_owner(chat, monkeypatch):
    message = local_chat.ChatInput(text="test", request_id="one")
    monkeypatch.setattr(local_chat.settings, "get_deepseek_api_key", lambda: "")
    assert not chat.start(message)["ok"]
    monkeypatch.setattr(local_chat.settings, "get_deepseek_api_key", lambda: "secret")
    phone = webrtc_peer.WebRTCPeerManager({})
    assert phone._claim_desktop()
    await phone.control_lease.acquire_manual()
    assert not chat.start(message)["ok"]
    await phone.close()
    await chat.close()


async def test_events_and_confirmation_expiry(chat):
    future = asyncio.get_running_loop().create_future()
    chat._execution_agent = SimpleNamespace(_confirmation_futures={"approval": future})
    chat.send_message("agent_confirmation_request", {"request_id": "approval", "command": "test-private-secret"})
    assert chat.snapshot()["confirmations"][0]["command"] == "[redacted]"
    future.set_result(False)
    assert chat.snapshot()["confirmations"] == []
    for i in range(200):
        chat.send_message("agent_progress", {"detail": str(i), "image": "must not expose"})
    assert len(chat.events) == 60
    assert "image" not in chat.events[-1]
    await chat.close()


async def test_approval_and_human_resume(chat):
    future = asyncio.get_running_loop().create_future()
    agent = SimpleNamespace(_confirmation_futures={"approval": future},
                            resolve_confirmation=lambda key, value: future.set_result(value))
    chat._execution_agent = agent
    chat.send_message("agent_confirmation_request", {"request_id": "approval", "command": "open"})
    assert (await local_chat.confirm(local_chat.Confirmation(request_id="approval", approved=False)))["ok"]
    assert future.result() is False
    chat._job = asyncio.create_task(asyncio.Event().wait())
    assert chat._claim_desktop()
    await chat.control_lease.request_human("unlock")
    assert (await local_chat.resume())["ok"]
    assert chat.control_lease.snapshot()["mode"] == "agent"
    chat._job.cancel()
    await asyncio.gather(chat._job, return_exceptions=True)
    await chat.close()


def test_not_exposed_on_relay():
    from fastapi.testclient import TestClient
    from core.relay import signaling_only_app
    async def reject(socket):
        await socket.close()
    with TestClient(signaling_only_app(reject)) as client:
        assert client.get("/api/local-chat/status").status_code == 404
        assert client.post("/api/local-chat/send", json={}).status_code == 404


@pytest.mark.parametrize("path", ["status", "send", "stop", "confirm", "resume"])
async def test_local_chat_remote_rejected(path):
    transport = httpx.ASGITransport(app=main.app, client=("192.168.1.20", 123))
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.request("GET" if path == "status" else "POST", f"/api/local-chat/{path}", json={})
        assert response.status_code == 403


async def test_hostile_origin_and_validation(chat):
    transport = httpx.ASGITransport(app=main.app, client=("127.0.0.1", 123))
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        assert (await client.post("/api/local-chat/send", headers={"Origin": "https://evil.example"}, json={})).status_code == 403
        assert (await client.post("/api/local-chat/send", json={"text": "x" * 8001, "request_id": "1"})).status_code == 422
        assert (await client.get("/api/local-chat/status")).json()["configured"]
        assert (await client.post("/api/local-chat/confirm", json={"request_id": "missing", "approved": True})).json()["ok"] is False
    await chat.close()


async def test_scheduled_observer_redacts_and_does_not_leak_next_job(chat, monkeypatch):
    observed = []

    async def handler(message):
        chat.send_message('agent_result', {'answer': 'summary test-private-secret', 'private': 'not forwarded'})

    monkeypatch.setattr(chat, '_handle_user_intent', handler)
    assert chat.start(local_chat.ChatInput(text='scheduled', request_id='scheduled-one'), observer=observed.append)['ok']
    await chat._job
    assert observed[-1]['answer'] == 'summary [redacted]'
    assert 'private' not in observed[-1]
    count = len(observed)
    assert chat.start(local_chat.ChatInput(text='manual', request_id='manual-two'))['ok']
    await chat._job
    assert len(observed) == count
    await chat.close()


async def test_schedule_display_label_does_not_replace_model_instructions(chat, monkeypatch):
    received = []

    async def handler(message):
        received.append(message['payload']['text'])

    monkeypatch.setattr(chat, '_handle_user_intent', handler)
    assert chat.start(local_chat.ChatInput(text='private execution context', request_id='display-label'), display_text='定时任务：邮件汇报')['ok']
    await chat._job
    assert received == ['private execution context']
    assert chat.snapshot()['events'][0]['answer'] == '定时任务：邮件汇报'
    await chat.close()

async def test_codex_subscription_runs_without_provider_api_key(chat, monkeypatch):
    monkeypatch.setattr(local_chat.settings, 'get_settings', lambda: {'desktop_provider': 'codex'})
    monkeypatch.setenv('OPENAI_API_KEY', 'must-not-use')
    config = local_chat.settings.get_agent_model_config()
    assert config['api_key'] == 'cli-subscription'
    assert config['base_url'] == 'http://127.0.0.1:3458/v1'
    chat._handle_user_intent = AsyncMock()
    assert chat.start(local_chat.ChatInput(text='读取窗口标题', request_id='cli-no-key'))['ok']
    await chat._job
    payload = chat._handle_user_intent.call_args.args[0]['payload']
    assert payload['use_subscription'] is True
    assert payload['execution_model'] == 'openai/gpt-6.1-terra'
    await chat.close()


def test_login_cards_update_in_place_and_expire_without_persistence(chat):
    import time
    events=[]
    chat._run_observer=events.append
    payload={'request_id':'qr1','app':'QQ','status':'waiting','qr_image':'aW1hZ2U=', 'expires_at':time.time()+30,'message':'扫码'}
    chat.send_message('agent_login_qr',payload)
    card=chat.events[-1]
    chat.send_message('agent_login_qr',{**payload,'qr_image':'bmV3'})
    assert len(chat.events)==1 and chat.events[-1]['id']==card['id']
    assert events==[]
    chat.send_message('agent_login_qr',{**payload,'status':'completed'})
    assert not chat.events[-1]['qr_image']
    chat.send_message('agent_login_qr',{**payload,'expires_at':time.time()-1})
    chat.snapshot()
    assert chat.events[-1]['qr_image'] == payload['qr_image']
    assert '已过期' in chat.events[-1]['message']


def test_codex_explicit_model_selection_preserves_cli_transport():
    config = local_chat.settings.get_agent_model_config(value={
        'desktop_provider': 'codex', 'codex_model': 'gpt-6.1-sol',
        'openai_api_key': 'must-not-use',
    })
    assert config['model'] == 'openai/gpt-6.1-sol'
    assert config['use_subscription'] is True
    assert config['api_key'] == 'cli-subscription'


def test_codex_model_rejects_whitespace():
    with pytest.raises(ValueError, match='Codex'):
        local_chat.settings.get_agent_model_config(value={
            'desktop_provider': 'codex', 'codex_model': 'gpt-6.1-terra --other',
        })


def test_named_app_login_card_reaches_chat(chat):
    chat.send_message('agent_login_qr', {'request_id':'xhs-test','app':'小红书','status':'waiting',
                                       'qr_image':'aW1hZ2U=','expires_at':0,'message':'请扫码'})
    assert chat.events[-1]['app'] == '小红书'
    assert chat.events[-1]['qr_image'] == 'aW1hZ2U='
    count = len(chat.events)
    chat.send_message('agent_login_qr', {'request_id':'bad','app':'Chrome','status':'waiting'})
    assert len(chat.events) == count


async def test_unavailable_mac_model_does_not_start_task(chat, monkeypatch):
    from core import model_channel
    monkeypatch.setattr(local_chat.settings, 'get_settings', lambda: {'cli_requires_mac': True})
    monkeypatch.setattr(local_chat.settings, 'get_agent_model_config', lambda: {'base_url': 'http://127.0.0.1:3458/v1'})
    monkeypatch.setattr(model_channel, 'mac_subscription_ready', AsyncMock(return_value=False))
    chat._handle_user_intent = AsyncMock()
    await chat._run('test', 'openai/gpt-6.1-terra', True)
    chat._handle_user_intent.assert_not_awaited()
    assert chat.events[-1]['error_code'] == 'model_channel_unavailable'
    assert '尚未开始' in chat.events[-1]['answer']


async def test_ready_mac_model_starts_task(chat, monkeypatch):
    from core import model_channel
    monkeypatch.setattr(local_chat.settings, 'get_settings', lambda: {'cli_requires_mac': True})
    monkeypatch.setattr(local_chat.settings, 'get_agent_model_config', lambda: {'base_url': 'http://127.0.0.1:3458/v1'})
    monkeypatch.setattr(model_channel, 'mac_subscription_ready', AsyncMock(return_value=True))
    chat._handle_user_intent = AsyncMock()
    await chat._run('test', 'openai/gpt-6.1-terra', True)
    chat._handle_user_intent.assert_awaited_once()

async def test_outcome_survives_long_answer(chat):
    chat.send_message('agent_result', {'answer': '长' * 3000, 'task_status': 'waiting_for_user'})
    assert chat.events[-1]['task_status'] == 'waiting_for_user'
    await chat.close()


async def test_named_sessions_keep_context_isolated_across_worker_restart(chat, monkeypatch, tmp_path):
    from core import chat_sessions
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path))
    monkeypatch.setattr(local_chat.settings, "get_agent_model_config",
                        lambda: {"model": local_chat.MODEL, "api_key": "test"})
    first, second = chat_sessions.create(), chat_sessions.create()
    received = []

    async def handler(message):
        payload = message["payload"]
        received.append(payload["conversation_context"])
        chat.send_message("agent_result", {"answer": "reply to " + payload["text"]})

    monkeypatch.setattr(chat, "_handle_user_intent", handler)
    for session, text in [(first, "第一条需求"), (second, "独立话题"), (first, "接着说")]:
        assert chat.start(local_chat.ChatInput(
            text=text, request_id=text, conversation_id=session))["ok"]
        await chat._job
    assert received[:2] == ["", ""]
    assert "第一条需求" in received[2] and "reply to 第一条需求" in received[2]
    assert "独立话题" not in received[2]
    assert [row["answer"] for row in chat_sessions.read(second)] == ["独立话题", "reply to 独立话题"]
    chat._requests.clear()  # An accepted request stays deduplicated after a restart.
    assert chat.start(local_chat.ChatInput(
        text="接着说", request_id="接着说", conversation_id=first))["ok"]
    assert len(chat_sessions.read(first)) == 4
    await chat.close()
