import asyncio
import base64
from types import SimpleNamespace as Item
from unittest.mock import AsyncMock

import httpx
import pytest

import main
from core import connections, xiaohongshu_mcp as mcp


def reply(text=None, pixels=None, error=False):
    content = []
    if text is not None:
        content.append(Item(type="text", text=text))
    if pixels is not None:
        content.append(Item(type="image", mimeType="image/png", data=base64.b64encode(pixels).decode()))
    return Item(content=content, isError=error)


def test_login_output_drops_account_details_and_failures():
    result = mcp.login_result(reply("✅ 已登录\n用户名: private-name\n\n你可以使用其他功能了。"))
    assert result["state"] == "connected" and "private-name" not in str(result)
    assert mcp.login_result(reply("❌ 未登录\n请使用 get_login_qrcode"))["state"] == "needs_user"
    with pytest.raises(RuntimeError, match="检查失败") as error:
        mcp.login_result(reply("private-debug-data", error=True))
    assert "private-debug-data" not in str(error)


@pytest.mark.parametrize("result", [reply("opened"), reply(pixels=b"wrong-format"), reply(pixels=b"\x89PNG\r\n\x1a\n" + b"a" * 1_000_000)])
def test_unrecognized_or_invalid_results_do_not_claim_login(result):
    with pytest.raises(RuntimeError):
        mcp.login_result(result)


@pytest.fixture
def browser(monkeypatch):
    monkeypatch.setattr(mcp, "installed", lambda: True)
    value = connections.ConnectionBrowser()
    monkeypatch.setattr(connections, "browser", value)
    return value


async def test_qr_stays_in_local_ui_and_session_history_restores_pending(browser, monkeypatch):
    pixels = b"\x89PNG\r\n\x1a\n" + b"private-qr"
    call = AsyncMock(return_value=mcp.login_result(reply(pixels=pixels)))
    monkeypatch.setattr(mcp.client, "call", call)
    result = await browser.run("xiaohongshu", "open")
    assert result["qr_available"] and "private-qr" not in str(result) and "_qr" not in result
    assert browser.images["xiaohongshu"][2] == pixels
    await browser.run("xiaohongshu", "open")
    assert call.await_count == 1  # Repeated open doesn't invalidate the QR.
    call.return_value = {"state": "needs_user", "message": "scan"}
    assert (await browser.run("xiaohongshu", "check"))["state"] == "waiting_scan"
    call.return_value = {"state": "connected", "message": "saved"}
    result = await browser.run("xiaohongshu", "check")
    assert result["assessed_by"] == "mcp" and not result["qr_available"]
    assert "xiaohongshu" not in browser.images
    restored = connections.ConnectionBrowser().state("xiaohongshu")
    assert restored["state"] == "pending_verification" and restored["previous_state"] == "connected"
    assert restored["browser_mode"] == "xiaohongshu_mcp"


async def test_no_forged_agent_report_or_business_tools(browser, monkeypatch):
    call = AsyncMock()
    monkeypatch.setattr(mcp.client, "call", call)
    assert (await browser.run("xiaohongshu", "report", "fake", "connected", "1"))["status"] == "error"
    call.assert_not_awaited()
    with pytest.raises(ValueError):
        await mcp.XiaohongshuMCP().call("publish_content")


async def test_restart_close_preserves_cookie_file(monkeypatch, tmp_path):
    cookie = mcp.runtime_dir() / "session/cookies.json"
    cookie.parent.mkdir(parents=True)
    cookie.write_bytes(b"test-only-session")
    client = mcp.XiaohongshuMCP()
    await client.close()
    assert cookie.read_bytes() == b"test-only-session"
    with pytest.raises(RuntimeError, match="安装"):
        await client.ensure_started()
    binary = mcp.runtime_dir() / "bin/xiaohongshu-mcp"
    binary.parent.mkdir()
    binary.write_bytes(b"unexpected-binary")
    with pytest.raises(RuntimeError, match="校验"):
        await client.ensure_started()


async def test_local_endpoint_is_nonblocking_deduplicated_and_shutdown_owned(browser, monkeypatch):
    gate = asyncio.Event()
    async def wait(*args):
        await gate.wait()
        return {"state": "needs_user", "message": "scan"}
    monkeypatch.setattr(mcp.client, "call", AsyncMock(side_effect=wait))
    transport = httpx.ASGITransport(app=main.app, client=("127.0.0.1", 123))
    async with httpx.AsyncClient(transport=transport, base_url="http://localhost") as client:
        response = await client.post("/api/connections/xiaohongshu/mcp/open")
        assert response.status_code == 200
        task = browser.mcp_task
        await client.post("/api/connections/xiaohongshu/mcp/open")
        assert browser.mcp_task is task and not task.done()
        assert (await client.post("/api/connections/xiaohongshu/mcp/delete_cookies")).status_code == 400
        assert (await client.post("/api/connections/xiaohongshu/mcp/check", headers={"Origin": "https://evil.test"})).status_code == 403
    await browser.close()
    assert task.done() and browser.mcp_task is None


async def test_errors_do_not_clear_saved_login_or_expose_raw_mcp_data(browser, monkeypatch):
    monkeypatch.setattr(mcp.client, "call", AsyncMock(return_value={"state": "connected", "message": "saved"}))
    await browser.run("xiaohongshu", "check")
    monkeypatch.setattr(mcp.client, "call", AsyncMock(side_effect=RuntimeError("private-cookie")))
    result = await browser.run("xiaohongshu", "check")
    assert result["state"] == "error" and "private-cookie" not in str(result)
    assert connections.ConnectionBrowser().state("xiaohongshu")["previous_state"] == "connected"
