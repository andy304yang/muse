"""Use the user's Chrome through LaunchServices and native accessibility only.

No CDP, new profile, cookies, JavaScript injection, or Chrome process ownership.
Observations expose only sanitized navigation evidence for Agent assessment.
Missing AX permission is never login success.
"""
import asyncio
import os
import sys
import time
import hashlib
import re
import uuid
from urllib.parse import urlsplit

_OBSERVATION_SALT = uuid.uuid4().hex
# Privacy vocabulary, NOT a login classifier. No account names, message subjects,
# counts or raw URLs leave this reader. Agent decides from the returned evidence.
_NAV_LABELS = {
    "generic": ("登录", "立即登录", "扫码登录", "注册", "退出", "退出登录", "个人中心", "我的账户", "账号设置", "账户设置", "个人资料", "工作台", "控制台", "仪表盘", "工作空间", "通知", "消息", "设置", "安全验证", "请完成验证", "Sign in", "Log in", "Login", "Sign up", "Sign out", "Log out", "Logout", "My account", "Account settings", "Your profile", "Your repositories", "Your organizations", "Your projects", "Profile", "Dashboard", "Settings", "Notifications", "Inbox", "Workspace", "Switch account", "User menu", "Account menu", "Open user navigation menu", "Open global navigation menu", "Create new", "Home", "Verify your identity", "Two-factor authentication"),
    "qq-mail": ("收件箱", "写信", "已发送", "草稿箱", "草稿", "垃圾箱", "已删除", "通讯录", "退出登录", "退出", "QQ登录", "QQ 登录", "微信登录", "二维码登录", "扫码登录", "登录", "安全验证", "请完成验证"),
    "xiaohongshu": ("发现", "探索", "关注", "通知", "消息", "我", "个人主页", "退出登录", "登录", "立即登录", "扫码登录", "安全验证", "请完成验证"),
}


def _navigation_label(value, service):
    # Accept decoration / unread badges, not arbitrary text containing a label.
    value = str(value or "").strip()
    for label in _NAV_LABELS.get(service, ()):
        if re.fullmatch(r"[^\w\u4e00-\u9fff]*" + re.escape(label) + r"[\s\d,，()（）+万千]*[^\w\u4e00-\u9fff]*", value, re.IGNORECASE):
            return label
    return None


def enabled():
    return sys.platform == "darwin" and os.environ.get("JERRY_BROWSER_MODE") != "isolated"


