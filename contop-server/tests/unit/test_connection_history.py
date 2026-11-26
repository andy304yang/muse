import json
from unittest.mock import AsyncMock

import pytest

from core import connections, connection_history, current_chrome, custom_connections


@pytest.fixture
def browser(monkeypatch):
    monkeypatch.setattr(current_chrome, "enabled", lambda: True)
    snapshot = {"state": "observed", "complete": True, "_page_key": "private-page",
                "_window": "private-window", "controls": [{"id": "1", "label": "收件箱"}]}
    monkeypatch.setattr(current_chrome, "observe_login", AsyncMock(return_value=snapshot))
    return connections.ConnectionBrowser()


async def report(browser, service="qq-mail", state="connected"):
    observation = await browser.run(service, "check")
    result = await browser.run(service, "report", observation["observation_id"], state, "1")
    assert result["status"] == "success"
    return result


@pytest.mark.parametrize("verdict", ["connected", "needs_user", "unknown"])
async def test_restart_restores_history_as_pending_then_fresh_check_replaces_it(browser, verdict):
    original = await report(browser, state=verdict)
    path = browser.history_path("qq-mail")
    assert json.loads(path.read_text()) == {"state": verdict, "checked_at": original["checked_at"]}
    assert path.stat().st_mode & 0o777 == 0o600
    await browser.close()
    restarted = connections.ConnectionBrowser()
    restored = restarted.state("qq-mail")
    assert restored["state"] == "pending_verification"
    assert restored["previous_state"] == verdict
    assert restored["checked_at"] == original["checked_at"]
    assert "evidence" not in restored and "assessed_by" not in restored
    assert restarted.state("xiaohongshu")["state"] == "not_checked"
    await report(restarted, state="needs_user")
    assert restarted.state("qq-mail")["state"] == "needs_user"
    assert connections.ConnectionBrowser().state("qq-mail")["previous_state"] == "needs_user"


async def test_incomplete_or_rejected_check_does_not_overwrite_last_result(browser):
    await report(browser)
    path = browser.history_path("qq-mail")
    before = path.read_bytes()
    await browser.run("qq-mail", "check")
    await browser.run("qq-mail", "report", "invalid-observation", "connected", "1")
    browser.finish_pending()
    assert path.read_bytes() == before
    assert connections.ConnectionBrowser().state("qq-mail")["state"] == "pending_verification"


async def test_browser_mode_and_site_identity_do_not_share_history(browser, monkeypatch):
    await report(browser)
    changed_site = connections.ConnectionBrowser(services={"qq-mail": {**connections.SERVICES["qq-mail"], "url": "https://example.com/"}})
    assert changed_site.state("qq-mail")["state"] == "not_checked"
    monkeypatch.setattr(current_chrome, "enabled", lambda: False)
    assert connections.ConnectionBrowser().state("qq-mail")["state"] == "not_checked"


@pytest.mark.parametrize("content", ['broken json', '[]', '{"state": [], "checked_at": 1}', '{"state":"connected","checked_at":NaN}'])
def test_corrupt_history_does_not_break_connection_list(browser, content):
    path = browser.history_path("qq-mail")
    path.parent.mkdir(parents=True)
    path.write_text(content)
    assert browser.state("qq-mail")["state"] == "not_checked"


async def test_failed_save_keeps_live_result_and_explains_failure(browser, monkeypatch):
    monkeypatch.setattr(connection_history.os, "replace", lambda *args: (_ for _ in ()).throw(OSError()))
    result = await report(browser)
    assert result["state"] == "connected"
    assert "未能保存" in result["message"]
    assert connections.ConnectionBrowser().state("qq-mail")["state"] == "not_checked"


async def test_custom_connection_list_restores_history_before_any_browser_action(browser, monkeypatch):
    ident = "ugc-" + "a" * 32
    item = {"id": ident, "name": "Example", "url": "https://example.com/", "skill": "connect-example"}
    monkeypatch.setattr(custom_connections, "get_record", lambda _: item)
    monkeypatch.setattr(custom_connections.settings, "get_enabled_skills", lambda: [item["skill"]])
    monkeypatch.setattr(custom_connections, "_browsers", {})
    custom = custom_connections.connection_browser(ident)
    await report(custom, ident)
    await custom_connections.shutdown()
    restored = custom_connections.public_item(item)
    assert restored["state"] == "pending_verification"
    assert restored["previous_state"] == "connected"
    assert restored["checked_at"] > 0
