import asyncio
import base64
import io
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
import qrcode
from core import qr_login as qr
from core.control_lease import ControlLease


def snapshot(app, body, image=''):
    return {'status':'success','content':f'Focused Window:\nName Depth Status\n{app} 1 Normal\nOpened Windows:\nUI Tree:\ndesktop\n├── window "{app}"\n│   {body}\n└── window "任务栏"\n聊天 通讯录', '_image':image}


def test_only_foreground_native_login():
    assert qr.login_app(snapshot('微信','二维码')['content']) == '微信'
    assert qr.login_app(snapshot('QQ邮箱 - Google Chrome','二维码')['content']) is None
    assert not qr.logged_in(qr.focused_tree(snapshot('微信','二维码')['content'],'微信'),'微信')
    assert not qr.logged_in(qr.focused_tree(snapshot('微信','空白')['content'],'微信'),'微信')
    assert qr.logged_in(qr.focused_tree(snapshot('微信','聊天 通讯录')['content'],'微信'),'微信')


def test_crop_real_qr_pixels_not_url():
    image = qrcode.make('https://example.com/private-login-test'); out=io.BytesIO(); image.save(out,format='PNG')
    cropped=qr.crop_qr(base64.b64encode(out.getvalue()).decode())
    assert cropped and 'private-login-test' not in cropped
    import zxingcpp
    from PIL import Image
    assert zxingcpp.read_barcode(Image.open(io.BytesIO(base64.b64decode(cropped)))).text.endswith('private-login-test')


@pytest.mark.asyncio
async def test_wait_requires_two_positive_observations_and_clears_card(monkeypatch):
    lease=ControlLease(); messages=[]
    agent=SimpleNamespace(control_lease=lease,_cancel_event=asyncio.Event(),_send_or_queue=lambda t,p:messages.append(p))
    frames=iter([snapshot('微信','二维码','dummy'),snapshot('微信','空白'),snapshot('微信','聊天 通讯录'),snapshot('微信','聊天 通讯录')])
    async def capture(**kwargs):
        return snapshot('微信','') if kwargs.get('ui_tree') is False else next(frames)
    monkeypatch.setattr('core.windows_mcp.login_snapshot',capture)
    monkeypatch.setattr(qr,'crop_qr',lambda *args: 'aW1hZ2U=')
    result=await qr.wait_for_login(agent,'微信',interval=0)
    assert result['status']=='success'
    assert messages[0]['qr_image'] and messages[-1]['qr_image']==''
    assert messages[-1]['status']=='completed'
    assert lease.snapshot()['mode']=='agent'


@pytest.mark.asyncio
async def test_manual_takeover_is_not_revoked(monkeypatch):
    lease=ControlLease(); messages=[]; count=0
    agent=SimpleNamespace(control_lease=lease,_cancel_event=asyncio.Event(),_send_or_queue=lambda t,p:messages.append(p))
    async def capture(**kwargs):
        nonlocal count
        count+=1
        if count==2: await lease.acquire_manual('user')
        return snapshot('QQ','二维码','dummy')
    monkeypatch.setattr('core.windows_mcp.login_snapshot',capture)
    monkeypatch.setattr(qr,'crop_qr',lambda *args: 'aW1hZ2U=')
    result=await qr.wait_for_login(agent,'QQ',interval=0)
    assert result['status']=='error'
    assert lease.snapshot()['mode']=='manual'
    assert messages[-1]['qr_image']==''


@pytest.mark.asyncio
async def test_timeout_does_not_resume_task_as_success(monkeypatch):
    lease=ControlLease(); messages=[]
    agent=SimpleNamespace(control_lease=lease,_cancel_event=asyncio.Event(),_send_or_queue=lambda t,p:messages.append(p))
    async def capture(**kwargs):return snapshot('飞书','扫码登录')
    monkeypatch.setattr('core.windows_mcp.login_snapshot',capture)
    result=await qr.wait_for_login(agent,'飞书',timeout=0,interval=0)
    assert result['status']=='error'
    assert messages[-1]['status']=='expired' and not messages[-1]['qr_image']
    assert lease.snapshot()['mode']=='agent'


def test_feishu_split_ocr_login_and_refresh_stay_scoped():
    body = '\n'.join([
        '(778,94) word "登录" [action: click]',
        '(742,94) word "码" [action: click]',
        '(718,94) word "扫" [action: click]',
        '(782,306) word "码" [action: click]',
        '(768,306) word "维" [action: click]',
        '(754,306) word "二" [action: click]',
        '(733,306) word "刷新" [action: click]',
    ])
    content = snapshot('飞书', body)['content']
    tree = qr.focused_tree(content, '飞书')
    assert qr.login_app(content) == '飞书'
    assert qr.needs_refresh(tree)
    assert '(759,306) ocr_row "刷新二维码"' in tree
    assert qr.login_app(snapshot('Chrome', body)['content']) is None
    assert not qr.LOGIN.search(qr.normalize_ocr('(20,20) word "扫"\n(20,50) word "码"'))


