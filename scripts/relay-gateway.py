"""Small TLS signaling gateway; no admin proxy, payload/query/access logging or storage."""
import asyncio
from collections import OrderedDict
import os
from pathlib import Path
import re
import ssl
import time

from aiohttp import web, ClientSession, ClientTimeout, WSMsgType, ClientError

MAX_MESSAGE = 131072
active = 0
attempts = OrderedDict()


async def health(request):
    return web.json_response({'service': 'jerry-signaling', 'status': 'ready'})


async def signaling(request):
    global active
    # Authenticate on the Mac before accepting the public WebSocket. Strict
    # syntax + bounded per-IP throttling limit invalid-token resource abuse.
    token = request.query.get('token', '')
    if len(request.query.getall('token', [])) != 1 or not re.fullmatch(r'[a-fA-F0-9-]{36}', token):
        raise web.HTTPUnauthorized()
    now = time.monotonic()
    remote = request.remote or 'unknown'
    times = [t for t in attempts.pop(remote, []) if now - t < 60]
    attempts[remote] = times + [now]
    while len(attempts) > 1024:
        attempts.popitem(last=False)
    if len(times) >= 12 or active >= 4:
        raise web.HTTPTooManyRequests()
    active += 1
    try:
        async with ClientSession(timeout=ClientTimeout(total=None, connect=8)) as session:
            try:
                upstream = await session.ws_connect(
                    'http://127.0.0.1:18765/ws/signaling', params={'token': token},
                    max_msg_size=MAX_MESSAGE, heartbeat=20,
                )
            except (ClientError, asyncio.TimeoutError):
                raise web.HTTPServiceUnavailable() from None
            async with upstream:
                public = web.WebSocketResponse(max_msg_size=MAX_MESSAGE, heartbeat=20)
                await public.prepare(request)

                async def copy(source, target):
                    async for msg in source:
                        if msg.type == WSMsgType.TEXT:
                            await target.send_str(msg.data)
                        else:
                            break

                tasks = [asyncio.create_task(copy(public, upstream)),
                         asyncio.create_task(copy(upstream, public))]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    await public.close()
                return public
    finally:
        active -= 1


async def cloud(request):
    """Only the phone-scoped worker socket; no HTTP/admin proxy or Mac hop."""
    global active
    now = time.monotonic()
    remote = 'cloud:' + (request.remote or 'unknown')
    times = [t for t in attempts.pop(remote, []) if now - t < 60]
    attempts[remote] = times + [now]
    while len(attempts) > 1024:
        attempts.popitem(last=False)
    if len(times) >= 20 or active >= 4:
        raise web.HTTPTooManyRequests()
    active += 1
    try:
        async with ClientSession(timeout=ClientTimeout(total=None, connect=5)) as session:
            try:
                upstream = await session.ws_connect('http://127.0.0.1:8875/ws/cloud',
                    max_msg_size=MAX_MESSAGE, heartbeat=20)
            except (ClientError, asyncio.TimeoutError):
                raise web.HTTPServiceUnavailable() from None
            async with upstream:
                public = web.WebSocketResponse(max_msg_size=40000, heartbeat=20)
                await public.prepare(request)

                async def copy(source, target):
                    async for msg in source:
                        if msg.type != WSMsgType.TEXT:
                            break
                        await target.send_str(msg.data)

                tasks = [asyncio.create_task(copy(public, upstream)),
                         asyncio.create_task(copy(upstream, public))]
                try:
                    await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
                finally:
                    for task in tasks:
                        task.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    await public.close(code=upstream.close_code or 1000)
                return public
    finally:
        active -= 1


code_attempts = {}

async def redeem_code(request):
    now = time.monotonic()
    remote = request.remote or 'unknown'
    for ip in list(code_attempts):
        if not code_attempts[ip] or now - code_attempts[ip][-1] >= 60:
            del code_attempts[ip]
    times = [t for t in code_attempts.get(remote, []) if now - t < 60]
    if len(times) >= 5:
        raise web.HTTPTooManyRequests()
    if len(code_attempts) >= 1024 and remote not in code_attempts:
        raise web.HTTPTooManyRequests()
    code_attempts[remote] = times + [now]
    body = await request.content.read(129)
    if len(body) > 128:
        raise web.HTTPBadRequest()
    try:
        async with ClientSession(timeout=ClientTimeout(total=8)) as session:
            async with session.post('http://127.0.0.1:18765/pairing/code/redeem',
                    data=body, headers={'Content-Type': 'application/json'}) as response:
                return web.Response(body=await response.read(), status=response.status,
                    content_type='application/json', headers={'Cache-Control': 'no-store'})
    except (ClientError, asyncio.TimeoutError):
        return web.json_response({'detail': '电脑暂未在线，请保持 Mac 开机并启动 jerry助手。'}, status=503)


def create_app():
    app = web.Application(client_max_size=MAX_MESSAGE)
    app.router.add_get('/health', health)
    app.router.add_get('/ws/signaling', signaling)
    app.router.add_post('/pairing/code/redeem', redeem_code)
    app.router.add_get('/ws/cloud', cloud)
    return app


if __name__ == '__main__':
    credentials = Path(os.environ['CREDENTIALS_DIRECTORY'])
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_cert_chain(credentials / 'tls-cert', credentials / 'tls-key')
    web.run_app(create_app(), host='0.0.0.0', port=9443, ssl_context=context,
                access_log=None, print=None, shutdown_timeout=5)
