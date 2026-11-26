"""Account-scoped durable task inbox. Exposed only through authenticated transports."""
import logging
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, ConfigDict
from core.paths import data_dir

router = APIRouter(prefix='/api/inbox')
log = logging.getLogger(__name__)
LABELS = {'returned': '已返回结果', 'needs_review': '需要检查', 'waiting_for_user': '需要处理',
          'interrupted': '执行中断', 'cancelled': '已停止'}


def clean(value, limit=16000):
    from core import settings
    text = str(value or '')
    for key in (settings.get_deepseek_api_key(), settings.get_openai_api_key()):
        if key:
            text = text.replace(key, '[redacted]')
    return text[:limit]


@contextmanager
def database():
    path = data_dir() / 'inbox.sqlite3'
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    db = sqlite3.connect(path, timeout=5)
    db.row_factory = sqlite3.Row
    try:
        with db:
            db.execute("""CREATE TABLE IF NOT EXISTS messages (
              id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
              source TEXT NOT NULL, status TEXT NOT NULL, created_at REAL NOT NULL, seen_at REAL)""")
            yield db
    finally:
        db.close()


def _put(db, identity, title, body, source, status, created_at=None, seen_at=None):
    db.execute('''INSERT INTO messages VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, body=excluded.body, status=excluded.status,
      created_at=excluded.created_at,
      seen_at=CASE WHEN messages.status != excluded.status THEN excluded.seen_at
                   ELSE COALESCE(messages.seen_at, excluded.seen_at) END
      WHERE messages.title!=excluded.title OR messages.body!=excluded.body
        OR messages.status!=excluded.status OR messages.created_at!=excluded.created_at
        OR (messages.seen_at IS NULL AND excluded.seen_at IS NOT NULL)''',
      (identity, clean(title, 150), clean(body), source, status, created_at or time.time(), seen_at))


def put(*args, **kwargs):
    with database() as db:
        _put(db, *args, **kwargs)


def sync_history():
    # Read existing sources without creating, changing or re-running any tasks.
    path = data_dir() / 'scheduled-tasks.sqlite3'
    if path.exists():
        with sqlite3.connect(f'{path.as_uri()}?mode=ro', uri=True) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("SELECT * FROM schedule_runs WHERE finished_at IS NOT NULL OR status='waiting_for_user'").fetchall()
        with database() as inbox:
            for row in rows:
                body = '\n\n'.join(part for part in (row['answer'], row['detail']) if part)
                _put(inbox, 'schedule-' + row['id'], row['name'], body, 'schedule', row['status'],
                    row['finished_at'] or row['started_at'] or row['created_at'], row['seen_at'])
    path = data_dir() / 'daily-reports.sqlite3'
    if path.exists():
        with sqlite3.connect(f'{path.as_uri()}?mode=ro', uri=True) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute('SELECT * FROM reports').fetchall()
        with database() as inbox:
            for row in rows:
                _put(inbox, 'report-' + row['id'], row['title'], row['body'], 'report', 'returned', row['created_at'])

    path = data_dir() / 'work-skills.sqlite3'
    if path.exists():
        import json
        with sqlite3.connect(f'{path.as_uri()}?mode=ro', uri=True) as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("SELECT runs.*,skills.spec FROM runs LEFT JOIN skills ON runs.skill_id=skills.id WHERE status!='running'").fetchall()
        with database() as inbox:
            for row in rows:
                # Delivered reports already appear from the cloud report feed. Keep
                # local failures, and hide a resolved delivery failure on next sync.
                if row['status'] == 'delivered':
                    inbox.execute("UPDATE messages SET status='returned',seen_at=COALESCE(seen_at,?) WHERE id=?", (time.time(), 'workflow-'+row['id']))
                    continue
                name = json.loads(row['spec']).get('name', row['skill_id']) if row['spec'] else row['skill_id']
                body = '\n\n'.join(x for x in (row['body'], row['error']) if x)
                _put(inbox, 'workflow-'+row['id'], name, body, 'workflow',
                     'interrupted' if row['status']=='interrupted' else 'needs_review', row['created_at'])


class ListInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    before: tuple[float, str] | None = None
    limit: int = Field(default=50, ge=1, le=100)


class ReadInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    ids: list[str] = Field(default_factory=list, max_length=100)
    through: float | None = Field(default=None, ge=0)


@router.post('/list')
def listing(query: ListInput):
    sync_history()
    clauses, args = ["status != 'running'"], []
    if query.before:
        clauses.append('(created_at,id) < (?,?)')
        args.extend(query.before)
    with database() as db:
        rows = [dict(r) for r in db.execute('SELECT * FROM messages WHERE ' + ' AND '.join(clauses)
                + ' ORDER BY created_at DESC,id DESC LIMIT ?', (*args, query.limit + 1))]
        unread = db.execute("SELECT count(*) FROM messages WHERE status!='running' AND seen_at IS NULL").fetchone()[0]
    for row in rows:
        row['body'] = row['body'][:300]
    has_more = len(rows) > query.limit
    rows = rows[:query.limit]
    return {'ok': True, 'messages': rows, 'unread_count': unread, 'as_of': time.time(),
            'next': [rows[-1]['created_at'], rows[-1]['id']] if has_more else None}


@router.post('/read')
def mark_read(query: ReadInput):
    sync_history()
    now = time.time()
    with database() as db:
        if query.through is not None:
            db.execute("UPDATE messages SET seen_at=? WHERE status!='running' AND created_at<=? AND seen_at IS NULL", (now, min(query.through, now)))
        if query.ids:
            db.executemany('UPDATE messages SET seen_at=COALESCE(seen_at,?) WHERE id=?', [(now, x) for x in query.ids])
        seen_runs = [(r['seen_at'], r['id'].removeprefix('schedule-')) for r in db.execute("SELECT id,seen_at FROM messages WHERE source='schedule' AND seen_at IS NOT NULL")]
    path = data_dir() / 'scheduled-tasks.sqlite3'
    if seen_runs and path.exists():
        with sqlite3.connect(path) as db:
            db.executemany('UPDATE schedule_runs SET seen_at=COALESCE(seen_at,?) WHERE id=?', seen_runs)
    return {'ok': True}


def recover():
    with database() as db:
        db.execute("UPDATE messages SET status='interrupted', body='服务重启，任务未确认完成。请查看原任务后再决定是否重试。', created_at=?, seen_at=NULL WHERE source='chat' AND status IN ('running','waiting_for_user')", (time.time(),))


class TaskMessages:
    """Capture task events once, independently of whether a UI is connected."""
    def __init__(self, title):
        self.id = 'chat-' + uuid.uuid4().hex
        self.title = clean(title, 100) or '电脑任务'
        self.failed = False
        self.task_status = None
        self.answer = ''
        self.write('running', '')

    def write(self, status, body):
        try:
            put(self.id, self.title, body, 'chat', status)
        except Exception:
            log.warning('Could not persist task inbox event')

    def observe(self, kind, payload):
        if kind == 'agent_progress' and payload.get('status') == 'failed':
            self.failed = True
        elif kind == 'agent_result':
            self.answer = str(payload.get('answer') or '')
            self.task_status = payload.get('task_status')
            if payload.get('error_code'):
                self.failed = True
        elif kind in ('agent_human_help', 'agent_confirmation_request'):
            self.write('waiting_for_user', payload.get('reason') or payload.get('message') or payload.get('command') or '请前往原任务处理，阅读消息不会执行确认。')

    def finish(self, status=None):
        status = status or {'completed': 'returned', 'waiting_for_user': 'waiting_for_user', 'blocked': 'needs_review'}.get(self.task_status)
        status = status or ('needs_review' if self.failed or not self.answer else 'returned')
        self.write(status, self.answer or {'cancelled': '任务已停止，已发出的操作可能生效。',
                    'needs_review': '任务未返回结果，请查看原任务。'}.get(status, '任务执行异常，请查看原任务。'))


class DetailInput(BaseModel):
    id: str = Field(min_length=1, max_length=200)


@router.post('/detail')
def detail(query: DetailInput):
    with database() as db:
        row = db.execute("SELECT * FROM messages WHERE id=? AND status!='running'", (query.id,)).fetchone()
    if row is None:
        raise HTTPException(404, '消息不存在')
    return {'ok': True, 'message': dict(row)}
