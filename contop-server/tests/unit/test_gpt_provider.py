import json
from unittest.mock import MagicMock, AsyncMock
import pytest
from core import settings, local_chat, webrtc_peer
from core.execution_agent import _resolve_model

@pytest.fixture
def configured(monkeypatch, tmp_path):
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path))
    settings.save_settings({**settings.DEFAULT_SETTINGS, 'openai_api_key': 'gpt-private-test',
        'deepseek_api_key': 'deepseek-private-test', 'openai_base_url': 'https://gateway.example/v1',
        'openai_model': 'gpt-6.1-terra', 'desktop_provider': 'openai'})
    return settings.get_settings()


def test_explicit_routing_and_preserved_deepseek(configured):
    config = settings.get_agent_model_config()
    assert config['model'] == 'openai/gpt-6.1-terra'
    llm = _resolve_model(config['model'])
    assert llm.model == 'openai/responses/gpt-6.1-terra'
    assert llm._additional_args['api_base'] == 'https://gateway.example/v1'
    assert llm._additional_args['api_key'] == 'gpt-private-test'
    assert llm._additional_args['store'] is False
    ds = _resolve_model('deepseek/deepseek-flash')
    assert ds._additional_args['api_key'] == 'deepseek-private-test'
    assert ds._additional_args['api_base'] == 'https://api.deepseek.com'
    proxy = _resolve_model('openai/gpt-6.1-terra', api_base='http://localhost:3458/v1', api_key='proxy')
    assert proxy._additional_args['api_key'] == 'proxy'


def test_no_fallback_and_invalid_endpoint(configured, monkeypatch):
    monkeypatch.delenv('OPENAI_API_KEY', raising=False)
    value = dict(configured, openai_api_key='')
    assert settings.get_agent_model_config(value=value)['api_key'] == ''
    for url in ['http://gateway.example/v1', 'https://secret@gateway.example/v1', 'https://gateway.example/v1?key=bad']:
        with pytest.raises(ValueError):
            settings.get_agent_model_config(value=dict(configured, openai_base_url=url))


async def test_switch_persists_and_rejects_running_task(configured, monkeypatch):
    pc = MagicMock(); pc.close = AsyncMock()
    monkeypatch.setattr(webrtc_peer, 'RTCPeerConnection', lambda **kw: pc)
    chat = local_chat.DesktopChat()
    monkeypatch.setattr(local_chat, '_chat', chat)
    chat.send_message('agent_result', {'answer': 'gpt-private-test deepseek-private-test'})
    assert 'private-test' not in json.dumps(chat.snapshot())
    assert chat.snapshot()['model'] == 'openai/gpt-6.1-terra'
    result = await local_chat.configure_model(local_chat.ModelConfigInput(provider='deepseek'))
    assert result['ok'] and chat.snapshot()['model'] == local_chat.MODEL
    assert settings.get_openai_api_key() == 'gpt-private-test'
    job = MagicMock(); job.done.return_value = False; chat._job = job
    result = await local_chat.configure_model(local_chat.ModelConfigInput(provider='openai'))
    assert not result['ok'] and settings.get_settings()['desktop_provider'] == 'deepseek'
    chat._job = None
    await chat.close()


async def test_responses_retains_complete_tool_calls_when_runner_requests_stream(monkeypatch):
    from core.gpt_model import GPTResponsesModel
    from google.adk.models.lite_llm import LiteLlm
    marker = object()
    async def generate(self, request, stream=False):
        assert stream is False
        yield marker
    monkeypatch.setattr(LiteLlm, 'generate_content_async', generate)
    model = GPTResponsesModel(model='openai/responses/gpt-6.1-terra')
    assert [x async for x in model.generate_content_async(object(), stream=True)] == [marker]
