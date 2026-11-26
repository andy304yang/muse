"""Small, explicitly approved file deliveries over the paired task transport."""
import asyncio
import base64
import hashlib
import os
import stat
import uuid
from pathlib import Path

MAX_BYTES = 1024 * 1024
CHUNK_BYTES = 12 * 1024


def read_snapshot(file_path):
    path = Path(file_path).expanduser().resolve(strict=True)
    # Never block on devices/FIFOs; bound reads even if the file grows.
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError('仅支持不超过 1 MB 的普通文件。')
        data = stream.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError('文件超过 1 MB。')
    return path, data


async def deliver_file(owner, file_path):
    try:
        path = Path(file_path).expanduser().resolve(strict=True)
        from core.settings import get_restricted_paths
        for restricted in get_restricted_paths():
            root = Path(restricted).expanduser().resolve()
            if path == root or root in path.parents:
                raise ValueError('该文件位于受限目录，不能传送。')
        path, data = await asyncio.to_thread(read_snapshot, str(path))
        digest = hashlib.sha256(data).hexdigest()
        approved = await owner._await_user_confirmation(
            'send_file_to_phone', {'command': f'{path}\n{len(data)} bytes\nSHA-256: {digest}'},
            '将此文件发送到当前配对手机', f'找到 {path.name}，是否发送到这部手机？')
        if approved is not True:
            return {'status': 'rejected', 'message': '未获确认，未发送文件。'}
        artifact_id = str(uuid.uuid4())
        encoded = base64.b64encode(data).decode('ascii')
        chunks = [encoded[i:i + CHUNK_BYTES * 4 // 3] for i in range(0, len(encoded), CHUNK_BYTES * 4 // 3)] or ['']
        meta = {'artifact_id': artifact_id, 'name': path.name, 'size': len(data), 'sha256': digest, 'total': len(chunks)}
        future = asyncio.get_running_loop().create_future()
        messages = [{**meta, 'index': index, 'data': chunk} for index, chunk in enumerate(chunks)]
        owner._artifact_transfers[artifact_id] = (future, messages)
        try:
            for message in messages:
                owner._send_or_queue('agent_artifact', message)
                await asyncio.sleep(0)
            received = await owner.control_lease.wait_for(future, timeout=60)
            if not received:
                return {'status': 'error', 'message': '手机未能保存文件，请重试。'}
            return {'status': 'success', **meta, 'message': '手机已保存文件，并回传接收确认。'}
        except asyncio.TimeoutError:
            return {'status': 'error', 'message': '未收到手机保存回执，不能确认已送达。请检查手机连接。'}
        finally:
            owner._artifact_transfers.pop(artifact_id, None)
    except (OSError, ValueError) as exc:
        return {'status': 'error', 'message': str(exc)}
