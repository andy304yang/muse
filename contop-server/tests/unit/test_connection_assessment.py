"""Agent -> observation -> assessment -> client state, without real account data."""
import asyncio
import time
from pathlib import Path
from unittest.mock import AsyncMock

import pytest

from core import connections, current_chrome as chrome
from core.skill_executor import load_python_tools
from tests.unit.test_current_chrome import probe_environment


@pytest.fixture
def observed(monkeypatch):
    snapshot = {"state": "observed", "domain": "wx.mail.qq.com", "complete": True,
                "_page_key": "not-for-the-model", "_window": "window-1",
                "controls": [{"id": "1", "role": "AXStaticText", "label": "收件箱", "target_kind": "navigation"},
                             {"id": "2", "role": "AXButton", "label": "写信", "target_kind": "navigation"}]}
    monkeypatch.setattr(chrome, "enabled", lambda: True)
    monkeypatch.setattr(chrome, "observe_login", AsyncMock(side_effect=lambda *a: dict(snapshot)))
    return snapshot


async def test_observation_never_sets_connected_report_updates_client(observed):
    browser = connections.ConnectionBrowser()
    result = await browser.run("qq-mail", "check")
    assert result["state"] == "observed" and "_page_key" not in result and "_window" not in result
    assert browser.state("qq-mail")["state"] == "checking"
    saved = await browser.run("qq-mail", "report", result["observation_id"], "connected", "1,2")
    assert saved["status"] == "success"
    assert browser.state("qq-mail")["state"] == "connected"
    assert browser.state("qq-mail")["assessed_by"] == "agent"
    assert browser.state("qq-mail")["evidence"] == ["收件箱", "写信"]
    assert not browser.observations
    assert (await browser.run("qq-mail", "report", result["observation_id"], "connected", "1"))["status"] == "error"


@pytest.mark.parametrize("state,ids", [("connected", ""), ("connected", "99"), ("invented", "1"), ("unknown", "99")])
async def test_forged_or_missing_evidence_rejected(observed, state, ids):
    browser = connections.ConnectionBrowser()
    result = await browser.run("qq-mail", "check")
    assert (await browser.run("qq-mail", "report", result["observation_id"], state, ids))["status"] == "error"
    assert browser.state("qq-mail")["state"] != "connected"


async def test_expired_superseded_and_cross_service_observations_rejected(observed):
    browser = connections.ConnectionBrowser()
    first = await browser.run("qq-mail", "check")
    second = await browser.run("qq-mail", "check")
    assert (await browser.run("qq-mail", "report", first["observation_id"], "connected", "1"))["status"] == "error"
    assert (await browser.run("xiaohongshu", "report", second["observation_id"], "connected", "1"))["status"] == "error"
    browser.observations["qq-mail"]["created"] = time.monotonic() - 121
    assert (await browser.run("qq-mail", "report", second["observation_id"], "connected", "1"))["status"] == "error"
    assert browser.state("qq-mail")["state"] == "unknown"


@pytest.mark.parametrize("change", [{"_page_key": "different-page"}, {"_window": "different-window"}, {"state": "needs_user"}, {"controls": []}, {"complete": False}])
async def test_page_change_during_agent_reasoning_rejected(observed, change):
    browser = connections.ConnectionBrowser()
    result = await browser.run("qq-mail", "check")
    observed.update(change)
    assert (await browser.run("qq-mail", "report", result["observation_id"], "connected", "1"))["status"] == "error"
    assert browser.state("qq-mail")["state"] == "unknown"


async def test_empty_evidence_unknown_not_needs_login(observed):
    observed["controls"] = []
    browser = connections.ConnectionBrowser()
    result = await browser.run("qq-mail", "check")
    saved = await browser.run("qq-mail", "report", result["observation_id"], "unknown", "")
    assert saved["state"] == "unknown"
    assert "不代表你未登录" in saved["message"]


