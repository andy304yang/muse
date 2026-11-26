"""Private desktop-to-cloud bridge. Cloud failure must never execute locally.

The installed account's cloud.json binds one dedicated worker. This is not a
public allocator: new accounts need their own worker binding and credentials.
"""
import json
import re
import asyncio
import hashlib
from collections import OrderedDict
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from core.paths import data_dir

router = APIRouter(prefix="/api/cloud")
_tunnel_lock = asyncio.Lock()
_tunnel_retry_after = 0.0


async def ensure_tunnel(config):
    """Connect this account's provisioned worker using its existing SSH identity."""
    global _tunnel_retry_after
    if not config.get("ssh_host"):
        return
    async with _tunnel_lock:
        if time.monotonic() < _tunnel_retry_after:
            raise HTTPException(503, '云电脑连接正在重试。')
        port = urlsplit(config["endpoint"]).port
        try:
            reader, writer = await asyncio.wait_for(asyncio.open_connection("127.0.0.1", port), 0.5)
            writer.close()
            await writer.wait_closed()
            return
        except (OSError, TimeoutError):
            if config.get("ssh_tunnel_managed") is True:
                raise HTTPException(503, "云电脑连接正在由系统服务重连。") from None
        process = await asyncio.create_subprocess_exec("ssh", "-i", config["ssh_key"],
            "-o", "BatchMode=yes", "-o", "ConnectTimeout=2", "-o", "ExitOnForwardFailure=yes",
            "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=2", "-f", "-N",
            "-L", f"127.0.0.1:{port}:127.0.0.1:{int(config['worker_port'])}",
            "-L", f"127.0.0.1:{int(config['viewer_port'])}:127.0.0.1:6082",
            f"{config['ssh_user']}@{config['ssh_host']}",
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        try:
            code = await asyncio.wait_for(process.wait(), 4)
        except (TimeoutError, asyncio.CancelledError) as error:
            if process.returncode is None:
                process.kill()
            await process.wait()
            _tunnel_retry_after = time.monotonic() + 5
            if isinstance(error, TimeoutError):
                raise HTTPException(503, '云电脑连接正在重试。') from None
            raise
        if code != 0:
            _tunnel_retry_after = time.monotonic() + 5
            raise HTTPException(503, '云电脑连接正在重试。')


def configuration():
    try:
        value = json.loads((data_dir() / "cloud.json").read_text())
        url = urlsplit(value["endpoint"])
        if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or url.path not in ("", "/") or url.username or url.query or url.fragment:
            raise ValueError("Expected an SSH loopback endpoint")
        if len(value.get("token", "")) < 32:
            raise ValueError("Missing worker credential")
        return value
    except PermissionError:
        raise HTTPException(503, "本机 jerry 无法读取云连接配置。请从固定应用目录重新启动 jerry；这不表示云服务器已关机。") from None
    except (OSError, ValueError, KeyError, TypeError):
        raise HTTPException(503, "云电脑尚未分配，请配置此账号的独立云电脑。不会改为本地执行。")


def permitted(method, path):
    if path == 'api/demonstrations':
        return method == 'GET'
    if path in {'api/demonstrations/record', 'api/demonstrations/import', 'api/demonstrations/desktop'} or re.fullmatch(r'api/demonstrations/[a-f0-9]{32}/(finish|save|run)', path):
        return method == 'POST'
    if path in {'api/inbox/list', 'api/inbox/detail', 'api/inbox/read'}:
        return method == 'POST'
    if path == 'api/reports':
        return method == 'POST'
    if path == 'api/schedules':
        return method in {'GET', 'POST'}
    if re.fullmatch(r'api/schedules/[a-f0-9]{32}/(update|toggle|delete|run)', path):
        return method == 'POST'
    if re.fullmatch(r'api/schedules/runs/[a-f0-9]{32}', path):
        return method == 'GET'
    if re.fullmatch(r'api/schedules/runs/[a-f0-9]{32}/(read|stop)', path):
        return method == 'POST'
    if path in {'api/cloud-worker/control', 'api/cloud-worker/input', 'api/cloud-worker/desktop-view', 'api/cloud-worker/phone-access', 'api/cloud-worker/shutdown'}:
        return method == 'POST'
    if path in {'api/cloud-worker/frame', 'api/cloud-worker/power'}:
        return method == 'GET'
    if path == "api/cloud-worker/status":
        return method == "GET"
    if path == "api/local-chat/sessions":
        return method in {"GET", "POST"}
    if re.fullmatch(r"api/local-chat/sessions/[a-f0-9]{32}", path):
        return method == "GET"
    if path.startswith("api/local-chat/") and path.count("/") == 2:
        return (method, path.rsplit("/", 1)[-1]) in {
            ("GET", "status"), ("POST", "send"), ("POST", "stop"),
            ("POST", "model-config"), ("POST", "confirm"), ("POST", "resume"), ("POST", "takeover"), ("POST", "heartbeat")}
    if re.fullmatch(r"api/connections/[a-z0-9-]+/qr/[a-zA-Z0-9_-]+", path):
        return method == "GET"
    if path == "api/connections":
        return method == "GET"
    if path == "api/custom-connections":
        return method in {"GET", "POST"}
    # Credentials stay with their environment; cloud has no Mac Keychain.
    return False


async def forward(method, path, body=None):
    if not permitted(method, path):
        raise HTTPException(403, "此云端操作不可用。iPhone 镜像仅支持本地。")
    config = configuration()
    try:
        await ensure_tunnel(config)
        async with httpx.AsyncClient(timeout=45 if path == 'api/demonstrations/import' else 40 if path in {'api/cloud-worker/power', 'api/cloud-worker/shutdown'} else 4, trust_env=False) as client:
            response = await client.request(method, config["endpoint"].rstrip("/") + "/" + path,
                headers={"Authorization": "Bearer " + config["token"]}, json=body if method == "POST" else None)
        return response.status_code, response.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(503, "云电脑暂未连接。云端任务可能仍在执行，请恢复连接后查看；不会转到本地。")


@router.post("/allocate")
async def allocate():
    config = configuration()
    # A reachable relay process is not proof that the Windows desktop is on.
    state = {}
    service_online = False
    try:
        async with asyncio.timeout(5):
            code, state = await forward("GET", "api/cloud-worker/status")
            service_online = code == 200
            desktop = state.get("desktop")
            if service_online and isinstance(desktop, dict):
                if desktop.get('status') == 'unknown':
                    raise HTTPException(503, desktop.get('message', '云电脑状态暂未确认'))
                online = state.get("ready") is True and desktop.get("online") is True
            elif service_online and state.get("ready") is True:
                # Compatibility with old workers that hard-coded ready=True.
                code, power = await forward("GET", "api/cloud-worker/power")
                online = code == 200 and power.get("ok") is True and power.get("state") == "running" and bool(power.get("boot_id"))
            else:
                online = False
    except (HTTPException, TimeoutError):
        raise HTTPException(503, '云电脑状态检查暂时失败，不能据此判断关机；现有任务可能仍在执行。') from None
    if not online:
        return {"ok": True, "assigned": True, "online": False, "status": "offline", "service_online": service_online,
                "name": state.get("name", "我的云电脑"),
                "message": "云电脑离线，可能已关机或连接中断。请检查云服务器实例状态。"}
    return {"ok": True, "assigned": True, "online": True, "status": "online", "service_online": True,
            "name": state["name"], "computer_id": state["computer_id"],
            "desktop_url": config.get("desktop_url"), "control": state.get("control"), "message": "云电脑在线。"}


@router.api_route("/remote/{path:path}", methods=["GET", "POST"])
async def remote(path: str, request: Request):
    body = await request.json() if request.method == "POST" else None
    if path == "api/custom-connections" and body and body.get("login_mode") == "password":
        raise HTTPException(400, "云端连接请在云浏览器手动登录，不保存 Mac 钥匙串凭据。")
    code, result = await forward(request.method, path, body)
    return JSONResponse(status_code=code, content=result)

# One-use local launch tickets keep VNC credentials out of URLs and browser storage.
import secrets
import time
from pathlib import Path
from fastapi.responses import HTMLResponse, Response

_desktop_tickets = {}


@router.post('/desktop-session')
async def desktop_session():
    config = configuration()
    await ensure_tunnel(config)
    now = time.monotonic()
    for key, deadline in list(_desktop_tickets.items()):
        if deadline < now:
            _desktop_tickets.pop(key, None)
    ticket = secrets.token_urlsafe(32)
    _desktop_tickets[ticket] = now + 60
    return {'ok': True, 'path': '/api/cloud/desktop/' + ticket}


@router.get('/desktop/{ticket}')
async def desktop_page(ticket: str, embedded: bool = False):
    deadline = _desktop_tickets.pop(ticket, 0)
    if deadline < time.monotonic():
        if embedded:
            return HTMLResponse("""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>云电脑正在重连</title><p>云桌面入口已过期，正在重新连接…</p>
<script>parent.postMessage({type:'jerry-desktop-state',connected:false}, '*');</script></html>""",
                                status_code=410, headers={'Cache-Control': 'no-store'})
        raise HTTPException(410, '入口已过期，请从 jerry助手 重新打开云桌面。')
    config = configuration()
    try:
        password = Path(config['desktop_password_file']).read_text().strip()
        port = int(config['viewer_port'])
        if not password or not 1 <= port <= 65535:
            raise ValueError()
    except (OSError, KeyError, ValueError):
        raise HTTPException(503, '云桌面认证配置不可用。')
    credentials = json.dumps(password).replace('<', '\\u003c')
    html = '''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>jerry助手 云电脑</title>
<style>html,body{margin:0;height:100%;background:#171a20;color:white;font:14px system-ui}header{height:44px;display:flex;align-items:center;gap:18px;padding:0 18px}#screen{height:calc(100% - 44px)}#status{color:#b7c7db}</style>
<header><strong>jerry助手 · 云电脑</strong><span id="status">正在连接云电脑…</span><span>返回 jerry助手 可接管或归还控制权</span></header><div id="screen"></div>
<script type="module">
import RFB from '/api/cloud/viewer-assets/core/rfb.js';
history.replaceState(null, '', '/api/cloud/desktop/open' + location.search);
const status = document.getElementById('status');
const rfb = new RFB(document.getElementById('screen'), 'ws://127.0.0.1:PORT/websockify', {credentials:{password:CREDENTIALS}});
rfb.scaleViewport = true;
rfb.background = '#f5f6f8';
// The host owns fullscreen; Escape must work while the remote canvas has focus.
let hostFullscreen = false;
window.addEventListener('message', event => {
  if (event.source === parent && event.data?.type === 'jerry-desktop-fullscreen') hostFullscreen = event.data.active === true;
});
window.addEventListener('keydown', event => {
  if (hostFullscreen && event.key === 'Escape') {
    event.preventDefault(); event.stopImmediatePropagation();
    parent.postMessage({type:'jerry-desktop-exit-fullscreen'}, '*');
  }
}, true);

rfb.addEventListener('connect', () => { status.textContent = '已连接'; parent.postMessage({type:'jerry-desktop-state',connected:true}, '*'); });
rfb.addEventListener('disconnect', () => { status.textContent = '连接已断开，请从 jerry助手 重新打开'; parent.postMessage({type:'jerry-desktop-state',connected:false}, '*'); });
rfb.addEventListener('securityfailure', () => status.textContent = '自动认证失败，请检查 jerry助手 云桌面配置');
</script></html>'''.replace('PORT', str(port)).replace('CREDENTIALS', credentials)
    if embedded:
        html = html.replace('<style>', '<style>html,body{width:100%;overflow:hidden}header{display:none!important}#screen{position:absolute;inset:0;height:100%!important;overflow:hidden}')
    return HTMLResponse(html, headers={'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'})


_VIEWER_ASSET_TTL = 300
_VIEWER_ASSET_MAX_ENTRIES = 128
_VIEWER_ASSET_MAX_BYTES = 16 * 1024 * 1024
_VIEWER_ASSET_MAX_ENTRY_BYTES = 2 * 1024 * 1024
_VIEWER_ASSET_MAX_INFLIGHT = 128
_VIEWER_ASSET_RETRY_DELAY = 0.15
_viewer_asset_cache = OrderedDict()
_viewer_asset_inflight = {}


def _viewer_asset_key(config, path):
    # A reused local port must not serve another worker/account's cached bytes.
    identity = str(config.get('ssh_user', '')) + '\0' + str(config.get('token', ''))
    return (config.get('ssh_host', ''), int(config['viewer_port']), path,
            hashlib.sha256(identity.encode()).digest())


def _cached_viewer_asset(key):
    now = time.monotonic()
    for old_key, (expires, _) in list(_viewer_asset_cache.items()):
        if expires <= now:
            del _viewer_asset_cache[old_key]
    cached = _viewer_asset_cache.get(key)
    if cached is None:
        return None
    _viewer_asset_cache.move_to_end(key)
    return cached[1]


def _cache_viewer_asset(key, content):
    if len(content) > min(_VIEWER_ASSET_MAX_ENTRY_BYTES, _VIEWER_ASSET_MAX_BYTES):
        return
    _viewer_asset_cache[key] = (time.monotonic() + _VIEWER_ASSET_TTL, content)
    _viewer_asset_cache.move_to_end(key)
    while (len(_viewer_asset_cache) > _VIEWER_ASSET_MAX_ENTRIES
           or sum(len(entry[1]) for entry in _viewer_asset_cache.values()) > _VIEWER_ASSET_MAX_BYTES):
        _viewer_asset_cache.popitem(last=False)


async def _fetch_viewer_asset(key, port, path):
    # Retry only this idempotent static GET, never input or task requests.
    async with httpx.AsyncClient(timeout=5, trust_env=False) as client:
        for attempt in range(2):
            try:
                result = await client.get(f"http://127.0.0.1:{port}/{path}")
            except (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError) as error:
                if attempt == 0:
                    await asyncio.sleep(_VIEWER_ASSET_RETRY_DELAY)
                    continue
                code = 504 if isinstance(error, httpx.TimeoutException) else 502
                raise HTTPException(code, '云桌面资源暂时无法加载，请稍后重连。',
                                    headers={'Cache-Control': 'no-store'}) from None
            if result.status_code in {500, 502, 503, 504} and attempt == 0:
                await asyncio.sleep(_VIEWER_ASSET_RETRY_DELAY)
                continue
            if result.status_code == 200:
                _cache_viewer_asset(key, result.content)
            return result.status_code, result.content


def _viewer_asset_finished(key, task):
    if _viewer_asset_inflight.get(key) is task:
        del _viewer_asset_inflight[key]
    # A disconnected caller must not cancel another caller's shared download.
    # Consume failures even when every waiting client has disconnected.
    if not task.cancelled():
        task.exception()


@router.get('/viewer-assets/{path:path}')
async def viewer_asset(path: str):
    if not re.fullmatch(r'(core|vendor)/[a-zA-Z0-9_./-]+\.js', path) or '..' in path:
        raise HTTPException(404)
    config = configuration()
    key = _viewer_asset_key(config, path)
    content = _cached_viewer_asset(key)
    status = 200
    if content is None:
        task = _viewer_asset_inflight.get(key)
        if task is None:
            if len(_viewer_asset_inflight) >= _VIEWER_ASSET_MAX_INFLIGHT:
                raise HTTPException(503, '云桌面资源正在加载，请稍后重连。',
                                    headers={'Cache-Control': 'no-store'})
            task = asyncio.create_task(_fetch_viewer_asset(key, int(config['viewer_port']), path))
            _viewer_asset_inflight[key] = task
            task.add_done_callback(lambda done: _viewer_asset_finished(key, done))
        status, content = await asyncio.shield(task)
    return Response(content, status_code=status, media_type='application/javascript',
                    headers={'Cache-Control': 'private, max-age=300' if status == 200 else 'no-store'})


@router.post("/model-config")
async def sync_model_config():
    from core.settings import get_settings
    saved = get_settings()
    if saved.get("desktop_provider") == "workbuddy":
        return {"ok": False, "error": "WorkBuddy 目前仅支持本机 Mac，不能同步到云电脑。云端模型配置保持不变。"}
    body = {k: saved[k] for k in (("codex_model",) if saved.get("desktop_provider") == "codex" else ("openai_api_key", "openai_base_url", "openai_model", "openai_wire_api")) if k in saved}
    body["provider"] = saved.get("desktop_provider", "deepseek")
    code, result = await forward("POST", "api/local-chat/model-config", body)
    return JSONResponse(status_code=code, content=result)
