from unittest.mock import AsyncMock, patch
import pytest
from google.genai import types
from google.adk.events import Event
from core.execution_agent import ExecutionAgent

@pytest.mark.asyncio
@pytest.mark.parametrize('mode', ['continue', 'clarify', 'blocked', 'silent'])
async def test_goal_lifecycle(mode):
    messages, requests = [], []
    with patch('core.settings.get_gemini_api_key', return_value='test'), patch('core.execution_agent.audit_logger') as audit:
        audit.log = AsyncMock(); audit.log_session_start = AsyncMock(); audit.log_session_end = AsyncMock()
        agent = ExecutionAgent()
        agent._session_service.create_session = AsyncMock()
        async def events(**kwargs):
            requests.append(kwargs)
            if mode == 'continue' and len(requests) > 1:
                await agent.task_outcome('completed', '已查官网并完成参数价格对比', '官网型号参数和价格页面已核验')
            elif mode == 'clarify':
                await agent.task_outcome('waiting_for_user', '配送到哪个国家？', '价格税费取决于配送国家，资料中未提供')
            elif mode == 'blocked':
                await agent.task_outcome('blocked', '登录需要你完成验证码', '已观察到验证码，无法继续查询')
            yield Event(author='execution_agent', content=types.Content(role='model', parts=[types.Part(text='还需要查官网')]))
        agent._runner.run_async = events
        await agent.run_intent('比较热门型号的价格和参数', lambda k,v: messages.append((k,v)))
        result = [v for k,v in messages if k == 'agent_result']
        assert len(result) == 1
        if mode == 'continue':
            assert len(requests) == 2
            assert requests[0]['session_id'] == requests[1]['session_id']
            assert result[0]['task_status'] == 'completed'
            assert result[0]['answer'] == '已查官网并完成参数价格对比'
        elif mode == 'clarify':
            assert result[0]['task_status'] == 'waiting_for_user'
            assert agent._pending_goal == '比较热门型号的价格和参数'
            await agent.run_intent('中国大陆', lambda k,v: None)
            assert '比较热门型号的价格和参数' in requests[-1]['new_message'].parts[0].text
            assert '中国大陆' in requests[-1]['new_message'].parts[0].text
            agent.cancel()
            assert not agent._pending_goal
        else:
            assert result[0]['task_status'] == 'blocked'
            assert result[0]['error_code'] == 'task_incomplete'
            assert len(requests) == (4 if mode == 'silent' else 1)

@pytest.mark.asyncio
async def test_outcome_requires_evidence():
    with patch('core.settings.get_gemini_api_key', return_value='test'):
        agent=ExecutionAgent()
        assert (await agent.task_outcome('completed','done',''))['status']=='error'
        assert agent._task_outcome is None

@pytest.mark.asyncio
async def test_continuations_share_model_budget():
    from types import SimpleNamespace
    with patch('core.settings.get_gemini_api_key', return_value='test'), patch('core.execution_agent.MAX_ITERATIONS', 2):
        agent = ExecutionAgent()
        agent._intent_model_calls = 2
        with pytest.raises(RuntimeError, match='调用上限'):
            await agent._before_model_callback(SimpleNamespace(agent_name='test'), None)