async def test_unreported_assessment_cleared_on_task_end(observed):
    browser = connections.ConnectionBrowser()
    await browser.run("qq-mail", "check")
    browser.finish_pending()
    assert browser.state("qq-mail")["state"] == "unknown" and not browser.observations


@pytest.mark.parametrize("service,tool_name", [("qq-mail", "connect_qq_mail"), ("xiaohongshu", "connect_xiaohongshu")])
async def test_real_skill_loader_report_schema_and_forwarding(monkeypatch, service, tool_name):
    from google.adk.tools import FunctionTool
    folder = Path(__file__).resolve().parents[2] / "bundled-skills" / ("connect-" + service)
    tools = load_python_tools(folder)
    assert len(tools) == 1 and tools[0].__name__ == tool_name
    declaration = FunctionTool(tools[0])._get_declaration()
    assert "observation_id" in declaration.parameters.properties
    assert "evidence_ids" in declaration.parameters.properties
    run = AsyncMock(return_value={"state": "unknown"})
    monkeypatch.setattr(connections.browser, "run", run)
    await tools[0](action="report", observation_id="observed", state="unknown", evidence_ids="1")
    run.assert_awaited_once_with(service, "report", "observed", "unknown", "1")


def test_qq_labels_in_axvalue_badges_and_decorations_without_mail_content(monkeypatch):
    probe_environment(monkeypatch, url="https://wx.mail.qq.com/home?sid=private-session", children=[
        {"AXRole": "AXStaticText", "AXValue": "收件箱 2,523"},
        {"AXRole": "AXButton", "AXTitle": "📝 写信 ✦"},
        {"AXRole": "AXStaticText", "AXValue": "收到来自私人朋友的信件"},
        {"AXRole": "AXTextField", "AXValue": "private-password"},
        {"AXRole": "AXStaticText", "AXValue": "请清理收件箱以继续"},
        {"AXRole": "AXTable", "AXChildren": [{"AXRole": "AXStaticText", "AXValue": "登录"}]},
    ])
    result = chrome._observe_navigation({"wx.mail.qq.com"}, "qq-mail")
    public = {k: v for k, v in result.items() if not k.startswith("_")}
    assert result["state"] == "observed" and result["complete"]
    assert [c["label"] for c in result["controls"]] == ["收件箱", "写信"]
    assert all(private not in str(public) for private in ["private", "2,523", "朋友", "sid="])


def test_explicit_login_evidence_is_not_a_server_verdict(monkeypatch):
    probe_environment(monkeypatch, url="https://mail.qq.com/", children=[{"AXRole": "AXButton", "AXTitle": "扫码登录"}])
    result = chrome._observe_navigation({"mail.qq.com"}, "qq-mail")
    assert result["state"] == "observed" and result["controls"][0]["label"] == "扫码登录"


def test_unknown_and_official_suffix_hosts_are_not_observed(monkeypatch):
    probe_environment(monkeypatch, url="https://wx.mail.qq.com.evil.test/")
    assert chrome._observe_navigation({"wx.mail.qq.com"}, "qq-mail")["state"] == "unknown"


def test_user_edited_tool_blocks_bundle_migration(tmp_path, monkeypatch):
    import hashlib
    from core import builtin_skills, settings
    monkeypatch.setattr(settings, "get_skills_dir", lambda: tmp_path)
    monkeypatch.setattr(settings, "get_settings", lambda: {"enabled_skills": []})
    monkeypatch.setattr(settings, "save_settings", lambda value: None)
    target = tmp_path / "connect-qq-mail"
    (target / "scripts").mkdir(parents=True)
    doc = target / "SKILL.md"
    doc.write_text("old known doc")
    script = target / "scripts/connect.py"
    script.write_text("user-owned tool")
    monkeypatch.setitem(builtin_skills.LEGACY_SKILL_HASHES, target.name, {hashlib.sha256(doc.read_bytes()).hexdigest()})
    builtin_skills.install_bundled_skills()
    assert doc.read_text() == "old known doc"
    assert script.read_text() == "user-owned tool"
