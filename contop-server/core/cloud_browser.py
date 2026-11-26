"""Control the visible cloud Chrome, never create a hidden second browser."""
import asyncio
import os
import time
from urllib.parse import urlsplit

_driver = None
_browser = None
_page = None
_refs = {}
_epoch = 0
_lock = asyncio.Lock()
_context_task = None
_retry_after = 0.0


async def context():
    global _context_task
    if _browser is not None and _browser.is_connected():
        return _browser.contexts[0]
    if _context_task is None or _context_task.done():
        if time.monotonic() < _retry_after:
            raise RuntimeError('Cloud browser reconnect cooling down')
        _context_task = asyncio.create_task(_connect())
        _context_task.add_done_callback(lambda task: None if task.cancelled() else task.exception())
    # Frame polling has a short deadline. Never cancel initialization and spawn
    # another Playwright process for each frame when the first one is slow.
    return await asyncio.shield(_context_task)


async def _connect():
    global _driver, _browser
    global _retry_after
    try:
        from playwright.async_api import async_playwright
        if _driver:
            await _driver.stop()
            _driver = None
        _driver = await async_playwright().start()
        _browser = await _driver.chromium.connect_over_cdp(os.environ["JERRY_CLOUD_CDP"], timeout=10000)
        return _browser.contexts[0]
    except Exception:
        _retry_after = time.monotonic() + 5
        if _driver:
            await _driver.stop()
            _driver = None
        raise


async def execute(action, url, params):
    global _page, _epoch
    async with _lock:
        try:
            ctx = await context()
            if _page is None or _page.is_closed():
                _page = ctx.pages[-1] if ctx.pages else await ctx.new_page()
            _page.set_default_timeout(5000)
            if action in {"navigate", "open_tab"}:
                parsed = urlsplit(url)
                if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username:
                    return {"status": "error", "message": "仅允许 HTTP/HTTPS 网页。"}
                if action == "open_tab":
                    _page = await ctx.new_page()
                await _page.goto(url, wait_until="domcontentloaded", timeout=20000)
                await _page.bring_to_front()
                _refs.clear()
            elif action == "snapshot":
                _epoch += 1
                _refs.clear()
                elements = _page.locator('a,button,input,textarea,select,[role="button"],[contenteditable="true"]')
                rows = []
                for index in range(min(await elements.count(), 160)):
                    node = elements.nth(index)
                    if not await node.is_visible():
                        continue
                    ref = f"e{_epoch}_{index}"
                    _refs[ref] = await node.element_handle()
                    rows.append({"ref": ref, "label": (await node.get_attribute("aria-label") or await node.get_attribute("placeholder") or await node.inner_text())[:200],
                                 "tag": await node.evaluate("el => el.tagName"), "type": await node.get_attribute("type")})
                return {"status": "success", "url": _page.url, "title": await _page.title(), "content": (await _page.locator("body").inner_text())[:16000], "elements": rows}
            elif action == "extract_text":
                return {"status": "success", "title": await _page.title(), "content": (await _page.locator("body").inner_text())[:20000]}
            elif action == "close_tab":
                await _page.close()
                _page = None
                _refs.clear()
            elif action in {"click", "fill", "press"}:
                node = _refs.get(params.get("ref"))
                if node is None:
                    return {"status": "error", "message": "请先 snapshot，使用当前观察的 ref。"}
                if action == "click":
                    await node.click()
                elif action == "fill":
                    await node.fill(str(params.get("value", "")))
                else:
                    await node.press(str(params.get("key", "Enter")))
                _refs.clear()
            else:
                return {"status": "error", "message": "不支持此浏览器操作。"}
            return {"status": "success", "url": _page.url if _page else "", "message": "已在可见云浏览器完成操作。请重新观察页面。"}
        except Exception:
            _refs.clear()
            return {"status": "error", "message": "云浏览器操作未确认，请重新观察；不要假定成功。"}
