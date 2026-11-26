"""Deterministic lease tests: no desktop, model, or network required."""
import asyncio

import pytest

from core.control_lease import ControlLease, ControlLeaseError


async def checkpoint():
    # Flush ready tasks, without depending on elapsed wall time.
    for _ in range(10):
        await asyncio.sleep(0)


async def test_takeover_drains_and_invalidates_queued_actions():
    changes = []
    lease = ControlLease(on_change=changes.append)
    entered, release = asyncio.Event(), asyncio.Event()

    async def running():
        async with lease.agent_action():
            entered.set()
            await release.wait()

    async def queued():
        async with lease.agent_action():
            pytest.fail("Old coordinates ran after handoff")

    worker = asyncio.create_task(running())
    await entered.wait()
    stale = asyncio.create_task(queued())
    await checkpoint()
    takeover = asyncio.create_task(lease.acquire_manual("inspect"))
    await checkpoint()
    assert lease.snapshot()["mode"] == "pausing"
    assert not takeover.done()
    release.set()
    await worker
    manual = await takeover
    assert manual["mode"] == "manual"
    assert manual["resumable"]
    await lease.resume()
    with pytest.raises(ControlLeaseError, match="Observe again"):
        await stale
    assert lease.snapshot()["epoch"] > manual["epoch"]
    assert [s["mode"] for s in changes] == ["pausing", "manual", "agent"]


async def test_disconnect_rewire_and_close():
    lease = ControlLease()
    original = lease.snapshot()
    assert await lease.disconnected() == original
    await lease.acquire_manual()
    changes = []
    lease.on_change = changes.append
    manual_epoch = lease.snapshot()["epoch"]
    await lease.disconnected()
    assert changes[-1]["mode"] == "waiting_for_human"
    assert changes[-1]["resumable"]
    assert changes[-1]["epoch"] > manual_epoch
    waiter = asyncio.create_task(lease.wait_for_agent())
    await checkpoint()
    assert not waiter.done()
    await lease.close()
    with pytest.raises(ControlLeaseError, match="closed"):
        await waiter
    assert not lease.snapshot()["resumable"]
    with pytest.raises(ControlLeaseError):
        await lease.resume()
    with pytest.raises(ControlLeaseError):
        async with lease.agent_action():
            pytest.fail("closed lease allowed action")


async def test_disconnect_during_takeover_never_acknowledges_manual():
    lease = ControlLease()
    async with lease.agent_action():
        takeover = asyncio.create_task(lease.acquire_manual())
        await checkpoint()
        await lease.disconnected()
        with pytest.raises(ControlLeaseError):
            await takeover
    assert lease.snapshot()["mode"] == "waiting_for_human"


async def test_cancelled_takeover_stays_fenced():
    lease = ControlLease()
    async with lease.agent_action():
        takeover = asyncio.create_task(lease.acquire_manual())
        await checkpoint()
        takeover.cancel()
        with pytest.raises(asyncio.CancelledError):
            await takeover
    assert lease.snapshot()["mode"] == "pausing"
    assert (await lease.acquire_manual())["mode"] == "manual"


async def test_human_wait_cancel_and_explicit_resume():
    lease = ControlLease()
    await lease.request_human("login")
    assert lease.snapshot()["reason"] == "login"
    cancelled = asyncio.Event()
    waiter = asyncio.create_task(lease.wait_for_agent(cancelled))
    await checkpoint()
    cancelled.set()
    with pytest.raises(asyncio.CancelledError):
        await waiter
    assert lease.snapshot()["mode"] == "waiting_for_human"
    await lease.resume()
    assert lease.needs_observation
    lease.observed(lease.snapshot()["epoch"] - 1)
    assert lease.needs_observation
    lease.observed(lease.snapshot()["epoch"])
    assert not lease.needs_observation


async def test_pause_does_not_spend_timeout_budget(monkeypatch):
    now = [100.0]
    monkeypatch.setattr("core.control_lease.time.monotonic", lambda: now[0])
    lease = ControlLease()
    finish = asyncio.Event()
    task = asyncio.create_task(lease.wait_for(finish.wait(), timeout=5))
    await checkpoint()
    now[0] += 2
    await lease.request_human("CAPTCHA")
    await checkpoint()
    now[0] += 10000
    assert lease.active_time == 102
    await lease.resume()
    await checkpoint()
    assert not task.done()
    finish.set()
    assert await task
    assert lease.active_time == 102


async def test_active_budget_expires_and_cleans_child(monkeypatch):
    now = [100.0]
    monkeypatch.setattr("core.control_lease.time.monotonic", lambda: now[0])
    lease = ControlLease()
    stopped = asyncio.Event()

    async def forever():
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    task = asyncio.create_task(lease.wait_for(forever(), timeout=5))
    await checkpoint()
    now[0] += 6
    lease._wake()
    with pytest.raises(asyncio.TimeoutError):
        await task
    assert stopped.is_set()


async def test_close_drains_running_action_but_wakes_waiters():
    lease = ControlLease()
    async with lease.agent_action():
        closing = asyncio.create_task(lease.close())
        await checkpoint()
        assert not closing.done()
        with pytest.raises(ControlLeaseError):
            await lease.wait_for_agent()
    await closing
