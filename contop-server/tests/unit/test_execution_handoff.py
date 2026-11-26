"""Execution safety tests use fake tools, never real GUI input."""
import asyncio
import inspect
import threading
from contextlib import nullcontext
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from core.control_lease import ControlLease
from core import execution_agent as execution


async def checkpoint():
    for _ in range(10):
        await asyncio.sleep(0)


@pytest.fixture
def agent(monkeypatch, tmp_path):
    monkeypatch.setattr(execution, "_plan_context", None)
    monkeypatch.setattr("core.agent_tools._status_callback", None)
    monkeypatch.setattr("tools.docker_sandbox.DockerSandbox._status_callback", None)
    monkeypatch.setattr("core.agent_tools._cu_progress_callback", None)
    monkeypatch.setattr(execution, "_SESSIONS_DB_PATH", str(tmp_path / "sessions.db"))
    monkeypatch.setattr(execution, "DatabaseSessionService", MagicMock())
    monkeypatch.setattr(execution, "Runner", MagicMock())
    monkeypatch.setattr(execution, "LlmLogger", MagicMock())
    monkeypatch.setattr(execution, "init_tracing", lambda: None)
    monkeypatch.setattr(execution, "tool_span", lambda *args: nullcontext())
    monkeypatch.setattr(execution, "agent_span", lambda *args: nullcontext())
    monkeypatch.setattr(execution, "audit_logger", MagicMock(log=AsyncMock()))
    monkeypatch.setattr(execution, "reset_cu_client", MagicMock())
    for name in ("get_gemini_api_key", "get_openai_api_key", "get_anthropic_api_key", "get_openrouter_api_key"):
        monkeypatch.setattr("core.settings." + name, lambda: "")
    result = execution.ExecutionAgent()
    result._evaluator.classify = AsyncMock(return_value=SimpleNamespace(route="host", require_confirmation=False))
    result._send_message_fn = MagicMock()
    result.control_lease = ControlLease()
    return result


async def test_signature_and_adk_schema_preserved(agent):
    from google.adk.tools import FunctionTool

    async def click(x: int, y: int = 2) -> dict:
        """Fake click."""
        return {"status": "success"}

    wrapped = agent._guard_tool(click)
    assert inspect.signature(wrapped) == inspect.signature(click)
    assert wrapped.__name__ == "click"
    assert FunctionTool(wrapped)._get_declaration() == FunctionTool(click)._get_declaration()
    assert await agent._guard_tool(FunctionTool(click)).func(1) == {"status": "success"}


async def test_takeover_waits_for_whole_nested_gui_loop(agent):
    started, release = asyncio.Event(), asyncio.Event()
    actions = []

    async def execute_computer_use(instruction: str):
        actions.append("nested first")
        started.set()
        await release.wait()
        actions.append("nested last")
        return {"status": "success"}

    running = asyncio.create_task(agent._guard_tool(execute_computer_use)("task"))
    await started.wait()
    takeover = asyncio.create_task(agent.control_lease.acquire_manual())
    await checkpoint()
    assert not takeover.done()
    release.set()
    await running
    assert (await takeover)["mode"] == "manual"
    assert actions == ["nested first", "nested last"]


async def test_browser_use_orchestration_does_not_hold_outer_lease(agent):
    async def run_browser_task(task: str):
        assert not agent.control_lease._active
        await agent.control_lease.acquire_manual()
        await agent.control_lease.resume()
        async with agent.control_lease.agent_action():
            assert agent.control_lease._active
        return {"status": "success"}
    assert await agent._guard_tool(run_browser_task)("test") == {"status": "success"}


async def test_browser_use_enabled_blocks_legacy_actions_but_keeps_verification(agent):
    calls = []

    async def execute_browser(action: str):
        calls.append(action)
        return {"status": "success"}

    agent._browser_use_enabled = True
    tool = agent._guard_tool(execute_browser)
    assert (await tool("navigate"))["error_code"] == "browser_use_required"
    assert (await tool("snapshot"))["status"] == "success"
    assert (await tool("extract_text"))["status"] == "success"
    assert calls == ["snapshot", "extract_text"]
    agent._browser_use_enabled = False
    assert (await tool("navigate"))["status"] == "success"


