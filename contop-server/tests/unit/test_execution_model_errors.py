"""Model connection errors must describe the route that actually failed."""
from unittest.mock import AsyncMock, patch

import pytest

from core.execution_agent import ExecutionAgent, _classify_model_error


class WrappedModelError(Exception):
    def __init__(self, message, status_code):
        super().__init__(message)
        self.status_code = status_code


@pytest.mark.parametrize('status,message,expected', [
    (500, 'litellm.InternalServerError: OpenAIException - Connection error.', 'network_error'),
    (502, 'All connection attempts failed', 'network_error'),
    (503, 'connection refused', 'network_error'),
    (500, 'Internal server error', 'server_error'),
    (503, 'Service unavailable', 'server_error'),
    (401, 'Connection error: invalid API key', 'auth_error'),
    (403, 'Connection error: permission denied', 'auth_error'),
    (429, 'Connection error: rate limit exceeded', 'rate_limit'),
    (None, 'insufficient_quota', 'quota_exceeded'),
    (None, 'invalid_api_key', 'auth_error'),
])
def test_wrapped_connection_classification_preserves_other_failures(status, message, expected):
    assert _classify_model_error(WrappedModelError(message, status))[0] == expected


@pytest.mark.parametrize('subscription,requires_mac,message,mentions_mac', [
    (True, True, 'OpenAIException - Connection error.', True),
    (True, False, 'OpenAIException - Connection error.', False),
    (False, True, 'OpenAIException - Connection error.', False),
    (True, True, 'Internal server error', False),
])
async def test_run_intent_reports_mac_only_for_mac_subscription_connection_failure(
    subscription, requires_mac, message, mentions_mac, tmp_path,
):
    with patch('core.settings.get_gemini_api_key', return_value='test'), \
         patch('core.settings.get_settings', return_value={'cli_requires_mac': requires_mac}), \
         patch('core.execution_agent._resolve_model', return_value='gemini-2.5-flash'), \
         patch('core.execution_agent.discover_skills', return_value=[]), \
         patch('core.execution_agent.audit_logger') as audit:
        audit.log = AsyncMock()
        audit.log_session_start = AsyncMock()
        audit.log_session_end = AsyncMock()
        agent = ExecutionAgent()
        agent._session_cwd = str(tmp_path)
        agent._session_service.create_session = AsyncMock()

        async def fail(**kwargs):
            raise WrappedModelError(message, 500)
            yield

        agent._runner.run_async = fail
        sent = []
        await agent.run_intent(
            'read current window', lambda kind, data: sent.append((kind, data)),
            model='openai/gpt-6.1-terra', use_subscription=subscription,
        )
        results = [data for kind, data in sent if kind == 'agent_result']
        assert len(results) == 1
        result = results[0]
        assert result['error_code'] == ('network_error' if 'Connection error' in message else 'server_error')
        if mentions_mac:
            assert result['answer'] == (
                '无法连接 Mac 上的订阅模型服务，请保持 Mac 开机联网并恢复连接后重试；'
                '云桌面在线不代表模型可用。'
            )
        else:
            assert 'Mac' not in result['answer']
