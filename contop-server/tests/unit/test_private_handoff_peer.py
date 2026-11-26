"""No real input: assert handoff, epoch, disconnect and same-session invariants."""
import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from core.webrtc_peer import WebRTCPeerManager


@pytest.fixture
def peer():
    with patch("core.webrtc_peer.RTCPeerConnection") as pc:
        pc.return_value = MagicMock()
        pc.return_value.close = AsyncMock()
        result = WebRTCPeerManager({"ice_servers": []})
        result.send_message = MagicMock()
        return result


def command(action, **kwargs):
    return {"payload": {"action": action, **kwargs}}


async def test_no_input_without_ack_and_current_epoch(peer):
    with patch("tools.manual_control.handle_mouse_down", new_callable=AsyncMock) as down:
        await peer._handle_manual_control(command("mouse_down", epoch=0))
        down.assert_not_awaited()
        await peer._handle_control_request(command("takeover"))
        epoch = peer.control_lease.snapshot()["epoch"]
        await peer._handle_manual_control(command("mouse_down", epoch=epoch - 1))
        down.assert_not_awaited()
        await peer._handle_manual_control(command("mouse_down", epoch=epoch))
        down.assert_awaited_once()
    with patch("tools.manual_control.handle_mouse_up", new_callable=AsyncMock):
        await peer.close()


async def test_takeover_ack_waits_for_inflight_agent_tool(peer):
    entered, finish = asyncio.Event(), asyncio.Event()

    async def tool():
        async with peer.control_lease.agent_action():
            entered.set()
            await finish.wait()

    work = asyncio.create_task(tool())
    await entered.wait()
    takeover = asyncio.create_task(peer._handle_control_request(command("takeover")))
    await asyncio.sleep(0)
    assert peer.control_lease.snapshot()["mode"] == "pausing"
    assert not takeover.done()
    finish.set()
    await asyncio.gather(work, takeover)
    assert peer.control_lease.snapshot()["mode"] == "manual"
    await peer.close()


async def test_release_drops_queued_move_and_drains_real_input(peer):
    await peer._handle_control_request(command("takeover"))
    epoch = peer.control_lease.snapshot()["epoch"]
    entered, finish = asyncio.Event(), asyncio.Event()

    async def held_move(*args):
        entered.set()
        await finish.wait()

    with patch("tools.manual_control.handle_mouse_move", side_effect=held_move) as move:
        first = asyncio.create_task(peer._handle_manual_control(command("mouse_move", epoch=epoch, dx=1, dy=0)))
        await entered.wait()
        stale = asyncio.create_task(peer._handle_manual_control(command("mouse_move", epoch=epoch, dx=99, dy=0)))
        release = asyncio.create_task(peer._handle_control_request(command("resume")))
        await asyncio.sleep(0)
        assert not release.done()
        assert peer.control_lease.snapshot()["mode"] != "agent"
        finish.set()
        await asyncio.gather(first, stale, release)
        assert move.call_count == 1
        assert peer.control_lease.snapshot()["mode"] == "agent"
    await peer.close()


async def test_disconnect_releases_drag_but_preserves_task(peer):
    running = asyncio.create_task(asyncio.Event().wait())
    peer._execution_task = running
    await peer._handle_control_request(command("takeover"))
    peer._mouse_held = True
    with patch("tools.manual_control.handle_mouse_up", new_callable=AsyncMock) as up:
        await peer._handle_transport_disconnect()
        up.assert_awaited_once()
        assert not running.done()
        assert peer.control_lease.snapshot()["mode"] == "waiting_for_human"
        assert not peer._mouse_held
    await peer.close()
    await asyncio.gather(running, return_exceptions=True)


async def test_reconnect_preserves_lease_and_completed_result(peer):
    peer._message_queue.append(("agent_result", {"answer": "done"}))
    peer._execution_agent = MagicMock()
    old_lease = peer.control_lease
    transfer = peer.detach_execution()
    await peer.close()
    with patch("core.webrtc_peer.RTCPeerConnection") as pc:
        pc.return_value = MagicMock()
        pc.return_value.close = AsyncMock()
        new = WebRTCPeerManager({"ice_servers": []})
        new.adopt_execution(*transfer)
        assert new.control_lease is old_lease
        assert ("agent_result", {"answer": "done"}) in new._message_queue
        assert new._execution_agent is transfer[0]
        await new.close()


async def test_second_phone_cannot_take_control(peer):
    await peer._handle_control_request(command("takeover"))
    with patch("core.webrtc_peer.RTCPeerConnection") as pc:
        pc.return_value = MagicMock()
        pc.return_value.close = AsyncMock()
        second = WebRTCPeerManager({"ice_servers": []})
        second.send_message = MagicMock()
        await second._handle_control_request(command("takeover"))
        assert second.control_lease.snapshot()["mode"] == "agent"
        second.send_message.assert_called_with("control_error", {"message": "另一台设备正在使用这台电脑。"})
        await second.close()
    await peer.close()


async def test_no_infinite_flush_when_channel_not_ready(peer):
    peer._message_queue.append(("agent_result", {"answer": "done"}))
    peer._data_channel = MagicMock(readyState="connecting")
    peer._flush_message_queue()
    assert len(peer._message_queue) == 1
    await peer.close()


async def test_turn_credentials_are_not_dropped():
    with patch("core.webrtc_peer.RTCPeerConnection") as pc:
        pc.return_value = MagicMock()
        pc.return_value.close = AsyncMock()
        instance = WebRTCPeerManager({"ice_servers": [{"urls": "turn:relay.invalid:3478", "username": "test", "credential": "dummy"}]})
        server = pc.call_args.kwargs["configuration"].iceServers[0]
        assert server.username == "test" and server.credential == "dummy"
        await instance.close()
