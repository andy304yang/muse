#!/usr/bin/env python3
"""Run the vendor's browser authorization UI in a bounded, isolated CLI session.
No credential reading, copying, or private model endpoints.
"""
import base64, fcntl, hashlib, json, os, pty, select, shutil, signal, struct, subprocess, sys, tarfile, tempfile, termios, time
from urllib.parse import urlsplit
from urllib.request import urlopen
from pathlib import Path

STATE = Path(os.environ.get('CONTOP_DATA_DIR', str(Path.home() / '.sprix-private-computer'))).expanduser().resolve()
STATUS = STATE / 'workbuddy-login-status.json'

def status(value, **details):
    temporary = STATUS.with_suffix('.tmp')
    temporary.write_text(json.dumps({'status': value, 'updated_at': time.time(), **details}))
    temporary.chmod(0o600)
    temporary.replace(STATUS)

def find_app():
    roots = [Path('/Applications/WorkBuddy.app'), Path.home() / 'Applications/WorkBuddy.app']
    return next((p for p in roots if (p / 'Contents/MacOS/Electron').is_file()), None)


def prepare_product(app):
    source = app / 'Contents/Resources/app.asar.unpacked/cli/product.json'
    config = json.loads(source.read_text())
    address = urlsplit(config.get('endpoint', ''))
    if address.scheme != 'https' or address.hostname != 'www.workbuddy.cn' or address.username or address.password:
        raise ValueError('unsupported_endpoint')
    if config.get('authentication', {}).get('type') != 'account-scoped-external-link':
        raise ValueError('unsupported_auth')
    config['authentication']['id'] = 'jerry-workbuddy-cli'
    product = STATE / 'workbuddy-cli-product.json'
    product.write_text(json.dumps(config))
    product.chmod(0o600)
    return config


def install_connector():
    """Install pinned npm archives with integrity checks; never run install scripts."""
    manifest = json.loads(Path(__file__).with_name('workbuddy_cli.lock.json').read_text())
    target = STATE / 'workbuddy-cli'
    with tempfile.TemporaryDirectory(prefix='workbuddy-install-', dir=STATE) as temporary:
        stage = Path(temporary)
        packages = [(name, spec) for name, spec in manifest['packages'].items()
                    if name and not spec.get('optional') and not spec.get('dev')]
        for index, (name, spec) in enumerate(packages):
            parts = Path(name).parts
            if not name.startswith('node_modules/') or '..' in parts or Path(name).is_absolute():
                raise ValueError('invalid_package_path')
            url = urlsplit(spec.get('resolved', ''))
            if url.scheme != 'https' or url.hostname != 'registry.npmjs.org' or url.username or url.password:
                raise ValueError('invalid_package_origin')
            status('installing', progress=round(100 * index / len(packages)))
            archive = stage / 'package.tgz'
            with urlopen(url.geturl(), timeout=60) as response, archive.open('wb') as output:
                shutil.copyfileobj(response, output)
            algorithm, expected = spec['integrity'].split('-', 1)
            if algorithm not in ('sha512', 'sha256'): raise ValueError('invalid_integrity')
            digest = hashlib.new(algorithm)
            with archive.open('rb') as stream:
                while chunk := stream.read(1024 * 1024): digest.update(chunk)
            if base64.b64encode(digest.digest()).decode() != expected: raise ValueError('integrity_mismatch')
            package_dir = stage / name
            package_dir.mkdir(parents=True)
            with tarfile.open(archive) as packed:
                members = packed.getmembers()
                for member in members:
                    path = Path(member.name)
                    if not path.parts or path.parts[0] != 'package' or '..' in path.parts or path.is_absolute() or member.issym() or member.islnk():
                        raise ValueError('unsafe_archive')
                    member.name = str(Path(*path.parts[1:]))
                packed.extractall(package_dir, members=members, filter='data')
            archive.unlink()
        if not (stage / 'node_modules/@tencent-ai/codebuddy-code/bin/codebuddy').is_file():
            raise ValueError('missing_entrypoint')
        # Existing installed components remain usable if any download/check fails.
        previous = STATE / 'workbuddy-cli.previous'
        if previous.exists(): shutil.rmtree(previous)
        if target.exists(): target.rename(previous)
        stage.rename(target)
        stage.mkdir()  # TemporaryDirectory cleanup now owns only an empty directory.
        if previous.exists(): shutil.rmtree(previous)
    status('ready', progress=100)


