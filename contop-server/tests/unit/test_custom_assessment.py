import asyncio
import time
from unittest.mock import AsyncMock, Mock

import pytest
from google.adk.tools import FunctionTool

from core import custom_connections as c, current_chrome as chrome, settings
from core.skill_executor import load_python_tools
from tests.unit.test_custom_connections import store, definition
from tests.unit.test_current_chrome import probe_environment


@pytest.fixture
def native(store, monkeypatch):
    monkeypatch.setattr(chrome, "enabled", lambda: True)
    monkeypatch.setattr(c, "public_dns", AsyncMock())
    monkeypatch.setattr(c, "vault", Mock(side_effect=AssertionError("never read credentials")))
    monkeypatch.setattr(chrome, "open_url", AsyncMock(return_value={"status": "success"}))
    snapshot = {"state": "observed", "domain": "example.com", "complete": True,
                "_page_key": "private-key", "_window": "window-1",
                "controls": [{"id": "1", "label": "Sign out", "role": "AXLink", "target_kind": "navigation"}]}
    monkeypatch.setattr(chrome, "observe_login", AsyncMock(side_effect=lambda *a: dict(snapshot)))
    item = c.create_connection(definition())
    return item, snapshot


async def test_generated_custom_tool_open_assess_report_client(native):
    item, _ = native
    tool = load_python_tools(settings.get_skills_dir() / item["skill"])[0]
    schema = FunctionTool(tool)._get_declaration()
    assert {"action", "observation_id", "state", "evidence_ids"} <= schema.parameters.properties.keys()
    result = await tool(action="open")
    assert result["state"] == "observed" and "_page_key" not in result
    assert c.public_item(item)["state"] == "checking"
    result = await tool(action="report", observation_id=result["observation_id"], state="connected", evidence_ids="1")
    assert result["state"] == "connected" and result["status"] == "success"
    public = c.public_item(item)
    assert public["assessed_by"] == "agent" and public["evidence"] == ["Sign out"]
    assert "private-key" not in str(public)
    chrome.open_url.assert_awaited_once_with(item["url"])
    chrome.observe_login.assert_awaited_with(item["url"], "generic")


async def test_check_does_not_open_and_unknown_is_not_logged_out(native):
    item, snapshot = native
    snapshot["controls"] = []
    result = await c.run_connection(item["id"], "check")
    saved = await c.run_connection(item["id"], "report", result["observation_id"], "unknown")
    assert saved["state"] == "unknown" and "不代表你未登录" in saved["message"]
    chrome.open_url.assert_not_awaited()


@pytest.mark.parametrize("fault", ["invented", "expired", "page", "disabled", "other-connection"])
async def test_custom_report_validation(native, store, fault):
    item, snapshot = native
    result = await c.run_connection(item["id"], "check")
    ident, ids = item["id"], "1"
    if fault == "invented":
        ids = "99"
    elif fault == "expired":
        c.connection_browser(ident).observations[ident]["created"] = time.monotonic() - 121
    elif fault == "page":
        snapshot["_page_key"] = "different"
    elif fault == "disabled":
        store[1]["enabled_skills"] = []
    else:
        other = c.create_connection(definition(name="第二个账号", aliases=[]))
        ident = other["id"]
    saved = await c.run_connection(ident, "report", result["observation_id"], "connected", ids)
    assert saved["status"] == "error"
    assert c.public_item(item)["state"] != "connected"


async def test_custom_finish_and_cancel_clear_pending(native, monkeypatch):
    item, _ = native
    await c.run_connection(item["id"], "check")
    c.finish_pending()
    assert c.public_item(item)["state"] == "unknown"
    monkeypatch.setattr(chrome, "observe_login", AsyncMock(side_effect=asyncio.CancelledError))
    with pytest.raises(asyncio.CancelledError):
        await c.run_connection(item["id"], "check")
    assert c.public_item(item)["state"] == "unknown"


async def test_dns_rejection_never_opens_or_retains_success(native, monkeypatch):
    item, _ = native
    monkeypatch.setattr(c, "public_dns", AsyncMock(side_effect=ValueError("private address")))
    assert (await c.run_connection(item["id"], "open"))["status"] == "error"
    chrome.open_url.assert_not_awaited()


@pytest.mark.parametrize("version", ["chrome", "original"])
def test_migrate_exact_old_custom_skill_preserves_identity_disabled_and_metadata(store, version):
    item = c.create_connection(definition())
    folder = settings.get_skills_dir() / item["skill"]
    old = c._legacy_skill_text(item)
    if version == "original":
        old = old.replace("Mac 默认直接打开日常 Chrome，复用当前配置的登录和插件，不创建独立账号会话。多账号请用户先选好 Chrome 配置。", "此工具复用 Dodo 浏览器，不另开无关会话。").replace("不读取 Keychain、配置或浏览器 Cookie，不向用户索取聊天中的密码。", "账号密码仅通过连接页的本地填入按钮使用，不读取 Keychain、配置或浏览器 Cookie，不向用户索取聊天中的密码。").replace("Mac 日常 Chrome 模式请用户使用 Chrome 自动填充或手动登录，不自动注入已保存密码。", "若需要填入，提醒用户点击连接页「填入账号密码」并在官网确认登录。")
    (folder / "SKILL.md").write_text(old)
    (folder / "scripts/connect.py").write_text(c.skill_script(item["id"], legacy=True))
    store[1]["enabled_skills"].remove(item["skill"])
    before = c.config_path().read_bytes()
    c.migrate_connection_skills()
    assert (folder / "SKILL.md").read_text() == c.skill_text(item)
    assert (folder / "scripts/connect.py").read_text() == c.skill_script(item["id"])
    assert c.config_path().read_bytes() == before
    assert not c.public_item(item)["enabled"]
    c.migrate_connection_skills()  # idempotent


@pytest.mark.parametrize("edited", ["SKILL.md", "scripts/connect.py"])
def test_user_edited_custom_skill_is_not_overwritten(store, edited):
    item = c.create_connection(definition())
    folder = settings.get_skills_dir() / item["skill"]
    (folder / "SKILL.md").write_text(c._legacy_skill_text(item))
    (folder / "scripts/connect.py").write_text(c.skill_script(item["id"], legacy=True))
    (folder / edited).write_text("user customization")
    before = [(folder / p).read_bytes() for p in ["SKILL.md", "scripts/connect.py"]]
    c.migrate_connection_skills()
    assert before == [(folder / p).read_bytes() for p in ["SKILL.md", "scripts/connect.py"]]


def test_generic_labels_redact_content_and_ignore_embedded_origin(monkeypatch):
    probe_environment(monkeypatch, url="https://example.com/private?session=secret", children=[
        {"AXRole": "AXButton", "AXDescription": "Open user navigation menu"},
        {"AXRole": "AXPopUpButton", "AXTitle": "Account menu"},
        {"AXRole": "AXLink", "AXTitle": "SIGN OUT"},
        {"AXRole": "AXStaticText", "AXValue": "private@example.com"},
        {"AXRole": "AXWebArea", "AXURL": "https://evil.example", "AXChildren": [{"AXRole": "AXLink", "AXTitle": "Log in"}]},
    ])
    result = chrome._observe_navigation({"example.com"}, "generic")
    public = {k: v for k, v in result.items() if not k.startswith("_")}
    assert [c["label"] for c in result["controls"]] == ["Open user navigation menu", "Account menu", "Sign out"]
    assert "secret" not in str(public) and "private@" not in str(public)
    assert result["state"] == "observed"
