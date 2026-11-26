"""Static viewer resources survive brief transport failures without crossing workers."""
import asyncio
from collections import OrderedDict
from types import SimpleNamespace

import httpx
import pytest
from fastapi import HTTPException

from core import cloud_gateway as gateway


@pytest.fixture
def assets(monkeypatch):
    config = {'ssh_host': 'worker-a', 'viewer_port': 16085,
              'ssh_user': 'viewer', 'token': 'test-worker-token'}
    monkeypatch.setattr(gateway, 'configuration', lambda: dict(config))
    monkeypatch.setattr(gateway, '_viewer_asset_cache', OrderedDict())
    monkeypatch.setattr(gateway, '_viewer_asset_inflight', {})
    monkeypatch.setattr(gateway, '_VIEWER_ASSET_RETRY_DELAY', 0)
    original_client = httpx.AsyncClient
    requests = []

    def install(handler):
        async def record(request):
            requests.append(request)
            return await handler(request)
        monkeypatch.setattr(gateway.httpx, 'AsyncClient', lambda **kwargs: original_client(
            transport=httpx.MockTransport(record), **kwargs))

    async def success(request):
        return httpx.Response(200, content=b'export default "viewer";')
    install(success)
    return SimpleNamespace(config=config, requests=requests, install=install)


async def test_cache_hit_is_private_and_never_forwards_worker_credentials(assets):
    first = await gateway.viewer_asset('core/rfb.js')
    second = await gateway.viewer_asset('core/rfb.js')
    assert first.body == second.body == b'export default "viewer";'
    assert first.headers['cache-control'] == second.headers['cache-control'] == 'private, max-age=300'
    assert len(assets.requests) == 1
    request = assets.requests[0]
    assert str(request.url) == 'http://127.0.0.1:16085/core/rfb.js'
    assert 'authorization' not in request.headers and 'cookie' not in request.headers
    assert assets.config['token'] not in str(request.url)


@pytest.mark.parametrize('field,value', [
    ('ssh_host', 'worker-b'), ('viewer_port', 16086),
    ('token', 'another-worker-token'), ('ssh_user', 'another-account'),
])
async def test_cache_isolated_by_worker_port_and_credentials(assets, field, value):
    await gateway.viewer_asset('core/rfb.js')
    assets.config[field] = value
    await gateway.viewer_asset('core/rfb.js')
    assert len(assets.requests) == 2


async def test_distinct_paths_and_expired_assets_are_fetched_again(assets, monkeypatch):
    now = [100.0]
    monkeypatch.setattr(gateway, 'time', SimpleNamespace(monotonic=lambda: now[0]))
    await gateway.viewer_asset('core/rfb.js')
    await gateway.viewer_asset('vendor/util.js')
    now[0] += 299
    await gateway.viewer_asset('core/rfb.js')
    assert len(assets.requests) == 2
    now[0] += 1
    await gateway.viewer_asset('core/rfb.js')
    assert len(assets.requests) == 3  # Reads do not extend the five-minute TTL.


async def test_simultaneous_loads_share_one_download_even_if_one_caller_cancels(assets):
    entered, release = asyncio.Event(), asyncio.Event()

    async def download(request):
        entered.set()
        await release.wait()
        return httpx.Response(200, content=b'fresh-js')
    assets.install(download)
    first = asyncio.create_task(gateway.viewer_asset('core/rfb.js'))
    await entered.wait()
    others = [asyncio.create_task(gateway.viewer_asset('core/rfb.js')) for _ in range(8)]
    await asyncio.sleep(0)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first
    release.set()
    responses = await asyncio.gather(*others)
    assert all(response.body == b'fresh-js' for response in responses)
    assert len(assets.requests) == 1
    assert (await gateway.viewer_asset('core/rfb.js')).body == b'fresh-js'
    assert len(assets.requests) == 1


