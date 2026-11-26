"""Prepare private local deployment files; never print credentials.

Run once after the owner approves creating relay credentials. Public sources
are committed separately; generated files stay inside ignored .local-state.
"""
import base64
import json
from pathlib import Path
import secrets
import subprocess
import os

ROOT = Path(__file__).resolve().parents[2]
DEST = ROOT / '.local-state' / 'relay-deploy'
CONFIG = ROOT / '.local-state' / 'relay.json'


def main():
    os.umask(0o077)
    if DEST.exists() or CONFIG.exists():
        raise SystemExit('Relay files already exist; refusing to rotate or overwrite credentials.')
    DEST.mkdir(parents=True, mode=0o700)
    key = DEST / 'id_ed25519'
    subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', 'jerry-private-relay', '-f', str(key)], check=True)
    known = subprocess.run(['ssh-keygen', '-F', '81.71.29.84'], check=True, capture_output=True, text=True).stdout
    if not known.strip():
        raise SystemExit('No previously trusted server host key; confirm it through the cloud console first.')
    (DEST / 'known_hosts').write_text(known)
    secret = secrets.token_urlsafe(32)
    config = {
        'signaling_url': 'wss://pippet.cn:9443/ws/signaling',
        'ice_servers': [
            {'urls': 'stun:81.71.29.84:3478'},
            {'urls': ['turn:81.71.29.84:3478?transport=udp', 'turn:81.71.29.84:3478?transport=tcp'],
             'username': 'jerry-personal', 'credential': secret},
        ],
        'ssh': {'host': '81.71.29.84', 'user': 'jerry-tunnel', 'local_port': 18766,
                'remote_port': 18765, 'identity_file': str(key), 'known_hosts_file': str(DEST / 'known_hosts')},
    }
    CONFIG.write_text(json.dumps(config, indent=2))
    CONFIG.chmod(0o600)
    turn = f'''listening-port=3478
listening-ip=10.1.0.15
relay-ip=10.1.0.15
external-ip=81.71.29.84/10.1.0.15
min-port=49160
max-port=49199
realm=jerry-private
lt-cred-mech
user=jerry-personal:{secret}
fingerprint
no-cli
no-tls
no-dtls
no-tcp-relay
no-multicast-peers
no-rfc5780
user-quota=4
total-quota=8
max-bps=128000
bps-capacity=256000
relay-threads=1
stale-nonce=600
pidfile=/run/jerry-turn/turnserver.pid
log-file=stdout
simple-log
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=100.64.0.0-100.127.255.255
denied-peer-ip=127.0.0.0-127.255.255.255
denied-peer-ip=169.254.0.0-169.254.255.255
denied-peer-ip=172.16.0.0-172.31.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
denied-peer-ip=224.0.0.0-255.255.255.255
denied-peer-ip=::1
denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff
denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff
'''
    payload = {
        'gateway.py': (ROOT / 'deployment/relay/gateway.py').read_text(),
        'install.sh': (ROOT / 'deployment/relay/install.sh').read_text(),
        'tunnel.pub': key.with_suffix('.pub').read_text(),
        'turnserver.conf': turn,
    }
    # A single cloud-console command; contents are not printed or copied to Git.
    # Restrict remote destination and refuse overwriting any previous deployment.
    packed = base64.b64encode(json.dumps(payload).encode()).decode()
    bootstrap = """set -eu
umask 077
test ! -e /opt/jerry-relay
python3 - <<'PY'
import base64, json
from pathlib import Path
dest = Path('/opt/jerry-relay')
dest.mkdir(mode=0o755)
dest.chmod(0o755)
payload = json.loads(base64.b64decode('%s'))
assert set(payload) == {'gateway.py', 'install.sh', 'tunnel.pub', 'turnserver.conf'}
for name, content in payload.items():
    target = dest / name
    target.write_text(content)
    target.chmod(0o600 if name == 'turnserver.conf' else 0o644)
PY
bash /opt/jerry-relay/install.sh
""" % packed
    (DEST / 'bootstrap.sh').write_text(bootstrap)
    print('Private relay config and restricted tunnel identity prepared; no credentials printed.')


if __name__ == '__main__':
    main()
