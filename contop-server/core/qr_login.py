"""Ephemeral QR login cards. Images go to the owner UI, never the model/logs.

Only a named foreground application with observed login UI qualifies. Missing QR/window is NOT login.
"""
import asyncio
import base64
import io
import logging
import re
import secrets
import time

APPS = {'微信': ('微信', 'Weixin', 'WeChat'), 'QQ': ('QQ',), '飞书': ('飞书', 'Feishu', 'Lark'),
        '小红书': ('小红书',), '抖音': ('抖音',), '哔哩哔哩': ('哔哩哔哩', 'bilibili'),
        '钉钉': ('钉钉', 'DingTalk'), '夸克': ('夸克', 'Quark')}
LOGIN = re.compile(r'二维码|扫码|扫描.*登录|QR.?code|scan.*log.?in', re.I)
EXPIRED = re.compile(r'过期|失效|二维码.{0,12}(?:失效|过期)|(?:失效|过期).{0,12}二维码|QR.{0,15}expired', re.I)


def needs_refresh(tree):
    return bool(EXPIRED.search(tree) or any('[action: click]' in line and re.search(r'刷新.*二维码|重新获取.*二维码|refresh.*qr',line,re.I) for line in tree.splitlines()))


def valid_app(app):
    return (isinstance(app, str) and 0 < len(app.strip()) <= 60
            and not re.search(r'[\x00-\x1f<>/\\]', app)
            and app.casefold() not in {'chrome', 'edge', 'browser', '浏览器', 'powershell', '桌面'})


def title_matches(title, app):
    if not valid_app(app):
        return False
    # QQ邮箱 must not be mistaken for QQ, even in an app-mode browser.
    names = APPS.get(app, (app,))
    return any(re.search(r'(?<![\w])' + re.escape(n) + r'(?![\w])', title, re.I) for n in names)


def is_focused(content, app):
    if not valid_app(app) or 'Focused Window:' not in content:
        return False
    focus = content.split('Focused Window:', 1)[1].split('Opened Windows:', 1)[0]
    excluded = ('PowerShell', 'Hidden', 'Minimized')
    if app in ('微信', 'QQ', '飞书'):
        excluded += ('Chrome', 'Edge')
    return not any(x in focus for x in excluded) and title_matches(focus, app)


def focused_tree(content, app):
    """Require the requested app foreground and its own UI tree; exclude taskbar."""
    if not is_focused(content, app) or 'UI Tree:' not in content:
        return ''
    tree = content.split('UI Tree:', 1)[1]
    blocks = re.split(r'(?m)^\s*[├└]── window ', tree)
    for block in blocks[1:]:
        title = block.splitlines()[0].strip().strip('"')
        if title_matches(title, app):
            return normalize_ocr(block)
    return ''


def normalize_ocr(tree):
    """Join OCR words only on the same observed row, in screen order."""
    rows = {}
    for line in tree.splitlines():
        m = re.search(r'\((\d+),\s*(\d+)\) word "([^"]+)"', line)
        if m:
            x,y = int(m[1]),int(m[2])
            row = next((r for r in rows if abs(r-y)<=3),y)
            rows.setdefault(row,[]).append((x,m[3]))
    lines = []
    for y,words in rows.items():
        words.sort(); text=''.join(w for _,w in words)
        x=round(sum(x for x,_ in words)/len(words))
        lines.append(f'({x},{y}) ocr_row "{text}" [action: click]')
    return tree+'\n'+'\n'.join(lines)


def login_app(content):
    return next((app for app in APPS if LOGIN.search(focused_tree(content, app))), None)


def logged_in(tree, app):
    if not tree or LOGIN.search(tree) or re.search(r'登录|登陆|log.?in|sign.?in', re.sub(r'退出登录|退出登陆|sign out|log out', '', tree, flags=re.I), re.I):
        return False
    groups = {'微信': (('聊天', 'Chats'), ('通讯录', 'Contacts')),
              'QQ': (('消息', '聊天'), ('联系人', '好友')),
              '飞书': (('消息', 'Messenger'), ('工作台', '日历', '通讯录', 'Calendar'))}
    # Unknown applications need explicit account evidence, not generic nav labels.
    if app not in groups:
        return bool(re.search(r'退出登录|退出登陆|sign out|log out', tree, re.I))
    return all(any(word in tree for word in group) for group in groups[app])


