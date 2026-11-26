"""Record one browser window on the Mac and deliver its trace to the paired worker."""
import asyncio
import base64
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from pydantic import BaseModel, Field
from fastapi import APIRouter, HTTPException
from core.cloud_gateway import forward
from core.demonstrations import Start, trace_file, terminate
from core.paths import data_dir

router = APIRouter(prefix="/api/mac-demonstrations")
_job = None
_status = {"phase": "idle", "message": ""}


@router.get("")
async def status():
    return _status


@router.post("/record")
async def record(body: Start):
    global _job
    if _job:
        raise HTTPException(409, "本机正在录制或上传流程")
    if urlsplit(body.url).scheme not in {"http", "https"}:
        raise HTTPException(400, "请输入网页地址")
    cli = data_dir() / "openadapt/bin/openadapt-flow"
    if not cli.is_file():
        raise HTTPException(503, "请先安装本机 OpenAdapt 录制组件")
    _job = {"finish": False}
    _status.update(phase="starting", message="正在打开本机录制窗口")
    _job["task"] = asyncio.create_task(capture(body, cli, _job))
    return _status


async def capture(body, cli, job):
    global _job
    process = None
    try:
        with tempfile.TemporaryDirectory(prefix="jerry-record-") as temp:
            root = Path(temp)
            log = root / "engine.log"
            with log.open("wb") as output:
                process = await asyncio.create_subprocess_exec(str(cli.with_name("python")),
                    str(Path(__file__).with_name("openadapt_record.py")), body.url, "trace", cwd=root, stdout=output, stderr=output,
                    env={**os.environ, "PYTHONUNBUFFERED": "1", "OPENADAPT_FLOW_BROWSER": "bundled"}, stdin=asyncio.subprocess.DEVNULL)
            job["root"] = root
            for _ in range(2400):
                if job["finish"] or process.returncode is not None:
                    break
                if _status["phase"] == "starting" and (root / "ready").exists():
                    _status.update(phase="recording", message="正在录制本机浏览器")
                await asyncio.sleep(.25)
            if not job["finish"] or await asyncio.wait_for(process.wait(), 90) != 0:
                raise ValueError("本机录制中断，请保持演示窗口打开并使用结束按钮")
            _status.update(phase="uploading", message="正在发送到自己的云电脑")
            trace = root / "trace"
            files = {}
            size = 0
            for p in trace.rglob("*"):
                name = p.relative_to(trace).as_posix()
                if not p.is_file() or not trace_file(name):
                    continue
                size += p.stat().st_size
                if size > 15_000_000 or len(files) >= 320:
                    raise ValueError("演示过长，请拆成两个工作流")
                files[name] = base64.b64encode(p.read_bytes()).decode()
            code, reply = await forward("POST", "api/demonstrations/import", {**body.model_dump(), "files":files})
            if code != 200:
                raise ValueError(str(reply.get("detail", "云端未确认接收")))
            _status.update(phase="idle", message="云端已收到演示，编译完成后可编辑")
    except (Exception, asyncio.CancelledError) as exc:
        _status.update(phase="failed", message=str(exc) if isinstance(exc,ValueError) else "本机录制或传输中断，请检查连接")
    finally:
        if process:
            await terminate(process)
        _job = None


@router.post("/finish")
async def finish():
    if _status["phase"] != "recording" or not _job:
        raise HTTPException(409, "尚未开始录制")
    if not _job["finish"]:
        _job["finish"] = True
        if "root" in _job:
            (_job["root"] / "finish").touch()
    return {"ok": True}

class DesktopLessonName(BaseModel):
    name: str = Field(min_length=1, max_length=80)


@router.post("/desktop")
async def desktop(body: DesktopLessonName):
    from AppKit import NSWorkspace
    from Foundation import NSDate, NSRunLoop
    import ApplicationServices as ax
    import Quartz as cg
    global _job
    if _job:
        raise HTTPException(409, "已有录制正在进行")
    workspace = NSWorkspace.sharedWorkspace()
    job = {"finish": False}
    _job = job
    _status.update(phase="recording", message="正在记录应用切换，请打开要演示的 Mac 软件")
    async def monitor():
        global _job
        try:
            apps = []
            clicks = {}
            read_controls = bool(ax.AXIsProcessTrusted())
            system = ax.AXUIElementCreateSystemWide() if read_controls else None
            counter = lambda: cg.CGEventSourceCounterForEventType(cg.kCGEventSourceStateCombinedSessionState, cg.kCGEventLeftMouseDown)
            last_click = counter() if read_controls else 0
            previous = workspace.frontmostApplication().bundleIdentifier()
            for _ in range(2400):
                if job["finish"]:
                    break
                NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(.002))
                app = workspace.frontmostApplication()
                key = app.bundleIdentifier() if app else None
                if key and key != previous and key not in {"com.sprix.privatecomputer", "com.sprix.privatecomputer.dev"}:
                    label = str(app.localizedName() or "").strip()[:100]
                    if label and (not apps or label != apps[-1]):
                        apps.append(label)
                if read_controls:
                    count = counter()
                    if count != last_click and apps and app and key not in {"com.sprix.privatecomputer", "com.sprix.privatecomputer.dev"}:
                        label = clicked_control(ax, cg, system, app.processIdentifier())
                        if label and sum(map(len, clicks.values())) + len(apps) < 100:
                            clicks.setdefault(str(len(apps)-1), []).append(label)
                    last_click = count
                previous = key
                if len(apps) >= 100:
                    break
                await asyncio.sleep(.25)
            if not apps:
                raise ValueError("没有记录到应用切换，请开始录制后打开目标软件")
            _status.update(phase="uploading", message="正在生成桌面步骤")
            code, reply = await forward("POST", "api/demonstrations/desktop", {"name": body.name, "apps": apps, "clicks": clicks})
            if code != 200:
                raise ValueError(str(reply.get("detail", "云电脑未收到演示")))
            _status.update(phase="idle", message="桌面流程已生成")
        except Exception as exc:
            _status.update(phase="failed", message=str(exc) if isinstance(exc, ValueError) else "桌面录制中断，请检查连接")
        finally:
            _job = None
    job["task"] = asyncio.create_task(monitor())
    return _status

def clicked_control(ax, cg, system, pid):
    """Capture a named action in the foreground app, never text-field contents."""
    point = cg.CGEventGetLocation(cg.CGEventCreate(None))
    error, element = ax.AXUIElementCopyElementAtPosition(system, point.x, point.y, None)
    if error or ax.AXUIElementGetPid(element, None) != (0, pid):
        return None
    for _ in range(3):
        def attribute(name):
            code, value = ax.AXUIElementCopyAttributeValue(element, name, None)
            return value if code == 0 else None
        role = attribute("AXRole")
        if role in {"AXButton", "AXMenuItem", "AXMenuButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton"}:
            title = attribute("AXTitle") or attribute("AXDescription")
            return title.strip()[:100] if isinstance(title, str) and title.strip() else None
        if role not in {"AXImage", "AXStaticText", "AXGroup"}:
            return None
        element = attribute("AXParent")
        if not element:
            return None
    return None
