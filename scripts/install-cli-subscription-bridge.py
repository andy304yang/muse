#!/usr/bin/env python3
"""Install this Mac's authenticated CLI proxy and private SSH reverse tunnel.

No login tokens are copied. The cloud's loopback port 3458 reaches this Mac;
Mac sleep/offline interrupts model inference. Run only after choosing this mode.
"""
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess


def cli_remote_port(config: dict) -> int:
    """Windows/WSL hosts use a distinct ingress port to avoid loopback cycles."""
    port = config.get('cli_remote_port', 3458)
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError('cli_remote_port must be an integer from 1024 to 65535')
    return port


root = Path(__file__).resolve().parents[1]
state = root / '.local-state'
config = json.loads((state / 'cloud.json').read_text())
remote_cli_port = cli_remote_port(config)
workspace = state / 'cli-workspace'
workspace.mkdir(exist_ok=True)
agents = Path.home() / 'Library/LaunchAgents'
agents.mkdir(parents=True, exist_ok=True)
node = shutil.which('node')
if not node or not shutil.which('codex'):
    raise SystemExit('Install node and Codex CLI, then codex login first.')
subprocess.run(['codex', 'login', 'status'], check=True)
common = {'RunAtLoad': True, 'KeepAlive': True, 'ThrottleInterval': 15,
          'EnvironmentVariables': {'PATH': os.environ['PATH'], 'HOME': str(Path.home())}}
ssh_options = ['-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes']
if config.get('ssh_known_hosts_file'):
    host_file = Path(config['ssh_known_hosts_file']).expanduser().resolve(strict=True)
    ssh_options += ['-o', 'UserKnownHostsFile=' + str(host_file)]
services = {
    'com.jerry-assistant.codex-subscription': [node, str(root / 'contop-cli-proxy/dist/index.js'), '--provider', 'codex', '--workspace', str(workspace)],
    'com.jerry-assistant.cloud-cli-bridge': ['/usr/bin/ssh', '-N', '-T', '-i', config['ssh_key'], *ssh_options, '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2', '-R', f'127.0.0.1:{remote_cli_port}:127.0.0.1:3458', config['ssh_user'] + '@' + config['ssh_host']],
}
for label, args in services.items():
    target = agents / (label + '.plist')
    definition = {**common, 'Label': label, 'ProgramArguments': args,
                  'WorkingDirectory': str(workspace),
                  'StandardOutPath': str(state / (label + '.log')),
                  'StandardErrorPath': str(state / (label + '.log'))}
    target.write_bytes(plistlib.dumps(definition))
    target.chmod(0o600)
    subprocess.run(['launchctl', 'bootout', 'gui/' + str(os.getuid()), str(target)], capture_output=True)
    subprocess.run(['launchctl', 'bootstrap', 'gui/' + str(os.getuid()), str(target)], check=True)
    print('Started', label)
print('Cloud inference requires this Mac online; credentials remain on this Mac.')
