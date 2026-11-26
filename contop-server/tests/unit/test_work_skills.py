import asyncio
from datetime import datetime, timezone, timedelta
from unittest.mock import AsyncMock
import json
import pytest
from fastapi import HTTPException
from core import work_skills as skills
from core.work_sources import codex_messages

@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path / 'data'))
    monkeypatch.delenv('JERRY_CLOUD_WORKER', raising=False)


def test_missing_dependencies_prevent_schedule_and_disconnect_preserves_skills():
    spec = skills.SkillSpec(**{**skills.TEMPLATE, 'enabled': True})
    with pytest.raises(HTTPException): skills.save(spec)
    skills.save(spec.model_copy(update={'enabled': False}))
    assert skills.catalog()['skills'][0]['connections'] == ['feishu', 'codex']


async def test_failed_identity_does_not_create_connected_state(monkeypatch):
    monkeypatch.setattr(skills, 'feishu_identity', AsyncMock(side_effect=ValueError('expired')))
    with pytest.raises(HTTPException):
        await skills.connect('feishu', skills.ConnectionToggle(enabled=True))
    assert not skills.connection_states()


async def test_run_preflight_never_calls_model_without_connections():
    skills.save(skills.SkillSpec(**skills.TEMPLATE))
    with pytest.raises(HTTPException): await skills.start_run(skills.TEMPLATE['id'])
    assert skills.catalog()['runs'] == []


def test_codex_reader_filters_date_and_excludes_reasoning_and_tools(tmp_path, monkeypatch):
    monkeypatch.setenv('CODEX_HOME', str(tmp_path/'codex'))
    folder=tmp_path/'codex/sessions';folder.mkdir(parents=True)
    now=datetime.now(timezone.utc); start=now-timedelta(hours=1)
    records=[]
    for role, content, stamp in [('user','今天做看板',now),('assistant','已实现待验收',now),('system','SECRET',now),('user','昨天',now-timedelta(days=1))]:
        records.append({'timestamp':stamp.isoformat(),'type':'response_item','payload':{'type':'message','role':role,'content':[{'type':'input_text','text':content}]}})
    records.append({'timestamp':now.isoformat(),'type':'response_item','payload':{'type':'reasoning','summary':'SECRET'}})
    (folder/'test.jsonl').write_text('\n'.join(json.dumps(x) for x in records))
    output=codex_messages(start, now+timedelta(seconds=1))
    text=json.dumps(output,ensure_ascii=False)
    assert '今天做看板' in text and '待验收' in text
    assert 'SECRET' not in text and '昨天' not in text


async def test_delivery_failure_retains_generated_report_for_retry(monkeypatch):
    import sys
    from types import SimpleNamespace
    monkeypatch.setattr(skills, 'codex_messages', lambda *args:{'threads':[]})
    monkeypatch.setattr(skills.settings,'get_deepseek_api_key',lambda:'test')
    fake=SimpleNamespace(acompletion=AsyncMock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps({'done':[],'pending':[],'uncertain':[]})))])))
    monkeypatch.setitem(sys.modules,'litellm',fake)
    monkeypatch.setattr(skills,'publish',AsyncMock(side_effect=ValueError('暂不可用')))
    spec={**skills.TEMPLATE,'connections':['codex']}
    skills.save(skills.SkillSpec(**spec))
    with skills.database() as db: db.execute("INSERT INTO runs (id,skill_id,status,created_at) VALUES ('one',?,'running',1)",(spec['id'],))
    await skills.execute(spec,'one')
    row=skills.catalog()['runs'][0]
    assert row['status']=='delivery_pending' and '本次未发现' in row['body']
    monkeypatch.setattr(skills,'publish',AsyncMock())
    await skills.redeliver('one')
    assert skills.catalog()['runs'][0]['status']=='delivered'
    assert fake.acompletion.await_count==1


async def test_feishu_search_uses_whole_second_timestamps(monkeypatch):
    from core import work_sources
    fake=AsyncMock(return_value={'data':{'messages':[],'has_more':False}})
    monkeypatch.setattr(work_sources,'feishu_identity',AsyncMock(return_value={'id':'ou_me','name':'Me'}))
    monkeypatch.setattr(work_sources,'lark',fake)
    end=datetime.now(timezone.utc)
    await work_sources.feishu_messages(end-timedelta(hours=1),end)
    for call in fake.call_args_list:
        value=call.args[call.args.index('--end')+1]
        assert '.' not in value


