from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from platform_adapters import linux
from tools.ui_automation import UIAutomation


@pytest.mark.asyncio
async def test_linux_context_accepts_window_title_without_focusing(monkeypatch):
    adapter = linux.LinuxAdapter()
    active = MagicMock(name="active")
    active.name = "Terminal"
    chrome = MagicMock(name="chrome")
    chrome.name = "QQMail - Google Chrome"
    chrome.getState.return_value.contains.return_value = False
    app = MagicMock()
    app.childCount = 2
    app.getChildAtIndex.side_effect = [active, chrome]
    monkeypatch.setattr(linux, "_HAS_PYATSPI", True)
    monkeypatch.setattr(linux, "pyatspi", SimpleNamespace(
        Registry=SimpleNamespace(getDesktop=lambda _: [app]), STATE_ACTIVE=1), raising=False)
    monkeypatch.setattr(adapter, "get_foreground_window_name", lambda: "Terminal")
    monkeypatch.setattr(adapter, "get_focused_element", lambda: {})
    walk = MagicMock(side_effect=lambda frame, rows, *_: rows.append({"name": "Inbox"}))
    monkeypatch.setattr(adapter, "_walk_atspi_children", walk)
    ui = object.__new__(UIAutomation)
    ui._adapter = adapter
    result = await ui.get_context(max_depth=30, window_title="Google Chrome")
    assert result["interactive_elements"] == [{"name": "Inbox"}]
    assert walk.call_args.args[0] is chrome
    assert walk.call_args.args[3] == 30


def test_linux_without_atspi_accepts_same_context_signature(monkeypatch):
    monkeypatch.setattr(linux, "_HAS_PYATSPI", False)
    assert linux.LinuxAdapter().get_interactive_elements(30, "Google Chrome") == []
