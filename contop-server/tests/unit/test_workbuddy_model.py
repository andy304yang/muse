"""Keep WorkBuddy inside Jerry's evaluated tool loop and fail closed on errors."""
import json
from unittest.mock import AsyncMock, MagicMock
import pytest
from google.adk.models.llm_request import LlmRequest
from google.genai import types
from core import settings
from core.workbuddy_model import WorkBuddyModel, parse_reply


def output(reply, **kwargs):
    return json.dumps([{'type':'assistant', 'providerData':{'model':'hy4-preview'}},
        {'type':'result', 'subtype':'success', 'is_error':False, 'result':json.dumps(reply), **kwargs}])


def test_function_calls_are_returned_to_adk_and_unknown_tools_rejected():
    reply = {'text':'查看窗口', 'calls':[{'name':'window_list', 'arguments':'{}'}]}
    result = parse_reply(output(reply), {'window_list'})
    assert result.content.parts[1].function_call.name == 'window_list'
    assert result.model_version == 'hy4-preview'
    assert not result.turn_complete
    with pytest.raises(ValueError): parse_reply(output(reply), {'read_file'})
    with pytest.raises(ValueError): parse_reply(output(reply, is_error=True), {'window_list'})
    with pytest.raises(ValueError): parse_reply(output({'text':'', 'calls':[]}), set())


def test_workbuddy_never_uses_other_provider_key(monkeypatch):
    monkeypatch.setattr('core.workbuddy_model.availability', lambda: {'available':False})
    cfg = settings.get_agent_model_config('workbuddy', value={'openai_api_key':'private', 'deepseek_api_key':'private'})
    assert cfg['model'] == 'workbuddy/auto'
    assert cfg['api_key'] == ''
    assert not cfg['use_subscription']


async def test_cli_has_no_tools_and_history_returns_for_jerry_evaluation(monkeypatch, tmp_path):
    from core import workbuddy_cli
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path))
    monkeypatch.setattr('core.workbuddy_model.availability', lambda: {'available':True})
    monkeypatch.setattr(workbuddy_cli, 'find_app', lambda: tmp_path / 'WorkBuddy.app')
    monkeypatch.setattr(workbuddy_cli, 'prepare_product', lambda app: {'endpoint':'https://www.workbuddy.cn'})
    proc=MagicMock(); proc.returncode=0
    proc.communicate=AsyncMock(return_value=(output({'text':'完成', 'calls':[]}).encode(), b''))
    spawn=AsyncMock(return_value=proc)
    monkeypatch.setattr('asyncio.create_subprocess_exec', spawn)
    req=LlmRequest(contents=[types.Content(role='user', parts=[types.Part(text='检查窗口')]),
        types.Content(role='user', parts=[types.Part(function_response=types.FunctionResponse(name='window_list',response={'windows':['demo']}))])],
        config=types.GenerateContentConfig(system_instruction='Only inspect'))
    result=[r async for r in WorkBuddyModel().generate_content_async(req)]
    assert result[0].content.parts[0].text == '完成'
    args=spawn.call_args.args
    assert args[args.index('--tools')+1] == ''
    assert '--strict-mcp-config' in args
    assert 'disableAllHooks' in args[args.index('--settings')+1]
    assert args[args.index('--setting-sources')+1] == ''
    assert 'function_response' in proc.communicate.call_args.args[0].decode()


async def test_cancellation_terminates_cli(monkeypatch, tmp_path):
    import asyncio
    from core import workbuddy_cli
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path))
    monkeypatch.setattr('core.workbuddy_model.availability', lambda: {'available':True})
    monkeypatch.setattr(workbuddy_cli, 'find_app', lambda: tmp_path)
    monkeypatch.setattr(workbuddy_cli, 'prepare_product', lambda app: {})
    proc=MagicMock(); proc.returncode=None; proc.pid=12345
    proc.communicate=AsyncMock(side_effect=asyncio.CancelledError)
    proc.wait=AsyncMock(return_value=0)
    monkeypatch.setattr('asyncio.create_subprocess_exec', AsyncMock(return_value=proc))
    kill=MagicMock(); monkeypatch.setattr('os.killpg', kill)
    req=LlmRequest(config=types.GenerateContentConfig())
    with pytest.raises(asyncio.CancelledError):
        async for _ in WorkBuddyModel().generate_content_async(req): pass
    kill.assert_called_once()
