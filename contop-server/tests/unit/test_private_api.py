"""Private admin boundary tests; all peers and external effects are mocked."""

import asyncio
import sys
from types import SimpleNamespace
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, Mock, call

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

import main
from core import pairing, settings, webrtc_signaling


@pytest.fixture(autouse=True)
def private_state(tmp_path, monkeypatch):
    monkeypatch.setenv("CONTOP_DATA_DIR", str(tmp_path / "state"))
    monkeypatch.setenv("CONTOP_SKIP_BOOTSTRAP", "1")
    monkeypatch.delenv("CONTOP_ICE_SERVERS", raising=False)
    monkeypatch.setattr(settings, "_cached_settings", None)
    monkeypatch.setattr(settings, "_cached_mtime", None)
    monkeypatch.setattr(settings, "_cached_path", None)
    monkeypatch.setattr(pairing, "_token_registry", {})
    monkeypatch.setattr(pairing, "_device_token_map", {})


async def request(method="GET", path="/api/settings", *, client="127.0.0.1", headers=None, **kwargs):
    transport = httpx.ASGITransport(app=main.app, client=(client, 12345) if client else None)
    async with httpx.AsyncClient(transport=transport, base_url="http://127.0.0.1:8765") as session:
        return await session.request(method, path, headers=headers, **kwargs)


@pytest.mark.parametrize("method,path", [
    ("GET", "/api/settings"), ("PUT", "/api/settings"),
    ("POST", "/api/settings/reset"), ("GET", "/api/decrypted-keys"),
    ("POST", "/api/pair"), ("DELETE", "/api/pair"),
    ("GET", "/api/pair/status"), ("GET", "/api/qr-image"),
    ("GET", "/api/connection-info"), ("GET", "/api/devices"),
    ("POST", "/api/tunnel/start"), ("GET", "/api/skills"),
    ("POST", "/api/provider-health"), ("POST", "/api/notify-proxy-change"),
    ("GET", "/docs"), ("GET", "/openapi.json"),
])
async def test_remote_admin_rejected_before_handler(method, path):
    response = await request(method, path, client="192.168.1.20")
    assert response.status_code == 403
    assert response.json() == {"detail": "Local administration only"}


@pytest.mark.parametrize("client", ["203.0.113.10", "100.64.0.10", "localhost", "testclient", None])
async def test_forwarded_headers_cannot_grant_admin(client):
    response = await request(client=client, headers={
        "Host": "localhost:8765", "Origin": "http://localhost:5173",
        "X-Forwarded-For": "127.0.0.1", "X-Real-IP": "127.0.0.1",
        "X-Forwarded-Host": "localhost:8765",
        "Forwarded": 'for=127.0.0.1;host="localhost:8765";proto=http',
    })
    assert response.status_code == 403


@pytest.mark.parametrize("host", [
    "public.trycloudflare.com", "192.168.1.2:8765", "localhost.evil.example",
    "localhost@evil.example", "localhost:8765/path", "localhost:0",
    "localhost:65536", "localhost:", "127.0.0.999", "127.0.0.1,evil.example",
])
async def test_loopback_reverse_proxy_external_or_malformed_host_rejected(host):
    assert (await request(headers={"Host": host})).status_code == 403


@pytest.mark.parametrize("origin", [
    "https://evil.example", "https://public.trycloudflare.com", "null", "",
    "http://192.168.1.2:5173", "http://localhost.evil.example",
    "http://localhost@evil.example", "http://localhost:5173/path",
    "http://localhost:5173/", "tauri://evil.example",
])
async def test_hostile_origin_rejected_for_reads_and_writes(origin):
    for method, path in [("GET", "/api/settings"), ("POST", "/api/settings/reset")]:
        assert (await request(method, path, headers={"Origin": origin})).status_code == 403


async def test_duplicate_authority_headers_fail_closed():
    for headers in [
        [("host", "localhost"), ("host", "evil.example")],
        [("origin", "http://localhost"), ("origin", "https://evil.example")],
    ]:
        assert (await request(headers=headers)).status_code == 403


