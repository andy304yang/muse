"""Regression tests for desktop ownership across cancellation and reconnect.

Physical work is simulated by real worker threads blocked on explicit events.
No test sends OS input, captures the desktop, or uses a live model.
"""
import asyncio
import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from starlette.websockets import WebSocketDisconnect

from core import webrtc_peer as peers
from core import webrtc_signaling as signaling
from core.execution_agent import ExecutionAgent
from core.control_lease import ControlLeaseError


async def settle():
    for _ in range(20):
        await asyncio.sleep(0)


def command(action, **kwargs):
    return {"payload": {"action": action, **kwargs}}


@pytest.fixture
async def make_peer(monkeypatch):
    monkeypatch.setattr(peers, "_desktop_owner", None)
    monkeypatch.setattr(signaling, "_active_peers", {})
    monkeypatch.setattr(signaling, "connection_registry", {})
    monkeypatch.setattr(signaling, "record_device_event", MagicMock())
    monkeypatch.setattr("tools.manual_control.handle_mouse_up", AsyncMock())
    created = []

    def factory(*args, **kwargs):
        pc = MagicMock()
        pc.close = AsyncMock()
        pc.handlers = {}

        def on(name):
            def register(fn):
                pc.handlers[name] = fn
                return fn
            return register

        pc.on = on
        monkeypatch.setattr(peers, "RTCPeerConnection", lambda **kw: pc)
        peer = peers.WebRTCPeerManager({"ice_servers": []})
        peer.send_message = MagicMock()
        peer.start_keepalive = MagicMock()
        peer._check_and_push_proxy_health = AsyncMock()
        created.append(peer)
        return peer

    yield factory
    for peer in reversed(created):
        await peer.close()


def physical_work():
    started, release, finished = asyncio.Event(), threading.Event(), threading.Event()
    loop = asyncio.get_running_loop()

    def work():
        loop.call_soon_threadsafe(started.set)
        release.wait()
        finished.set()

    return work, started, release, finished


async def test_close_retains_desktop_until_real_agent_thread_finishes(make_peer):
    owner, second = make_peer(), make_peer()
    assert owner._claim_desktop()
    work, started, release, finished = physical_work()

    async def tool():
        async with owner.control_lease.agent_action():
            await ExecutionAgent._finish_real_work(asyncio.to_thread(work))

    running = asyncio.create_task(tool())
    owner._execution_task = running
    await started.wait()
    closing = asyncio.create_task(owner.close())
    try:
        await settle()
        await second._handle_control_request(command("takeover"))
        assert second.control_lease.snapshot()["mode"] != "manual"
        assert not closing.done()
        assert not finished.is_set()
        closing.cancel()
        await settle()
        closing.cancel()
        await settle()
        assert not closing.done(), "Cancelling close must not abandon physical work"
        assert not second._claim_desktop()
    finally:
        release.set()
        await asyncio.gather(running, closing, return_exceptions=True)
    assert finished.is_set()
    assert second._claim_desktop()


async def test_cancelled_manual_thread_stays_locked_until_real_finish(make_peer, monkeypatch):
    peer = make_peer()
    await peer._handle_control_request(command("takeover"))
    epoch = peer.control_lease.snapshot()["epoch"]
    work, started, release, finished = physical_work()

    async def move(*args):
        await asyncio.to_thread(work)

    monkeypatch.setattr("tools.manual_control.handle_mouse_move", move)
    manual = asyncio.create_task(peer._handle_manual_control(command("mouse_move", epoch=epoch, dx=1)))
    await started.wait()
    manual.cancel()
    resuming = asyncio.create_task(peer._handle_control_request(command("resume")))
    try:
        await settle()
        manual.cancel()
        await settle()
        assert not manual.done()
        assert not resuming.done()
        assert peer.control_lease.snapshot()["mode"] != "agent"
    finally:
        release.set()
        await asyncio.gather(manual, resuming, return_exceptions=True)
    assert finished.is_set()
    assert peer.control_lease.snapshot()["mode"] == "agent"


