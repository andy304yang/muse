import asyncio
import hashlib
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from core import current_chrome as chrome, connections, custom_connections, settings


@pytest.fixture(autouse=True)
def native_mode(monkeypatch):
    monkeypatch.setattr(chrome, "enabled", lambda: True)


async def test_open_uses_existing_chrome_without_profile_flags(monkeypatch):
    process = SimpleNamespace(wait=AsyncMock(return_value=0), returncode=0)
    create = AsyncMock(return_value=process)
    monkeypatch.setattr(asyncio, "create_subprocess_exec", create)
    result = await chrome.open_url("https://www.xiaohongshu.com/explore")
    assert result["state"] == "opened"  # Not authenticated just because `open` succeeded.
    assert create.call_args.args == ("/usr/bin/open", "-b", "com.google.Chrome", "https://www.xiaohongshu.com/explore")


@pytest.mark.parametrize("url", ["chrome://settings", "file:///etc/passwd", "javascript:alert(1)", "https://user:secret@example.com", "https://example.com/\n"])
async def test_invalid_url_never_launched(monkeypatch, url):
    create = AsyncMock()
    monkeypatch.setattr(asyncio, "create_subprocess_exec", create)
    assert (await chrome.open_url(url))["status"] == "error"
    create.assert_not_called()


async def test_launch_error_is_not_success(monkeypatch):
    monkeypatch.setattr(asyncio, "create_subprocess_exec", AsyncMock(side_effect=OSError("private error")))
    result = await chrome.open_url("https://example.com")
    assert result["status"] == "error" and "private" not in str(result)


async def test_connect_and_check_do_not_create_managed_browser(monkeypatch):
    opened = AsyncMock(return_value={"status": "success"})
    checked = AsyncMock(return_value={"state": "observed", "controls": [], "complete": True, "_page_key": "private"})
    monkeypatch.setattr(chrome, "open_url", opened)
    monkeypatch.setattr(chrome, "observe_login", checked)
    browser = connections.ConnectionBrowser()
    browser.ensure_browser = AsyncMock(side_effect=AssertionError("must not create profile"))
    assert (await browser.run("xiaohongshu"))["state"] == "observed"
    assert browser.state("xiaohongshu")["state"] == "checking"
    opened.assert_awaited_once()
    assert (await browser.run("xiaohongshu", "check"))["state"] == "observed"
    opened.assert_awaited_once()  # Check neither opens nor reloads the user's tab.
    await browser.close()
    assert browser.context is None and browser.driver is None


async def test_cancel_does_not_report_connected(monkeypatch):
    monkeypatch.setattr(chrome, "open_url", AsyncMock(side_effect=asyncio.CancelledError))
    browser = connections.ConnectionBrowser()
    with pytest.raises(asyncio.CancelledError):
        await browser.run("xiaohongshu")
    assert browser.state("xiaohongshu")["state"] == "unknown"


def probe_environment(monkeypatch, *, trusted=True, url="https://www.xiaohongshu.com/explore", children=None):
    area = {"AXRole": "AXWebArea", "AXURL": url, "AXChildren": children or []}
    root = {"AXFocusedWindow": {"AXChildren": [area]}}
    api = SimpleNamespace(AXIsProcessTrusted=lambda: trusted, AXUIElementCreateApplication=lambda pid: root,
                          AXUIElementCopyAttributeValue=lambda node, name, unused: (0, node.get(name)))
    appkit = SimpleNamespace(NSRunningApplication=SimpleNamespace(
        runningApplicationsWithBundleIdentifier_=lambda ident: [SimpleNamespace(processIdentifier=lambda: 123)]))
    monkeypatch.setitem(sys.modules, "ApplicationServices", api)
    monkeypatch.setitem(sys.modules, "AppKit", appkit)
    return area


def test_observer_returns_evidence_not_login_verdict_and_checks_domain(monkeypatch):
    me = {"AXRole": "AXLink", "AXDescription": "我", "AXURL": "https://www.xiaohongshu.com/user/profile/private-id"}
    area = probe_environment(monkeypatch, children=[me])
    result = chrome._observe_navigation({"www.xiaohongshu.com"}, "xiaohongshu")
    public = {k: v for k, v in result.items() if not k.startswith("_")}
    assert result["state"] == "observed" and "private-id" not in str(public)
    assert result["controls"][0]["target_kind"] == "personal_profile"
    area["AXURL"] = "https://evil.example"
    assert chrome._observe_navigation({"www.xiaohongshu.com"}, "xiaohongshu")["state"] == "unknown"
    area["AXURL"] = "https://www.xiaohongshu.com/explore"
    area["AXChildren"] = []
    assert chrome._observe_navigation({"www.xiaohongshu.com"}, "xiaohongshu")["controls"] == []


def test_permission_denied_is_explicit(monkeypatch):
    probe_environment(monkeypatch, trusted=False)
    result = chrome._observe_navigation({"www.xiaohongshu.com"}, "xiaohongshu")
    assert result["state"] == "needs_user" and "辅助功能权限" in result["message"]


async def test_current_mode_never_reads_keychain(monkeypatch):
    vault = Mock(side_effect=AssertionError("must not read credentials"))
    monkeypatch.setattr(custom_connections, "vault", vault)
    assert not (await custom_connections._fill_credentials("anything"))["ok"]
    vault.assert_not_called()


