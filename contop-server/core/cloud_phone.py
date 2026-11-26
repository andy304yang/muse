"""Revocable phone-only access to this account's cloud worker.

Provisioning requires the existing worker administrator credential. Phones receive
a separate scoped credential; public WebSockets never expose arbitrary HTTP paths.
"""
import asyncio
import hashlib
import json
import os
import re
import secrets
import time
from types import SimpleNamespace

import anyio
import httpx
from fastapi import HTTPException, Request, WebSocket, WebSocketDisconnect
from core.paths import data_dir
from core.mobile_cloud import MobileCloudDesktop
from core.mobile_cloud_chat import MobileCloudChat


def registry():
    path = data_dir() / 'cloud-phones.json'
    try:
        value = json.loads(path.read_text())
        return value if isinstance(value, dict) else {}
    except FileNotFoundError:
        return {}


def save_registry(value):
    path = data_dir() / 'cloud-phones.json'
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as stream:
        json.dump(value, stream)
    os.replace(temporary, path)


def credential_valid(token):
    if not isinstance(token, str) or not re.fullmatch(r'[a-f0-9]{64}', token):
        return False
    row = registry().get(hashlib.sha256(token.encode()).hexdigest(), {})
    return row.get('expires_at', 0) > time.time()


def issue_credential(device):
    if not isinstance(device, str) or not re.fullmatch(r'[a-zA-Z0-9-]{16,80}', device):
        raise HTTPException(400, 'Invalid phone identity')
    rows = {key: row for key, row in registry().items()
            if row['expires_at'] > time.time() and row['device'] != device}
    if len(rows) >= 16:
        raise HTTPException(409, 'Phone limit reached')
    token = secrets.token_hex(32)
    expires_at = int(time.time()) + 180 * 86400
    rows[hashlib.sha256(token.encode()).hexdigest()] = {'device': device, 'expires_at': expires_at}
    save_registry(rows)
    return {'token': token, 'expires_at': expires_at}