async def test_second_phone_cannot_claim_during_manual_release_drain(make_peer, monkeypatch):
    owner, second = make_peer(), make_peer()
    await owner._handle_control_request(command("takeover"))
    work, started, release, _ = physical_work()
    monkeypatch.setattr("tools.manual_control.handle_mouse_move", lambda *args: asyncio.to_thread(work))
    manual = asyncio.create_task(owner._handle_manual_control(command("mouse_move", epoch=owner.control_lease.snapshot()["epoch"])))
    await started.wait()
    resuming = asyncio.create_task(owner._handle_control_request(command("resume")))
    try:
        await settle()
        await second._handle_control_request(command("takeover"))
        assert second.control_lease.snapshot()["mode"] != "manual"
        assert not resuming.done()
    finally:
        release.set()
        await asyncio.gather(manual, resuming, return_exceptions=True)


async def test_disconnect_while_resume_drains_never_emits_agent_ack(make_peer, monkeypatch):
    peer = make_peer()
    await peer._handle_control_request(command("takeover"))
    work, started, release, _ = physical_work()
    monkeypatch.setattr("tools.manual_control.handle_mouse_move", lambda *args: asyncio.to_thread(work))
    manual = asyncio.create_task(peer._handle_manual_control(command("mouse_move", epoch=peer.control_lease.snapshot()["epoch"])))
    await started.wait()
    resume = asyncio.create_task(peer._handle_control_request(command("resume")))
    await settle()
    disconnect = asyncio.create_task(peer._handle_transport_disconnect())
    await settle()
    peer.send_message.reset_mock()
    release.set()
    await asyncio.gather(manual, resume, disconnect)
    assert peer.control_lease.snapshot()["mode"] == "waiting_for_human"
    assert not any(c.args[0] == "control_state" and c.args[1]["mode"] == "agent" for c in peer.send_message.call_args_list)


async def test_close_waits_for_cancelled_execution_cleanup(make_peer):
    peer, second = make_peer(), make_peer()
    assert peer._claim_desktop()
    started, cleaning, finish = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def execution():
        try:
            started.set()
            await asyncio.Event().wait()
        finally:
            cleaning.set()
            await finish.wait()

    running = asyncio.create_task(execution())
    peer._execution_task = running
    await started.wait()
    closing = asyncio.create_task(peer.close())
    try:
        await cleaning.wait()
        await settle()
        assert not closing.done()
        assert not second._claim_desktop()
    finally:
        finish.set()
        await asyncio.gather(closing, running, return_exceptions=True)


def channel():
    result = SimpleNamespace(label="contop", readyState="open", handlers={})

    def on(name):
        def register(fn):
            result.handlers[name] = fn
            return fn
        return register

    result.on = on
    return result


async def test_stale_channel_close_does_not_disconnect_replacement(make_peer):
    peer = make_peer()
    first, second = channel(), channel()
    peer._pc.handlers["datachannel"](first)
    peer._pc.handlers["datachannel"](second)
    first.handlers["close"]()
    await settle()
    assert peer._data_channel is second
    assert not peer._offline
    peer._pc.close.assert_not_awaited()


async def test_data_channel_close_callback_does_not_recursively_close_pc(make_peer):
    peer = make_peer()
    dc = channel()
    peer._pc.handlers["datachannel"](dc)

    async def close_pc():
        dc.handlers["close"]()

    peer._pc.close.side_effect = close_pc
    dc.handlers["close"]()
    task = peer._disconnect_cleanup_task
    await task
    await settle()
    assert peer._disconnect_cleanup_task is task
    peer._pc.close.assert_awaited_once()


