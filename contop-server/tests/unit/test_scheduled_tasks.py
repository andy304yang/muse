import asyncio
from datetime import datetime, timezone

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from pydantic import ValidationError

from core import scheduled_tasks as module
from core.scheduled_tasks import ScheduleInput, ScheduledTasks, next_due


class FakeChat:
    def __init__(self):
        self.busy = False
        self.mode = "agent"
        self.configured = True
        self.block = None
        self.calls = []
        self.fail = False
        self.model_error = False
        self._job = None
        self.stopped = False

    def snapshot(self):
        return {
            "running": self.busy,
            "control": {"mode": self.mode},
            "configured": self.configured,
        }

    def start(self, message, *, observer, display_text=None):
        assert not self.busy
        self.calls.append(message)
        self.busy = True

        async def work():
            try:
                if self.block:
                    await self.block.wait()
                if self.fail:
                    observer({"type": "agent_progress", "status": "failed"})
                observer({"type": "agent_result", "answer": "公开页面摘要", **({"error_code": "model_channel_unavailable"} if self.model_error else {})})
            finally:
                self.busy = False

        self._job = asyncio.create_task(work())
        return {"ok": True}

    def stop(self):
        self.stopped = True
        self._job.cancel()


@pytest.fixture
def setup(tmp_path):
    chat = FakeChat()
    now = [1700000000.0]
    return (
        ScheduledTasks(tmp_path / "tasks.sqlite3", lambda: chat, lambda: now[0]),
        chat,
        now,
    )


async def settle(queue):
    if queue._runner:
        await queue._runner


def spec(**kwargs):
    return ScheduleInput(name="测试汇报", prompt="读取公开网页并汇报", **kwargs)


def test_beijing_time_and_weekly_calendar():
    now = datetime.fromisoformat("2023-11-14T00:59:00+00:00").timestamp()
    assert (
        datetime.fromtimestamp(
            next_due(spec().model_dump(mode="json"), now, now), timezone.utc
        ).isoformat()
        == "2023-11-14T01:00:00+00:00"
    )
    assert (
        datetime.fromtimestamp(
            next_due(spec(kind="weekly", weekday=0).model_dump(mode="json"), now, now),
            timezone.utc,
        ).isoformat()
        == "2023-11-20T01:00:00+00:00"
    )


@pytest.mark.parametrize(
    "values",
    [
        {"name": " "},
        {"prompt": " "},
        {"timezone": "No/SuchZone"},
        {"at": "25:00"},
        {"at": "9:00"},
        {"interval_minutes": 0},
        {"weekday": 7},
        {"kind": "once"},
        {"kind": "once", "run_at": "2026-10-22T09:00:00"},
    ],
)
def test_invalid_inputs(values):
    with pytest.raises(ValidationError):
        ScheduleInput(**({"name": "test", "prompt": "test"} | values))


async def test_due_task_runs_once_and_does_not_overlap(setup):
    q, chat, now = setup
    chat.block = asyncio.Event()
    identity = q.save(spec(kind="interval", interval_minutes=1, enabled=True))["id"]
    now[0] += 60
    await q.tick()
    await asyncio.sleep(0)
    assert len(chat.calls) == 1
    now[0] += 600
    await q.tick()
    assert len(q.listing()["runs"]) == 1
    assert q.run_now(identity)["run_id"] == q.listing()["runs"][0]["id"]
    chat.block.set()
    await settle(q)
    assert q.listing()["runs"][0]["status"] == "returned"
    assert q.listing()["unseen_count"] == 1
    run_id = q.listing()["runs"][0]["id"]
    q.mark_read(run_id)
    assert q.listing()["unseen_count"] == 0
    assert "业务结果" in q.run_detail(run_id)["run"]["detail"]


async def test_manual_and_other_tasks_queue_without_stealing(setup):
    q, chat, _ = setup
    identity = q.save(spec())["id"]
    q.run_now(identity)
    chat.mode = "manual"
    await q.tick()
    await settle(q)
    assert not chat.calls and q.listing()["runs"][0]["status"] == "queued"
    chat.mode, chat.busy = "agent", True
    await q.tick()
    await settle(q)
    assert not chat.calls
    chat.busy = False
    await q.tick()
    await settle(q)
    assert len(chat.calls) == 1


async def test_pause_delete_retains_reports(setup):
    q, chat, _ = setup
    identity = q.save(spec())["id"]
    q.run_now(identity)
    q.toggle(identity, False)
    await q.tick()
    assert not chat.calls and q.listing()["runs"][0]["status"] == "cancelled"
    q.delete(identity)
    assert q.listing()["tasks"] == [] and q.listing()["runs"]


async def test_restart_coalesces_missed_days_and_marks_uncertain_work(setup):
    q, chat, now = setup
    q.save(spec(enabled=True))
    now[0] += 5 * 86400
    restarted = ScheduledTasks(q.path, lambda: chat, lambda: now[0])
    await restarted.start()
    await settle(restarted)
    assert len(chat.calls) == 1 and len(restarted.listing()["runs"]) == 1
    await restarted.tick()
    await settle(restarted)
    assert len(chat.calls) == 1
    await restarted.close()
    run_id = restarted.listing()["runs"][0]["id"]
    with restarted.db() as db:
        db.execute(
            "UPDATE schedule_runs SET status='running',finished_at=NULL WHERE id=?",
            (run_id,),
        )
    again = ScheduledTasks(q.path, lambda: chat, lambda: now[0])
    await again.start()
    assert again.run_detail(run_id)["run"]["status"] == "interrupted"
    assert len(chat.calls) == 1
    await again.close()


