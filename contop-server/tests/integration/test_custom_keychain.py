"""Opt-in real macOS Keychain roundtrip with a temporary, fake test credential."""
import json
import os
import sys

import pytest

from core import custom_connections as c


@pytest.mark.skipif(sys.platform != "darwin" or os.environ.get("JERRY_TEST_KEYCHAIN") != "1", reason="opt-in macOS Keychain test")
async def test_real_keychain_create_read_forget(tmp_path, monkeypatch):
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path))
    item = c.create_connection({"name": "隔离测试", "aliases": [], "url": "https://example.com/", "login_mode": "password", "username": "synthetic-user", "password": "synthetic-test-only"})
    try:
        value = c.vault().get_password(c.vault_service(), item["id"])
        assert json.loads(value)["password"] == "synthetic-test-only"
        assert "synthetic" not in c.config_path().read_text()
        assert (await c.forget_custom(item["id"]))["ok"]
        assert c.vault().get_password(c.vault_service(), item["id"]) is None
    finally:
        from keyring.errors import PasswordDeleteError
        try:
            c.vault().delete_password(c.vault_service(), item["id"])
        except PasswordDeleteError:
            pass
