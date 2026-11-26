import time
from types import SimpleNamespace
from core.cloud_focus_probe import focused_editable
from core import cloud_desktop

class Node:
    def __init__(self, states=(), children=()):
        self.states, self.children = states, children
    def get_state_set(self):
        return SimpleNamespace(contains=lambda state: state in self.states)
    def get_child_count(self):
        return len(self.children)
    def get_child_at_index(self, index):
        return self.children[index]
    def get_name(self):
        raise AssertionError('Never read names or input values')

STATE = SimpleNamespace(FOCUSED=1, EDITABLE=2)

def test_native_focus_only_reports_editable_focused_controls():
    assert focused_editable(Node((1,), children=[Node((1,2))]), STATE, time.monotonic()+1) is True
    assert focused_editable(Node(children=[Node((2,)),Node((1,))]), STATE, time.monotonic()+1) is False
    assert focused_editable(Node(children=[Node((2,))]), STATE, time.monotonic()+1) is None

def test_probe_deadline_and_failure_do_not_block_frames(monkeypatch):
    assert focused_editable(Node((1,2)), STATE, time.monotonic()-1) is None
    def timeout(*args, **kwargs):
        assert kwargs['timeout'] <= .6
        raise cloud_desktop.subprocess.TimeoutExpired('probe', .6)
    monkeypatch.setattr(cloud_desktop.subprocess, 'run', timeout)
    assert cloud_desktop.focused_editable() is None


def test_windows_focus_uses_browser_probe(monkeypatch):
    monkeypatch.setenv('JERRY_CLOUD_DESKTOP_KIND', 'windows-rdp')
    monkeypatch.setattr(cloud_desktop.subprocess, 'run', lambda *a, **kw: (_ for _ in ()).throw(AssertionError('Linux probe must not run')))
    assert cloud_desktop.focused_editable() is None


def test_windows_input_rejects_disconnected_desktop(monkeypatch):
    import pytest
    monkeypatch.setenv('JERRY_CLOUD_DESKTOP_KIND', 'windows-rdp')
    monkeypatch.setattr(cloud_desktop.subprocess, 'run', lambda *a, **kw: SimpleNamespace(returncode=0, stdout='Linux Desktop'))
    with pytest.raises(RuntimeError, match='Windows'):
        cloud_desktop.apply_input({'action': 'key', 'key': 'enter'})
    with pytest.raises(RuntimeError, match='Windows'):
        cloud_desktop.capture()
    monkeypatch.setattr(cloud_desktop.subprocess, 'run', lambda *a, **kw: SimpleNamespace(returncode=0, stdout='Jerry Hangzhou Windows\n'))
    cloud_desktop.require_desktop()