async def test_active_cancel_drains_owned_job(setup):
    q, chat, _ = setup
    chat.block = asyncio.Event()
    identity = q.save(spec())["id"]
    run_id = q.run_now(identity)["run_id"]
    await q.tick()
    await asyncio.sleep(0)
    await q.stop_run(run_id)
    assert chat.stopped and chat._job.done() and not chat.busy
    assert q.run_detail(run_id)["run"]["status"] == "cancelled"


async def test_tool_failure_is_needs_review(setup):
    q, chat, _ = setup
    chat.fail = True
    run_id = q.run_now(q.save(spec())["id"])["run_id"]
    await q.tick()
    await settle(q)
    assert q.run_detail(run_id)["run"]["status"] == "needs_review"
    assert q.run_detail(run_id)["verified"] is False


async def test_single_scheduler_owns_db(setup):
    q, chat, now = setup
    await q.start()
    other = ScheduledTasks(q.path, lambda: chat, lambda: now[0])
    try:
        with pytest.raises(RuntimeError, match="Only one"):
            await other.start()
    finally:
        await q.close()
        await other.close()


async def test_real_apscheduler_triggers_once_without_manual_tick(tmp_path):
    chat = FakeChat()
    q = ScheduledTasks(tmp_path / "timer.sqlite3", lambda: chat)
    q.save(
        spec(
            kind="once",
            run_at=datetime.fromtimestamp(module.time.time() + 0.1, timezone.utc),
            enabled=True,
        )
    )
    await q.start()
    try:
        async with asyncio.timeout(5):
            while not chat.calls:
                await asyncio.sleep(0.05)
        await settle(q)
        assert len(chat.calls) == 1 and not q.listing()["tasks"][0]["enabled"]
        assert q.listing()["runs"][0]["status"] == "returned"
    finally:
        await q.close()


def test_edit_cancels_queued_prompt_and_once_rejects_past(setup):
    q, _, now = setup
    identity = q.save(spec())["id"]
    old = q.run_now(identity)["run_id"]
    q.save(ScheduleInput(name="更新", prompt="新任务"), identity)
    assert q.run_detail(old)["run"]["status"] == "cancelled"
    assert q.run_detail(q.run_now(identity)["run_id"])["run"]["prompt"] == "新任务"
    with pytest.raises(HTTPException):
        q.save(
            spec(kind="once", run_at=datetime.fromtimestamp(now[0] - 1, timezone.utc))
        )
    with pytest.raises(HTTPException):
        q.run_now("missing")


async def test_api_cloud_boundary(setup, monkeypatch):
    q, _, _ = setup
    monkeypatch.setattr(module, "_service", q)
    monkeypatch.setenv("JERRY_CLOUD_WORKER", "1")
    app = FastAPI()
    app.include_router(module.router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as c:
        response = await c.post("/api/schedules", json=spec().model_dump(mode="json"))
        assert response.status_code == 200
        identity = response.json()["id"]
        assert (await c.get("/api/schedules")).json()["tasks"][0]["id"] == identity
        run_id = (await c.post(f"/api/schedules/{identity}/run", json={})).json()[
            "run_id"
        ]
        assert (await c.get(f"/api/schedules/runs/{run_id}")).json()["run"][
            "status"
        ] == "queued"
        assert (
            await c.post(f"/api/schedules/runs/{run_id}/stop", json={})
        ).status_code == 200
        assert (await c.post("/api/schedules", json={"name": "x"})).status_code == 422
        monkeypatch.delenv("JERRY_CLOUD_WORKER")
        assert (await c.get("/api/schedules")).status_code == 503


def test_gateway_allows_only_fixed_schedule_endpoints():
    from core.cloud_gateway import permitted

    identity = "a" * 32
    for method, path in [
        ("GET", "api/schedules"),
        ("POST", "api/schedules"),
        ("POST", f"api/schedules/{identity}/update"),
        ("POST", f"api/schedules/{identity}/toggle"),
        ("POST", f"api/schedules/runs/{identity}/stop"),
        ("GET", f"api/schedules/runs/{identity}"),
    ]:
        assert permitted(method, path)
    for method, path in [
        ("GET", f"api/schedules/{identity}/delete"),
        ("POST", "api/schedules/../local-chat/send"),
        ("POST", f"api/schedules/runs/{identity}/execute"),
    ]:
        assert not permitted(method, path)


async def test_execution_window_uses_program_clock_not_latest_message_time(setup):
    q, chat, _ = setup
    q.run_now(q.save(spec())['id'])
    await q.tick()
    await settle(q)
    prompt = chat.calls[0].text
    assert '2023-11-15T06:13:20+08:00' in prompt
    assert '2023-11-14T06:13:20+08:00' in prompt
    assert '不能把今天/昨天分组整体当成过去24小时' in prompt


async def test_model_channel_failure_is_needs_review(setup):
    q, chat, _ = setup
    chat.model_error = True
    run_id = q.run_now(q.save(spec())["id"])["run_id"]
    await q.tick()
    await settle(q)
    assert q.run_detail(run_id)["run"]["status"] == "needs_review"
    assert q.run_detail(run_id)["verified"] is False
