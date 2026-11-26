"""Record the selected visible cloud Chrome tab and replay reviewed OpenAdapt programs."""
import asyncio
import base64
import time
import json
import os
import re
import uuid
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from core.paths import data_dir

router = APIRouter(prefix="/api/demonstrations")
_active = None
_gate = asyncio.Lock()


def folder():
    root = data_dir() / "demonstrations"
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    return root


def path_for(key):
    if not re.fullmatch(r"[a-f0-9]{32}", key):
        raise HTTPException(404)
    path = folder() / key
    if not (path / "state.json").is_file():
        raise HTTPException(404)
    return path


def write(path, value):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, ensure_ascii=False))
    tmp.replace(path)


def state(path):
    value = json.loads((path / "state.json").read_text())
    if value["phase"] in {"starting", "recording", "compiling", "running"} and (
        not _active or _active["id"] != path.name
    ):
        value.update(phase="failed", message="服务已重启，操作中断。请检查云端页面。")
    return value


def catalog():
    items = [state(p.parent) for p in folder().glob("*/state.json")]
    return {"items": sorted(items, key=lambda v: v["created"], reverse=True)}


def phone_catalog():
    return {"items": [{k: v[k] for k in ("id", "name", "phase", "message", "published")}
                      for v in catalog()["items"] if v["published"]]}


