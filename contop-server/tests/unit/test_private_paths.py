"""Isolated configuration paths; only synthetic data is written to tmp_path."""

import copy
import json
import os
from pathlib import Path
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock

import pytest

from core import pairing, paths, settings


@pytest.fixture(autouse=True)
def isolated_home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path / "home"))
    monkeypatch.delenv("CONTOP_DATA_DIR", raising=False)
    monkeypatch.delenv("CONTOP_ICE_SERVERS", raising=False)
    for name in ("_cached_settings", "_cached_mtime", "_cached_path"):
        monkeypatch.setattr(settings, name, None)


def test_default_data_dir_is_backward_compatible(tmp_path):
    assert paths.data_dir() == tmp_path / "home" / ".contop"
    assert not paths.data_dir().exists()


def test_override_is_resolved_without_creating_state(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("CONTOP_DATA_DIR", "isolated/state")
    assert paths.data_dir() == tmp_path / "isolated" / "state"
    assert not paths.data_dir().exists()


def test_settings_and_skills_only_write_to_override(tmp_path, monkeypatch):
    target = tmp_path / "development"
    monkeypatch.setenv("CONTOP_DATA_DIR", str(target))
    settings.load_settings()
    assert settings.get_settings_path() == target / "settings.json"
    assert (target / "settings.json").exists()
    assert settings.get_skills_dir() == target / "skills"
    assert not (tmp_path / "home").exists()


def test_switching_directory_invalidates_cache_even_with_same_mtime(tmp_path, monkeypatch):
    for name in ("first", "second"):
        target = tmp_path / name
        target.mkdir()
        value = copy.deepcopy(settings.DEFAULT_SETTINGS)
        value["conversation_system_prompt"] = name
        path = target / "settings.json"
        path.write_text(json.dumps(value))
        os.utime(path, (100, 100))
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path / "first"))
    assert settings.get_settings()["conversation_system_prompt"] == "first"
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path / "second"))
    assert settings.get_settings()["conversation_system_prompt"] == "second"


def test_token_path_uses_override_and_empty_registry_roundtrips(tmp_path, monkeypatch):
    # Shared conftest patches _tokens_path; reload is avoided by calling the
    # original function captured before the fixture runs.
    monkeypatch.setattr(pairing, "_tokens_path", _real_tokens_path)
    monkeypatch.setattr(pairing, "_token_registry", {})
    monkeypatch.setattr(pairing, "_device_token_map", {})
    target = tmp_path / "pairing-state"
    monkeypatch.setenv("CONTOP_DATA_DIR", str(target))
    assert pairing._tokens_path() == target / "tokens.json"
    pairing.save_tokens_to_disk()
    assert json.loads((target / "tokens.json").read_text()) == {"tokens": []}
    assert pairing.load_tokens_from_disk() == 0
    if os.name != "nt":
        assert (target / "tokens.json").stat().st_mode & 0o777 == 0o600
    assert not (tmp_path / "home").exists()


_real_tokens_path = pairing._tokens_path


@pytest.mark.parametrize("servers", [
    [], [{"urls": "stun:stun.example.test:3478"}],
    [{"urls": ["turn:turn.example.test:3478?transport=udp", "turns:turn.example.test:5349"],
      "username": "synthetic-user", "credential": "synthetic-password"}],
])
def test_custom_ice_servers(servers, monkeypatch):
    monkeypatch.setenv("CONTOP_ICE_SERVERS", json.dumps(servers))
    assert pairing.get_stun_config() == {"ice_servers": servers}


def test_default_ice_config_is_not_shared():
    first = pairing.get_stun_config()
    first["ice_servers"].clear()
    assert pairing.get_stun_config() == pairing.DEFAULT_STUN_CONFIG