async def test_browser_task_recovers_after_resume_without_native_ui(agent):
    agent._browser_use_enabled = True
    await agent.control_lease.acquire_manual()
    await agent.control_lease.resume()

    async def connect_qq_mail():
        pytest.fail("Must not act before a fresh observation")

    result = await agent._guard_tool(connect_qq_mail)()
    assert result["error_code"] == "fresh_observation_required"
    assert "run_browser_task" in result["output"]

    async def run_browser_task(task: str):
        epoch = await agent._wait_for_control()
        async with agent.control_lease.agent_action(expected_epoch=epoch):
            agent.control_lease.observed(epoch)
        assert not agent.control_lease.needs_observation
        return {"status": "success"}

    assert await agent._guard_tool(run_browser_task)("Open the inbox") == {"status": "success"}


async def test_repeated_cancellation_cannot_detach_to_thread(agent):
    loop = asyncio.get_running_loop()
    started, release = asyncio.Event(), threading.Event()
    finished = threading.Event()

    def click():
        loop.call_soon_threadsafe(started.set)
        release.wait()
        finished.set()
        return {"status": "success"}

    running = asyncio.create_task(agent._guard_tool(click)())
    try:
        await started.wait()
        running.cancel()
        await checkpoint()
        takeover = asyncio.create_task(agent.control_lease.acquire_manual())
        running.cancel()
        await checkpoint()
        assert not running.done()
        assert not takeover.done()
        assert not finished.is_set()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await running
    assert (await takeover)["mode"] == "manual"
    assert finished.is_set()


async def test_stale_queued_tool_returns_error_and_observation_required(agent):
    calls = []

    async def click():
        calls.append("clicked")
        return {"status": "success"}

    async def observe_screen():
        return {"status": "success"}

    await agent.control_lease.acquire_manual()
    old = asyncio.create_task(agent._guard_tool(click)())
    await checkpoint()
    await agent.control_lease.resume()
    assert (await old)["error_code"] == "fresh_observation_required"
    assert (await agent._guard_tool(click)())["status"] == "error"
    await agent._guard_tool(observe_screen)()
    assert (await agent._guard_tool(click)())["status"] == "success"
    assert calls == ["clicked"]


async def test_old_model_batch_is_rejected_even_after_fresh_observation(agent):
    context = SimpleNamespace(agent_name="contop_executor")
    agent._model_epochs[context.agent_name] = agent.control_lease.snapshot()["epoch"]
    await agent.control_lease.acquire_manual()
    await agent.control_lease.resume()
    agent.control_lease.observed(agent.control_lease.snapshot()["epoch"])
    result = await agent._before_tool_callback(SimpleNamespace(name="execute_gui"), {}, context)
    assert result["error_code"] == "fresh_observation_required"
    agent._evaluator.classify.assert_not_called()


async def test_observe_and_click_in_same_resumed_model_batch_rejected(agent):
    context = SimpleNamespace(agent_name="contop_executor")
    await agent.control_lease.acquire_manual()
    await agent.control_lease.resume()
    agent._model_epochs[context.agent_name] = agent.control_lease.snapshot()["epoch"]
    agent._model_requires_observation[context.agent_name] = True

    async def observe_screen():
        return {"status": "success"}

    async def click():
        pytest.fail("Must get a new model decision after observing")

    assert await agent._before_tool_callback(SimpleNamespace(name="observe_screen"), {}, context) is None
    await agent._guard_tool(observe_screen)()
    assert not agent.control_lease.needs_observation
    assert await agent._before_tool_callback(SimpleNamespace(name="click"), {}, context) is None
    assert (await agent._guard_tool(click)())["status"] == "error"


