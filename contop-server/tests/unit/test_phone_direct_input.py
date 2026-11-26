from unittest.mock import Mock
import pytest
from tools import manual_control as m

@pytest.mark.asyncio
async def test_normalized_click_maps_screen_and_reports_role_only(monkeypatch):
    click = Mock()
    monkeypatch.setattr(m.pyautogui, 'click', click)
    monkeypatch.setattr(m.pyautogui, 'size', lambda: (1001, 801))
    monkeypatch.setattr(m, 'focused_editable', lambda: True)
    result = await m.handle_manual_control('normalized_click', {'x': .5, 'y': .25})
    click.assert_called_once_with(500, 200)
    assert result['editable'] is True
    for point in ({'x':float('nan'),'y':0}, {'x':2,'y':0}, {'x':True,'y':0}):
        assert (await m.handle_manual_control('normalized_click', point))['status']=='error'
    assert click.call_count==1

def test_pointer_movement_has_no_fixed_pause(monkeypatch):
    move=Mock()
    monkeypatch.setattr(m.pyautogui, 'moveRel', move)
    monkeypatch.setattr(m.pyautogui, 'position', lambda: (1,2))
    assert m._move_and_get_pos(3,4)==(1,2)
    move.assert_called_once_with(3,4,_pause=False)