@pytest.mark.parametrize('failure', ['timeout', 'connection', 'protocol', 500, 502, 503, 504])
async def test_transient_failure_gets_only_one_retry_then_can_succeed(assets, failure):
    async def download(request):
        if len(assets.requests) == 1:
            if failure == 'timeout':
                raise httpx.ReadTimeout('slow tunnel', request=request)
            if failure == 'connection':
                raise httpx.ConnectError('temporarily unavailable', request=request)
            if failure == 'protocol':
                raise httpx.RemoteProtocolError('disconnected', request=request)
            return httpx.Response(failure, content=b'upstream unavailable')
        return httpx.Response(200, content=b'recovered')
    assets.install(download)
    result = await gateway.viewer_asset('core/rfb.js')
    assert result.status_code == 200 and result.body == b'recovered'
    assert len(assets.requests) == 2
    await gateway.viewer_asset('core/rfb.js')
    assert len(assets.requests) == 2


@pytest.mark.parametrize('failure,expected,retries', [
    ('timeout', 504, 2), ('connection', 502, 2), (503, 503, 2),
    (404, 404, 1), (403, 403, 1), (501, 501, 1),
])
async def test_failures_preserve_error_status_are_not_cached_and_later_recover(assets, failure, expected, retries):
    broken = [True]

    async def download(request):
        if broken[0]:
            if failure == 'timeout':
                raise httpx.ReadTimeout('slow tunnel', request=request)
            if failure == 'connection':
                raise httpx.ConnectError('connection failed', request=request)
            return httpx.Response(failure, content=b'upstream failure')
        return httpx.Response(200, content=b'restored')
    assets.install(download)
    if isinstance(failure, str):
        with pytest.raises(HTTPException) as error:
            await gateway.viewer_asset('core/rfb.js')
        assert error.value.status_code == expected
        assert error.value.headers['Cache-Control'] == 'no-store'
    else:
        response = await gateway.viewer_asset('core/rfb.js')
        assert response.status_code == expected
        assert response.body == b'upstream failure'
        assert response.headers['cache-control'] == 'no-store'
    assert len(assets.requests) == retries
    broken[0] = False
    response = await gateway.viewer_asset('core/rfb.js')
    assert response.status_code == 200 and response.body == b'restored'
    assert len(assets.requests) == retries + 1


@pytest.mark.parametrize('path', [
    '../core/rfb.js', 'core/../secret.js', 'core/%2e%2e/secret.js',
    'core/rfb.js?token=secret', 'core/rfb.js#x', '/core/rfb.js',
    'other/rfb.js', 'core/config.json', 'http://example.com/core/rfb.js',
])
async def test_rejected_paths_never_load_configuration_or_contact_upstream(assets, monkeypatch, path):
    def forbidden():
        pytest.fail('Invalid path must be rejected before reading credentials')
    monkeypatch.setattr(gateway, 'configuration', forbidden)
    with pytest.raises(HTTPException) as error:
        await gateway.viewer_asset(path)
    assert error.value.status_code == 404
    assert assets.requests == []


async def test_entry_count_uses_lru_eviction(assets, monkeypatch):
    monkeypatch.setattr(gateway, '_VIEWER_ASSET_MAX_ENTRIES', 2)
    await gateway.viewer_asset('core/a.js')
    await gateway.viewer_asset('core/b.js')
    await gateway.viewer_asset('core/a.js')  # Keep a; evict b when c arrives.
    await gateway.viewer_asset('core/c.js')
    await gateway.viewer_asset('core/a.js')
    assert len(assets.requests) == 3
    await gateway.viewer_asset('core/b.js')
    assert len(assets.requests) == 4


async def test_total_bytes_are_bounded_and_large_single_assets_are_not_cached(assets, monkeypatch):
    monkeypatch.setattr(gateway, '_VIEWER_ASSET_MAX_BYTES', 6)
    monkeypatch.setattr(gateway, '_VIEWER_ASSET_MAX_ENTRY_BYTES', 4)

    async def download(request):
        return httpx.Response(200, content=b'12345' if request.url.path.endswith('large.js') else b'1234')
    assets.install(download)
    await gateway.viewer_asset('core/a.js')
    await gateway.viewer_asset('core/b.js')  # Total byte budget evicts a.
    await gateway.viewer_asset('core/a.js')
    assert len(assets.requests) == 3
    for _ in range(2):
        result = await gateway.viewer_asset('core/large.js')
        assert result.body == b'12345' and result.status_code == 200
    assert len(assets.requests) == 5