def crop_qr(image_data, tree="", content=""):
    """Keep original pixels + quiet zone. Never return decoded login URLs."""
    import zxingcpp
    from PIL import Image, ImageOps
    raw = base64.b64decode(image_data, validate=True)
    if len(raw) > 12_000_000:
        return None
    image = Image.open(io.BytesIO(raw)).convert('RGB')
    codes = zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode)
    # Match the QR to this foreground app's actual UIA QR control, not a
    # background login window. Windows Snapshot scales the whole display.
    centers = [re.search(r'\((\d+),\s*(\d+)\)', line) for line in tree.splitlines()
               if re.search(r'"(?:二维码|QR code)"', line, re.I)]
    centers = [m for m in centers if m]
    display = re.search(r'\(0,0,(\d+),(\d+)\) primary', content)
    if centers and display:
        sx, sy = image.width/int(display[1]), image.height/int(display[2])
        targets = [(int(m[1])*sx,int(m[2])*sy) for m in centers]
        codes = [c for c in codes if any(
            min(c.position.top_left.x,c.position.bottom_left.x)-12 <= x <= max(c.position.top_right.x,c.position.bottom_right.x)+12 and
            min(c.position.top_left.y,c.position.top_right.y)-12 <= y <= max(c.position.bottom_left.y,c.position.bottom_right.y)+12
            for x,y in targets)]
    elif tree and 'MultiWebView - passport' in tree and '扫码登录' in tree:
        # Feishu exposes OCR labels, not a QR image control. Bind decoded
        # pixels to the observed login column between its title and checkbox.
        header = re.search(r'\((\d+),(\d+)\) ocr_row "扫码登录"', tree)
        footer = re.search(r'\((\d+),\s*(\d+)\) 复选框 "记住我的登录状态"', tree)
        if not header or not footer or not display:
            return None
        sx,sy=image.width/int(display[1]),image.height/int(display[2])
        hx,hy=int(header[1])*sx,int(header[2])*sy; fy=int(footer[2])*sy
        codes=[c for c in codes if abs((c.position.top_left.x+c.position.bottom_right.x)/2-hx)<100*sx
               and c.position.top_left.y>hy and c.position.bottom_right.y<fy]
    elif tree:
        return None  # No reliable binding between pixels and app controls.
    if not codes and len(centers) == 1 and display:
        # QQ also uses a branded dot-style login code which standard QR
        # decoders cannot read. Crop pixels around its observed UIA control;
        # no decoding, URL reconstruction, or guessed app/account is involved.
        focus = content.split('Focused Window:',1)[1].split('Opened Windows:',1)[0]
        size = re.search(r'\s(?:Normal|Maximized)\s+(\d+)\s+(\d+)', focus)
        if not size:
            return None
        cx,cy=targets[0]; half=min(180, int(size[1])*.44)*sx
        crop=image.crop((max(0,int(cx-half)),max(0,int(cy-half)),min(image.width,int(cx+half)),min(image.height,int(cy+half))))
        gray=crop.convert('L'); histogram=gray.histogram()
        if sum(histogram[:100])/max(1,crop.width*crop.height)<.035:
            return None  # Blank/loading/faded expiry overlay, not a scannable code.
        out=io.BytesIO();ImageOps.expand(crop,border=12,fill='white').save(out,format='PNG')
        data=base64.b64encode(out.getvalue()).decode()
        return data if len(data)<=150000 else None
    if len(codes) != 1:
        return None  # Multiple codes are ambiguous; never guess which to authorize.
    p = codes[0].position
    points = (p.top_left, p.top_right, p.bottom_right, p.bottom_left)
    left, top = min(v.x for v in points), min(v.y for v in points)
    right, bottom = max(v.x for v in points), max(v.y for v in points)
    if right - left < 35 or bottom - top < 35:
        return None
    crop = image.crop((max(0,left-8), max(0,top-8), min(image.width,right+9), min(image.height,bottom+9)))
    crop = ImageOps.expand(crop, border=16, fill='white')
    out = io.BytesIO(); crop.save(out, format='PNG')
    data = base64.b64encode(out.getvalue()).decode()
    return data if len(data) <= 150000 else None


