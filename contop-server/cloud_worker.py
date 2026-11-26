"""Dedicated account worker; desktop tasks outlive the client connection."""
import asyncio
import hmac
import anyio
import os
import time

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from main import app
from core.local_chat import get_chat
from core.cloud_phone import attach_phone_routes

_last_heartbeat = 0.0
_watchdog = None
_manual_owner = None
_gate = asyncio.Lock()
attach_phone_routes(app)
from core.daily_reports import router as reports_router
app.include_router(reports_router)
from core.demonstrations import router as demonstrations_router
app.include_router(demonstrations_router)


@app.middleware("http")
async def worker_auth(request: Request, call_next):
    expected = os.environ.get("JERRY_CLOUD_TOKEN", "")
    if len(expected) < 32 or not hmac.compare_digest(request.headers.get("authorization", ""), "Bearer " + expected):
        return JSONResponse(status_code=401, content={"detail": "Worker authentication required"})
    return await call_next(request)


@app.get("/api/cloud-worker/status")
async def status():
    from core.cloud_readiness import desktop_state
    desktop = await desktop_state()
    return {"ready": desktop["online"], "service_online": True, "desktop": desktop,
            "computer_id": os.environ["JERRY_CLOUD_ID"], "name": os.environ.get("JERRY_CLOUD_NAME", "我的云电脑"),
            "control": public_control() if desktop["online"] else None}


def public_control():
    state = get_chat().control_lease.snapshot()
    owner = 'kk' if state['mode'] == 'agent' else ('desktop' if _manual_owner == 'desktop' else 'phone' if _manual_owner else 'user')
    return {**state, 'owner': owner}


