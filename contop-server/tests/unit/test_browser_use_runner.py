import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from core import browser_use_runner as runner
from core.control_lease import ControlLease
from core.execution_agent import ExecutionAgent


def owner():
    lease = ControlLease()
    cancelled = asyncio.Event()
    return SimpleNamespace(
        control_lease=lease,
        _cancel_event=cancelled,
        _wait_for_control=lambda: lease.wait_for_agent(cancelled),
        _evaluator=SimpleNamespace(
            classify=AsyncMock(
                return_value=SimpleNamespace(route="host", require_confirmation=False)
            )
        ),
        _send_or_queue=MagicMock(),
        _finish_real_work=ExecutionAgent._finish_real_work,
        request_human_help=AsyncMock(),
    )


async def checkpoint():
    for _ in range(12):
        await asyncio.sleep(0)


def test_configuration_never_uses_cloud_browser_for_local_task(monkeypatch, tmp_path):
    python = tmp_path / "python"
    python.touch()
    monkeypatch.setenv("JERRY_CLOUD_CDP", "http://127.0.0.1:9223")
    monkeypatch.setenv("DODO_BROWSER_USE_PYTHON", str(python))
    monkeypatch.delenv("DODO_BROWSER_USE_CDP", raising=False)
    monkeypatch.delenv("JERRY_CLOUD_WORKER", raising=False)
    assert runner.configuration() is None
    monkeypatch.setenv("JERRY_CLOUD_WORKER", "1")
    assert runner.configuration() == (str(python), "http://127.0.0.1:9223")
    for endpoint in (
        "http://example.com:9223",
        "http://key@127.0.0.1:9223",
        "http://127.0.0.1:9223?token=x",
        "not a URL",
    ):
        monkeypatch.setenv("JERRY_CLOUD_CDP", endpoint)
        assert runner.configuration() is None


async def test_takeover_waits_for_child_action_release(monkeypatch):
    parent = owner()
    process = object()
    replies = []
    entered, release = asyncio.Event(), asyncio.Event()

    async def reply(proc, payload):
        replies.append(payload)
        entered.set()

    async def read(proc):
        await release.wait()
        return {"type": "release", "ok": True}

    monkeypatch.setattr(runner, "_reply", reply)
    monkeypatch.setattr(runner, "_read", read)
    work = asyncio.create_task(
        runner._gate(
            parent,
            process,
            {"phase": "action", "epoch": 0, "name": "click", "params": {"index": 3}},
        )
    )
    await entered.wait()
    takeover = asyncio.create_task(parent.control_lease.acquire_manual())
    await checkpoint()
    assert not takeover.done()
    release.set()
    await work
    assert (await takeover)["mode"] == "manual"
    parent._evaluator.classify.assert_awaited_once()
    assert replies == [{"ok": True, "epoch": 0}]


async def test_cancel_drains_worker_before_manual_ack(monkeypatch):
    parent = owner()
    entered, stopping, drained = asyncio.Event(), asyncio.Event(), asyncio.Event()

    async def reply(*args):
        entered.set()

    async def read(*args):
        await asyncio.Event().wait()

    async def stop(*args):
        stopping.set()
        await drained.wait()

    monkeypatch.setattr(runner, "_reply", reply)
    monkeypatch.setattr(runner, "_read", read)
    monkeypatch.setattr(runner, "_stop", stop)
    work = asyncio.create_task(
        runner._gate(parent, object(), {"phase": "action", "epoch": 0, "name": "click"})
    )
    await entered.wait()
    work.cancel()
    await stopping.wait()
    takeover = asyncio.create_task(parent.control_lease.acquire_manual())
    await checkpoint()
    assert not takeover.done()
    work.cancel()
    await checkpoint()
    assert not takeover.done()
    drained.set()
    with pytest.raises(asyncio.CancelledError):
        await work
    assert (await takeover)["mode"] == "manual"


async def test_stale_actions_rejected_and_fresh_observation_required(monkeypatch):
    parent = owner()
    replies = []
    await parent.control_lease.acquire_manual()
    await parent.control_lease.resume()
    monkeypatch.setattr(
        runner, "_reply", AsyncMock(side_effect=lambda p, r: replies.append(r))
    )
    monkeypatch.setattr(
        runner, "_read", AsyncMock(return_value={"type": "release", "ok": True})
    )
    await runner._gate(
        parent, object(), {"phase": "action", "epoch": 0, "name": "click"}
    )
    assert replies[-1]["ok"] is False
    parent._evaluator.classify.assert_not_awaited()
    assert parent.control_lease.needs_observation
    await runner._gate(parent, object(), {"phase": "observe"})
    assert replies[-1]["ok"] is True
    assert not parent.control_lease.needs_observation


@pytest.mark.parametrize(
    "message",
    [
        {"name": "evaluate", "params": {"code": "document.cookie"}},
        {"name": "read_file", "params": {"file_name": "/etc/passwd"}},
        {"name": "navigate", "params": {"url": "file:///etc/passwd"}},
        {"name": "navigate", "params": {"url": "https://user:secret@example.com"}},
    ],
)
async def test_disallowed_child_actions_never_execute(message, monkeypatch):
    parent = owner()
    reply = AsyncMock()
    monkeypatch.setattr(runner, "_reply", reply)
    await runner._gate(parent, object(), {"phase": "action", "epoch": 0, **message})
    assert reply.call_args.args[1]["ok"] is False
    parent._evaluator.classify.assert_not_awaited()


async def test_human_help_holds_no_action_lease(monkeypatch):
    parent = owner()

    async def human(reason):
        assert not parent.control_lease._active
        await parent.control_lease.request_human(reason)
        await parent.control_lease.resume()

    parent.request_human_help.side_effect = human
    monkeypatch.setattr(runner, "_reply", AsyncMock())
    await runner._gate(parent, object(), {"phase": "human", "reason": "login"})
    parent.request_human_help.assert_awaited_once_with("login")


def test_windows_desktop_rejects_legacy_cdp(monkeypatch, tmp_path):
    python = tmp_path / 'python'
    python.touch()
    monkeypatch.setenv('JERRY_CLOUD_WORKER', '1')
    monkeypatch.setenv('JERRY_CLOUD_DESKTOP_KIND', 'windows-rdp')
    monkeypatch.setenv('JERRY_CLOUD_CDP', 'http://127.0.0.1:19223')
    monkeypatch.setenv('DODO_BROWSER_USE_PYTHON', str(python))
    assert runner.configuration() is None
