"""Read only focused control states, never names, values, or text contents.

Runs with system Python for the distribution's GI/AT-SPI bindings.
"""
import json
import os
import time
from collections import deque
from pathlib import Path


def focused_editable(desktop, state, deadline):
    queue = deque([desktop])
    visited = 0
    focused = False
    while queue and visited < 800 and time.monotonic() < deadline:
        node = queue.popleft()
        visited += 1
        try:
            states = node.get_state_set()
            if states.contains(state.FOCUSED):
                focused = True
                if states.contains(state.EDITABLE):
                    return True
            queue.extend(node.get_child_at_index(i) for i in range(min(node.get_child_count(), 100)))
        except Exception:
            continue
    return False if focused and not queue else None


def main():
    display = os.environ.get('DISPLAY', ':2').split(':')[-1].split('.')[0]
    bus = Path.home() / '.cache' / 'at-spi' / f'bus_{display}'
    if bus.exists():
        os.environ.setdefault('AT_SPI_BUS_ADDRESS', f'unix:path={bus}')
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    Atspi.set_timeout(60, 60)
    desktop = Atspi.get_desktop(0)
    deadline = time.monotonic() + .4
    value = None
    for i in range(desktop.get_child_count()):
        app = desktop.get_child_at_index(i)
        for j in range(app.get_child_count()):
            window = app.get_child_at_index(j)
            if window.get_state_set().contains(Atspi.StateType.ACTIVE):
                value = focused_editable(window, Atspi.StateType, deadline)
                if value is True:
                    print('true')
                    return
    print(json.dumps(value))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print('null')
