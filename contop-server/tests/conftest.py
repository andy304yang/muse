"""
Shared pytest fixtures for contop-server tests.
"""
import logging
from pathlib import Path

import pytest

# Silence noisy third-party loggers during tests
for _lib in ("google", "google_adk", "google.adk", "google.auth", "google.api_core",
             "urllib3", "grpc", "aiortc", "aioice"):
    logging.getLogger(_lib).setLevel(logging.WARNING)

from fastapi.testclient import TestClient
from main import app


@pytest.fixture(autouse=True)
def set_gemini_api_key(monkeypatch):
    """Set GEMINI_API_KEY for all tests so QR code generation succeeds by default."""
    monkeypatch.setenv("GEMINI_API_KEY", "test-gemini-api-key")


@pytest.fixture(autouse=True)
def isolate_token_persistence(tmp_path, monkeypatch):
    """Redirect token persistence to a temp directory so tests never clobber
    the real ~/.contop/tokens.json."""
    fake_tokens = tmp_path / "tokens.json"
    monkeypatch.setattr("core.pairing._tokens_path", lambda: fake_tokens)


@pytest.fixture()
def client():
    """Create an explicit local administrator client (socket peer and Host)."""
    return TestClient(app, base_url="http://localhost", client=("127.0.0.1", 50000))


@pytest.fixture(autouse=True)
def isolate_connection_history(tmp_path, monkeypatch):
    """Never read or overwrite real website check history during tests."""
    monkeypatch.setattr("core.connection_history.data_dir", lambda: tmp_path / "history")
    monkeypatch.setattr("core.xiaohongshu_mcp.data_dir", lambda: tmp_path / "mcp-state")


@pytest.fixture()
def base_url():
    """Base URL for the test server."""
    return "http://localhost:8000"