async def wait_for_login(agent, app, *, timeout=None, interval=3):
    from core import windows_mcp as wm
    if not valid_app(app):
        return {'status':'error','message':'请指定要登录的应用名称，不能使用泛称浏览器或桌面。'}
    lease = agent.control_lease
    epoch = lease.snapshot()['epoch']
    if lease.snapshot()['mode'] != 'agent':
        return {'status':'error','message':'电脑已被接管，请先归还控制权。'}
    card_id = secrets.token_urlsafe(12)
    current = {'request_id':card_id, 'app':app, 'status':'waiting', 'message':f'请用手机{app}扫码，登录成功后继续任务。', 'qr_image':''}
    def publish(**changes):
        current.update(changes)
        agent._send_or_queue('agent_login_qr', dict(current))
    deadline = time.monotonic() + (timeout if timeout is not None else 300)
    confirmations = 0
    refresh_at = 0
    image_at = 0
    last_full = 0
    paused_epoch = None
    reference_content = ''
    async def capture(ui_tree=True):
        try:
            return await wm.login_snapshot(ui_tree=ui_tree)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logging.getLogger(__name__).warning('QR snapshot unavailable: %s', type(exc).__name__)
            return {'status':'error','content':''}
    try:
        # Read-only observation + image belong to one MCP snapshot.
        async with lease.agent_action(expected_epoch=epoch, cancel_event=agent._cancel_event):
            snap = await capture()
            for attempt in range(2):
                if snap.get('status') == 'success' and LOGIN.search(focused_tree(snap.get('content',''),app)):
                    break
                await asyncio.sleep(1)
                snap = await capture()
        tree = focused_tree(snap.get('content',''), app)
        last_full = time.monotonic()
        reference_content = snap.get('content','')
        if snap.get('status') != 'success' or not LOGIN.search(tree):
            return {'status':'error','message':'当前不是已确认的应用扫码登录页，请重新观察。'}
        qr = crop_qr(snap.get('_image',''), tree, snap.get('content','')) if snap.get('_image') and not needs_refresh(tree) else None
        await lease.request_human(f'等待扫码登录{app}')
        paused_epoch = lease.snapshot()['epoch']
        if lease.snapshot()['mode'] != 'waiting_for_human':
            return {'status':'error','message':'电脑已被接管，请重新观察。'}
        publish(qr_image=qr or '', expires_at=time.time()+45,
                message=f'请用手机{app}扫码并确认，登录成功后继续任务。' if qr else '正在等待清晰的登录二维码…')
        image_at = time.monotonic()
        while time.monotonic() < deadline:
            if agent._cancel_event.is_set():
                raise asyncio.CancelledError
            state = lease.snapshot()
            if state['epoch'] != paused_epoch or state['mode'] != 'waiting_for_human':
                publish(status='interrupted',qr_image='',message='扫码等待已暂停，电脑控制权发生变化。')
                return {'status':'error','message':'控制权发生变化，必须重新观察；未确认登录。'}
            await asyncio.sleep(interval)
            snap = await capture(ui_tree=False)
            # Recheck after the network await: a takeover must invalidate this result.
            if lease.snapshot()['epoch'] != paused_epoch:
                continue
            # Upstream screenshot-only mode omits all window metadata. Reuse
            # only our own recently verified UIA target, within the same lease.
            content = snap.get('content','')
            if 'No active window found' in content and time.monotonic()-last_full < 30:
                content = reference_content
            visible = snap.get('status') == 'success' and is_focused(content, app)
            if not visible:
                confirmations = 0
                publish(message='正在检查二维码状态，请稍候…')
                full = await capture()
                tree = focused_tree(full.get('content',''),app) if full.get('status')=='success' else ''
                reference_content = full.get('content','')
                last_full = time.monotonic()
                continue
            qr = crop_qr(snap.get('_image',''), tree, content) if snap.get('_image') else None
            if qr and not needs_refresh(tree):
                if qr != current.get('qr_image') or time.monotonic()-image_at > 20:
                    publish(qr_image=qr, expires_at=time.time()+45,message=f'请用手机{app}扫码并确认，登录成功后继续任务。')
                    image_at=time.monotonic()
                confirmations=0
                if time.monotonic()-last_full < 25:
                    continue
            # Only full UIA observations can confirm login or authorize refresh.
            full = await capture()
            last_full = time.monotonic()
            if lease.snapshot()['epoch'] != paused_epoch:
                continue
            tree = focused_tree(full.get('content',''),app) if full.get('status')=='success' else ''
            reference_content = full.get('content','')
            confirmations = confirmations + 1 if logged_in(tree, app) else 0
            if confirmations >= 2:
                publish(status='completed',qr_image='',message=f'{app}已登录，正在继续任务。')
                await lease.resume()
                return {'status':'success','message':f'{app}登录成功，已连续两次观察到主界面。请重新观察后继续原任务。'}
            now = time.monotonic()
            if needs_refresh(tree):
                publish(qr_image='',expires_at=0,message='二维码已过期，正在刷新，请稍候…')
                # Only an explicitly named refresh-QR control may be clicked.
                matches = [re.search(r'\((\d+),\s*(\d+)\)', line) for line in tree.splitlines()
                           if '[action: click]' in line and re.search(r'刷新.*二维码|重新获取.*二维码|刷新二维码|refresh.*qr', line, re.I)]
                matches = [m for m in matches if m]
                if len(matches) == 1 and now - refresh_at >= 15:
                    await lease.resume()
                    active_epoch = lease.snapshot()['epoch']
                    async with lease.agent_action(expected_epoch=active_epoch, cancel_event=agent._cancel_event):
                        refreshed = await wm.refresh_login_qr(app)
                    await lease.request_human(f'等待扫码登录{app}')
                    paused_epoch = lease.snapshot()['epoch']
                    if lease.snapshot()['mode'] != 'waiting_for_human':
                        publish(status='interrupted',qr_image='',message='电脑已被接管。')
                        return {'status':'error','message':'电脑已被接管。'}
                    refresh_at = now
                    # The pre-click expired text is no longer current. Capture a fast
                    # frame next, before slow UIA/OCR can outlive a short-lived code.
                    if refreshed:
                        tree = '\n'.join(line for line in tree.splitlines() if not EXPIRED.search(line) and not re.search(r'刷新.*二维码|重新获取.*二维码|refresh.*qr',line,re.I))
                continue
            qr = crop_qr(full.get('_image',''),tree,reference_content) if LOGIN.search(tree) and full.get('_image') else None
            if qr and (qr != current.get('qr_image') or now-image_at > 20):
                publish(qr_image=qr, expires_at=time.time()+45,message=f'请用手机{app}扫码并确认，登录成功后继续任务。')
                image_at = now
            elif not qr:
                publish(message='正在更新二维码，请稍候…')
        publish(status='expired',qr_image='',message='等待扫码已超时，本次任务未继续。')
        return {'status':'error','message':'等待扫码超时，未确认登录。请用户重新发起任务。'}
    except asyncio.CancelledError:
        publish(status='cancelled',qr_image='',message='任务已停止。')
        raise
    except Exception:
        logging.getLogger(__name__).exception("QR login monitor failed")
        publish(status='error',qr_image='',message='登录状态检查中断，请重新发起任务。')
        return {'status':'error','message':'登录状态检查中断，未确认登录成功。'}
    finally:
        # Never revoke manual input. Restore only the pause owned by this waiter.
        if paused_epoch is not None and lease.snapshot()['epoch'] == paused_epoch and lease.snapshot()['mode'] == 'waiting_for_human':
            await lease.resume()
