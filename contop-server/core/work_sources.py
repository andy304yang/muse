"""Explicitly enabled, read-only local sources for user-created report skills."""
import asyncio
import json
import os
import re
import shutil
from datetime import datetime, timedelta
from pathlib import Path


def redact(text):
    text = re.sub(r'(?i)(bearer\s+|(?:api[_-]?key|access_token|refresh_token|password)\s*[=:]\s*)[^\s,;"\']+', r'\1[redacted]', text)
    return re.sub(r'\bsk-[A-Za-z0-9_-]{12,}', '[redacted]', text)


def codex_root():
    return Path(os.environ.get('CODEX_HOME', str(Path.home() / '.codex')))


def lark_binary():
    candidate = shutil.which('lark-cli')
    if candidate:
        return candidate
    candidate = Path.home() / '.npm-global/bin/lark-cli'
    if candidate.is_file():
        return str(candidate)
    raise ValueError('本机未安装 lark-cli，无法连接飞书。')


async def lark(*args):
    env = dict(os.environ, LARKSUITE_CLI_NO_UPDATE_NOTIFIER='1', LARKSUITE_CLI_NO_SKILLS_NOTIFIER='1')
    process = await asyncio.create_subprocess_exec(lark_binary(), *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=env)
    try:
        out, err = await asyncio.wait_for(process.communicate(), 120)
    except BaseException:
        if process.returncode is None:
            process.kill()
        await process.wait()
        raise
    if process.returncode:
        try:
            detail = redact(json.loads(err).get('error', {}).get('message', ''))[:200]
        except (ValueError, TypeError):
            detail = ''
        raise ValueError('飞书读取失败，请检查授权或网络。' + detail)
    try:
        value = json.loads(out)
    except ValueError:
        raise ValueError('飞书返回格式无法识别。') from None
    if value.get('ok') is False:
        raise ValueError('飞书授权或读取失败。')
    return value


async def feishu_identity():
    state = await lark('auth', 'status', '--json', '--verify')
    user = state.get('identities', {}).get('user', {})
    if not user.get('verified') or not user.get('openId'):
        raise ValueError('请先在本机完成飞书用户授权，再检查连接。')
    return {'name': user.get('userName', '飞书用户'), 'id': user['openId']}


async def feishu_messages(start, end):
    identity = await feishu_identity()
    messages = {}
    for filters in [('--is-at-me',), ('--sender', identity['id'])]:
        token = None
        seen_tokens = set()
        for _ in range(20):
            argv = ['im', '+messages-search', '--as', 'user', '--chat-type', 'group', *filters,
                    '--start', start.isoformat(timespec='seconds'), '--end', (end - timedelta(seconds=1)).isoformat(timespec='seconds'), '--page-size', '50', '--page-all', '--no-reactions', '--format', 'json']
            if token:
                argv += ['--page-token', token]
            result = await lark(*argv)
            data = result.get('data', {})
            for message in data.get('messages', []):
                key = message.get('message_id') or message.get('id')
                if key:
                    messages[key] = message
            if not data.get('has_more'):
                break
            token = data.get('page_token')
            if not token or token in seen_tokens:
                raise ValueError('飞书分页未完整读取，未生成完整日报。')
            seen_tokens.add(token)
        else:
            raise ValueError('飞书消息超出本次读取上限，未生成完整日报。')
    return {'identity': identity, 'messages': list(messages.values()), 'coverage': '统计期内群聊中@本人及本人发送的消息；不含私人单聊；图片附件未读取。'}


def codex_messages(start, end):
    root = codex_root()
    if not (root / 'sessions').is_dir():
        raise ValueError('此电脑未发现本地 Codex 聊天记录。')
    results, gaps = [], []
    paths = []
    for folder in ['sessions', 'archived_sessions']:
        paths.extend(p for p in (root / folder).rglob('*.jsonl') if not p.is_symlink() and p.stat().st_mtime >= start.timestamp())
    paths.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    if len(paths) > 80:
        gaps.append('活跃记录超过80份，仅读取最近80份')
    for path in paths[:80]:
        thread = {'thread_id': path.stem[-36:], 'messages': []}
        with path.open('rb') as f:
            try:
                meta = json.loads(f.readline()).get('payload', {})
                thread['thread_id'] = meta.get('id') or meta.get('session_id') or thread['thread_id']
            except (ValueError, TypeError):
                pass
            f.seek(0)
            size = path.stat().st_size
            if size > 8_000_000:
                f.seek(size - 8_000_000)
                f.readline()
                gaps.append(path.name + '仅读取末尾8MB')
            for line in f:
                try:
                    record = json.loads(line)
                    stamp = datetime.fromisoformat(record.get('timestamp', '').replace('Z', '+00:00'))
                    if not start <= stamp < end:
                        continue
                    payload = record.get('payload', {})
                    if record.get('type') == 'response_item' and payload.get('type') == 'message' and payload.get('role') in ('user', 'assistant'):
                        if payload.get('role') == 'assistant' and payload.get('phase') not in (None, 'final_answer'):
                            continue
                        text = '\n'.join(c.get('text', '') for c in payload.get('content', []) if c.get('type') in ('input_text', 'output_text', 'text'))
                        # Do not forward injected system context / tool specifications.
                        if payload.get('role') == 'user' and '## My request:' in text:
                            text = text.split('## My request:')[-1]
                        if text.strip() and not text.lstrip().startswith(('<environment_context>', '# AGENTS.md', '<permissions instructions>')):
                            if len(text) > 5000:
                                gaps.append(path.name + '长消息截取5000字')
                            thread['messages'].append({'time': stamp.astimezone(start.tzinfo).isoformat(), 'role': payload['role'], 'text': redact(text[:5000])})
                except (ValueError, TypeError, KeyError):
                    continue
        if thread['messages']:
            if len(thread['messages']) > 100:
                gaps.append(path.name + '仅保留最近100条用户及助手消息')
            thread['messages'] = thread['messages'][-100:]
            results.append(thread)
    return {'threads': results, 'coverage': '本机保存的统计期内用户消息与助手回复；不读取推理、凭据文件或原始工具输出。助手自报完成不等于已验收。', 'gaps': gaps}