async def set_viewport(owner):
    size = '1920x1080' if owner == 'desktop' else '900x1600'
    async def run(*args):
        process = None
        try:
            process = await asyncio.create_subprocess_exec('xrandr', *args,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
            return await asyncio.wait_for(process.wait(), 2) == 0
        except (OSError, TimeoutError):
            if process is not None and process.returncode is None:
                process.kill()
                await process.wait()
            return False

    if await run('--output', 'VNC-0', '--mode', size):
        return True
    # Geometry is cosmetic. Keep the actual framebuffer, whose dimensions are
    # transmitted with each frame, instead of cancelling a valid control lease.
    return False


@app.post('/api/cloud-worker/desktop-view')
async def desktop_view():
    # Viewing never steals a phone lease or changes an executing agent's geometry.
    async with _gate:
        if _manual_owner in (None, 'desktop') and not get_chat().snapshot()['running']:
            await set_viewport('desktop')
    return {'ok': True, 'control': public_control()}


async def set_input(enabled):
    # This gate is enforced by the desktop server, including external noVNC tabs.
    for parameter in ("AcceptKeyEvents", "AcceptPointerEvents", "AcceptCutText"):
        process = await asyncio.create_subprocess_exec("vncconfig", "-set", f"{parameter}={int(enabled)}",
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
        code = await process.wait()
        check = await asyncio.create_subprocess_exec("vncconfig", "-get", parameter,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
        output, _ = await check.communicate()
        if code != 0 or check.returncode != 0 or output.strip() != str(int(enabled)).encode():
            raise HTTPException(503, "云桌面输入控制暂不可用，Agent 保持暂停。")


async def watchdog():
    global _manual_owner
    while True:
        await asyncio.sleep(2)
        async with _gate:
            if time.monotonic() - _last_heartbeat > 12:
                await set_input(False)
                await get_chat().control_lease.disconnected()
                _manual_owner = None
                return  # Never automatically resume after disconnection.


async def claim_manual(owner, *, replace=False):
    global _last_heartbeat, _watchdog, _manual_owner
    async with _gate:
        chat = get_chat()
        switching = _manual_owner not in (None, owner) and chat.control_lease.snapshot()['mode'] == 'manual'
        if switching and not replace:
            raise HTTPException(409, '云电脑正在另一端被接管，请先在那里结束接管。')
        if not chat._claim_desktop():
            raise HTTPException(409, '云电脑正被其他会话占用。')
        try:
            if switching:
                # Fence the old VNC controller before changing the lease. The
                # shared gate also drains any old phone input already in flight.
                await set_input(False)
                await chat.control_lease.disconnected()
            await chat.control_lease.acquire_manual('用户接管云电脑')
            await set_input(False)
            await set_viewport(owner)
            # Phone input uses a fenced API; keep all VNC viewers read-only meanwhile.
            await set_input(owner == 'desktop')
        except BaseException:
            # Disconnects can cancel an in-flight claim before a watchdog exists.
            with anyio.CancelScope(shield=True):
                await set_input(False)
                await chat.control_lease.disconnected()
                _manual_owner = None
            raise
        _manual_owner = owner
        _last_heartbeat = time.monotonic()
        if _watchdog is None or _watchdog.done():
            _watchdog = asyncio.create_task(watchdog())
        return {'ok': True, 'control': public_control()}


@app.post('/api/local-chat/takeover')
async def takeover(request: Request = None):
    body = {}
    if request is not None:
        try:
            body = await request.json()
        except ValueError:
            if await request.body():
                raise HTTPException(400, 'Invalid takeover request')
    return await claim_manual('desktop', replace=isinstance(body, dict) and body.get('switch') is True)


async def keep_manual(owner):
    global _last_heartbeat
    async with _gate:
        if _manual_owner != owner or get_chat().control_lease.snapshot()['mode'] != 'manual':
            return {'ok': False, 'control': public_control()}
        _last_heartbeat = time.monotonic()
        return {'ok': True, 'control': public_control()}


@app.post('/api/local-chat/heartbeat')
async def heartbeat():
    return await keep_manual('desktop')


async def resume_agent(chat, owner='desktop'):
    global _manual_owner
    async with _gate:
        if _manual_owner not in (None, owner):
            raise HTTPException(409, '请在当前接管端归还控制权。')
        await set_input(False)
        await chat.control_lease.resume()
        _manual_owner = None


async def release_cancelled_handoff(chat, expected_epoch):
    """Release a cancelled task's human wait without revoking manual control."""
    async with _gate:
        control = chat.control_lease.snapshot()
        if (_manual_owner is not None or control['mode'] != 'waiting_for_human'
                or control['epoch'] != expected_epoch):
            return
        await set_input(False)
        await chat.control_lease.resume()


@app.get('/api/cloud-worker/frame')
async def frame():
    from core.cloud_desktop import capture, focused_editable
    result = await asyncio.to_thread(capture)
    native_focus = await asyncio.to_thread(focused_editable)
    editable = native_focus is True
    try:
        from core.cloud_browser import context
        async with asyncio.timeout(.3):
            ctx = await context()
            for page in ([] if native_focus is not None else ctx.pages):
                if await page.evaluate("document.hasFocus()"):
                    editable = await page.evaluate("""() => { let e=document.activeElement; while(e?.shadowRoot?.activeElement)e=e.shadowRoot.activeElement; return !!e && !e.disabled && !e.readOnly && (e.isContentEditable || e.tagName==='TEXTAREA' || (e.tagName==='INPUT' && !['button','submit','checkbox','radio','file','range','color','hidden'].includes(e.type))); }""")
                    break
    except Exception:
        pass
    return {**result, 'editable': editable, 'control': public_control()}


@app.post('/api/cloud-worker/control')
async def mobile_control(request: Request):
    global _manual_owner
    body = await request.json()
    owner = body.get('owner', '')
    if not isinstance(owner, str) or not owner.startswith('phone-') or len(owner) > 80:
        raise HTTPException(400)
    action = body.get('action')
    if action in ('takeover', 'switch'):
        return await claim_manual(owner, replace=action == 'switch')
    if action == 'heartbeat':
        return await keep_manual(owner)
    if action == 'resume':
        await resume_agent(get_chat(), owner)
        return {'ok': True, 'control': get_chat().control_lease.snapshot()}
    if action == 'release':
        async with _gate:
            if _manual_owner == owner:
                await set_input(False)
                await get_chat().control_lease.disconnected()
                _manual_owner = None
        return {'ok': True, 'control': get_chat().control_lease.snapshot()}
    raise HTTPException(400)


@app.post('/api/cloud-worker/input')
async def mobile_input(request: Request):
    body = await request.json()
    async with _gate:
        state = get_chat().control_lease.snapshot()
        if (_manual_owner != body.get('owner') or not str(_manual_owner).startswith('phone-')
                or state['mode'] != 'manual' or body.get('epoch') != state['epoch']
                or time.monotonic() - _last_heartbeat > 12):
            raise HTTPException(409, '接管已失效，请重新接管云电脑。')
        from core.cloud_desktop import apply_input
        try:
            # Drain input before ownership can change, even if HTTP disconnects.
            job = asyncio.create_task(asyncio.to_thread(apply_input, body))
            try:
                await asyncio.shield(job)
            except asyncio.CancelledError:
                await job
                raise
        except ValueError:
            raise HTTPException(400, '不支持的输入。')
        return {'ok': True}


@app.get('/api/cloud-worker/power')
async def power_status():
    from core.cloud_power import call_power
    try:
        return await call_power()
    except Exception:
        raise HTTPException(503, '云电脑关机服务暂不可用，尚未发送关机指令。')


@app.post('/api/cloud-worker/shutdown')
async def shutdown_cloud(request: Request):
    global _manual_owner
    from core.cloud_power import call_power
    body = await request.json()
    if not isinstance(body, dict) or body.get('confirmed') is not True or not isinstance(body.get('boot_id'), str):
        raise HTTPException(400, '请先确认关闭云电脑。')
    async with _gate:
        # Preflight before cancelling work. A stale dialog cannot shut down a
        # restarted machine; the Windows endpoint checks this token again.
        try:
            state = await call_power()
        except Exception:
            raise HTTPException(503, '关机服务未连接，尚未发送关机指令。')
        if state.get('boot_id') != body['boot_id']:
            raise HTTPException(409, '云电脑状态已变化，请重新确认关机。')
        if state.get('state') == 'requested':
            return {'ok': True, 'state': 'requested'}
        if state.get('state') == 'failed':
            raise HTTPException(503, 'Windows 未能关机，请在云电脑中检查。')
        chat = get_chat()
        await set_input(False)
        await chat.control_lease.disconnected()
        await chat.control_lease.request_human('用户确认关闭云电脑')
        _manual_owner = None
        chat.stop()
        if chat._job is not None:
            try:
                await asyncio.wait_for(asyncio.shield(chat._job), 8)
            except asyncio.CancelledError:
                if not chat._job.cancelled():
                    raise
            except TimeoutError:
                raise HTTPException(409, '任务尚未停止，未发送关机指令，请稍后重试。')
        try:
            result = await call_power('shutdown', confirmed=True, boot_id=body['boot_id'])
        except Exception:
            # No retries: Windows may already be shutting down.
            raise HTTPException(504, '关机结果尚未确认，指令可能已送达，请检查云电脑状态。')
        return {'ok': True, 'state': result['state'], 'control': public_control()}
