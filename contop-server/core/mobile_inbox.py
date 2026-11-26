"""Inbox access for the already authenticated account phone, with no arbitrary paths."""
import json
import time
from core.inbox import listing, detail, mark_read, ListInput, DetailInput, ReadInput


def handle_inbox(peer, payload):
    if peer.connection_type != 'permanent' or peer._closed or peer._offline:
        return
    identity = payload.get('request_id')
    if not isinstance(identity, str) or not 1 <= len(identity) <= 100:
        return
    if payload.get('action') == 'list' and time.monotonic() - getattr(peer, '_last_inbox_request', -10) < .3:
        result = {'error': '请求较快，请稍后刷新。'}
    else:
        if payload.get('action') == 'list':
            peer._last_inbox_request = time.monotonic()
        try:
            action = payload.get('action')
            body = payload.get('body', {})
            if action == 'list':
                result = listing(ListInput.model_validate(body))
            elif action == 'detail':
                result = detail(DetailInput.model_validate(body))
            elif action == 'read':
                result = mark_read(ReadInput.model_validate(body))
            else:
                result = {'error': '不支持的消息操作。'}
        except Exception:
            result = {'error': '消息暂未读取，请刷新重试。'}
    raw = json.dumps(result, ensure_ascii=False)
    chunks = [raw[i:i+10000] for i in range(0, len(raw), 10000)]
    for index, chunk in enumerate(chunks):
        peer.send_message('inbox_snapshot', {'request_id': identity, 'index': index, 'total': len(chunks), 'data': chunk})
