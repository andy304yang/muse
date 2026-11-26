"""Test cloud transport only; no screen capture, input or model calls.

Run with contop-server/.venv/bin/python deployment/relay/verify.py.
Reads the ignored private config without printing credentials. Does not use a
paired device token or interrupt an existing phone session.
"""
import asyncio
import json
import logging
from pathlib import Path

import aiohttp
from aioice import Connection, TransportPolicy


async def verify_turn(config, transport):
    turn = next(item for item in config['ice_servers'] if item.get('username'))
    options = dict(
        components=1, turn_server=('81.71.29.84', 3478),
        turn_username=turn['username'], turn_password=turn['credential'],
        turn_transport=transport, use_ipv6=False, transport_policy=TransportPolicy.RELAY,
    )
    left, right = Connection(True, **options), Connection(False, **options)
    try:
        await asyncio.wait_for(asyncio.gather(left.gather_candidates(), right.gather_candidates()), 20)
        assert left.local_candidates and right.local_candidates, f'{transport}: no relay candidates'
        print(f'{transport.upper()}: both relay allocations ready', flush=True)
        assert all(c.type == 'relay' for c in left.local_candidates + right.local_candidates)
        for target, source in ((left, right), (right, left)):
            target.remote_username = source.local_username
            target.remote_password = source.local_password
            for candidate in source.local_candidates:
                await target.add_remote_candidate(candidate)
            await target.add_remote_candidate(None)
        await asyncio.wait_for(asyncio.gather(left.connect(), right.connect()), 20)
        await left.send(b'jerry-transport-check')
        assert await asyncio.wait_for(right.recv(), 5) == b'jerry-transport-check'
        await right.send(b'ack')
        assert await asyncio.wait_for(left.recv(), 5) == b'ack'
        print(f'{transport.upper()}: authenticated TURN-only bidirectional data PASS')
    finally:
        await asyncio.gather(left.close(), right.close())


async def main():
    logging.disable(logging.CRITICAL)
    root = Path(__file__).resolve().parents[2]
    config = json.loads((root / '.local-state/relay.json').read_text())
    base = config['signaling_url'].replace('wss://', 'https://', 1).removesuffix('/ws/signaling')
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as client:
        async with client.get(base + '/health') as response:
            assert response.status == 200
        for path in ('/api/settings', '/api/decrypted-keys', '/api/pair', '/docs'):
            async with client.get(base + path) as response:
                assert response.status == 404
        async with client.get(base + '/ws/signaling') as response:
            assert response.status == 401
        print('HTTPS health, admin isolation and missing-token rejection PASS')
    await verify_turn(config, 'udp')
    # Separate short-lived tests so allocation teardown does not overlap the
    # next pair on this deliberately low-quota personal relay.
    await asyncio.sleep(2)
    await verify_turn(config, 'tcp')
    print('Synthetic transport checks only. Actual cellular video/input remains a separate test.')


if __name__ == '__main__':
    try:
        asyncio.run(main())
    except Exception as error:
        # Do not stringify HTTP exceptions that could contain URL parameters.
        detail = str(error) if isinstance(error, AssertionError) else type(error).__name__
        raise SystemExit(f'Relay verification failed: {detail}') from None
