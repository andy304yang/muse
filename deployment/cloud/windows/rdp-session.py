"""Run the Windows desktop transport without putting credentials in argv."""
import json
import subprocess
from pathlib import Path

config = json.loads(Path('/home/jerry-cloud/.contop/windows-rdp.json').read_text())
command = [
    '/usr/bin/xfreerdp', '/v:' + config['host'], '/u:' + config['username'],
    '/cert:fingerprint:sha256:' + ':'.join(config['certificate_sha256'][i:i+2] for i in range(0, 64, 2)),
    '/from-stdin:force', '/f', '/dynamic-resolution', '/bpp:16', '/gdi:sw',
    '/network:modem', '/compression-level:2', '-wallpaper', '-menu-anims',
    '-window-drag', '+auto-reconnect', '/auto-reconnect-max-retries:20',
    '-clipboard', '-grab-keyboard', '/audio-mode:2', '/log-level:WARN',
    '/title:' + config.get('window_title', 'Jerry Hangzhou Windows'),
]
result = subprocess.run(command, input=config['password'] + '\n', text=True)
raise SystemExit(result.returncode)
