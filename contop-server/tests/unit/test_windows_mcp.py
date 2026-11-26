import pytest
from core import windows_mcp as wm


def test_config_requires_authenticated_loopback(monkeypatch):
    monkeypatch.setenv('JERRY_CLOUD_DESKTOP_KIND', 'windows-rdp')
    monkeypatch.setenv('JERRY_WINDOWS_MCP_TOKEN', 't' * 40)
    monkeypatch.setenv('JERRY_WINDOWS_MCP_URL', 'http://example.com/mcp')
    with pytest.raises(RuntimeError): wm.configuration()
    monkeypatch.setenv('JERRY_WINDOWS_MCP_URL', 'http://127.0.0.1:18091/mcp')
    assert wm.configuration()[0].endswith('/mcp')


@pytest.mark.asyncio
async def test_input_requires_fresh_single_use_observation(monkeypatch):
    calls = []
    async def fake(tool, args):
        calls.append((tool, args))
        return {'status': 'success', 'content': '(10,20) button [action: click]'}
    monkeypatch.setattr(wm, '_call', fake)
    monkeypatch.setattr(wm, '_observation', None)
    assert (await wm._windows_input('click', 'old', 10, 20))['status'] == 'error'
    result = await wm.windows_observe()
    assert calls[-1] == ('Snapshot', {'use_vision': False, 'use_ui_tree': True})
    assert (await wm._windows_input('type', result['observation_id'], 10, 20, 'test'))['status'] == 'success'
    assert calls[-1][1]['press_enter'] is False
    assert (await wm._windows_input('click', result['observation_id'], 10, 20))['status'] == 'error'
    result = await wm.windows_observe()
    await wm.windows_app('QQ')
    assert (await wm._windows_input('click', result['observation_id'], 10, 20))['status'] == 'error'


@pytest.mark.asyncio
async def test_failed_observation_does_not_enable_input(monkeypatch):
    async def fail(*args): raise RuntimeError('connection lost')
    monkeypatch.setattr(wm, '_call', fail)
    assert (await wm.windows_observe())['status'] == 'error'
    assert wm._observation is None
    assert (await wm.windows_app('QQ', 'launch_executable'))['status'] == 'error'


@pytest.mark.asyncio
async def test_only_snapshot_retries_user_control(monkeypatch):
    from unittest.mock import AsyncMock
    blocked={'status':'error','content':'{"code":"USER_CONTROL","status":{"wait_seconds":0}}'}
    call=AsyncMock(side_effect=[blocked,{'status':'success','content':'tree'}])
    monkeypatch.setattr(wm,'_call_once',call)
    monkeypatch.setattr(wm.asyncio,'sleep',AsyncMock())
    assert (await wm._call('Snapshot',{}))['status']=='success'
    assert call.await_count==2
    call.reset_mock();call.side_effect=[blocked]
    assert (await wm._call('Click',{'loc':[10,20]}))['status']=='error'
    assert call.await_count==1


@pytest.mark.asyncio
async def test_missing_named_app_switch_uses_only_fresh_exact_taskbar_control(monkeypatch):
    from unittest.mock import AsyncMock
    call=AsyncMock(side_effect=[{'status':'error','content':'Application 微信 not found.'},
        {'status':'success','content':'(12,34) 按钮 "微信 - 1 个运行窗口" [action: click]\n(56,78) 按钮 "微信文件 - 1 个运行窗口" [action: click]'},
        {'status':'success','content':'clicked'}])
    monkeypatch.setattr(wm,'_call',call)
    assert (await wm.windows_app('微信','switch'))['status']=='success'
    assert call.call_args.args==('Click',{'loc':[12,34]})


@pytest.mark.asyncio
async def test_double_click_uses_fresh_controls(monkeypatch):
    from unittest.mock import AsyncMock
    call=AsyncMock(side_effect=[{'status':'success','content':'(10,20) QQ [action: click]'}, {'status':'success'}])
    monkeypatch.setattr(wm,'_call',call)
    seen=await wm.windows_observe()
    assert (await wm._windows_input('double_click',seen['observation_id'],10,20))['status']=='success'
    assert call.call_args.args==('Click',{'loc':[10,20],'clicks':2})
    assert (await wm._windows_input('double_click',seen['observation_id'],10,20))['status']=='error'


@pytest.mark.asyncio
async def test_screenshot_coordinates_bounded_and_single_use(monkeypatch):
    import base64,io
    from PIL import Image
    from unittest.mock import AsyncMock
    b=io.BytesIO();Image.new('RGB',(100,80)).save(b,format='PNG')
    call=AsyncMock(side_effect=[{'status':'success','_image':base64.b64encode(b.getvalue()).decode()}, {'status':'success'}])
    monkeypatch.setattr(wm,'_call',call)
    seen=await wm.windows_screenshot()
    assert seen['width']==100 and seen['image_b64']
    assert (await wm._windows_input('click',seen['observation_id'],100,10))['status']=='error'
    call.side_effect=[{'status':'success','_image':base64.b64encode(b.getvalue()).decode()}, {'status':'success'}]
    seen=await wm.windows_screenshot()
    assert (await wm._windows_input('double_click',seen['observation_id'],99,79))['status']=='success'
    assert (await wm._windows_input('click',seen['observation_id'],99,79))['status']=='error'


