"""Paired-phone cloud desktop bridge. No credentials/URLs leave the host."""
import asyncio
import json
import time
import uuid
from core.cloud_gateway import forward


class MobileCloudDesktop:
    def __init__(self, peer, forward_request=None):
        self.peer = peer
        self.forward_request = forward_request
        self.owner = 'phone-' + uuid.uuid4().hex
        self.closed = False
        self.tasks = set()
        self.lock = asyncio.Lock()
        self.frame_pending = False
        self.last_frame = 0
        self.claimed = False

    def send(self, kind, payload):
        channel = self.peer._data_channel
        if (not self.closed and not self.peer._closed and not self.peer._offline
                and channel is not None and channel.readyState == 'open'):
            try:
                channel.send(json.dumps({"type": kind, "id": str(uuid.uuid4()), "payload": payload}))
            except Exception:
                pass  # Ephemeral frames/ACKs must never enter the reconnect queue.

    def handle(self, kind, payload):
        if self.closed or self.peer.connection_type != 'permanent' or len(self.tasks) >= 8:
            return
        request_id = payload.get('request_id')
        if not isinstance(request_id, str) or len(request_id) > 100:
            return
        if kind == 'cloud_desktop_frame_request':
            if self.frame_pending or time.monotonic() - self.last_frame < .12:
                return
            self.frame_pending = True
            self.last_frame = time.monotonic()
            task = asyncio.create_task(self.frame(request_id))
        else:
            task = asyncio.create_task(self.command(kind, payload, request_id))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        task.add_done_callback(self.peer._on_tool_call_task_done)

    async def frame(self, request_id):
        try:
            code, result = await (self.forward_request or forward)('GET', 'api/cloud-worker/frame')
            image = result.get('jpeg', '')
            if code != 200 or not isinstance(image, str) or not 0 < len(image) <= 500000:
                raise ValueError()
            channel = self.peer._data_channel
            if channel is None or getattr(channel, 'bufferedAmount', 0) > 200000:
                return
            chunks = [image[i:i+24000] for i in range(0, len(image), 24000)]
            for index, chunk in enumerate(chunks):
                self.send('cloud_desktop_frame', {'request_id': request_id, 'index': index,
                    'total': len(chunks), 'jpeg': chunk, 'width': result['width'], 'height': result['height'],
                    'control': result.get('control', {}), 'pointer': result.get('pointer'), 'editable': result.get('editable', False)})
        except Exception:
            self.send('cloud_desktop_frame', {'request_id': request_id, 'error': '云桌面画面暂不可用，请重试。'})
        finally:
            self.frame_pending = False

    async def command(self, kind, payload, request_id):
        async with self.lock:
            if self.closed:
                return
            action = payload.get('action')
            try:
                if kind == 'cloud_desktop_control':
                    if action not in {'power', 'shutdown', 'takeover', 'switch', 'release', 'resume', 'heartbeat'}:
                        raise ValueError()
                    if action in ('takeover', 'switch'):
                        self.claimed = True  # Also release after an uncertain/late ACK.
                    if action == 'power':
                        code, result = await (self.forward_request or forward)('GET', 'api/cloud-worker/power')
                    elif action == 'shutdown':
                        code, result = await (self.forward_request or forward)('POST', 'api/cloud-worker/shutdown',
                            {'confirmed': payload.get('confirmed') is True, 'boot_id': payload.get('boot_id')})
                        if code == 200 and result.get('ok'):
                            self.claimed = False
                    else:
                        code, result = await (self.forward_request or forward)('POST', 'api/cloud-worker/control', {'owner': self.owner, 'action': action})
                    if code == 200 and result.get('ok') and action in ('release', 'resume'):
                        self.claimed = False
                else:
                    if not self.claimed:
                        raise ValueError()
                    body = {k: payload[k] for k in ('action', 'epoch', 'x', 'y', 'direction', 'key', 'text') if k in payload}
                    code, result = await (self.forward_request or forward)('POST', 'api/cloud-worker/input', {**body, 'owner': self.owner})
                ok = code == 200 and result.get('ok') is True
                self.send('cloud_desktop_result', {'request_id': request_id, 'action': action, 'ok': ok,
                    'control': result.get('control'), 'boot_id': result.get('boot_id'), 'state': result.get('state'),
                    'error': '' if ok else (result.get('detail') if action in {'power', 'shutdown'} else '云端操作未确认，可能已在另一端接管。请重试。')})
            except Exception:
                self.send('cloud_desktop_result', {'request_id': request_id, 'action': action, 'ok': False,
                    'error': '云电脑暂未响应，请重试。'})

    async def close(self):
        self.closed = True
        await asyncio.gather(*tuple(self.tasks), return_exceptions=True)
        if self.claimed:
            try:
                await (self.forward_request or forward)('POST', 'api/cloud-worker/control', {'action': 'release', 'owner': self.owner})
            except Exception:
                pass  # Worker watchdog fences input independently after 12 seconds.
            self.claimed = False