async def test_custom_connection_reuses_chrome_and_preserves_state(monkeypatch):
    ident = "ugc-" + "a" * 32
    item = {"id": ident, "name": "Demo", "url": "https://example.com/login", "skill": "service-demo"}
    monkeypatch.setattr(custom_connections, "get_record", lambda value: item)
    monkeypatch.setattr(settings, "get_enabled_skills", lambda: [item["skill"]])
    monkeypatch.setattr(custom_connections, "public_dns", AsyncMock())
    monkeypatch.setattr(custom_connections, "_browsers", {})
    monkeypatch.setattr(custom_connections, "_states", {})
    opened = AsyncMock(return_value={"status": "success"})
    monkeypatch.setattr(chrome, "open_url", opened)
    monkeypatch.setattr(chrome, "observe_login", AsyncMock(return_value={"state": "observed", "controls": [], "complete": True, "_page_key": "test"}))
    browser = custom_connections.connection_browser(ident)
    browser.ensure_browser = AsyncMock(side_effect=AssertionError("No separate profile"))
    assert (await custom_connections.run_connection(ident))["browser_mode"] == "current_chrome"
    assert (await custom_connections.run_connection(ident, "check"))["state"] == "observed"
    opened.assert_awaited_once_with(item["url"])
    assert custom_connections.public_item(item)["state"] == "checking"


def test_hidden_labels_excluded_and_conflicting_evidence_returned_to_agent(monkeypatch):
    me = {"AXRole": "AXLink", "AXTitle": "我", "AXURL": "/user/profile/example"}
    area = probe_environment(monkeypatch, children=[{"AXHidden": True, "AXChildren": [me]}])
    assert chrome._observe_navigation({"www.xiaohongshu.com"}, "xiaohongshu")["controls"] == []
    area["AXChildren"] = [me, {"AXRole": "AXButton", "AXTitle": "登录"}]
    result = chrome._observe_navigation({"www.xiaohongshu.com"}, "xiaohongshu")
    assert result["state"] == "observed"
    assert {c["label"] for c in result["controls"]} == {"我", "登录"}


def test_mac_accessible_action_requires_unique_target(monkeypatch):
    from platform_adapters import macos
    monkeypatch.setattr(macos, "AXUIElementCopyAttributeValue", lambda node, key, _: (0, node.get(key)), raising=False)
    button = {"AXRole": "AXButton", "AXTitle": "登录"}
    adapter = macos.MacOSAdapter()
    with pytest.raises(RuntimeError, match="Multiple"):
        adapter._find_ax_element({"AXChildren": [button, dict(button)]}, "登录", None, "AXButton")
    assert adapter._find_ax_element({"AXChildren": [button]}, "登录", None, "AXButton") is button
    assert adapter._find_ax_element({"AXChildren": [button]}, "登", None, "AXButton") is None


async def test_generic_browser_tool_routes_to_current_chrome(monkeypatch):
    from core import agent_tools
    open_url = AsyncMock(return_value={"status": "success", "state": "opened"})
    snapshot = AsyncMock(return_value={"status": "success", "interactive_elements": []})
    monkeypatch.setattr(chrome, "open_url", open_url)
    monkeypatch.setattr(agent_tools, "get_ui_context", snapshot)
    monkeypatch.setattr(agent_tools, "BrowserAutomation", Mock(side_effect=AssertionError("No PinchTab")))
    assert (await agent_tools.execute_browser("open_tab", "https://example.com", {}))["state"] == "opened"
    await agent_tools.execute_browser("snapshot", "", {})
    snapshot.assert_awaited_once_with(max_depth=30, window_title="Google Chrome")
    assert (await agent_tools.execute_browser("click", "", {"ref": "e5"}))["status"] == "error"


def test_bundled_skill_migration_preserves_disabled_and_edited(tmp_path, monkeypatch):
    from core import builtin_skills
    monkeypatch.setattr(settings, "get_skills_dir", lambda: tmp_path)
    monkeypatch.setattr(settings, "get_settings", lambda: {"enabled_skills": []})
    monkeypatch.setattr(settings, "save_settings", Mock())
    target = tmp_path / "connect-xiaohongshu"
    target.mkdir()
    doc = target / "SKILL.md"
    doc.write_text("previous bundled text")
    (target / "scripts").mkdir()
    script = target / "scripts/connect.py"
    script.write_text("old bundled script")
    monkeypatch.setitem(builtin_skills.LEGACY_SKILL_HASHES, target.name, {hashlib.sha256(doc.read_bytes()).hexdigest()})
    monkeypatch.setitem(builtin_skills.LEGACY_SCRIPT_HASHES, target.name, {hashlib.sha256(script.read_bytes()).hexdigest()})
    builtin_skills.install_bundled_skills()
    assert "日常 Chrome" in doc.read_text()
    assert "observation_id" in script.read_text()
    for call in settings.save_settings.call_args_list:
        assert "connect-xiaohongshu" not in call.args[0]["enabled_skills"]
    doc.write_text("user modified")
    builtin_skills.install_bundled_skills()
    assert doc.read_text() == "user modified"
