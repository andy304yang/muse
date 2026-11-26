"""Auth acceptance must require an actual model result, never exit0 or web success."""
import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

pytest.importorskip('fcntl')

SPEC = importlib.util.spec_from_file_location('workbuddy_login', Path(__file__).resolve().parents[2] / 'core/workbuddy_cli.py')
login = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(login)


@pytest.mark.parametrize('output,expected', [
    ('', 'failed'),
    ('Authentication required. Please use /login command', 'failed'),
    (json.dumps([{'type': 'result', 'is_error': True, 'result': 'WORKBUDDY_OK'}]), 'failed'),
    (json.dumps([{'type': 'result', 'subtype': 'success', 'is_error': False, 'result': 'WORKBUDDY_OK', 'session_id': 'test'},
                 {'meta': {'usage': {'credit': 0.84}}}]), 'verified'),
])
def test_verification_requires_completed_inference(tmp_path, output, expected):
    cli = tmp_path / 'workbuddy-cli/node_modules/@tencent-ai/codebuddy-code/bin/codebuddy'
    cli.parent.mkdir(parents=True)
    cli.touch()
    (tmp_path / 'workbuddy-cli-product.json').write_text(json.dumps({
        'authentication': {'id': 'jerry-workbuddy-cli', 'type': 'account-scoped-external-link'}}))
    receipt = tmp_path / 'workbuddy-login-status.json'
    result = SimpleNamespace(stdout=output, stderr='', returncode=0)
    with patch.object(login, 'STATE', tmp_path), patch.object(login, 'STATUS', receipt), \
         patch.object(login, 'find_app', return_value=tmp_path / 'WorkBuddy.app'), \
         patch.object(login, 'prepare_product', return_value={'authentication': {'id': 'jerry-workbuddy-cli', 'type': 'account-scoped-external-link'}}), \
         patch.object(login.sys, 'argv', ['workbuddy-login.py', '--verify']), \
         patch.object(login.subprocess, 'run', return_value=result) as run:
        login.main()
    saved = json.loads(receipt.read_text())
    assert saved['status'] == expected
    assert run.call_args.kwargs['env']['ACC_PRODUCT_CONFIG_V3']
    assert run.call_args.kwargs['env']['CODEBUDDY_CONFIG_DIR'] == str(tmp_path / 'workbuddy-auth')
    if expected == 'verified':
        assert saved['credits'] == 0.84
        assert saved['auth_profile'] == 'jerry-workbuddy-cli'
    assert 'accessToken' not in receipt.read_text()


def test_report_distinguishes_model_cost_and_unknown_balance():
    receipt = login.parse_verification(json.dumps([
        {'providerData': {'model': 'hy4-preview', 'rawUsage': {'credit': 0.89}}},
        {'type': 'result', 'subtype': 'success', 'result': 'WORKBUDDY_OK', 'is_error': False, 'total_cost_usd': 0},
    ]))
    assert receipt['model'] == 'hy4-preview'
    assert receipt['credits'] == 0.89
    assert receipt['balance'] is None
    assert login.parse_verification(json.dumps([{'type': 'result', 'subtype': 'success', 'is_error': False, 'result': 'WORKBUDDY_OK'}]))['credits'] is None


def test_component_integrity_failure_preserves_existing_install(tmp_path):
    import base64
    import hashlib
    import io
    manifest = {'packages': {'node_modules/@tencent-ai/codebuddy-code': {
        'resolved': 'https://registry.npmjs.org/test.tgz',
        'integrity': 'sha512-' + base64.b64encode(hashlib.sha512(b'expected').digest()).decode(),
    }}}
    target = tmp_path / 'workbuddy-cli'
    target.mkdir()
    (target / 'keep.txt').write_text('old installation')
    fake_helper = tmp_path / 'helper/workbuddy_cli.py'
    fake_helper.parent.mkdir()
    fake_helper.with_name('workbuddy_cli.lock.json').write_text(json.dumps(manifest))
    with patch.object(login, 'STATE', tmp_path), patch.object(login, 'STATUS', tmp_path / 'status.json'), \
         patch.object(login, '__file__', str(fake_helper)), patch.object(login, 'urlopen', return_value=io.BytesIO(b'corrupted')):
        with pytest.raises(ValueError, match='integrity_mismatch'):
            login.install_connector()
    assert (target / 'keep.txt').read_text() == 'old installation'
