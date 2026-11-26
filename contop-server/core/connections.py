"""Local, visible browser connections. Never return cookies or QR pixels to LLMs."""
import asyncio
import os
import base64
import time
import uuid
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException
from fastapi.responses import JSONResponse

from core.paths import data_dir
from core import current_chrome, connection_history

SERVICES = {
    "xiaohongshu": {"name": "小红书", "url": "https://www.xiaohongshu.com/explore", "skill": "connect-xiaohongshu", "hosts": {"www.xiaohongshu.com"}},
    "qq-mail": {"name": "QQ 邮箱", "url": "https://mail.qq.com/", "skill": "connect-qq-mail", "hosts": {"mail.qq.com", "wx.mail.qq.com", "xui.ptlogin2.qq.com", "ssl.ptlogin2.qq.com"}},
}
router = APIRouter(prefix="/api/connections")
QR_TTL = 60


def trusted_url(url, service):
    parsed = urlsplit(url)
    return parsed.scheme == "https" and parsed.hostname in SERVICES[service]["hosts"] and not parsed.username


class ConnectionBrowser:
    def __init__(self, profile_name="connection-browser", services=None):
        self.profile_name = profile_name
        self.services = SERVICES if services is None else services
        self.driver = None
        self.context = None
        self.pages = {}
        self.states = {}
        self.images = {}
        self.lock = asyncio.Lock()
        self.observations = {}
        self.mcp_task = None

    def browser_mode(self, service):
        if service == "xiaohongshu" and self.services is SERVICES:
            from core.xiaohongshu_mcp import installed
            if installed():
                return "xiaohongshu_mcp"
        return "current_chrome" if current_chrome.enabled() else "isolated"

    def history_path(self, service):
        return connection_history.history_path(
            self.profile_name, service, self.services[service]["url"],
            self.browser_mode(service))

    def previous_check(self, service):
        return connection_history.restore(self.history_path(service))

    def remember(self, service):
        result = self.states[service]
        if not connection_history.save(self.history_path(service), result):
            result["message"] += " 本次检查记录未能保存，重启后可能显示旧记录。"

    def state(self, service):
        pending = self.observations.get(service)
        if pending and time.monotonic() - pending["created"] > 120:
            self.observations.pop(service, None)
            self.states[service] = {"state": "unknown", "message": "页面观察已过期，请重新检查登录。", "checked_at": time.time()}
        state = dict(self.states.get(service) or self.previous_check(service) or
                     {"state": "not_checked", "message": "尚未检查 Chrome 官网页面中的登录状态。", "checked_at": None})
        if state["state"] == "not_checked" and self.browser_mode(service) == "xiaohongshu_mcp":
            state["message"] = "请通过小红书 MCP 扫码登录，会话会保存在本机供重启后使用。"
        page = self.pages.get(service)
        if page is not None and page.is_closed():
            self.images.pop(service, None)
            state = self.previous_check(service) or {"state": "not_checked", "message": "浏览器页面已关闭，请重新连接。", "checked_at": None}
        image = self.images.get(service)
        if image and image[1] <= time.time():
            self.images.pop(service, None)
            image = None
        state.update(id=service, name=self.services[service]["name"], skill=self.services[service]["skill"],
                     browser_mode=self.browser_mode(service),
                     qr_id=image[0] if image else None, qr_expires_at=image[1] if image else None)
        return state

    async def ensure_browser(self):
        if current_chrome.enabled():
            raise RuntimeError("Current Chrome uses native agent tools, not a managed browser context")
        if self.context is not None:
            return
        if os.environ.get("JERRY_CLOUD_WORKER") == "1":
            from core.cloud_browser import context
            self.context = await context()
            return
        from playwright.async_api import async_playwright
        if self.driver is not None:
            await self.driver.stop()
            self.driver = None
        profile = data_dir() / self.profile_name
        profile.mkdir(parents=True, exist_ok=True, mode=0o700)
        profile.chmod(0o700)
        self.driver = await async_playwright().start()
        try:
            # Separate user-data directory, no remote debugging TCP port and no
            # access to the user's normal Chrome profile. Keep Chromium sandbox.
            self.context = await self.driver.chromium.launch_persistent_context(
                str(profile), channel="chrome", headless=False, chromium_sandbox=True,
                viewport={"width": 1100, "height": 800}, accept_downloads=False,
            )
            self.context.set_default_timeout(2500)
            self.context.on("close", self._disconnected)
        except BaseException:
            await self.driver.stop()
            self.driver = None
            raise

    def _disconnected(self, *args):
        self.observations.clear()
        self.context = None
        self.pages.clear()
        self.states.clear()
        self.images.clear()

    def finish_pending(self):
        for service in list(self.observations):
            self.states[service] = {"state": "unknown", "message": "Agent 尚未完成登录状态回传，请重新检查。", "checked_at": time.time()}
        self.observations.clear()

    async def observe(self, service):
        definition = self.services[service]
        return await current_chrome.observe_login(definition["url"], definition.get("observation_service", service))

    async def report(self, service, observation_id, state, evidence_ids):
        pending = self.observations.get(service)
        if (not pending or pending["id"] != observation_id
                or time.monotonic() - pending["created"] > 120):
            self.state(service)
            return {"status": "error", "message": "观察不存在或已过期，请调用 action=check 重新观察。"}
        snapshot = pending["snapshot"]
        ids = set(evidence_ids.split(",")) if evidence_ids else set()
        available = {c["id"] for c in snapshot["controls"]}
        if state not in {"connected", "needs_user", "unknown"} or not ids.issubset(available) or (state == "connected" and (not ids or not snapshot["complete"])):
            return {"status": "error", "message": "回传状态或证据无效；connected 必须引用本次完整观察中的证据编号。"}
        fresh = await self.observe(service)
        if (fresh.get("state") != "observed" or fresh.get("_page_key") != snapshot["_page_key"]
                or fresh.get("_window") != snapshot.get("_window")
                or fresh.get("controls") != snapshot["controls"] or not fresh.get("complete")):
            self.observations.pop(service, None)
            self.states[service] = {"state": "unknown", "message": "页面或导航信息已变化，请重新观察后回传。", "checked_at": time.time()}
            return {"status": "error", **self.states[service]}
        labels = list(dict.fromkeys(c["label"] for c in snapshot["controls"] if c["id"] in ids))
        messages = {"connected": "Agent 已根据当前目标网站的导航信息确认登录。", "needs_user": "Agent 判断需要你在目标网站完成登录或验证。", "unknown": "Agent 尚无法确认登录；这不代表你未登录，请稍后重试。"}
        result = {"state": state, "message": messages[state], "checked_at": time.time(),
                  "assessed_by": "agent", "evidence": labels}
        self.states[service] = result
        self.remember(service)
        self.observations.pop(service, None)
        return {"status": "success", "service": service, **result}

    async def run(self, service, action="open", observation_id="", state="", evidence_ids=""):
        if service not in self.services or action not in {"open", "check", "refresh", "report"}:
            return {"status": "error", "message": "不支持的连接操作。"}
        async with self.lock:
            if self.browser_mode(service) == "xiaohongshu_mcp":
                return await self.run_mcp(service, action)
            if action == "report":
                if not current_chrome.enabled():
                    return {"status": "error", "message": "当前浏览器模式不支持 Agent 回传。"}
                return await self.report(service, observation_id, state, evidence_ids)
            self.observations.pop(service, None)
            self.images.pop(service, None)
            self.states[service] = {"state": "checking", "message": "正在观察目标网站…", "checked_at": None}
            try:
                async with asyncio.timeout(40):
                    if current_chrome.enabled():
                        if action != "check":
                            opened = await current_chrome.open_url(self.services[service]["url"])
                            if opened["status"] != "success":
                                raise RuntimeError("Chrome launch failed")
                            await asyncio.sleep(1)
                        result = await self.observe(service)
                        if result["state"] == "observed":
                            token = uuid.uuid4().hex
                            self.observations[service] = {"id": token, "created": time.monotonic(), "snapshot": result}
                            self.states[service] = {"state": "checking", "message": "Agent 正在根据当前目标网站页面判断登录…", "checked_at": None}
                            result = {k: v for k, v in result.items() if not k.startswith("_")}
                            result["observation_id"] = token
                        else:
                            self.states[service] = {**result, "checked_at": time.time()}
                        return {"status": "success", "service": service, **result,
                                "browser_mode": "current_chrome", "qr_available": False}
                    await self.ensure_browser()
                    page = self.pages.get(service)
                    if page is None or page.is_closed():
                        page = await self.context.new_page()
                        self.pages[service] = page
                        await page.goto(self.services[service]["url"], wait_until="domcontentloaded", timeout=25000)
                    elif action == "refresh":
                        # Explicit refresh only; do not reload an already verified inbox.
                        await page.reload(wait_until="domcontentloaded", timeout=25000)
                    if action != "check":
                        await page.bring_to_front()
                    result = await self.inspect(page, service)
                    self.states[service] = {**result, "checked_at": time.time()}
                    self.remember(service)
            except asyncio.CancelledError:
                self.states[service] = {"state": "unknown", "message": "检查已停止，未确认登录。", "checked_at": time.time()}
                raise
            except Exception:
                # Playwright exceptions may include URLs containing session tokens.
                self.states[service] = {"state": "error", "message": "浏览器或页面检查失败。请确认已安装 Chrome，并在可见窗口处理网络提示后重试。", "checked_at": time.time()}
            state = self.state(service)
            return {"status": "success" if state["state"] not in {"error", "unknown"} else "error",
                    "service": service, "state": state["state"], "message": state["message"],
                    "qr_available": bool(state["qr_id"])}

    async def run_mcp(self, service, action):
        from core.xiaohongshu_mcp import client
        if action == "report":
            return {"status": "error", "message": "小红书登录以 MCP 实际检查为准，请调用 action=check。"}
        image = self.images.get(service)
        if action == "open" and image and image[1] > time.time():
            return {"status": "success", **self.state(service), "qr_available": True}
        self.states[service] = {"state": "checking", "message": "正在连接小红书 MCP…首次启动需要准备浏览器。", "checked_at": None}
        try:
            result = await client.call("check_login_status" if action == "check" else "get_login_qrcode")
            pixels = result.pop("_qr", None)
            if pixels:
                self.images[service] = (uuid.uuid4().hex, time.time() + 240, pixels)
            elif result["state"] == "connected":
                self.images.pop(service, None)
            elif image and image[1] > time.time() and action == "check":
                result = {"state": "waiting_scan", "message": "尚未确认扫码完成，请在手机上确认后再检查。"}
            self.states[service] = {**result, "checked_at": time.time(), "assessed_by": "mcp"}
            self.remember(service)
        except asyncio.CancelledError:
            self.states[service] = {"state": "unknown", "message": "检查已停止，登录状态待验证。", "checked_at": None}
            raise
        except Exception:
            self.states[service] = {"state": "error", "message": "小红书 MCP 暂不可用，请稍后重试。已保存的会话不会被清除。", "checked_at": None}
        state = self.state(service)
        # Images only go to the authenticated local UI through the QR endpoint.
        return {"status": "error" if state["state"] == "error" else "success", **state,
                "qr_available": bool(state["qr_id"])}

    async def inspect(self, page, service):
        if not trusted_url(page.url, service):
            return {"state": "unknown", "message": "页面已离开受信任的官方域名，未读取登录信息。"}
        # Site-specific positive evidence, not 'no QR therefore logged in'.
        if service == "xiaohongshu":
            me = page.get_by_role("link", name="我", exact=True)
            if await me.count() and await me.first.is_visible():
                href = await me.first.get_attribute("href") or ""
                if "/user/profile/" in href and "undefined" not in href:
                    return {"state": "connected", "message": "已检测到个人主页入口。登录保留在 jerry助手 浏览器中。"}
        else:
            if urlsplit(page.url).hostname in {"mail.qq.com", "wx.mail.qq.com"}:
                inbox = page.get_by_text("收件箱", exact=True)
                compose = page.get_by_text("写信", exact=True)
                if await inbox.count() and await compose.count() and await inbox.first.is_visible() and await compose.first.is_visible():
                    return {"state": "connected", "message": "已检测到邮箱收件箱与写信入口。未读取邮件内容。"}

        # Read visible login UI only. Never inspect cookies/localStorage or account data.
        frames = [frame for frame in page.frames if trusted_url(frame.url, service)]
        for frame in frames:
            for word in ("安全验证", "请完成验证", "拖动滑块"):
                gate = frame.get_by_text(word, exact=False)
                if await gate.count() and await gate.first.is_visible():
                    return {"state": "needs_user", "message": "网站要求安全验证，请在浏览器中亲自完成。"}
        # Open an observed login/QR mode selector; do not submit credentials or agreements.
        captured = await self.capture_login_qr(page, service)
        if captured:
            return captured
        for frame in frames:
            labels = ["登录"] if service == "xiaohongshu" else ["QQ登录", "QQ 登录", "二维码登录", "扫码登录"]
            for label in labels:
                entry = frame.get_by_text(label, exact=True)
                if await entry.count() == 1 and await entry.is_visible():
                    await entry.click(timeout=2000)
                    break
        captured = await self.capture_login_qr(page, service)
        if captured:
            return captured
        return {"state": "needs_user", "message": "未确认登录，暂未提取到登录二维码。请在已打开的官方网站选择扫码方式，再点「检查登录」。不要把密码或验证码发给 jerry助手。"}

    async def capture_login_qr(self, page, service):
        frames = [frame for frame in page.frames if trusted_url(frame.url, service)]
        for frame in frames:
            # Only QR-labelled elements in a login page/container; no full-page capture.
            candidates = frame.locator('img[class*="qr"], img[id*="qr"], canvas[class*="qr"], [class*="qrcode"] canvas, img[alt*="二维码"]')
            for i in range(min(await candidates.count(), 8)):
                qr = candidates.nth(i)
                if not await qr.is_visible():
                    continue
                box = await qr.bounding_box()
                if not box or not (90 <= box["width"] <= 450 and 90 <= box["height"] <= 450) or abs(box["width"] - box["height"]) > 25:
                    continue
                # Require explicit scan-to-login wording, not a download-app QR.
                alt = await qr.get_attribute("alt") or ""
                login = frame.get_by_text("扫码", exact=False)
                scan = frame.get_by_text("扫一扫", exact=False)
                if "登录" not in alt and not await login.count() and not await scan.count():
                    continue
                pixels = await qr.screenshot(type="png", timeout=2500)
                if len(pixels) > 200000:
                    continue
                self.images[service] = (uuid.uuid4().hex, time.time() + QR_TTL, pixels)
                return {"state": "waiting_scan", "message": "请用实体手机对应 App 扫码并确认。完成后点击「检查登录」。二维码会定时隐藏，请以网站是否过期为准。"}
        return None

    async def close(self):
        if self.mcp_task is not None and not self.mcp_task.done():
            self.mcp_task.cancel()
            await asyncio.gather(self.mcp_task, return_exceptions=True)
        self.mcp_task = None
        if self.services is SERVICES:
            from core.xiaohongshu_mcp import client
            await client.close()
        if self.context is not None and os.environ.get("JERRY_CLOUD_WORKER") != "1":
            await self.context.close()
        if self.driver is not None:
            await self.driver.stop()
            self.driver = None
        self._disconnected()


