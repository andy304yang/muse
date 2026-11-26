from datetime import datetime
from unittest.mock import AsyncMock
import pytest
from core import work_skills as w


def test_previous_week_crosses_year_and_excludes_current_monday():
    now = datetime(2027, 1, 4, 10, tzinfo=w.TZ)
    start, end = w.report_window(w.WEEKLY_TEMPLATE, now)
    assert start.isoformat() == '2026-12-28T00:00:00+08:00'
    assert end.isoformat() == '2027-01-04T00:00:00+08:00'
    assert w.SkillSpec(**w.TEMPLATE).frequency == 'daily'


@pytest.mark.asyncio
async def test_weekly_scheduler_only_on_chosen_day_after_ten(monkeypatch):
    class Clock(datetime):
        current = datetime(2026, 11, 9, 9, 59, tzinfo=w.TZ)
        @classmethod
        def now(cls, tz=None): return cls.current
    monkeypatch.setattr(w, 'datetime', Clock)
    monkeypatch.setattr(w, 'catalog', lambda: {'skills': [{**w.WEEKLY_TEMPLATE, 'enabled': True}]})
    run = AsyncMock()
    monkeypatch.setattr(w, 'start_run', run)
    await w.tick()
    run.assert_not_awaited()
    Clock.current = datetime(2026, 11, 9, 10, tzinfo=w.TZ)
    await w.tick()
    run.assert_awaited_once_with('weekly-work-review', 'weekly-work-review-20261109')
    Clock.current = datetime(2026, 11, 10, 10, tzinfo=w.TZ)
    await w.tick()
    assert run.await_count == 1


def test_subscription_summary_uses_selected_provider(monkeypatch):
    monkeypatch.setattr(w.settings, 'get_agent_model_config', lambda: {'provider':'codex', 'model':'openai/test', 'api_key':'cli-subscription', 'base_url':'http://127.0.0.1:3458/v1'})
    monkeypatch.setattr(w.settings, 'get_deepseek_api_key', lambda: pytest.fail('must not require DeepSeek'))
    assert w.model_options()['api_base'] == 'http://127.0.0.1:3458/v1'

@pytest.mark.asyncio
async def test_weekly_batches_preserve_every_message_and_source(monkeypatch):
    import sys,json
    from types import SimpleNamespace
    completion=AsyncMock(return_value=SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='证据摘要'),finish_reason='stop')]))
    monkeypatch.setitem(sys.modules,'litellm',SimpleNamespace(acompletion=completion))
    monkeypatch.setattr(w,'model_options',lambda:{})
    evidence={'start':'2026-11-02','end':'2026-11-09','codex':{'threads':[{'thread_id':'thread-one','messages':[{'text':str(i)+'x'*10000} for i in range(7)]}], 'gaps':['部分记录']}}
    result=json.loads(await w.weekly_content(evidence))
    assert result['batch_count']==2
    all_input='\n'.join(c.kwargs['messages'][1]['content'] for c in completion.await_args_list)
    for i in range(7): assert str(i)+'x'*10000 in all_input
    assert 'thread-one' in all_input
    assert result['coverage']['codex']['gaps']==['部分记录']