@pytest.mark.parametrize("client,host,origin", [
    ("127.0.0.1", "127.0.0.1:8765", None),
    ("127.0.0.2", "localhost:8765", "http://localhost:5173"),
    ("::1", "[::1]:8765", "http://[::1]:5173"),
    ("127.0.0.1", "localhost", "tauri://localhost"),
    ("127.0.0.1", "localhost", "https://tauri.localhost"),
    ("127.0.0.1", "localhost", "http://tauri.localhost"),
])
async def test_local_desktop_settings_roundtrip(client, host, origin):
    headers = {"Host": host}
    if origin is not None:
        headers["Origin"] = origin
    current = await request(client=client, headers=headers)
    assert current.status_code == 200
    payload = current.json()
    payload["conversation_system_prompt"] = "isolated test prompt"
    saved = await request("PUT", json=payload, client=client, headers=headers)
    assert saved.status_code == 200
    assert saved.json()["conversation_system_prompt"] == "isolated test prompt"
    assert (await request(client=client, headers=headers)).json() == payload


async def test_admin_gate_runs_before_cors_preflight():
    response = await request("OPTIONS", headers={
        "Origin": "http://192.168.1.2:5173",
        "Access-Control-Request-Method": "PUT",
    })
    assert response.status_code == 403
    response = await request("OPTIONS", headers={
        "Origin": "http://localhost:5173",
        "Access-Control-Request-Method": "PUT",
    })
    assert response.status_code == 200


async def test_health_remains_public():
    response = await request(path="/health", client="203.0.113.1", headers={
        "Host": "public.trycloudflare.com", "Origin": "https://phone.example",
    })
    assert response.status_code == 200
    assert response.json()["status"] == "healthy"


async def test_local_pairing_contract_without_generating_credentials(monkeypatch):
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    token = pairing.PairingToken("synthetic-test-token", "synthetic-fingerprint", {}, now, now + timedelta(days=1), None)
    generate = AsyncMock(return_value=token)
    monkeypatch.setattr(main, "get_active_token_string", lambda *_: None)
    monkeypatch.setattr(main, "generate_token", generate)
    monkeypatch.setattr(main, "generate_qr_code", AsyncMock(return_value=b"synthetic-png"))
    remote = await request("POST", "/api/pair", client="192.168.1.3")
    assert remote.status_code == 403
    generate.assert_not_called()
    local = await request("POST", "/api/pair")
    assert local.status_code == 200
    assert local.headers["x-pairing-token"] == token.token
    assert local.content == b"synthetic-png"


@pytest.mark.parametrize("token", [None, "invalid-synthetic-token"])
def test_remote_signaling_still_requires_pairing_token(token, monkeypatch):
    monkeypatch.setattr(webrtc_signaling, "validate_token", AsyncMock(return_value=None))
    peer = Mock(side_effect=AssertionError("No computer control allowed"))
    monkeypatch.setattr(webrtc_signaling, "WebRTCPeerManager", peer)
    client = TestClient(main.app, base_url="http://public.trycloudflare.com", client=("203.0.113.1", 12345))
    url = "/ws/signaling" + (f"?token={token}" if token else "")
    with pytest.raises(WebSocketDisconnect) as error:
        with client.websocket_connect(url):
            pytest.fail("Unauthenticated WebSocket accepted")
    assert error.value.code == 4001
    peer.assert_not_called()


def test_remote_signaling_valid_token_reaches_mock_peer(monkeypatch):
    token = Mock(stun_config={}, connection_type="permanent", device_id="test-device", device_name="Test")
    validation_lock_states = []

    async def validate_with_lock_state(token_string):
        validation_lock_states.append(webrtc_signaling._session_lock(token_string).locked())
        return token

    validate = AsyncMock(side_effect=validate_with_lock_state)
    monkeypatch.setattr(webrtc_signaling, "validate_token", validate)
    peer = Mock()
    monkeypatch.setattr(webrtc_signaling, "WebRTCPeerManager", peer)
    monkeypatch.setattr(webrtc_signaling, "_active_peers", {})
    monkeypatch.setattr(webrtc_signaling, "connection_registry", {})
    monkeypatch.setattr(webrtc_signaling, "record_device_event", Mock())
    client = TestClient(main.app, base_url="http://public.trycloudflare.com", client=("203.0.113.1", 12345))
    with client.websocket_connect("/ws/signaling?token=synthetic-test-token"):
        pass
    # Authenticate before accepting, then recheck the same identity while holding
    # the reconnect lock so a revoke during lock acquisition cannot be bypassed.
    assert validate.await_args_list == [call("synthetic-test-token"), call("synthetic-test-token")]
    assert validation_lock_states == [False, True]
    peer.assert_called_once_with(stun_config={}, connection_type="permanent")


