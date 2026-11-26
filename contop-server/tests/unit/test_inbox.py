import json
import sqlite3
from types import SimpleNamespace
from unittest.mock import MagicMock
import pytest
from core import inbox
from core.mobile_inbox import handle_inbox

@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path))
    monkeypatch.setattr('core.settings.get_deepseek_api_key', lambda: 'private-key')
    monkeypatch.setattr('core.settings.get_openai_api_key', lambda: '')


def test_task_results_persist_redact_and_never_claim_verified_success(tmp_path):
    task = inbox.TaskMessages('检查 private-key')
    assert inbox.listing(inbox.ListInput())['messages'] == []
    task.observe('agent_human_help', {'reason': '需要扫码 private-key'})
    first = inbox.listing(inbox.ListInput())
    assert first['messages'][0]['status'] == 'waiting_for_user'
    inbox.mark_read(inbox.ReadInput(ids=[task.id]))
    task.observe('agent_result', {'answer': '## 汇报\n' + '内容' * 500})
    task.finish()
    state = inbox.listing(inbox.ListInput())
    assert state['unread_count'] == 1
    assert len(state['messages']) == 1
    assert state['messages'][0]['status'] == 'returned'
    assert 'private-key' not in json.dumps(state)
    assert len(state['messages'][0]['body']) == 300
    assert len(inbox.detail(inbox.DetailInput(id=task.id))['message']['body']) > 300
    assert (tmp_path / 'inbox.sqlite3').stat().st_mode & 0o777 == 0o600


def test_retry_import_keeps_read_state_and_syncs_schedule_badge(tmp_path):
    path = tmp_path / 'scheduled-tasks.sqlite3'
    with sqlite3.connect(path) as db:
        db.execute('CREATE TABLE schedule_runs(id TEXT,name TEXT,status TEXT,answer TEXT,detail TEXT,finished_at REAL,started_at REAL,created_at REAL,seen_at REAL)')
        db.execute("INSERT INTO schedule_runs VALUES ('run1','邮件汇报','returned','正文','待核验',50,20,10,NULL)")
    state = inbox.listing(inbox.ListInput())
    assert state['unread_count'] == 1
    inbox.mark_read(inbox.ReadInput(ids=['schedule-run1']))
    for _ in range(3):
        assert inbox.listing(inbox.ListInput())['unread_count'] == 0
    with sqlite3.connect(path) as db:
        assert db.execute('SELECT seen_at FROM schedule_runs').fetchone()[0] is not None
    with sqlite3.connect(path) as db:
        db.execute("UPDATE schedule_runs SET status='needs_review', seen_at=NULL, finished_at=60")
    assert inbox.listing(inbox.ListInput())['unread_count'] == 1


def test_pagination_equal_timestamps_and_bulk_read_does_not_consume_new_messages():
    for i in range(5):
        inbox.put(str(i), '任务', 'body', 'chat', 'returned', 100)
    first = inbox.listing(inbox.ListInput(limit=2))
    second = inbox.listing(inbox.ListInput(limit=2, before=first['next']))
    assert len({m['id'] for m in first['messages'] + second['messages']}) == 4
    inbox.put('new', '新消息', '', 'chat', 'needs_review', first['as_of'] + 1)
    inbox.mark_read(inbox.ReadInput(through=first['as_of']))
    assert inbox.listing(inbox.ListInput())['unread_count'] == 1


def test_failure_restart_and_environment_isolation(tmp_path, monkeypatch):
    task = inbox.TaskMessages('task')
    task.observe('agent_progress', {'status': 'failed'})
    task.observe('agent_result', {'answer': '部分返回'})
    task.finish()
    running = inbox.TaskMessages('另一个任务')
    inbox.recover()
    values = {m['id']: m for m in inbox.listing(inbox.ListInput())['messages']}
    assert values[task.id]['status'] == 'needs_review'
    assert values[running.id]['status'] == 'interrupted'
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path / 'other'))
    assert inbox.listing(inbox.ListInput())['messages'] == []


def test_phone_only_allows_permanent_session_and_fixed_actions():
    peer = SimpleNamespace(connection_type='temporary', _closed=False, _offline=False, send_message=MagicMock())
    handle_inbox(peer, {'request_id': 'id', 'action': 'list'})
    peer.send_message.assert_not_called()
    peer.connection_type = 'permanent'
    inbox.put('1', '任务', 'result', 'chat', 'returned')
    handle_inbox(peer, {'request_id': 'id', 'action': 'list'})
    result = json.loads(''.join(c.args[1]['data'] for c in peer.send_message.call_args_list))
    assert result['messages'][0]['id'] == '1'
    peer.send_message.reset_mock()
    handle_inbox(peer, {'request_id': 'id2', 'action': 'arbitrary-path'})
    assert 'error' in json.loads(peer.send_message.call_args.args[1]['data'])


def test_local_workflow_failure_is_imported_and_resolution_clears_unread(tmp_path):
    with sqlite3.connect(tmp_path / 'work-skills.sqlite3') as db:
        db.execute('CREATE TABLE skills(id TEXT,spec TEXT)')
        db.execute('CREATE TABLE runs(id TEXT,skill_id TEXT,status TEXT,created_at REAL,body TEXT,error TEXT)')
        db.execute("INSERT INTO skills VALUES ('daily','{\"name\":\"日报\"}')")
        db.execute("INSERT INTO runs VALUES ('w1','daily','delivery_pending',100,'报告','投递失败')")
    state = inbox.listing(inbox.ListInput())
    assert state['messages'][0]['source'] == 'workflow'
    assert state['messages'][0]['status'] == 'needs_review'
    with sqlite3.connect(tmp_path / 'work-skills.sqlite3') as db:
        db.execute("UPDATE runs SET status='delivered'")
    assert inbox.listing(inbox.ListInput())['unread_count'] == 0

@pytest.mark.parametrize('outcome, expected', [('waiting_for_user','waiting_for_user'), ('blocked','needs_review'), ('completed','returned')])
def test_explicit_task_outcome_is_preserved(outcome, expected):
    task = inbox.TaskMessages('完整目标')
    task.observe('agent_result', {'answer': '结果或待补充问题', 'task_status': outcome})
    task.finish()
    assert inbox.detail(inbox.DetailInput(id=task.id))['message']['status'] == expected

def test_verified_recovery_can_finish_after_an_intermediate_error():
    task = inbox.TaskMessages('恢复后完成')
    task.observe('agent_progress', {'status': 'failed'})
    task.observe('agent_result', {'answer': '换用有效控件后已核验完成', 'task_status': 'completed'})
    task.finish()
    assert inbox.detail(inbox.DetailInput(id=task.id))['message']['status'] == 'returned'
