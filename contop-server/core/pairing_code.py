"""Short-lived single-use connection codes; existing pairings are never revoked."""
import asyncio
import hashlib
import hmac
import re
import secrets
import time
from fastapi import APIRouter, HTTPException, Request

router = APIRouter()
_lock = asyncio.Lock()
_pending = None


@router.post('/api/pairing-code')
async def create_code():
    from core.pairing import get_active_token_string, validate_token, generate_token
    from core.relay import load_relay_config
    relay = load_relay_config()
    if not relay:
        raise HTTPException(409, '连接码需要已配置的私有中继。原配对不受影响。')
    token = await validate_token(get_active_token_string() or '')
    if token is None:
        token = await generate_token(connection_type='permanent')
    if token.connection_type != 'permanent':
        raise HTTPException(409, '请先切回长期配对。')
    code = f'{secrets.randbelow(100000000):08d}'
    global _pending
    async with _lock:
        _pending = {'digest': hashlib.sha256(code.encode()).digest(), 'token': token.token,
                    'expires': time.monotonic() + 300, 'attempts': 0}
    return {'code': code, 'expires_in': 300}


async def redeem_code(request: Request):
    # Only this route is exposed by the signaling relay, never code generation.
    body = await request.body()
    if len(body) > 128:
        raise HTTPException(400, '连接码格式无效。')
    try:
        import json
        code = json.loads(body).get('code', '')
    except (ValueError, AttributeError):
        code = ''
    if not isinstance(code, str) or not re.fullmatch(r'[0-9]{8}', code):
        raise HTTPException(400, '请输入 8 位数字连接码。')
    global _pending
    async with _lock:
        current = _pending
        if not current or current['expires'] <= time.monotonic() or current['attempts'] >= 20:
            _pending = None
            raise HTTPException(410, '连接码已过期、已使用或尝试过多，请在电脑重新生成。')
        current['attempts'] += 1
        if not hmac.compare_digest(current['digest'], hashlib.sha256(code.encode()).digest()):
            raise HTTPException(400, '连接码不正确。')
        _pending = None  # Consume atomically, including concurrent requests.
    from core.pairing import validate_token, get_stun_config, _get_local_ip, SERVER_PORT
    from core.relay import load_relay_config
    from core.settings import is_subscription_mode
    token = await validate_token(current['token'])
    relay = load_relay_config()
    if token is None or relay is None:
        raise HTTPException(410, '电脑连接配置已变化，请重新生成连接码。')
    # Deliberately exclude model keys and cloud administrator credentials.
    return {'token': token.token, 'dtls_fingerprint': token.dtls_fingerprint,
            'server_host': _get_local_ip(), 'server_port': SERVER_PORT,
            'expires_at': token.expires_at.isoformat(), 'connection_type': 'permanent',
            'stun_config': get_stun_config(), 'signaling_url': relay['signaling_url'],
            'pa': {key: 'sub' for provider, key in [('openai', 'o'), ('gemini', 'g'), ('anthropic', 'a')]
                   if is_subscription_mode(provider)}}