async def test_reconnect_during_session_restore_uses_adopted_agent_and_transport(make_peer):
    old, new = make_peer(), make_peer()
    restoring, restore_finish, running, finish = (asyncio.Event() for _ in range(4))
    calls = []
    agent = MagicMock()
    agent._send_message_fn = old.send_message
    agent.rebind_transport.side_effect = lambda fn: setattr(agent, "_send_message_fn", fn)

    async def restore(session_id):
        restoring.set()
        await restore_finish.wait()

    async def run(**kwargs):
        calls.append(kwargs["send_message_fn"])
        running.set()
        await finish.wait()

    agent.restore_session = restore
    agent.run_intent = run
    old._execution_agent = agent
    old._pending_adk_session_id = "previous"
    task = asyncio.create_task(old._handle_user_intent({"payload": {"text": "continue"}}))
    await restoring.wait()
    await old._handle_transport_disconnect()
    transfer = old.detach_execution()
    new.adopt_execution(*transfer)
    await old.close()
    try:
        restore_finish.set()
        await settle()
        assert running.is_set(), "Transfer must not replace the restoring agent with None"
        assert calls == [new.send_message]
        assert old._execution_task is None
        assert new._execution_task is task
    finally:
        finish.set()
        await asyncio.gather(task, return_exceptions=True)


def websocket(token):
    ws = MagicMock()
    ws.query_params = {"token": token}
    ws.client = None
    ws.accept = AsyncMock()
    ws.close = AsyncMock()
    ws.receive_json = AsyncMock(side_effect=WebSocketDisconnect(1000))
    return ws


async def test_concurrent_same_token_reconnect_is_serial_and_keeps_live_lease(make_peer, monkeypatch):
    old = make_peer()
    assert old._claim_desktop()
    live = asyncio.create_task(asyncio.Event().wait())
    old._execution_task = live
    old._execution_agent = MagicMock()
    original_lease = old.control_lease
    token = SimpleNamespace(stun_config={}, connection_type="permanent", device_id="test", device_name="phone")
    monkeypatch.setattr(signaling, "validate_token", AsyncMock(return_value=token))
    created = []

    def create(**kwargs):
        peer = make_peer()
        created.append(peer)
        return peer

    monkeypatch.setattr(signaling, "WebRTCPeerManager", create)
    signaling._active_peers["same"] = old
    draining, finish = asyncio.Event(), asyncio.Event()

    async def close_pc():
        draining.set()
        await finish.wait()

    old._pc.close.side_effect = close_pc
    first = asyncio.create_task(signaling.signaling_websocket(websocket("same")))
    await draining.wait()
    second = asyncio.create_task(signaling.signaling_websocket(websocket("same")))
    try:
        await settle()
        assert not created, "Second reconnect must wait for the first transfer's drain"
        assert signaling._active_peers["same"] is old
    finally:
        finish.set()
        await asyncio.gather(first, second)
    current = signaling._active_peers["same"]
    assert len(created) == 2
    assert current is created[-1]
    assert current.control_lease is original_lease
    assert current._execution_task is live
    assert not live.done()
    assert peers._desktop_owner() is current


async def test_orphaned_tool_still_reserves_desktop_without_runner_task(make_peer):
    owner, second = make_peer(), make_peer()
    assert owner._claim_desktop()
    async with owner.control_lease.agent_action():
        assert not owner._has_running_execution()
        assert not second._claim_desktop()
        await owner._handle_user_intent({"payload": {"text": "new task"}})
        assert owner._execution_agent is None


async def test_disconnect_revokes_pending_takeover_before_ack(make_peer):
    peer = make_peer()
    assert peer._claim_desktop()
    async with peer.control_lease.agent_action():
        takeover = asyncio.create_task(peer._handle_control_request(command("takeover")))
        await settle()
        await peer._handle_transport_disconnect()
        with pytest.raises(ControlLeaseError):
            await takeover
        assert peer.control_lease.snapshot()["mode"] == "waiting_for_human"
        assert not any(c.args[0] == "control_state" and c.args[1]["mode"] == "manual" for c in peer.send_message.call_args_list)


