"""Browser Use orchestration with per-action jerry助手 ownership and policy gates.

The isolated worker owns no Chrome process. It connects only to this worker's
configured loopback CDP. Secrets travel over stdin, never argv or model prompts.
"""

import asyncio
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from core.control_lease import ControlLeaseError
from core.paths import data_dir

ALLOWED_ACTIONS = frozenset(
    {
        "done",
        "search",
        "navigate",
        "go_back",
        "wait",
        "click",
        "input",
        "switch",
        "close",
        "extract",
        "search_page",
        "find_elements",
        "scroll",
        "send_keys",
        "find_text",
        "dropdown_options",
        "select_dropdown",
        "read_page",
    }
)


def configuration():
    """No implicit new Chrome, default profile, cloud provisioning or local fallback."""
    # Windows desktop uses its native tools; legacy CDP may point to another browser.
    if os.environ.get("JERRY_CLOUD_DESKTOP_KIND") == "windows-rdp":
        return None
    if os.environ.get("DODO_BROWSER_USE", "1") == "0":
        return None
    endpoint = (
        os.environ.get("JERRY_CLOUD_CDP")
        if os.environ.get("JERRY_CLOUD_WORKER") == "1"
        else os.environ.get("DODO_BROWSER_USE_CDP")
    )
    if not endpoint:
        return None
    try:
        parsed = urlsplit(endpoint)
        if (
            parsed.scheme != "http"
            or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}
            or not parsed.port
            or parsed.username
            or parsed.password
            or parsed.query
            or parsed.fragment
            or parsed.path not in {"", "/"}
        ):
            return None
    except ValueError:
        return None
    runtime = Path(
        os.environ.get(
            "DODO_BROWSER_USE_PYTHON", str(data_dir() / "browser-use/bin/python")
        )
    )
    return (str(runtime), endpoint) if runtime.is_file() else None


async def _stop(process):
    if process.returncode is None:
        process.terminate()
        try:
            await asyncio.wait_for(process.wait(), 5)
        except asyncio.TimeoutError:
            process.kill()
            await process.wait()


async def _reply(process, payload):
    process.stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode())
    await process.stdin.drain()


async def _read(process):
    line = await process.stdout.readline()
    if not line:
        raise RuntimeError("Browser Use worker disconnected")
    return json.loads(line)


async def _gate(owner, process, message):
    """Drain the child before relinquishing a leaf action, including on cancel."""
    phase = message.get("phase")
    if phase == "human":
        await owner.request_human_help(
            str(message.get("reason", "请处理浏览器验证。"))[:500]
        )
        await _reply(
            process, {"ok": True, "epoch": owner.control_lease.snapshot()["epoch"]}
        )
        return
    if phase not in {"observe", "action"}:
        raise RuntimeError("Unknown Browser Use gate")
    epoch = await owner._wait_for_control()
    if phase == "action" and message.get("epoch") != epoch:
        await _reply(
            process,
            {
                "ok": False,
                "error": "Control changed. Discard old actions and observe the current page again.",
            },
        )
        return
    name = message.get("name", "snapshot")
    params = message.get("params") or {}
    if phase == "action":
        if name not in ALLOWED_ACTIONS:
            await _reply(process, {"ok": False, "error": "Action unavailable in jerry助手."})
            return
        if name == "navigate":
            try:
                target = urlsplit(params.get("url", ""))
                valid = (
                    target.scheme in {"http", "https"}
                    and target.hostname
                    and not target.username
                    and not target.password
                )
            except ValueError:
                valid = False
            if not valid:
                await _reply(
                    process,
                    {
                        "ok": False,
                        "error": "Only HTTP/HTTPS page navigation without embedded credentials is allowed.",
                    },
                )
                return
    policy = await owner._evaluator.classify(
        "execute_browser", {"action": name, "params": params}
    )
    if policy.route != "host" or policy.require_confirmation:
        await _reply(
            process,
            {
                "ok": False,
                "error": "jerry助手 policy did not authorize this browser action.",
            },
        )
        return
    async with owner.control_lease.agent_action(
        expected_epoch=epoch, cancel_event=owner._cancel_event
    ):
        owner._send_or_queue(
            "agent_progress",
            {
                "tool": "run_browser_task",
                "status": "running",
                "backend": "browser_use",
                "detail": "Browser Use · "
                + ("读取当前网页" if phase == "observe" else name),
            },
        )
        await _reply(process, {"ok": True, "epoch": epoch})
        try:
            released = await asyncio.wait_for(_read(process), 45)
            if released.get("type") != "release":
                raise RuntimeError("Browser Use action did not release its lease")
            if phase == "observe" and released.get("ok"):
                owner.control_lease.observed(epoch)
        except BaseException:
            # Cannot acknowledge takeover while an isolated tool can still act.
            await owner._finish_real_work(_stop(process))
            raise


async def run(owner, task):
    configured = configuration()
    if configured is None:
        return {
            "status": "error",
            "message": "Browser Use 未配置：需要独立运行环境及本电脑的可见 Chrome CDP；不会改用其他电脑。",
        }
    from core.settings import get_agent_model_config

    config = getattr(owner, "_browser_model_config", None) or get_agent_model_config()
    if config.get("provider") == "workbuddy":
        return {"status": "error", "message": "WorkBuddy 当前通过 Jerry 辅助功能操作浏览器，不支持 Browser Use 子执行器；请使用现有辅助功能工具。"}
    key = config["api_key"]
    if not key:
        return {"status": "error", "message": "请先配置所选模型的 API Key。"}
    with tempfile.TemporaryDirectory(prefix="dodo-browser-use-private-") as temporary:
        return await _run_worker(owner, task, key, configured, temporary, config)


async def _run_worker(owner, task, key, configured, temporary, config=None):
    python, endpoint = configured
    worker = Path(__file__).with_name("browser_use_worker.py")
    env = {
        k: v
        for k, v in os.environ.items()
        if not any(
            word in k.upper() for word in ("TOKEN", "API_KEY", "SECRET", "PASSWORD")
        )
    }
    env.update(
        TMPDIR=temporary,
        BROWSER_USE_CONFIG_DIR=temporary,
        ANONYMIZED_TELEMETRY="false",
        BROWSER_USE_LOGGING_LEVEL="error",
        OTEL_SDK_DISABLED="true",
    )
    process = await asyncio.create_subprocess_exec(
        python,
        "-u",
        str(worker),
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
        cwd=temporary,
        env=env,
        limit=1024 * 1024,
    )

    async def consume():
        await _reply(
            process,
            {
                "model_config": config or {},
                "task": task[:12000],
                "api_key": key,
                "cdp": endpoint,
                "allowed_actions": sorted(ALLOWED_ACTIONS),
            },
        )
        while True:
            message = await _read(process)
            if message.get("type") == "gate":
                await _gate(owner, process, message)
            elif message.get("type") == "result":
                return message["result"]
            else:
                raise RuntimeError("Invalid Browser Use worker message")

    try:
        return await owner.control_lease.wait_for(consume(), timeout=240 if (config or {}).get("use_subscription") else 110)
    except asyncio.CancelledError:
        raise
    except (OSError, RuntimeError, ValueError, asyncio.TimeoutError, ControlLeaseError):
        return {
            "status": "error",
            "backend": "browser_use",
            "message": "浏览器任务未完成或已中断。请观察当前网页后决定是否继续，不能假定提交操作未发生。",
        }
    finally:
        await owner._finish_real_work(_stop(process))
