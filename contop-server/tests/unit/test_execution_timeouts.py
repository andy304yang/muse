"""Regression: ADK __anext__ may execute a long browser tool between events."""
import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from google.genai import types
from google.adk.events import Event

from core.execution_agent import ExecutionAgent


@pytest.mark.asyncio
@pytest.mark.parametrize('scenario', ['long_tool', 'stalled_model', 'total_limit', 'model_after_tool'])
async def test_phase_timeout(scenario):
    messages = []
    with patch('core.settings.get_gemini_api_key', return_value='test'), \
         patch('core.execution_agent.LLM_CALL_TIMEOUT', 0.03), \
         patch('core.execution_agent.MAX_EXECUTION_TIME', 0.12 if scenario == 'total_limit' else 2), \
         patch('core.execution_agent.audit_logger') as audit:
        audit.log = AsyncMock()
        audit.log_session_start = AsyncMock()
        audit.log_session_end = AsyncMock()
        agent = ExecutionAgent()
        agent._session_service.create_session = AsyncMock()
        cleaned = []

        async def events(**kwargs):
            try:
                if scenario != 'stalled_model':
                    # Exercise the actual before-tool callback's phase transition.
                    agent._cancelled = True
                    await agent._before_tool_callback(MagicMock(), {}, MagicMock())
                    agent._cancelled = False
                await asyncio.sleep(0.18 if scenario == 'total_limit' else 0.08)
                if scenario == 'model_after_tool':
                    await agent._before_model_callback(MagicMock(agent_name='test'), MagicMock(contents=[]))
                    await asyncio.sleep(0.08)
                await agent.task_outcome('completed', 'done', 'fake tool completion verified')
                yield Event(author='execution_agent', content=types.Content(role='model', parts=[types.Part(text='done')]))
            finally:
                cleaned.append(True)

        agent._runner.run_async = events
        await agent.run_intent('test', lambda kind, data: messages.append((kind, data)))
        results = [data for kind, data in messages if kind == 'agent_result']
        assert len(results) == 1
        assert cleaned == [True]
        if scenario == 'long_tool':
            assert results[0]['answer'] == 'done'
        else:
            assert results[0]['error_code'] == 'timeout'
            assert ('time limit' if scenario == 'total_limit' else 'model took too long') in results[0]['answer']