async def test_scheduled_identity_runs_once_and_selected_dependencies_only(monkeypatch):
    spec={**skills.TEMPLATE,'connections':['codex'],'enabled':True}
    with skills.database() as db:
        db.execute("INSERT INTO connections VALUES ('codex',1,'local')")
    skills.save(skills.SkillSpec(**spec))
    monkeypatch.setattr(skills.settings,'get_deepseek_api_key',lambda:'test')
    execute=AsyncMock()
    monkeypatch.setattr(skills,'execute',execute)
    first=await skills.start_run(spec['id'],'daily-work-review-20261027')
    await skills._jobs[first['id']]
    second=await skills.start_run(spec['id'],'daily-work-review-20261027')
    assert second['duplicate'] is True
    assert execute.await_count == 1


def test_report_formatter_deduplicates_titles_and_does_not_render_extra_sections():
    n=datetime.now(timezone.utc)
    item={'title':'一个任务','evidence':'群内交办','next':'处理','priority':1,'deadline':'未明确'}
    output=skills.format_report({'pending':[item,item],'uncertain':[],'done':[],'old_completed':['不应出现']},{},n,n)
    assert output.count('**一个任务**')==1
    assert '不应出现' not in output


def test_canvas_round_trip_and_legacy_compatibility():
    assert skills.SkillSpec(**skills.TEMPLATE).canvas == {}
    edited = skills.SkillSpec(**{**skills.TEMPLATE, 'canvas': {'summary': {'x': 412, 'y': 210}}})
    skills.save(edited)
    stored = skills.get_spec(edited.id)
    assert stored['canvas']['summary'] == {'x': 412, 'y': 210}
    assert stored['instructions'] == skills.TEMPLATE['instructions']
    assert stored['connections'] == skills.TEMPLATE['connections']


@pytest.mark.parametrize('layout', [
    {'unsupported': {'x': 0, 'y': 0}},
    {'summary': {'x': float('nan'), 'y': 0}},
    {'summary': {'x': -1, 'y': 0}},
    {'summary': {'x': 0, 'y': 999999}},
])
def test_canvas_rejects_invalid_layout(layout):
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        skills.SkillSpec(**{**skills.TEMPLATE, 'canvas': layout})


def test_custom_steps_roundtrip_preserves_original_text():
    original = skills.TEMPLATE['instructions']
    spec = skills.SkillSpec(**{**skills.TEMPLATE, 'steps': [
        {'id': 'step-one', 'name': '提取', 'description': '保留原始来源'},
        {'id': 'step-two', 'name': '核对', 'description': '核对上一步结果'},
    ], 'canvas': {'step-one': {'x': 1200, 'y': 100}}})
    skills.save(spec)
    stored = skills.get_spec(spec.id)
    assert stored['instructions'] == original
    assert [s['id'] for s in stored['steps']] == ['step-one', 'step-two']
    assert stored['canvas']['step-one']['x'] == 1200


async def test_processing_steps_pass_output_forward_and_stop_on_failure(monkeypatch):
    import sys
    from types import SimpleNamespace
    def response(text):
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content=text))])
    complete = AsyncMock(side_effect=[response('first evidence'), response('second evidence')])
    monkeypatch.setitem(sys.modules, 'litellm', SimpleNamespace(acompletion=complete))
    monkeypatch.setattr(skills.settings, 'get_deepseek_api_key', lambda:'test')
    spec = {**skills.TEMPLATE, 'steps': [
        {'id':'step-one', 'name':'提取', 'description':'提取资料'},
        {'id':'step-two', 'name':'核对', 'description':'核对资料'}]}
    result = await skills.process_steps(spec, 'source data')
    assert [s['result'] for s in result] == ['first evidence','second evidence']
    second = json.loads(complete.call_args_list[1].kwargs['messages'][1]['content'])
    assert second['上游结果'][0]['result'] == 'first evidence'
    assert second['全局要求'] == spec['instructions']
    complete.reset_mock(side_effect=True)
    complete.side_effect = [response('')]
    with pytest.raises(ValueError, match='已停止'):
        await skills.process_steps(spec, 'source data')
    assert complete.await_count == 1
