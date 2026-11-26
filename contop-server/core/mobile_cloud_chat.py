"""Authenticated phone bridge to the account's dedicated cloud conversation."""
import asyncio
import json
from core.cloud_gateway import forward


class MobileCloudChat:
    def __init__(self, peer, forward_request=None):
        self.peer = peer
        self.forward_request = forward_request
        self.tasks = set()
        self.mutation_lock = asyncio.Lock()
        self.status_pending = False

    def handle(self, payload):
        if self.peer.connection_type != 'permanent' or self.peer._offline or self.peer._closed:
            return
        request_id, action = payload.get('request_id'), payload.get('action')
        if not isinstance(request_id, str) or not 1 <= len(request_id) <= 100 or action not in {'status', 'send', 'stop', 'confirm', 'model-config'}:
            return
        if len(self.tasks) >= 4 or (action == 'status' and self.status_pending):
            self.reply(request_id, {'error': '云端正在响应，请稍后刷新。'})
            return
        if action == 'status':
            self.status_pending = True
        task = asyncio.create_task(self.request(payload))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)
        task.add_done_callback(self.peer._on_tool_call_task_done)

    def reply(self, request_id, result):
        if self.peer._offline or self.peer._closed:
            return
        data = json.dumps(result, ensure_ascii=False)
        chunks = [data[i:i + 12000] for i in range(0, len(data), 12000)]
        for index, chunk in enumerate(chunks):
            self.peer.send_message('cloud_chat_snapshot', {'request_id': request_id, 'index': index, 'total': len(chunks), 'data': chunk})

    async def request(self, payload):
        action, request_id = payload['action'], payload['request_id']
        accepted = False
        try:
            if action != 'status':
                async with self.mutation_lock:
                    body = {}
                    if action == 'send':
                        text = payload.get('text')
                        if not isinstance(text, str) or not text.strip() or len(text) > 8000:
                            raise ValueError()
                        body = {'text': text, 'request_id': request_id}
                    elif action == 'model-config':
                        if payload.get('provider') not in {'codex', 'openai', 'deepseek'}:
                            raise ValueError()
                        body = {'provider': payload['provider']}
                    elif action == 'confirm':
                        if not isinstance(payload.get('confirmation_id'), str) or len(payload['confirmation_id']) > 100 or not isinstance(payload.get('approved'), bool):
                            raise ValueError()
                        body = {'request_id': payload['confirmation_id'], 'approved': payload['approved']}
                    code, result = await (self.forward_request or forward)('POST', 'api/local-chat/' + action, body)
                    if code != 200 or result.get('ok') is not True:
                        self.reply(request_id, {'error': str(result.get('error', '云端操作未确认，请刷新状态。'))[:300]})
                        return
                    accepted = True
            code, state = await (self.forward_request or forward)('GET', 'api/local-chat/status')
            if code != 200 or not isinstance(state, dict) or not state.get('ok'):
                raise ValueError()
            # The worker already bounds/redacts event text; only conversation fields cross this bridge.
            result = {key: state.get(key) for key in ('configured', 'provider', 'model', 'requires_mac', 'running', 'stopping', 'control', 'confirmations', 'events', 'reports')}
            result.update(ok=True, target='cloud', device_name='我的云电脑')
            self.reply(request_id, result)
        except Exception:
            self.reply(request_id, {'accepted': accepted, 'error': '云电脑暂未响应。任务可能仍在执行，请刷新确认；不会转到本地。'})
        finally:
            if action == 'status':
                self.status_pending = False
