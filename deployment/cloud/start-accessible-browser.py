#!/usr/bin/python3
"""Join the existing XFCE accessibility bus before launching visible Chrome."""
import os
from pathlib import Path
import sys

for entry in Path('/proc').glob('[0-9]*/comm'):
    try:
        if entry.stat().st_uid != os.getuid() or entry.read_text().strip() != 'xfce4-session':
            continue
        env = dict(part.split(b'=', 1) for part in (entry.parent / 'environ').read_bytes().split(b'\0') if b'=' in part)
        address = env.get(b'DBUS_SESSION_BUS_ADDRESS')
        if address:
            os.environ['DBUS_SESSION_BUS_ADDRESS'] = address.decode()
            break
    except (OSError, ValueError):
        continue
os.execvp(sys.argv[1], [*sys.argv[1:], '--force-renderer-accessibility'])