async def test_human_tool_waits_for_explicit_resume_and_cancel_unblocks(agent):
    waiting = asyncio.create_task(agent._guard_tool(agent.request_human_help)("Please log in"))
    await checkpoint()
    assert agent.control_lease.snapshot()["mode"] == "waiting_for_human"
    assert not waiting.done()
    agent._send_message_fn.assert_called_with("agent_human_help", agent.control_lease.snapshot())
    await agent.control_lease.acquire_manual()
    await agent.control_lease.disconnected()
    await checkpoint()
    assert not waiting.done()
    await agent.control_lease.resume()
    assert (await waiting)["error_code"] == "fresh_observation_required"
    waiting = asyncio.create_task(agent.request_human_help("MFA"))
    await checkpoint()
    agent.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiting


async def test_sandbox_callback_uses_same_gate(agent, monkeypatch):
    started, release = asyncio.Event(), asyncio.Event()

    async def sandbox(command: str):
        started.set()
        await release.wait()
        return {"status": "success"}

    monkeypatch.setattr(execution, "execute_cli_sandboxed", sandbox)
    agent._evaluator.classify = AsyncMock(return_value=SimpleNamespace(route="sandbox", require_confirmation=True, reason="unsafe", voice_message="Confirm"))
    agent._await_user_confirmation = AsyncMock(return_value=True)
    worker = asyncio.create_task(agent._before_tool_callback(SimpleNamespace(name="execute_cli"), {"command": "fake"}, SimpleNamespace(agent_name="contop_executor")))
    await started.wait()
    takeover = asyncio.create_task(agent.control_lease.acquire_manual())
    await checkpoint()
    assert not takeover.done()
    release.set()
    await worker
    assert (await takeover)["mode"] == "manual"