@pytest.mark.parametrize("raw", [
    "synthetic-password-invalid-json", "null", "{}", '[null]', '[{}]',
    '[{"urls":[]}]', '[{"urls":1}]', '[{"urls":""}]',
    '[{"urls":"https://invalid.example"}]', '[{"urls":"turn:bad host"}]',
    '[{"urls":["stun:example",1]}]', '[{"urls":"stun:example","username":1}]',
    '[{"urls":"turn:example","credential":false}]',
    '[{"urls":"turn:example","unknown":"synthetic-password"}]',
])
def test_invalid_ice_config_errors_never_echo_input(raw, monkeypatch, caplog):
    monkeypatch.setenv("CONTOP_ICE_SERVERS", raw)
    with pytest.raises(ValueError) as error:
        pairing.get_stun_config()
    assert str(error.value) == "CONTOP_ICE_SERVERS must be a JSON array of valid ICE server objects"
    assert "synthetic-password" not in caplog.text


async def test_invalid_ice_does_not_revoke_or_generate_credentials(monkeypatch):
    monkeypatch.setenv("CONTOP_ICE_SERVERS", "invalid")
    revoke, fingerprint = AsyncMock(), AsyncMock()
    monkeypatch.setattr(pairing, "revoke_token", revoke)
    monkeypatch.setattr(pairing, "generate_dtls_fingerprint", fingerprint)
    with pytest.raises(ValueError):
        await pairing.generate_token(device_id="existing-device")
    revoke.assert_not_awaited()
    fingerprint.assert_not_awaited()


async def test_fresh_qr_refreshes_reused_token_and_includes_custom_ice(monkeypatch, tmp_path):
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path / "qr-state"))
    monkeypatch.setattr(pairing, "_get_local_ip", lambda: "192.168.1.10")
    monkeypatch.setattr(pairing, "_get_tailscale_ip", lambda: None)
    monkeypatch.setattr("core.tunnel.get_tunnel_url", lambda: None)
    for provider in ("gemini", "openai", "anthropic", "openrouter"):
        monkeypatch.setattr(settings, f"get_{provider}_api_key", lambda: "")
    monkeypatch.setattr(settings, "is_subscription_mode", lambda _: True)
    now = datetime.now(timezone.utc)
    token = pairing.PairingToken("synthetic-token", "synthetic-fingerprint", {}, now,
                                 now + timedelta(days=1), "synthetic-device")
    monkeypatch.setattr(pairing, "_token_registry", {token.token: token})
    qr = Mock()
    monkeypatch.setattr(pairing.qrcode, "QRCode", Mock(return_value=qr))
    custom = [{"urls": "turn:turn.example.test:3478", "username": "synthetic-user",
               "credential": "synthetic-password"}]
    for servers in (custom, []):
        monkeypatch.setenv("CONTOP_ICE_SERVERS", json.dumps(servers))
        await pairing.generate_qr_code(token)
        payload = json.loads(qr.add_data.call_args.args[0])
        assert payload["ice"] == servers
        assert token.stun_config == {"ice_servers": servers}
        persisted = json.loads(pairing._tokens_path().read_text())
        assert persisted["tokens"][0]["stun_config"] == token.stun_config
    monkeypatch.delenv("CONTOP_ICE_SERVERS")
    await pairing.generate_qr_code(token)
    assert "ice" not in json.loads(qr.add_data.call_args.args[0])
    assert token.stun_config == pairing.DEFAULT_STUN_CONFIG


@pytest.mark.skipif(os.name == "nt", reason="POSIX file modes")
def test_settings_writes_restrict_only_the_settings_file(tmp_path, monkeypatch):
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path / "restricted-settings"))
    current = settings.load_settings()
    path = settings.get_settings_path()
    neighbor = path.parent / "unrelated.txt"
    neighbor.write_text("unchanged")
    neighbor.chmod(0o644)
    assert path.stat().st_mode & 0o777 == 0o600
    for write in (lambda: settings.save_settings(current), settings.reset_settings):
        path.chmod(0o644)
        write()
        assert path.stat().st_mode & 0o777 == 0o600
        assert neighbor.stat().st_mode & 0o777 == 0o644