class Start(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    url: str = Field(min_length=8, max_length=2000)


class EditedStep(BaseModel):
    id: str
    description: str = Field(min_length=1, max_length=300)
    text: str | None = Field(default=None, max_length=4000)


class Edit(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    steps: list[EditedStep] = Field(min_length=1, max_length=100)
    revision: str


def cli():
    path = Path(os.getenv("JERRY_OPENADAPT_CLI", "/opt/jerry-openadapt/bin/openadapt-flow"))
    if not path.is_file():
        raise HTTPException(503, "云端尚未安装 OpenAdapt Flow")
    return str(path)


def idle():
    if _active:
        raise HTTPException(409, "已有录制或回放正在进行")


@router.get("")
def listing():
    return catalog()


async def launch(path, *args, program=None):
    with (path / "engine.log").open("wb") as log:
        return await asyncio.create_subprocess_exec(program or cli(), *map(str, args), cwd=path,
            stdin=asyncio.subprocess.DEVNULL, stdout=log, stderr=asyncio.subprocess.STDOUT,
            env={**os.environ, "PYTHONUNBUFFERED": "1", "OMP_NUM_THREADS": "1",
                 "OPENBLAS_NUM_THREADS": "1", "OPENADAPT_FLOW_OCR_THREADS": "1"}, start_new_session=True)


async def terminate(process):
    if process.returncode is None:
        process.kill()
    await process.wait()


def attach(url):
    return ["--url", url, "--browser-cdp-endpoint", os.environ["JERRY_CLOUD_CDP"],
            "--browser-page-url", url]


def review_steps(bundle):
    workflow = json.loads((bundle / "workflow.json").read_text())
    return [{"id": step["id"], "description": step["intent"], "action": step["action"],
             "text": step.get("text") if not step.get("secret") else None}
            for step in workflow["steps"]]


@router.post("/record")
async def record(body: Start):
    from core.local_chat import get_chat
    global _active
    async with _gate:
        idle()
        if get_chat().control_lease.snapshot()["mode"] != "manual":
            raise HTTPException(409, "请先在电脑端接管云电脑并打开要录制的网页")
        url = urlsplit(body.url)
        if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password:
            raise HTTPException(400, "请输入云端 Chrome 当前标签页的完整网页地址")
        cli()
        path = folder() / uuid.uuid4().hex
        path.mkdir(mode=0o700)
        value = dict(id=path.name, name=body.name, url=body.url, phase="starting", steps=[],
                     created=time.time(), message="正在连接标签页", published=False, revision="")
        write(path / "state.json", value)
        proc = await launch(path, Path(__file__).with_name("openadapt_record.py"), body.url, "recording",
                            os.environ["JERRY_CLOUD_CDP"], program=str(Path(cli()).with_name("python")))
        job = {"id": path.name, "process": proc, "finish": False}
        _active = job
        job["task"] = asyncio.create_task(watch_record(path, value, job))
        return value


async def watch_record(path, value, job):
    global _active
    proc = job["process"]
    try:
        for _ in range(2400):
            if proc.returncode is not None:
                break
            if value["phase"] == "starting" and (path / "ready").exists():
                value.update(phase="recording", message="正在录制所选标签页")
                write(path / "state.json", value)
            from core.local_chat import get_chat
            if not job["finish"] and get_chat().control_lease.snapshot()["mode"] != "manual":
                raise ValueError("控制权已释放，请重新录制")
            if job["finish"]:
                await asyncio.wait_for(proc.wait(), 90)
                break
            await asyncio.sleep(.25)
        if not job["finish"] or await asyncio.wait_for(proc.wait(), 15) != 0:
            raise ValueError("录制未完成，请核对标签页地址、控制权和录制时限")
        await compile_steps(path, value)
    except Exception as exc:
        value.update(phase="failed", message=str(exc) if isinstance(exc, ValueError) else "录制或编译中断")
    finally:
        await terminate(proc)
        write(path / "state.json", value)
        _active = None


@router.post("/{key}/finish")
async def finish(key: str):
    path = path_for(key)
    if not _active or _active["id"] != key or state(path)["phase"] != "recording":
        raise HTTPException(409, "当前没有可结束的录制")
    if not _active["finish"]:
        _active["finish"] = True
        (path / "finish").touch()
    return {"ok": True}


@router.post("/{key}/save")
async def save(key: str, body: Edit):
    async with _gate:
        idle()
        path = path_for(key)
        value = state(path)
        if not value["steps"] or value["revision"] != body.revision:
            raise HTTPException(409, "流程已更新，请刷新")
        original = {s["id"]: s for s in (value["steps"] if value.get("origin") == "mac-desktop" else review_steps(path / "bundle"))}
        ids = [s.id for s in body.steps]
        if len(set(ids)) != len(ids) or not set(ids) <= original.keys():
            raise HTTPException(400, "步骤无效")
        for step in body.steps:
            if step.text is not None and original[step.id]["text"] is None:
                raise HTTPException(400, "此步骤不能修改输入值")
        value.update(name=body.name, steps=[{**original[s.id], **s.model_dump()} for s in body.steps],
                     published=True, phase="ready", revision=uuid.uuid4().hex, message="可在手机执行")
        write(path / "state.json", value)
        return value


@router.post("/{key}/run")
async def run(key: str):
    from core.local_chat import get_chat
    global _active
    async with _gate:
        idle()
        path = path_for(key)
        value = state(path)
        chat = get_chat()
        if not value["published"]:
            raise HTTPException(409, "请先保存到手机")
        if value.get("origin") == "mac-desktop":
            return run_desktop(path, value, chat)
        if chat.snapshot()["running"] or chat.control_lease.snapshot()["mode"] != "agent" or not chat._claim_desktop():
            raise HTTPException(409, "请先释放云电脑控制权并等待当前任务完成")
        cli()
        value.update(phase="running", message="云电脑正在回放")
        write(path / "state.json", value)
        job = {"id": key}
        _active = job
        job["task"] = chat._job = asyncio.create_task(replay(path, value, chat))
        return {"ok": True}


async def replay(path, value, chat):
    global _active
    proc = None
    report_dir = path / ("run-" + uuid.uuid4().hex)
    try:
        async with chat.control_lease.agent_action():
            try:
                # Build a new bundle through the official serializer so asset integrity is checked.
                helper = Path(__file__).with_name("openadapt_program.py")
                proc = await asyncio.create_subprocess_exec(str(Path(cli()).with_name("python")),
                            str(helper), str(path), str(report_dir), stdout=asyncio.subprocess.DEVNULL)
                if await asyncio.wait_for(proc.wait(), 45) != 0:
                    raise ValueError("步骤编辑与原录制不兼容")
                target_url = value["url"]
                if value.get("origin") == "mac":
                    target_url = await prepare_recorded_page(path, value)
                proc = await launch(path, "replay", report_dir / "bundle", "--backend", "web",
                                    *attach(target_url), "--run-dir", report_dir / "result")
                code = await asyncio.wait_for(proc.wait(), 180)
                report = json.loads((report_dir / "result/report.json").read_text())
                results = report.get("results", [])
                if code or not report.get("success") or len(results) != len(value["steps"]) or not all(s.get("ok") for s in results):
                    raise ValueError("回放未通过，请查看云端页面并恢复起始状态")
                value.update(phase="done", message=f"已回放 {len(results)} 步")
            finally:
                if proc:
                    await terminate(proc)
    except (Exception, asyncio.CancelledError) as exc:
        value.update(phase="failed", message=str(exc) if isinstance(exc, ValueError) and not isinstance(exc,json.JSONDecodeError) else "回放中断，请检查起始标签页和窗口大小")
    finally:
        write(path / "state.json", value)
        _active = None


def trace_file(name):
    return name in {"meta.json", "events.jsonl"} or bool(re.fullmatch(r"frames/[0-9]{4}_(before|after|hover)\.png", name))


class ImportTrace(Start):
    files: dict[str,str] = Field(min_length=2, max_length=320)


async def compile_steps(path, value):
    proc = None
    try:
        value.update(phase="compiling", message="正在生成步骤")
        write(path / "state.json", value)
        proc = await launch(path, "compile", "recording", "--out", "bundle", "--name", path.name)
        if await asyncio.wait_for(proc.wait(), 180) != 0:
            raise ValueError("OpenAdapt 无法编译本次操作，请重新示范")
        steps = review_steps(path / "bundle")
        if not 1 <= len(steps) <= 100:
            raise ValueError("一次录制需要包含 1 到 100 个步骤")
        value.update(phase="draft", steps=steps, revision=uuid.uuid4().hex, message="请检查步骤并保存到手机")
    finally:
        if proc:
            await terminate(proc)


@router.post("/import")
async def import_trace(body: ImportTrace):
    global _active
    async with _gate:
        idle()
        cli()
        if (not {"meta.json", "events.jsonl"} <= body.files.keys() or
            not all(trace_file(k) for k in body.files) or sum(map(len,body.files.values())) > 20_001_000):
            raise HTTPException(400, "录制文件不完整或超出大小限制")
        if urlsplit(body.url).scheme not in {"http","https"}:
            raise HTTPException(400, "仅支持网页流程")
        try:
            files = {k:base64.b64decode(v, validate=True) for k,v in body.files.items()}
            count = len(files["events.jsonl"].splitlines())
            if not 1 <= count <= 100:
                raise ValueError()
        except ValueError:
            raise HTTPException(400, "无效的录制文件或步骤过多")
        path = folder() / uuid.uuid4().hex
        path.mkdir(mode=0o700)
        trace = path / "recording"
        (trace / "frames").mkdir(parents=True)
        for name, data in files.items():
            (trace / name).write_bytes(data)
        value = dict(id=path.name, name=body.name, url=body.url, phase="compiling", steps=[],
                     created=time.time(), message="正在编译本机演示", published=False, revision="", origin="mac")
        write(path / "state.json",value)
        async def work():
            global _active
            try:
                await compile_steps(path,value)
            except Exception:
                value.update(phase="failed",message="本机演示无法编译，请重新录制")
            finally:
                write(path / "state.json", value)
                _active=None
        _active={"id":path.name}
        _active["task"]=asyncio.create_task(work())
        return {"id":path.name}

async def prepare_recorded_page(path, value):
    from core.cloud_browser import context
    ctx = await context()
    matches = [page for page in ctx.pages if page.url == value["url"] or (
        "#" not in value["url"] and page.url.partition("#")[0] == value["url"])]
    if len(matches) > 1:
        raise ValueError("云端有多个相同地址的标签页，请只保留一个")
    page = matches[0] if matches else await ctx.new_page()
    if not matches:
        await page.goto(value["url"], wait_until="domcontentloaded", timeout=25000)
    width,height = json.loads((path/"recording/meta.json").read_text())["viewport"]
    if not (isinstance(width,int) and isinstance(height,int) and 200<=width<=4096 and 200<=height<=4096):
        raise ValueError("录制窗口尺寸不受支持")
    await page.set_viewport_size({"width":width,"height":height})
    if urlsplit(page.url).netloc != urlsplit(value["url"]).netloc:
        raise ValueError("云端跳转到了不同网站，请先在云端完成登录")
    await page.bring_to_front()
    return page.url

class DesktopTrace(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    apps: list[str] = Field(min_length=1, max_length=100)
    clicks: dict[int,list[str]] = Field(default_factory=dict, max_length=100)


@router.post("/desktop")
async def import_desktop(body: DesktopTrace):
    if any(not name.strip() or len(name) > 100 for name in body.apps):
        raise HTTPException(400, "应用名称无效")
    if (any(i < 0 or i >= len(body.apps) for i in body.clicks) or
        len(body.apps) + sum(map(len, body.clicks.values())) > 100 or
        any(not label.strip() or len(label) > 100 for labels in body.clicks.values() for label in labels)):
        raise HTTPException(400, "桌面操作过多或按钮名称无效")
    path = folder() / uuid.uuid4().hex
    path.mkdir(mode=0o700)
    steps = []
    for i, app in enumerate(body.apps):
        steps.append(dict(id=f"app_{i}", description=f"打开或切换到 {app}", action="桌面操作", text=None))
        for j, label in enumerate(body.clicks.get(i, [])):
            steps.append(dict(id=f"click_{i}_{j}", description=f"在 {app} 中点击「{label}」",
                              action="点击控件", text=None))
    value = dict(id=path.name, name=body.name, url="", phase="draft", steps=steps,
                 revision=uuid.uuid4().hex, published=False, created=time.time(), origin="mac-desktop",
                 message="已记录应用切换，可在步骤说明中补充具体操作")
    write(path / "state.json", value)
    return {"id": path.name}


def run_desktop(path, value, chat):
    from core.local_chat import ChatInput
    global _active
    instructions = "在 Windows 桌面依次完成以下经用户保存的步骤。按应用名称寻找对应 Windows 软件。每步检查画面；找不到或不能确认时停止并报告最后完成的步骤。\n"
    instructions += "\n".join(f"{i}. {s['description']}" for i, s in enumerate(value["steps"], 1))
    if len(instructions)>8000:
        raise HTTPException(400,"步骤说明过长，请分成两个流程")
    result = []
    def observe(event):
        if event.get("type") == "agent_result":
            result.append(event.get("answer", ""))
    reply = chat.start(ChatInput(text=instructions, request_id=uuid.uuid4().hex), observer=observe, display_text=value["name"])
    if not reply.get("ok"):
        raise HTTPException(409, reply.get("error", "云电脑未能启动任务"))
    value.update(phase="running", message="云电脑正在执行桌面步骤")
    write(path / "state.json", value)
    _active = {"id":path.name}
    def finished(task):
        global _active
        try:
            value.update(phase="review" if result else "failed", message=(result[-1][:500] if result else "执行中断，需检查云端桌面"))
            write(path / "state.json", value)
        finally:
            _active = None
    chat._job.add_done_callback(finished)
    return {"ok":True}
