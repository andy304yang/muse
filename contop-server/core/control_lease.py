"""Per-desktop execution gate. A takeover ACK is safe only after acquire_manual.

The peer owns manual-input serialization and drains it before calling resume.
This class is event-loop confined; callbacks receive copies of public state.
"""
import asyncio
import inspect
import logging
import time
from contextlib import asynccontextmanager


class ControlLeaseError(RuntimeError):
    """The action is closed or belongs to an obsolete desktop epoch."""


class ControlLease:
    def __init__(self, on_change=None):
        self.on_change = on_change
        self._mode = "agent"
        self._epoch = 0
        self._reason = ""
        self._closed = False
        self._active = False
        self._changed = asyncio.Event()
        self._paused_at = None
        self._paused_total = 0.0
        self._needs_observation = False

    def snapshot(self) -> dict:
        return {"mode": self._mode, "epoch": self._epoch,
                "reason": self._reason,
                "resumable": not self._closed and self._mode != "agent"}

    @property
    def active_time(self) -> float:
        """Monotonic clock excluding time spent outside agent mode."""
        now = time.monotonic()
        paused = now - self._paused_at if self._paused_at is not None else 0
        return now - self._paused_total - paused

    @property
    def needs_observation(self) -> bool:
        return self._needs_observation

    def observed(self, epoch: int) -> None:
        if epoch == self._epoch and self._mode == "agent" and not self._closed:
            self._needs_observation = False

    def _wake(self):
        changed, self._changed = self._changed, asyncio.Event()
        changed.set()

    def _transition(self, mode, reason):
        now = time.monotonic()
        if mode != "agent" and self._paused_at is None:
            self._paused_at = now
        elif mode == "agent" and self._paused_at is not None:
            self._paused_total += now - self._paused_at
            self._paused_at = None
        self._mode, self._reason = mode, reason
        self._epoch += 1
        self._needs_observation = True
        self._wake()
        if self.on_change is not None:
            try:
                result = self.on_change(self.snapshot())
                if inspect.isawaitable(result):
                    task = asyncio.create_task(result)
                    task.add_done_callback(self._callback_done)
            except Exception:
                logging.getLogger(__name__).exception("Control state callback failed")

    @staticmethod
    def _callback_done(task):
        if not task.cancelled() and task.exception():
            logging.getLogger(__name__).error("Control state callback failed: %s", task.exception())

    def _check_open(self):
        if self._closed:
            raise ControlLeaseError("Control lease is closed.")

    async def _wait_change(self, cancel_event=None):
        if cancel_event is None:
            await self._changed.wait()
            return
        changed = asyncio.create_task(self._changed.wait())
        cancelled = asyncio.create_task(cancel_event.wait())
        try:
            await asyncio.wait((changed, cancelled), return_when=asyncio.FIRST_COMPLETED)
            if cancel_event.is_set():
                raise asyncio.CancelledError
        finally:
            changed.cancel()
            cancelled.cancel()
            await asyncio.gather(changed, cancelled, return_exceptions=True)

    async def wait_for_agent(self, cancel_event=None) -> int:
        while True:
            self._check_open()
            if cancel_event is not None and cancel_event.is_set():
                raise asyncio.CancelledError
            if self._mode == "agent":
                return self._epoch
            await self._wait_change(cancel_event)

    async def acquire_manual(self, reason="") -> dict:
        self._check_open()
        if self._mode == "manual":
            return self.snapshot()
        if self._mode != "pausing":
            self._transition("pausing", reason)
        epoch = self._epoch
        while self._active:
            await self._wait_change()
            self._check_open()
            if self._epoch != epoch:
                raise ControlLeaseError("Takeover was revoked before tools drained.")
        self._check_open()
        if self._mode == "pausing" and self._epoch == epoch:
            self._transition("manual", reason)
        elif self._mode != "manual":
            raise ControlLeaseError("Takeover was revoked.")
        return self.snapshot()

    async def resume(self) -> dict:
        """Peer MUST drain its manual-input lock before calling this method."""
        self._check_open()
        if self._mode == "pausing":
            raise ControlLeaseError("Takeover is still draining agent tools.")
        epoch = self._epoch
        while self._active:
            await self._wait_change()
            self._check_open()
            if self._epoch != epoch:
                raise ControlLeaseError("Resume was revoked.")
        self._transition("agent", "")
        return self.snapshot()

    async def request_human(self, reason) -> dict:
        self._check_open()
        # Never revoke a manual owner's live input session.
        if self._mode not in ("manual", "pausing"):
            self._transition("waiting_for_human", reason)
        return self.snapshot()

    async def disconnected(self) -> dict:
        if not self._closed and self._mode in ("manual", "pausing"):
            self._transition("waiting_for_human", "Manual controller disconnected")
        return self.snapshot()

    async def close(self) -> None:
        if not self._closed:
            self._closed = True
            self._transition("waiting_for_human", "Control lease closed")
        while self._active:
            await self._wait_change()

    @asynccontextmanager
    async def agent_action(self, *, expected_epoch=None, cancel_event=None):
        """Serialize complete tools; reject queued actions across a handoff.

        Callers must shield/drain thread-backed work before leaving this scope.
        This context is deliberately non-reentrant: orchestration tools gate
        their leaf tools, never hold a lease while awaiting human input.
        """
        epoch = self._epoch if expected_epoch is None else expected_epoch
        while True:
            await self.wait_for_agent(cancel_event)
            if epoch != self._epoch:
                raise ControlLeaseError("Desktop changed. Observe again and replan; do not replay this action.")
            if not self._active:
                self._active = True
                break
            await self._wait_change(cancel_event)
        try:
            yield epoch
        finally:
            self._active = False
            self._wake()

    async def wait_for(self, awaitable, timeout: float, *, remaining_budget=None):
        """Like wait_for, with an active-time budget and cancellation cleanup."""
        task = asyncio.ensure_future(awaitable)
        deadline = self.active_time + timeout
        try:
            while not task.done():
                self._check_open()
                remaining = deadline - self.active_time
                if remaining_budget is not None:
                    remaining = min(remaining, remaining_budget())
                if remaining <= 0:
                    raise asyncio.TimeoutError
                changed = asyncio.create_task(self._changed.wait())
                race = asyncio.create_task(asyncio.wait((task, changed), return_when=asyncio.FIRST_COMPLETED))
                try:
                    await asyncio.wait_for(
                        race,
                        timeout=(min(remaining, 0.1) if remaining_budget is not None else remaining)
                        if self._mode == "agent" else None,
                    )
                except asyncio.TimeoutError:
                    if remaining_budget is None:
                        raise
                    # Recompute phase-specific budgets without cancelling the work.
                finally:
                    race.cancel()
                    changed.cancel()
                    await asyncio.gather(race, changed, return_exceptions=True)
            return task.result()
        finally:
            if not task.done():
                task.cancel()
                # A protected tool may be waiting for a real worker thread.
                # Repeated cancellation must not detach that worker's lease.
                while not task.done():
                    try:
                        await asyncio.shield(task)
                    except asyncio.CancelledError:
                        continue
                    except Exception:
                        break
            if not task.cancelled():
                task.exception()