def test_skip_bootstrap_leaves_background_tasks_unstarted(monkeypatch):
    preloads = [AsyncMock(), AsyncMock(), AsyncMock()]
    for name, preload in zip(("_preload_omniparser_background", "_setup_pinchtab_background",
                              "_away_mode_watchdog"), preloads):
        monkeypatch.setattr(main, name, preload)
    monkeypatch.setattr(main, "stop_tunnel", AsyncMock())
    with TestClient(main.app, base_url="http://localhost", client=("127.0.0.1", 12345)) as client:
        assert client.get("/health").status_code == 200
    for preload in preloads:
        preload.assert_not_called()


def test_main_defaults_to_loopback_without_proxy_header_trust(monkeypatch):
    monkeypatch.delenv("CONTOP_HOST", raising=False)
    run = Mock()
    monkeypatch.setattr(main.uvicorn, "run", run)
    main.main()
    assert run.call_args.kwargs["host"] == "127.0.0.1"
    assert run.call_args.kwargs["proxy_headers"] is False
    assert run.call_args.kwargs["access_log"] is False
    monkeypatch.setenv("CONTOP_HOST", "0.0.0.0")
    main.main()
    assert run.call_args.kwargs["host"] == "0.0.0.0"


@pytest.fixture
def paired_devices(monkeypatch):
    now = datetime.now(timezone.utc)
    tokens = {}
    for name in ("own", "other"):
        token = pairing.PairingToken(
            f"synthetic-{name}-token", "synthetic-fingerprint", {},
            now, now + timedelta(days=1), f"{name}-device", device_name=name,
        )
        pairing._token_registry[token.token] = token
        pairing._device_token_map[token.device_id] = token.token
        tokens[name] = token
    close = AsyncMock()
    monkeypatch.setattr(main, "force_close_session", close)
    return tokens, close


@pytest.mark.parametrize("authorization", [None, "", "Bearer", "Basic synthetic-own-token",
                                            "Bearer unknown", "Bearer synthetic-own-token extra"])
async def test_device_revoke_rejects_unauthorized_and_query_credentials(paired_devices, authorization):
    tokens, close = paired_devices
    headers = {"Host": "public.trycloudflare.com"}
    if authorization is not None:
        headers["Authorization"] = authorization
    response = await request("POST", "/api/device/revoke?token=synthetic-own-token",
                             client="203.0.113.1", headers=headers)
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    assert response.json() == {"detail": "Invalid pairing authorization"}
    assert set(pairing._token_registry) == {token.token for token in tokens.values()}
    close.assert_not_awaited()


async def test_device_revoke_rejects_duplicate_authorization(paired_devices):
    _, close = paired_devices
    response = await request("POST", "/api/device/revoke", client="203.0.113.1", headers=[
        ("Authorization", "Bearer synthetic-own-token"),
        ("Authorization", "Bearer synthetic-other-token"),
    ])
    assert response.status_code == 401
    assert len(pairing._token_registry) == 2
    close.assert_not_awaited()


async def test_device_revoke_only_revokes_bearer_device_and_persists_other(paired_devices):
    import json

    tokens, close = paired_devices
    own, other = tokens["own"], tokens["other"]
    headers = {"Host": "public.trycloudflare.com", "Authorization": f"Bearer {own.token}"}
    # Arbitrary selectors in query/body must not target the other device.
    response = await request("POST", f"/api/device/revoke?device_id={other.device_id}",
                             client="203.0.113.1", headers=headers,
                             json={"device_id": other.device_id, "token": other.token})
    assert response.status_code == 200
    assert response.json() == {"revoked": True}
    assert await pairing.validate_token(own.token) is None
    assert await pairing.validate_token(other.token) is other
    assert pairing._device_token_map == {other.device_id: other.token}
    close.assert_awaited_once_with(own.token, device_id=own.device_id, device_name=own.device_name)
    persisted = json.loads(pairing._tokens_path().read_text())
    assert [entry["token"] for entry in persisted["tokens"]] == [other.token]
    replay = await request("POST", "/api/device/revoke", client="203.0.113.1", headers=headers)
    assert replay.status_code == 401
    assert close.await_count == 1


async def test_device_revoke_rejects_expired_token(paired_devices):
    tokens, close = paired_devices
    tokens["own"].expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    response = await request("POST", "/api/device/revoke", client="203.0.113.1",
                             headers={"Authorization": "Bearer synthetic-own-token"})
    assert response.status_code == 401
    assert await pairing.validate_token(tokens["other"].token) is tokens["other"]
    close.assert_not_awaited()