async def test_planner_gets_guarded_tools_and_security_callbacks(agent, monkeypatch):
    captured = {}
    entered, release = asyncio.Event(), asyncio.Event()

    async def inspect_desktop():
        entered.set()
        await release.wait()
        return {"status": "success"}

    def planning_agent(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace(**kwargs)

    class PlanningRunner:
        def __init__(self, **kwargs):
            self.agent = kwargs["agent"]

        async def run_async(self, **kwargs):
            await self.agent.tools[0]()
            yield SimpleNamespace(is_final_response=lambda: True, content=SimpleNamespace(parts=[SimpleNamespace(text="PLAN\n1. Inspect", thought=False)]))

    monkeypatch.setattr(execution, "LlmAgent", planning_agent)
    monkeypatch.setattr(execution, "Runner", PlanningRunner)
    monkeypatch.setattr(execution, "InMemorySessionService", lambda: SimpleNamespace(create_session=AsyncMock()))
    monkeypatch.setattr(execution, "_plan_context", {
        "tools": [agent._guard_tool(inspect_desktop)], "model": "fake",
        "before_tool_callback": agent._before_tool_callback,
        "after_tool_callback": agent._after_tool_callback,
        "before_model_callback": agent._before_model_callback,
    })
    worker = asyncio.create_task(agent._guard_tool(execution.generate_plan)("Inspect"))
    await entered.wait()
    takeover = asyncio.create_task(agent.control_lease.acquire_manual())
    await checkpoint()
    assert not takeover.done()
    release.set()
    assert (await worker)["error_code"] == "fresh_observation_required"
    assert (await takeover)["mode"] == "manual"
    assert captured["before_tool_callback"] == agent._before_tool_callback
    assert captured["before_model_callback"] == agent._before_model_callback


async def test_browser_requires_new_snapshot_and_new_model_turn(agent):
    calls = []

    async def execute_browser(action: str, params: dict):
        calls.append((action, params))
        return {"status": "success", "tab_id": "same-tab"}

    wrapped = agent._guard_tool(execute_browser)
    await agent.control_lease.acquire_manual()
    await agent.control_lease.resume()
    # Even successful screen observation cannot renew browser eN references.
    agent.control_lease.observed(agent.control_lease.snapshot()["epoch"])
    assert (await wrapped("click", {"ref": "e1"}))["status"] == "error"
    agent._tool_decision.set(("contop_executor", 1))
    assert (await wrapped("snapshot", {}))["tab_id"] == "same-tab"
    assert (await wrapped("click", {"ref": "e1"}))["status"] == "error"
    agent._tool_decision.set(("contop_executor", 2))
    assert (await wrapped("click", {"ref": "e2"}))["status"] == "success"
    assert calls == [("snapshot", {}), ("click", {"ref": "e2"})]


async def test_close_and_cancel_wait_for_async_tools_real_thread(agent):
    started, release = asyncio.Event(), threading.Event()
    loop = asyncio.get_running_loop()

    def thread_work():
        loop.call_soon_threadsafe(started.set)
        release.wait()

    async def execute_gui():
        await asyncio.to_thread(thread_work)
        return {"status": "success"}

    running = asyncio.create_task(agent._guard_tool(execute_gui)())
    try:
        await started.wait()
        agent.cancel()
        running.cancel()
        closing = asyncio.create_task(agent.control_lease.close())
        await checkpoint()
        assert not closing.done()
        assert not running.done()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await running
    await closing


async def test_confirmation_does_not_authorize_stale_action(agent):
    entered, approve = asyncio.Event(), asyncio.Event()

    async def confirm(*args):
        entered.set()
        await approve.wait()
        return True

    async def click():
        pytest.fail("Confirmation before handoff authorized old coordinates")

    agent._await_user_confirmation = confirm
    agent._evaluator.classify = AsyncMock(return_value=SimpleNamespace(route="host", require_confirmation=True, reason="confirm", voice_message="Confirm"))

    async def adk_call():
        result = await agent._before_tool_callback(SimpleNamespace(name="click"), {}, SimpleNamespace(agent_name="contop_executor"))
        return result if result is not None else await agent._guard_tool(click)()

    pending = asyncio.create_task(adk_call())
    await entered.wait()
    await agent.control_lease.acquire_manual()
    await agent.control_lease.resume()
    approve.set()
    assert (await pending)["error_code"] == "fresh_observation_required"


async def test_run_intent_excludes_human_pause_from_timeouts_and_duration(agent, monkeypatch, tmp_path):
    from core import control_lease

    now = [100.0]
    monkeypatch.setattr(control_lease, "time", SimpleNamespace(monotonic=lambda: now[0]))
    monkeypatch.setattr(execution, "MAX_EXECUTION_TIME", 10)
    monkeypatch.setattr(execution, "LLM_CALL_TIMEOUT", 5)
    monkeypatch.setattr(execution, "discover_skills", lambda *args: [])
    monkeypatch.setattr(execution, "_plan_context", None)
    agent._session_cwd = str(tmp_path)
    agent._session_service.create_session = AsyncMock()
    execution.audit_logger.log_session_start = AsyncMock()
    execution.audit_logger.log_session_end = AsyncMock()
    paused = asyncio.Event()
    agent.control_lease.on_change = lambda state: paused.set() if state["mode"] == "waiting_for_human" else None

    async def run_async(**kwargs):
        await agent.request_human_help("login")
        await agent.task_outcome("completed", "Resumed", "Test observation after human resume")
        yield SimpleNamespace(is_final_response=lambda: True, content=SimpleNamespace(parts=[SimpleNamespace(text="Resumed", thought=False, function_call=None)]))

    agent._runner.run_async = run_async
    messages = []
    running = asyncio.create_task(agent.run_intent("test", lambda kind, payload: messages.append((kind, payload))))
    await paused.wait()
    await checkpoint()
    now[0] += 10000
    await checkpoint()
    assert not running.done()
    await agent.control_lease.resume()
    await running
    results = [payload for kind, payload in messages if kind == "agent_result"]
    assert len(results) == 1
    assert results[0]["answer"] == "Resumed"
    assert results[0]["duration_ms"] == 0
    assert "error_code" not in results[0]
    tools = {getattr(t, "name", None) or t.__name__: t for t in agent._agent.tools}
    assert "request_human_help" in tools
    assert all(hasattr(t, "__wrapped__") for t in tools.values())


async def test_rebind_routes_cached_callbacks_confirmation_and_result_to_new_peer(agent, monkeypatch):
    from core import agent_tools
    from tools.docker_sandbox import DockerSandbox

    old, new = MagicMock(), MagicMock()
    agent._running = True
    agent.rebind_transport(old)
    ctx = {"owner": agent, "control_lease": agent.control_lease,
           "send_fn": agent._send_or_queue, "confirm_fn": agent._await_user_confirmation}
    monkeypatch.setattr(execution, "_plan_context", ctx)
    # Simulate callbacks already captured by in-flight tools / planner.
    status, docker_status, plan_progress = agent_tools._status_callback, DockerSandbox._status_callback, ctx["send_fn"]
    await agent._before_tool_callback(SimpleNamespace(name="execute_computer_use"), {}, SimpleNamespace(agent_name="contop_executor"))
    cu_progress = agent_tools._cu_progress_callback
    old.reset_mock()

    agent.rebind_transport(new)
    assert execution._plan_context is ctx
    status("agent_status", {"message": "vision"})
    docker_status("agent_status", {"message": "docker"})
    plan_progress("agent_progress", {"tool": "generate_plan"})
    cu_progress("CU resumed")
    agent._send_agent_result({"answer": "done"})
    confirmation = asyncio.create_task(ctx["confirm_fn"]("planning_agent", {}, "plan_approval", "Approve"))
    await checkpoint()
    request = next(call.args[1] for call in new.call_args_list if call.args[0] == "agent_confirmation_request")
    agent.resolve_confirmation(request["request_id"], True)
    assert await confirmation
    old.assert_not_called()
    assert [call.args[0] for call in new.call_args_list] == [
        "agent_status", "agent_status", "agent_progress", "agent_progress",
        "agent_result", "agent_confirmation_request",
    ]


async def test_idle_rebind_does_not_steal_other_runs_callbacks(agent, monkeypatch):
    from core import agent_tools
    from tools.docker_sandbox import DockerSandbox

    other_status, other_plan = MagicMock(), MagicMock()
    execution.set_status_callback(other_status)
    ctx = {"owner": object(), "control_lease": ControlLease(), "send_fn": other_plan}
    monkeypatch.setattr(execution, "_plan_context", ctx)
    current = MagicMock()
    agent.rebind_transport(current)
    assert agent_tools._status_callback is other_status
    assert DockerSandbox._status_callback is other_status
    assert ctx["send_fn"] is other_plan
    agent._send_agent_result({"answer": "current"})
    current.assert_called_once_with("agent_result", {"answer": "current"})


async def test_detached_status_queues_until_explicit_flush_after_rebind(agent):
    from core import agent_tools

    agent._running = True
    agent.rebind_transport(None)
    cached_status = agent_tools._status_callback
    cached_status("agent_status", {"message": "queued"})
    current = MagicMock()
    agent.rebind_transport(current)
    current.assert_not_called()
    assert agent.flush_queued_messages() == 1
    current.assert_called_once_with("agent_status", {"message": "queued"})


async def test_windows_requires_observation_after_manual_handoff(agent):
    await agent.control_lease.acquire_manual()
    await agent.control_lease.resume()
    calls = []

    async def windows_input():
        calls.append('input')
        return {'status': 'success'}

    async def windows_observe():
        return {'status': 'success'}

    assert (await agent._guard_tool(windows_input)())['error_code'] == 'fresh_observation_required'
    assert calls == []
    assert (await agent._guard_tool(windows_observe)())['status'] == 'success'
    assert (await agent._guard_tool(windows_input)())['status'] == 'success'
    assert calls == ['input']
