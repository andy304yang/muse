"""Real local ICE/DTLS/SCTP; replace only physical capture/input, no credentials."""
import asyncio
import json
from unittest.mock import AsyncMock, patch

from aiortc import RTCConfiguration, RTCPeerConnection, RTCSessionDescription

from core.webrtc_peer import WebRTCPeerManager


async def test_real_datachannel_takeover_drag_release():
    phone = RTCPeerConnection(RTCConfiguration(iceServers=[]))
    channel = phone.createDataChannel("contop")
    host = WebRTCPeerManager({"ice_servers": []})
    opened, pressed, released = asyncio.Event(), asyncio.Event(), asyncio.Event()
    messages = asyncio.Queue()

    @channel.on("open")
    def on_open():
        opened.set()

    @channel.on("message")
    def on_message(raw):
        messages.put_nowait(json.loads(raw))

    def send(kind, payload):
        channel.send(json.dumps({"type": kind, "payload": payload}))

    async def until(kind, mode=None):
        async with asyncio.timeout(10):
            while True:
                value = await messages.get()
                if value["type"] == kind and (mode is None or value["payload"].get("mode") == mode):
                    return value["payload"]

    async def mouse_down():
        pressed.set()

    async def mouse_up():
        released.set()

    try:
        # This test proves the transport and ownership protocol, not screen capture.
        with patch("core.webrtc_peer.ScreenCaptureTrack", side_effect=RuntimeError("capture intentionally disabled in test")), \
             patch("core.webrtc_peer.WebRTCPeerManager._check_and_push_proxy_health", new_callable=AsyncMock), \
             patch("tools.manual_control.handle_mouse_down", side_effect=mouse_down), \
             patch("tools.manual_control.handle_mouse_up", side_effect=mouse_up):
            await phone.setLocalDescription(await phone.createOffer())
            answer = await host.handle_offer(phone.localDescription.sdp)
            await phone.setRemoteDescription(RTCSessionDescription(sdp=answer["sdp"], type="answer"))
            await asyncio.wait_for(opened.wait(), 10)
            send("control_request", {"action": "takeover", "reason": "manual integration test"})
            state = await until("control_state", "manual")
            send("manual_control", {"action": "mouse_down", "epoch": state["epoch"]})
            await asyncio.wait_for(pressed.wait(), 5)
            send("control_request", {"action": "release"})
            await asyncio.wait_for(released.wait(), 5)
            await until("control_state", "agent")
            send("manual_control", {"action": "mouse_down", "epoch": state["epoch"]})
            assert (await until("manual_control_result"))["status"] == "rejected"
    finally:
        await host.close()
        await phone.close()