def parse_verification(output):
    events = json.loads(output)
    if not isinstance(events, list): events = [events]
    completed = next((e for e in events if e.get('type') == 'result' and e.get('result', '').strip() == 'WORKBUDDY_OK' and e.get('subtype') == 'success' and e.get('is_error') is False), None)
    if not completed: return None
    # Count only canonical billed usage, not token counters or USD cost.
    billed = [e.get('providerData', {}).get('rawUsage', {}).get('credit') for e in events]
    billed = [v for v in billed if isinstance(v, (int, float)) and not isinstance(v, bool)]
    if not billed:
        billed = [e.get('meta', {}).get('usage', {}).get('credit') for e in events]
        billed = [v for v in billed if isinstance(v, (int, float)) and not isinstance(v, bool)]
    credits = sum(billed) if billed else None
    models = [e.get('providerData', {}).get('model') for e in events]
    model = next((m for m in reversed(models) if isinstance(m, str) and m and m != 'auto'), None)
    return dict(result='WORKBUDDY_OK', credits=credits, model=model,
                balance=None, balance_source='not_provided_by_cli',
                auth_profile='jerry-workbuddy-cli', session_id=completed.get('session_id'))


def main():
    STATE.mkdir(exist_ok=True)
    lock = (STATE / 'workbuddy-login.lock').open('w')
    try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError: return
    cli = STATE / 'workbuddy-cli/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy'
    app = find_app()
    if app is None:
        status('missing_app'); return
    try: config = prepare_product(app)
    except (ValueError, OSError, KeyError):
        status('invalid_config'); return
    if '--install' in sys.argv:
        try: install_connector()
        except Exception: status('install_failed')
        return
    if not cli.is_file():
        status('missing_cli'); return
    node = str(app / 'Contents/MacOS/Electron')
    workspace = STATE / 'workbuddy-workspace'
    workspace.mkdir(exist_ok=True)
    env = dict(os.environ, ACC_PRODUCT_CONFIG_V3=json.dumps(config),
               CODEBUDDY_CONFIG_DIR=str(STATE / 'workbuddy-auth'), ELECTRON_RUN_AS_NODE='1')
    env.pop('ACC_PRODUCT_CONFIG_PATH', None)
    for name in ('CODEBUDDY_AUTH_TOKEN', 'OPENAI_API_KEY', 'CODEBUDDY_API_KEY'):
        env.pop(name, None)
    def verify():
        try:
            result = subprocess.run([node, str(cli), '-p', '--output-format', 'json',
                '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
                '--no-session-persistence', 'Reply with exactly WORKBUDDY_OK. Do not use tools.'],
                cwd=workspace, env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=45)
            receipt = parse_verification(result.stdout)
            if result.returncode != 0 or receipt is None: return False
            status('verified', **receipt)
            return True
        except (ValueError, OSError, subprocess.TimeoutExpired, TypeError): return False
    if '--verify' in sys.argv:
        status('testing')
        if not verify(): status('failed')
        return
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 32, 120, 0, 0))
    env.setdefault("TERM", "xterm-256color")
    process = subprocess.Popen([node, str(cli), '/login', '--tools', '',
        '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'],
        stdin=slave, stdout=slave, stderr=slave, cwd=workspace, env=env, start_new_session=True)
    os.close(slave)
    status('starting')
    buffer = ''; trusted = False; selected = False; next_probe = time.monotonic() + 10
    try:
        end = time.monotonic() + 300
        while process.poll() is None and time.monotonic() < end:
            if selected and time.monotonic() >= next_probe:
                if verify(): return
                next_probe = time.monotonic() + 10
            if not select.select([master], [], [], 0.5)[0]: continue
            try: data = os.read(master, 65536).decode(errors='replace')
            except OSError: break
            buffer = (buffer + data)[-12000:]
            if 'Do you trust the files in this folder?' in buffer and not trusted:
                os.write(master, b'\r'); trusted = True; buffer = ''
            if 'Select login method:' in buffer and not selected:
                os.write(master, b'\r'); selected = True; buffer = ''
            if 'https://www.workbuddy.cn/login?' in buffer:
                status('waiting'); buffer = ''
            if selected and 'Login failed:' in buffer:
                status('failed'); return
        if not verify(): status('failed')
    except Exception:
        status('failed')
    finally:
        if process.poll() is None:
            os.killpg(process.pid, signal.SIGTERM)
            try: process.wait(timeout=5)
            except subprocess.TimeoutExpired: os.killpg(process.pid, signal.SIGKILL)
        os.close(master)

if __name__ == '__main__':
    try: main()
    except Exception: status('failed')