@pytest.mark.parametrize("method,path", [("GET", "/api/device/revoke"),
                                         ("DELETE", "/api/device/revoke"),
                                         ("POST", "/api/device/revoke/")])
async def test_device_revoke_admin_exception_is_exact(method, path):
    assert (await request(method, path, client="203.0.113.1")).status_code == 403


@pytest.mark.parametrize("skip_bootstrap", ["0", "1"])
async def test_lifespan_closes_all_peers_and_clears_registries(skip_bootstrap, monkeypatch):
    monkeypatch.setenv("CONTOP_SKIP_BOOTSTRAP", skip_bootstrap)
    for name in ("_preload_omniparser_background", "_setup_pinchtab_background", "_away_mode_watchdog"):
        monkeypatch.setattr(main, name, AsyncMock())
    monkeypatch.setitem(sys.modules, "tools.device_control",
                        SimpleNamespace(apply_keep_awake_from_settings=AsyncMock()))
    monkeypatch.setitem(sys.modules, "core.skill_loader", SimpleNamespace(ensure_builtin_skills=Mock()))
    monkeypatch.setitem(sys.modules, "core.execution_agent", SimpleNamespace(cleanup_old_sessions=AsyncMock()))
    browser = SimpleNamespace(close=AsyncMock())
    monkeypatch.setitem(sys.modules, "core.agent_tools", SimpleNamespace(_browser_client=browser))
    stop = AsyncMock()
    monkeypatch.setattr(main, "stop_tunnel", stop)
    active = SimpleNamespace(close=AsyncMock())
    signaling_only = SimpleNamespace(close=AsyncMock())
    sockets = [SimpleNamespace(close=AsyncMock()), SimpleNamespace(close=AsyncMock())]
    peers = {"test-active": active}
    sessions = {"test-active": {"peer_manager": active, "websocket": sockets[0]},
                "test-signaling": {"peer_manager": signaling_only, "websocket": sockets[1]}}
    monkeypatch.setattr(webrtc_signaling, "_active_peers", peers)
    monkeypatch.setattr(webrtc_signaling, "connection_registry", sessions)
    async with main.lifespan(main.app):
        active.close.assert_not_awaited()
    active.close.assert_awaited_once()
    signaling_only.close.assert_awaited_once()
    for socket in sockets:
        socket.close.assert_awaited_once()
    assert peers == sessions == {}
    stop.assert_awaited_once()
    browser.close.assert_awaited_once()


async def test_peer_close_failure_does_not_block_other_peers(monkeypatch, caplog):
    broken = SimpleNamespace(close=AsyncMock(side_effect=RuntimeError("synthetic-secret")))
    good = SimpleNamespace(close=AsyncMock())
    peers = {"broken": broken, "good": good}
    monkeypatch.setattr(webrtc_signaling, "_active_peers", peers)
    monkeypatch.setattr(webrtc_signaling, "connection_registry", {})
    await main._close_active_peers()
    good.close.assert_awaited_once()
    assert peers == {}
    assert "synthetic-secret" not in caplog.text


async def test_cancelled_lifespan_waits_for_safe_peer_drain(monkeypatch):
    ready, draining, release, closed = (asyncio.Event() for _ in range(4))

    async def close_peer():
        draining.set()
        await release.wait()
        closed.set()

    peers = {"synthetic-peer": SimpleNamespace(close=AsyncMock(side_effect=close_peer))}
    monkeypatch.setattr(webrtc_signaling, "_active_peers", peers)
    monkeypatch.setattr(webrtc_signaling, "connection_registry", {})
    monkeypatch.setattr(main, "stop_tunnel", AsyncMock())
    monkeypatch.setitem(sys.modules, "core.agent_tools", SimpleNamespace(_browser_client=None))

    async def run_lifespan():
        async with main.lifespan(main.app):
            ready.set()
            await asyncio.Event().wait()

    task = asyncio.create_task(run_lifespan())
    try:
        await asyncio.wait_for(ready.wait(), 2)
        task.cancel()
        await asyncio.wait_for(draining.wait(), 2)
        task.cancel()  # A second quit/cancellation must not interrupt peer.close.
        await asyncio.sleep(0)
        assert not task.done()
        assert not closed.is_set()
    finally:
        release.set()
    with pytest.raises(asyncio.CancelledError):
        await asyncio.wait_for(task, 2)
    assert closed.is_set()
    assert peers == {}