async def open_url(url: str) -> dict:
    try:
        p = urlsplit(url)
    except ValueError:
        return {"status": "error", "message": "网页地址格式无效。"}
    if (p.scheme not in {"http", "https"} or not p.hostname or p.username is not None
            or p.password is not None or any(ord(c) < 32 for c in url)):
        return {"status": "error", "message": "只支持不含凭据的 HTTP/HTTPS 网页。"}
    process = None
    try:
        process = await asyncio.create_subprocess_exec(
            "/usr/bin/open", "-b", "com.google.Chrome", url,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        async with asyncio.timeout(8):
            code = await process.wait()
        if code:
            return {"status": "error", "message": "无法打开 Chrome，请确认已安装。"}
        return {"status": "success", "state": "opened", "browser_mode": "current_chrome",
                "message": "已将网址交给日常 Chrome，沿用其当前配置的登录和插件；尚未确认页面加载或登录。使用 get_ui_context / execute_accessible 继续操作。"}
    except (OSError, TimeoutError):
        return {"status": "error", "message": "打开 Chrome 失败或超时；未启动其他浏览器。"}
    finally:
        # Own only the short-lived `open` process, never terminate Chrome.
        if process is not None and process.returncode is None:
            process.kill()
            await process.wait()


def _observe_navigation(hosts, service):
    from AppKit import NSRunningApplication
    from ApplicationServices import AXIsProcessTrusted, AXUIElementCreateApplication, AXUIElementCopyAttributeValue
    if not AXIsProcessTrusted():
        return {"state": "needs_user", "message": "jerry助手 没有辅助功能权限，无法读取 Chrome 页面确认登录。请在系统设置中授权 jerry助手 后重试；无需开启远程调试。"}

    def attr(node, name):
        err, value = AXUIElementCopyAttributeValue(node, name, None)
        return None if err else value

    apps = NSRunningApplication.runningApplicationsWithBundleIdentifier_("com.google.Chrome")
    if not apps:
        return {"state": "not_checked", "message": "Chrome 尚未运行，请先打开官网。"}
    root = AXUIElementCreateApplication(apps[0].processIdentifier())
    window = attr(root, "AXFocusedWindow")
    if window is None:
        return {"state": "needs_user", "message": "无法读取 Chrome 当前窗口，请打开对应网站标签页后检查。"}
    deadline = time.monotonic() + 4
    truncated = False

    def walk(start, stop_at_web=False):
        nonlocal truncated
        stack = [(start, 0)]
        count = 0
        while stack and count < 3000 and time.monotonic() < deadline:
            node, depth = stack.pop()
            count += 1
            if attr(node, "AXHidden"):
                continue
            role = attr(node, "AXRole")
            if not stop_at_web and node is not start and role == "AXWebArea":
                continue  # Never attribute an embedded origin to the configured website.
            yield node
            if depth >= 35:
                truncated = True
                continue
            # Do not descend into message tables or embedded documents.
            if role in {"AXTable", "AXRow", "AXDocument"} or (stop_at_web and role == "AXWebArea"):
                continue
            children = attr(node, "AXChildren") or []
            stack.extend((child, depth + 1) for child in reversed(children))
        if stack:
            truncated = True

    areas = [n for n in walk(window, True) if attr(n, "AXRole") == "AXWebArea"]
    # Never choose a background tab or another website to claim success.
    if len(areas) != 1:
        return {"state": "needs_user", "message": "当前页面辅助功能内容不可用或不唯一。请将目标网站切到 Chrome 当前标签页后检查。"}
    area = areas[0]
    page_url = urlsplit(str(attr(area, "AXURL") or ""))
    if page_url.scheme != "https" or page_url.hostname not in hosts or page_url.username is not None:
        return {"state": "unknown", "message": "当前标签页不是所配置的 HTTPS 域名，未读取登录信息。请切换到目标网站再检查。"}
    controls = []
    seen = set()
    for node in walk(area):
        if attr(node, "AXHidden"):
            continue
        role = attr(node, "AXRole")
        if role not in {"AXLink", "AXButton", "AXPopUpButton", "AXStaticText", "AXTab", "AXMenuItem"}:
            continue
        for key in ("AXTitle", "AXDescription", "AXValue"):
            if key == "AXValue" and role != "AXStaticText":
                continue  # Never read text-field values / credentials.
            label = _navigation_label(attr(node, key), service)
            if not label:
                continue
            target = str(attr(node, "AXURL") or "") if role == "AXLink" else ""
            kind = "personal_profile" if (label == "我" and "/user/profile/" in target and "undefined" not in target) else "navigation"
            signature = (role, label, kind)
            if signature not in seen:
                seen.add(signature)
                controls.append({"id": str(len(controls) + 1), "role": role, "label": label, "target_kind": kind})
            break
    # Reject navigation/window switches during the probe instead of attributing
    # old page evidence to the newly active tab.
    if (str(attr(area, "AXURL") or "") != page_url.geturl()
            or attr(root, "AXFocusedWindow") != window):
        return {"state": "unknown", "message": "检查期间当前页面发生变化，请在目标官网重试。"}
    return {"state": "observed", "domain": page_url.hostname, "controls": controls,
            "complete": not truncated,
            "_window": window,
            "_page_key": hashlib.sha256((_OBSERVATION_SALT + str(apps[0].processIdentifier()) + page_url.geturl()).encode()).hexdigest(),
            "message": "已观察当前目标网站的脱敏导航信息，尚未判断登录；请 Agent 判断并用 action=report 回传。"}


async def observe_login(url, service):
    try:
        hosts = {urlsplit(url).hostname}
        if service == "qq-mail":
            hosts |= {"wx.mail.qq.com"}
        return await asyncio.to_thread(_observe_navigation, hosts, service)
    except asyncio.CancelledError:
        raise
    except Exception:
        return {"state": "needs_user", "message": "无法通过辅助功能确认页面，请检查 jerry助手 的辅助功能权限，并将官网切到 Chrome 当前标签页。未确认登录。"}
