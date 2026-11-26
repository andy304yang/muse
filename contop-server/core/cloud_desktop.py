"""Cloud-only screen capture and bounded physical input, behind worker ownership."""
import base64
import io
import math
import os
import subprocess
import json
from pathlib import Path


def require_desktop():
    if os.environ.get('JERRY_CLOUD_DESKTOP_KIND') != 'windows-rdp':
        return
    result = subprocess.run(['xdotool', 'getactivewindow', 'getwindowname'],
                            capture_output=True, text=True, timeout=2)
    expected_title = os.environ.get('JERRY_WINDOWS_WINDOW_TITLE', 'Jerry Hangzhou Windows')
    if result.returncode or result.stdout.strip() != expected_title:
        raise RuntimeError('Windows 桌面连接暂不可用，正在重连')


def capture():
    require_desktop()
    import mss
    from PIL import Image
    with mss.mss(display=':2') as screen:
        monitor = screen.monitors[1]
        shot = screen.grab(monitor)
        image = Image.frombytes('RGB', shot.size, shot.rgb)
    image.thumbnail((900, 1600))
    output = io.BytesIO()
    image.save(output, format='JPEG', quality=55)
    pointer = subprocess.run(['xdotool', 'getmouselocation', '--shell'], capture_output=True, text=True, timeout=2, check=True)
    pos = dict(line.split('=', 1) for line in pointer.stdout.splitlines() if '=' in line)
    return {'pointer': {'x': max(0, min(1, (int(pos['X']) - monitor['left']) / max(1, monitor['width'] - 1))),
                        'y': max(0, min(1, (int(pos['Y']) - monitor['top']) / max(1, monitor['height'] - 1)))}, 'jpeg': base64.b64encode(output.getvalue()).decode(),
            'width': image.width, 'height': image.height}


def apply_input(payload):
    require_desktop()
    action = payload.get('action')
    if action in {'move', 'click', 'double_click', 'right_click', 'scroll'}:
        x, y = payload.get('x'), payload.get('y')
        if not all(isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v) and 0 <= v <= 1 for v in (x, y)):
            raise ValueError('Invalid coordinates')
        import mss
        with mss.mss(display=':2') as screen:
            monitor = screen.monitors[1]
        px = monitor['left'] + round(x * (monitor['width'] - 1))
        py = monitor['top'] + round(y * (monitor['height'] - 1))
        subprocess.run(['xdotool', 'mousemove', str(px), str(py)], check=True, timeout=3)
        if action == 'move':
            return
        if action == 'scroll':
            direction = payload.get('direction')
            if direction not in ('up', 'down'):
                raise ValueError('Invalid scroll')
            args = ['click', '--repeat', '3', '4' if direction == 'up' else '5']
        else:
            args = ['click', '--repeat', '2' if action == 'double_click' else '1', '3' if action == 'right_click' else '1']
    elif action == 'key':
        keys = {'enter': 'Return', 'backspace': 'BackSpace', 'tab': 'Tab', 'escape': 'Escape',
                'up': 'Up', 'down': 'Down', 'left': 'Left', 'right': 'Right', 'select_all': 'ctrl+a'}
        if payload.get('key') not in keys:
            raise ValueError('Invalid key')
        args = ['key', '--clearmodifiers', keys[payload['key']]]
    elif action == 'text':
        text = payload.get('text')
        if not isinstance(text, str) or not text or len(text) > 1000 or '\x00' in text:
            raise ValueError('Invalid text')
        # X11 Unicode keysyms support Chinese too; no shell or clipboard used.
        args = ['type', '--clearmodifiers', '--delay', '0', '--', text]
    else:
        raise ValueError('Unsupported input')
    subprocess.run(['xdotool', *args], check=True, timeout=5, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def focused_editable():
    """Bound native focus probing independently of screenshot delivery."""
    if os.environ.get("JERRY_CLOUD_DESKTOP_KIND") == "windows-rdp":
        return None
    try:
        probe = subprocess.run(['/usr/bin/python3', str(Path(__file__).with_name('cloud_focus_probe.py'))],
                               capture_output=True, text=True, timeout=.6, check=True)
        value = json.loads(probe.stdout)
        return value if isinstance(value, bool) else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