async def test_close_drains_cancelled_physical_mouse_release(make_peer, monkeypatch):
    peer, second = make_peer(), make_peer()
    await peer._handle_control_request(command("takeover"))
    peer._mouse_held = True
    work, started, release, finished = physical_work()
    monkeypatch.setattr("tools.manual_control.handle_mouse_up", lambda: asyncio.to_thread(work))
    closing = asyncio.create_task(peer.close())
    try:
        await started.wait()
        closing.cancel()
        await settle()
        closing.cancel()
        await settle()
        assert not closing.done()
        assert not second._claim_desktop()
        assert not finished.is_set()
    finally:
        release.set()
        await asyncio.gather(closing, return_exceptions=True)
    assert finished.is_set()
    assert not peer._mouse_held
    assert second._claim_desktop()


async def test_failed_mouse_release_never_resumes_agent_or_gives_desktop_away(make_peer, monkeypatch):
    peer, second = make_peer(), make_peer()
    await peer._handle_control_request(command("takeover"))
    peer._mouse_held = True
    monkeypatch.setattr("tools.manual_control.handle_mouse_up", AsyncMock(side_effect=RuntimeError("OS input unavailable")))
    with pytest.raises(RuntimeError, match="OS input unavailable"):
        await peer._handle_control_request(command("resume"))
    assert peer._mouse_held
    assert peer.control_lease.snapshot()["mode"] == "waiting_for_human"
    assert not second._claim_desktop()
    monkeypatch.setattr("tools.manual_control.handle_mouse_up", AsyncMock())


async def test_revocation_waits_for_reconnect_and_closes_adopted_execution(make_peer, monkeypatch):
    old = make_peer()
    assert old._claim_desktop()
    live = asyncio.create_task(asyncio.Event().wait())
    old._execution_task = live
    old._execution_agent = MagicMock()
    token = SimpleNamespace(stun_config={}, connection_type="permanent", device_id="test", device_name="phone")
    monkeypatch.setattr(signaling, "validate_token", AsyncMock(return_value=token))
    monkeypatch.setattr(signaling, "WebRTCPeerManager", make_peer)
    signaling._active_peers["same"] = old
    draining, finish = asyncio.Event(), asyncio.Event()

    async def close_pc():
        draining.set()
        await finish.wait()

    old._pc.close.side_effect = close_pc
    reconnect = asyncio.create_task(signaling.signaling_websocket(websocket("same")))
    await draining.wait()
    revoke = asyncio.create_task(signaling.force_close_session("same"))
    await settle()
    assert not revoke.done()
    finish.set()
    await asyncio.gather(reconnect, revoke)
    assert "same" not in signaling._active_peers
    assert "same" not in signaling.connection_registry
    assert live.cancelled()


async def test_reconnect_revalidates_token_after_waiting_for_session_lock(make_peer, monkeypatch):
    valid = [True]
    token = SimpleNamespace(stun_config={}, connection_type="permanent")
    monkeypatch.setattr(signaling, "validate_token", AsyncMock(side_effect=lambda _: token if valid[0] else None))
    create = MagicMock(side_effect=make_peer)
    monkeypatch.setattr(signaling, "WebRTCPeerManager", create)
    ws = websocket("same")
    async with signaling._session_lock("same"):
        reconnect = asyncio.create_task(signaling.signaling_websocket(ws))
        await settle()
        ws.accept.assert_awaited_once()
        valid[0] = False
    await reconnect
    ws.close.assert_awaited_once_with(code=4001)
    create.assert_not_called()


async def test_idle_phone_reconnect_cannot_steal_closing_owners_desktop(make_peer):
    owner, old_idle, new_idle = make_peer(), make_peer(), make_peer()
    assert owner._claim_desktop()
    async with owner.control_lease.agent_action():
        closing = asyncio.create_task(owner.close())
        await settle()
        assert owner.is_closed and not closing.done()
        new_idle.adopt_execution(*old_idle.detach_execution())
        assert peers._desktop_owner() is owner
        await new_idle._handle_control_request(command("takeover"))
        assert new_idle.control_lease.snapshot()["mode"] != "manual"
    await closing
    assert new_idle._claim_desktop()