browser = ConnectionBrowser()


@router.get("")
async def list_connections():
    return JSONResponse({"services": [browser.state(s) for s in SERVICES]}, headers={"Cache-Control": "no-store"})


@router.post("/xiaohongshu/mcp/{action}")
async def xiaohongshu_login(action: str):
    if action not in {"open", "check", "refresh"} or browser.browser_mode("xiaohongshu") != "xiaohongshu_mcp":
        raise HTTPException(400, "不支持的小红书 MCP 操作。")
    # The native proxy has a short HTTP timeout. Return immediately and publish
    # progress/result through the existing status poll, with one owned task only.
    if browser.mcp_task is None or browser.mcp_task.done():
        browser.states["xiaohongshu"] = {"state": "checking", "message": "正在连接小红书 MCP…", "checked_at": None}
        browser.mcp_task = asyncio.create_task(browser.run("xiaohongshu", action))
    return {"status": "success", "message": "小红书 MCP 正在处理，请查看连接状态。"}


@router.get("/{service}/qr/{image_id}")
async def qr_image(service: str, image_id: str):
    if service not in SERVICES:
        raise HTTPException(404)
    browser.state(service)  # Expire closed/old images.
    image = browser.images.get(service)
    if image is None or image[0] != image_id:
        return JSONResponse({"image": None}, headers={"Cache-Control": "no-store"})
    return JSONResponse({"image": "data:image/png;base64," + base64.b64encode(image[2]).decode(), "expires_at": image[1]}, headers={"Cache-Control": "no-store"})