@pytest.mark.asyncio
async def test_screenshot_connection_failure_does_not_crash_task(monkeypatch):
    from unittest.mock import AsyncMock
    monkeypatch.setattr(wm, '_call', AsyncMock(side_effect=RuntimeError('disconnected')))
    monkeypatch.setattr(wm, '_observation', 'old')
    result = await wm.windows_screenshot()
    assert result['status'] == 'error'
    assert wm._observation is None and wm._visual_size is None


@pytest.mark.asyncio
async def test_snapshot_retries_unavailable_and_missing_frame_not_click(monkeypatch):
    from unittest.mock import AsyncMock
    blocked={'status':'error','content':'{"code":"CONTROL_UNAVAILABLE"}'}
    call=AsyncMock(side_effect=[blocked,{'status':'success','content':'no image'}, {'status':'success','_image':'frame'}])
    monkeypatch.setattr(wm,'_call_once',call)
    monkeypatch.setattr(wm.asyncio,'sleep',AsyncMock())
    assert (await wm._call('Snapshot',{},include_image=True))['_image']=='frame'
    assert call.await_count==3
    call.reset_mock();call.side_effect=[blocked]
    assert (await wm._call('Click',{'loc':[1,2]}))['status']=='error'
    assert call.await_count==1


@pytest.mark.asyncio
async def test_input_attaches_fresh_post_action_frame_without_replaying(monkeypatch):
    from unittest.mock import AsyncMock
    action=AsyncMock(return_value={'status':'success','content':'clicked', '_verification':{'status':'success','image_b64':'frame','observation_id':'new'}})
    monkeypatch.setattr(wm,'_windows_input',action)
    result=await wm.windows_input('double_click','old',10,20)
    assert result['image_b64']=='frame' and result['observation_id']=='new'
    action.assert_awaited_once()
    action.return_value={'status':'success','content':'clicked'}
    result=await wm.windows_input('click','new',10,20)
    assert result['status']=='partial' and result['action_status']=='success'
    assert action.await_count==2


@pytest.mark.asyncio
async def test_fill_replaces_query_and_enter_is_explicit(monkeypatch):
    from unittest.mock import AsyncMock
    call = AsyncMock(return_value={'status': 'success', 'content': '(10,20) search [action: click]'})
    monkeypatch.setattr(wm, '_call', call)
    seen = await wm.windows_observe()
    query = 'AirPods 2026 双十一 淘宝 京东 价格 对比'
    result = await wm._windows_input('fill', seen['observation_id'], 10, 20, query, press_enter=True)
    assert result['status'] == 'success'
    assert call.call_args.args == ('Type', {'loc': [10,20], 'text': query, 'clear': True, 'press_enter': True})
    assert (await wm._windows_input('fill', seen['observation_id'], 10, 20, query))['status'] == 'error'


def test_public_input_requires_coordinates():
    import inspect
    signature = inspect.signature(wm.windows_input)
    assert signature.parameters['x'].default is inspect.Parameter.empty
    assert signature.parameters['y'].default is inspect.Parameter.empty


@pytest.mark.asyncio
async def test_input_verifies_in_same_mcp_session_and_preserves_ack(monkeypatch):
    from contextlib import asynccontextmanager
    from types import SimpleNamespace
    from unittest.mock import AsyncMock
    from core import cloud_desktop

    action = SimpleNamespace(isError=False, content=[SimpleNamespace(type='text', text='clicked')])
    session = SimpleNamespace(initialize=AsyncMock(),
                              call_tool=AsyncMock(side_effect=[action, TimeoutError()]))

    @asynccontextmanager
    async def transport(*args, **kwargs):
        yield None, None, None

    @asynccontextmanager
    async def session_context(*args):
        yield session

    monkeypatch.setattr(wm, 'configuration', lambda: ('http://127.0.0.1/mcp', 'test'))
    monkeypatch.setattr(wm, 'streamablehttp_client', transport)
    monkeypatch.setattr(wm, 'ClientSession', session_context)
    monkeypatch.setattr(cloud_desktop, 'require_desktop', lambda: None)
    monkeypatch.setattr(wm.asyncio, 'sleep', AsyncMock())
    assert await wm._call_once('Click', {'loc': [1, 2]}, verify=True) == {
        'status': 'success', 'content': 'clicked',
    }
    session.initialize.assert_awaited_once()
    assert [call.args[0] for call in session.call_tool.await_args_list] == ['Click', 'Snapshot']


def test_snapshot_accepts_image_only_response():
    from types import SimpleNamespace

    result = SimpleNamespace(isError=False, content=[
        SimpleNamespace(type='image', data='frame'),
    ])
    assert wm._decode_result(result, include_image=True) == {
        'status': 'success', 'content': '', '_image': 'frame',
    }


@pytest.mark.parametrize('code', ['USER_CONTROL', 'CONTROL_UNAVAILABLE'])
def test_snapshot_preserves_control_error_even_without_mcp_error_flag(code):
    from types import SimpleNamespace

    result = SimpleNamespace(isError=False, content=[
        SimpleNamespace(type='text', text=f'{{"code": "{code}"}}'),
    ])
    decoded = wm._decode_result(result, include_image=True)
    assert decoded['status'] == 'error'
    assert wm._register_frame(decoded)['code'] == code
    assert wm._observation is None