def attach_phone_routes(app):
    @app.post('/api/cloud-worker/phone-access')
    async def provision(request: Request):
        # Protected by cloud_worker.worker_auth, never routed from the public WS.
        body = await request.json()
        return {'ok': True, **issue_credential(body.get('device_id'))}

    @app.websocket('/ws/cloud')
    async def phone(websocket: WebSocket):
        await websocket.accept()
        token = None
        desktop = chat = sender = None
        peer = None
        try:
            raw = await asyncio.wait_for(websocket.receive_text(), 8)
            if len(raw) > 1024:
                await websocket.close(code=1008)
                return
            auth = json.loads(raw)
            token = auth.get('token') if isinstance(auth, dict) and auth.get('type') == 'auth' else None
            if not credential_valid(token):
                await websocket.close(code=1008)
                return
            queue = asyncio.Queue(maxsize=64)

            def send_raw(value):
                queue.put_nowait(value)

            def send(kind, payload):
                send_raw(json.dumps({'type': kind, 'id': secrets.token_hex(8), 'payload': payload}))

            async def flush():
                while True:
                    await websocket.send_text(await queue.get())

            def completed(task):
                if not task.cancelled():
                    task.exception()  # Consume bounded bridge errors; never log payloads.

            peer = SimpleNamespace(connection_type='permanent', _closed=False, _offline=False,
                _data_channel=SimpleNamespace(readyState='open', bufferedAmount=0, send=send_raw),
                send_message=send, _on_tool_call_task_done=completed)
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url='http://127.0.0.1:8875',
                    headers={'Authorization': 'Bearer ' + os.environ['JERRY_CLOUD_TOKEN']},
                    trust_env=False) as client:
                async def local_forward(method, path, body=None):
                    response = await client.request(method, '/' + path, json=body)
                    return response.status_code, response.json()
                desktop = MobileCloudDesktop(peer, local_forward)
                chat = MobileCloudChat(peer, local_forward)
                sender = asyncio.create_task(flush())
                send('cloud_ready', {})
                window, count = time.monotonic(), 0
                last_workspace = -10.0
                while True:
                    raw = await asyncio.wait_for(websocket.receive_text(), 45)
                    if not credential_valid(token):
                        await websocket.close(code=1008)
                        break
                    if len(raw) > 40000:
                        await websocket.close(code=1009)
                        break
                    if time.monotonic() - window > 1:
                        window, count = time.monotonic(), 0
                    count += 1
                    if count > 40:
                        # A transient burst is not revoked authentication. The
                        # phone retains its credential and reconnects with backoff.
                        await websocket.close(code=1013)
                        break
                    message = json.loads(raw)
                    if not isinstance(message, dict) or not isinstance(message.get('payload', {}), dict):
                        continue
                    kind, payload = message.get('type'), message.get('payload', {})
                    if kind == 'ping':
                        send('pong', {})
                    elif kind in {'cloud_desktop_frame_request', 'cloud_desktop_control', 'cloud_desktop_input'}:
                        desktop.handle(kind, payload)
                    elif kind == 'inbox_request':
                        from core.mobile_inbox import handle_inbox
                        handle_inbox(peer, payload)
                    elif kind == 'cloud_chat_request':
                        chat.handle(payload)
                    elif kind == 'demonstrations_request':
                        from core.demonstrations import phone_catalog, run
                        from fastapi import HTTPException
                        error = ""
                        if payload.get("action") == "run":
                            try:
                                await run(str(payload.get("id", "")))
                            except HTTPException as exc:
                                error = str(exc.detail)
                        send("demonstrations_snapshot", {**phone_catalog(), "error": error})
                    elif kind == 'workspace_request':
                        if time.monotonic() - last_workspace < 1:
                            continue
                        last_workspace = time.monotonic()
                        try:
                            from core.mobile_workspace import workspace_snapshot
                            catalog = await asyncio.to_thread(workspace_snapshot)
                            send('workspace_snapshot', catalog)
                        except Exception:
                            send('workspace_snapshot', {'connections': [], 'skills': [], 'error': '云端连接列表暂不可用，请刷新重试。'})
                    elif kind == 'cloud_device_request':
                        send('cloud_device_snapshot', {'state': 'ready', 'name': '我的云电脑',
                            'message': '已直接连接云电脑，Mac 关机也可使用。'})
                    elif kind == 'cloud_access_revoke':
                        rows = registry()
                        rows.pop(hashlib.sha256(token.encode()).hexdigest(), None)
                        save_registry(rows)
                        await websocket.close(code=1000)
                        break
                # Keep the local client alive until lease release completes.
                peer._closed = True
                if desktop:
                    await desktop.close()
                    desktop = None
        except (WebSocketDisconnect, TimeoutError, ValueError, RuntimeError, asyncio.QueueFull):
            pass
        finally:
            with anyio.CancelScope(shield=True):
                if peer:
                    peer._closed = True
                if desktop:
                    # A broken socket still fences manual input through the worker watchdog.
                    # Use a fresh local client because the context above may have exited.
                    for task in desktop.tasks:
                        task.cancel()
                    await asyncio.gather(*desktop.tasks, return_exceptions=True)
                    try:
                        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                base_url='http://127.0.0.1:8875',
                                headers={'Authorization': 'Bearer ' + os.environ['JERRY_CLOUD_TOKEN']}) as cleanup:
                            await cleanup.post('/api/cloud-worker/control',
                                json={'owner': desktop.owner, 'action': 'release'})
                    except Exception:
                        pass
                if chat:
                    # Sending launches a worker-owned task; it survives this socket.
                    await asyncio.gather(*chat.tasks, return_exceptions=True)
                if sender:
                    sender.cancel()
                    await asyncio.gather(sender, return_exceptions=True)
                try:
                    await websocket.close()
                except RuntimeError:
                    pass
