import asyncio
import time
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import httpx
import pytest

import main
from core import connections, settings
from core.builtin_skills import install_bundled_skills
from core.skill_executor import load_python_tools
from core.skill_loader import discover_skills


@pytest.fixture(autouse=True)
def isolated_legacy_mode(monkeypatch):
    monkeypatch.setenv("JERRY_BROWSER_MODE", "isolated")


def test_install_is_additive_and_preserves_disabled_edits(tmp_path, monkeypatch):
    config = {"enabled_skills": ["user-skill"], "deepseek_api_key": "private"}
    monkeypatch.setattr(settings, "get_skills_dir", lambda: tmp_path)
    monkeypatch.setattr(settings, "get_settings", lambda: dict(config))
    monkeypatch.setattr(settings, "save_settings", lambda value: config.update(value))
    install_bundled_skills()
    skills = discover_skills(tmp_path, config["enabled_skills"])
    assert len(skills) == 3 and all(s.enabled for s in skills)
    assert config["deepseek_api_key"] == "private"
    assert "user-skill" in config["enabled_skills"]
    assert len(load_python_tools(tmp_path / "connect-qq-mail")) == 1
    (tmp_path / "connect-qq-mail" / "SKILL.md").write_text("user edit")
    config["enabled_skills"].remove("connect-qq-mail")
    install_bundled_skills()
    assert (tmp_path / "connect-qq-mail" / "SKILL.md").read_text() == "user edit"
    assert "connect-qq-mail" not in config["enabled_skills"]


@pytest.mark.parametrize("url", ["http://www.xiaohongshu.com", "https://www.xiaohongshu.com.evil.test", "https://www.xiaohongshu.com@evil.test", "file:///etc/passwd", "https://mail.qq.com"])
def test_domain_boundary(url):
    assert not connections.trusted_url(url, "xiaohongshu")


async def test_qr_memory_expiry_closed_page_and_no_llm_pixels(monkeypatch):
    browser = connections.ConnectionBrowser()
    browser.images["qq-mail"] = ("id", time.time() + 30, b"pixels")
    assert browser.state("qq-mail")["qr_id"] == "id"
    browser.images["qq-mail"] = ("id", time.time() - 1, b"pixels")
    assert browser.state("qq-mail")["qr_id"] is None
    browser.images["qq-mail"] = ("id", time.time() + 30, b"pixels")
    browser.pages["qq-mail"] = Mock(is_closed=lambda: True)
    assert browser.state("qq-mail")["qr_id"] is None
    browser.ensure_browser = AsyncMock()
    page = Mock(is_closed=lambda: False, bring_to_front=AsyncMock())
    browser.pages["qq-mail"] = page
    async def inspect(*args):
        browser.images["qq-mail"] = ("id", time.time() + 30, b"secret-pixels")
        return {"state": "waiting_scan", "message": "scan"}
    browser.inspect = inspect
    result = await browser.run("qq-mail", "check")
    assert result["qr_available"]
    assert "pixels" not in str(result) and "image" not in result


async def test_cancel_does_not_claim_success():
    browser = connections.ConnectionBrowser()
    browser.ensure_browser = AsyncMock(side_effect=asyncio.CancelledError)
    with pytest.raises(asyncio.CancelledError):
        await browser.run("qq-mail")
    assert browser.state("qq-mail")["state"] == "unknown"


async def test_unknown_page_never_logged_in():
    browser = connections.ConnectionBrowser()
    assert (await browser.inspect(Mock(url="https://evil.test"), "qq-mail"))["state"] == "unknown"
    empty = Mock(count=AsyncMock(return_value=0))
    page = Mock(url="https://www.xiaohongshu.com/explore", frames=[], get_by_role=lambda *a, **kw: empty)
    assert (await browser.inspect(page, "xiaohongshu"))["state"] == "needs_user"


async def test_positive_xhs_login_evidence():
    browser = connections.ConnectionBrowser()
    me = Mock(count=AsyncMock(return_value=1))
    me.first = Mock(is_visible=AsyncMock(return_value=True), get_attribute=AsyncMock(return_value="/user/profile/synthetic"))
    page = Mock(url="https://www.xiaohongshu.com/explore", get_by_role=lambda *a, **kw: me)
    assert (await browser.inspect(page, "xiaohongshu"))["state"] == "connected"


async def test_connection_routes_loopback_only(monkeypatch):
    for host, headers in [("192.168.1.1", {}), ("127.0.0.1", {"Origin": "https://evil.test"})]:
        transport = httpx.ASGITransport(app=main.app, client=(host, 123))
        async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
            for path in ["/api/connections", "/api/connections/qq-mail/qr/id"]:
                assert (await client.get(path, headers=headers)).status_code == 403
    monkeypatch.setattr(connections, "browser", connections.ConnectionBrowser())
    transport = httpx.ASGITransport(app=main.app, client=("127.0.0.1", 123))
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as client:
        response = await client.get("/api/connections/qq-mail/qr/expired")
        assert response.json()["image"] is None
        assert response.headers["cache-control"] == "no-store"


def test_connection_routes_absent_from_relay():
    from core.relay import signaling_only_app
    routes = {route.path for route in signaling_only_app(AsyncMock()).routes}
    assert not any(path.startswith("/api/connections") for path in routes)