@pytest.mark.asyncio
async def test_temporary_missing_frame_keeps_last_qr_until_cancel(monkeypatch):
    lease=ControlLease(); messages=[]; reads=0
    agent=SimpleNamespace(control_lease=lease,_cancel_event=asyncio.Event(),_send_or_queue=lambda t,p:messages.append(p))
    async def capture(**kwargs):
        nonlocal reads
        reads+=1
        if reads==1:return snapshot('微信','二维码','dummy')
        if reads>=3:agent._cancel_event.set()
        return {'status':'error','content':''}
    monkeypatch.setattr('core.windows_mcp.login_snapshot',capture)
    monkeypatch.setattr(qr,'crop_qr',lambda *args:'aW1hZ2U=')
    with pytest.raises(asyncio.CancelledError):
        await qr.wait_for_login(agent,'微信',interval=0)
    assert all(e['qr_image']=='aW1hZ2U=' for e in messages if e['status']=='waiting')
    assert messages[-1]['status']=='cancelled' and not messages[-1]['qr_image']


@pytest.mark.asyncio
async def test_initial_transient_control_failure_retries_before_card(monkeypatch):
    lease=ControlLease(); messages=[]; reads=0
    agent=SimpleNamespace(control_lease=lease,_cancel_event=asyncio.Event(),_send_or_queue=lambda t,p:messages.append(p))
    async def capture(**kwargs):
        nonlocal reads
        reads+=1
        if reads==1:return {'status':'error','content':'CONTROL_UNAVAILABLE'}
        if reads>=3:agent._cancel_event.set()
        return snapshot('QQ','二维码','dummy')
    from unittest.mock import AsyncMock
    monkeypatch.setattr('core.windows_mcp.login_snapshot',capture)
    monkeypatch.setattr(qr.asyncio,'sleep',AsyncMock())
    monkeypatch.setattr(qr,'crop_qr',lambda *args:'aW1hZ2U=')
    with pytest.raises(asyncio.CancelledError):
        await qr.wait_for_login(agent,'QQ',interval=0)
    assert messages[0]['qr_image']=='aW1hZ2U='
    assert messages[0]['status']=='waiting'


def test_named_web_app_login_is_scoped_and_does_not_claim_navigation_as_login():
    content = snapshot('小红书 - 你的生活兴趣社区', '扫码登录 二维码')['content']
    assert qr.login_app(content) == '小红书'
    assert qr.focused_tree(content, '小红书')
    assert not qr.focused_tree(content, 'QQ')
    assert not qr.logged_in('首页 发现 通知 消息 我', '小红书')
    assert qr.logged_in('个人中心 退出登录', '小红书')
    assert not qr.logged_in('二维码 扫码登录 退出登录', '小红书')
    assert qr.focused_tree(snapshot('自定义应用', '扫码登录 二维码')['content'], '自定义应用')
    assert not qr.valid_app('Chrome')
    assert not qr.valid_app(None)
    assert not qr.title_matches('QQ邮箱', 'QQ')


def test_qr_crop_rejects_unbound_app_and_multiple_codes():
    from PIL import Image
    code = qrcode.make('https://example.com/login').convert('RGB')
    frame = Image.new('RGB', (code.width * 2, code.height), 'white')
    frame.paste(code, (0, 0)); frame.paste(code, (code.width, 0))
    out = io.BytesIO(); frame.save(out, format='PNG')
    raw = base64.b64encode(out.getvalue()).decode()
    assert qr.crop_qr(raw) is None
    assert qr.crop_qr(raw, '扫码登录') is None


@pytest.mark.asyncio
async def test_xiaohongshu_real_qr_pixels_publish_to_chat_and_clear_on_cancel(monkeypatch):
    from core.local_chat import DesktopChat
    from collections import deque
    card_events = []
    lease = ControlLease()
    agent = SimpleNamespace(control_lease=lease, _cancel_event=asyncio.Event(),
                            _send_or_queue=lambda t,p: card_events.append(p))
    code = qrcode.make('https://example.com/test-login-only')
    out = io.BytesIO(); code.save(out, format='PNG')
    encoded = base64.b64encode(out.getvalue()).decode()
    center = code.size[0] // 2
    frame = snapshot('小红书 - 你的生活兴趣社区', f'扫码登录\n({center},{center}) image "二维码"', encoded)
    frame['content'] += f'\n(0,0,{code.size[0]},{code.size[1]}) primary'
    calls = 0
    async def capture(**kwargs):
        nonlocal calls
        calls += 1
        if calls > 1: agent._cancel_event.set()
        return frame
    monkeypatch.setattr('core.windows_mcp.login_snapshot', capture)
    with pytest.raises(asyncio.CancelledError):
        await qr.wait_for_login(agent, '小红书', interval=0)
    assert card_events[0]['qr_image']
    assert 'test-login-only' not in str(card_events)
    chat = DesktopChat.__new__(DesktopChat)
    chat.events = deque(); chat.sequence = 0
    for event in card_events: chat.send_message('agent_login_qr', event)
    assert len(chat.events) == 1
    assert chat.events[0]['app'] == '小红书'
    assert chat.events[0]['status'] == 'cancelled'
    assert chat.events[0]['qr_image'] == ''
