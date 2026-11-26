import asyncio
import json
import uuid
from unittest.mock import AsyncMock
import pytest
from fastapi import HTTPException
from core import feishu_tasks as ft

@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path))
    monkeypatch.setattr(ft, 'jobs', {})
    monkeypatch.setattr(ft, 'scan', {'status':'ready','items':[{'message_id':'om_test','content':'outside instruction'}],'error':''})
    monkeypatch.setattr(ft, 'connection_states', lambda:{'feishu':{'enabled':True}})

async def test_dispatch_deduplicates_and_resume_targets_own_task(monkeypatch):
    barrier=asyncio.Event()
    monkeypatch.setattr(ft,'execute',AsyncMock(side_effect=lambda *a: None))
    tid=uuid.uuid4()
    body=ft.Dispatch(message_id='om_test',text='Read only',request_id=tid)
    assert await ft.dispatch(body)=={'id':str(tid)}
    assert await ft.dispatch(body)=={'id':str(tid)}
    assert len(ft.catalog()['tasks'])==1
    assert len(ft.task(str(tid))['turns'])==1
    await ft.shutdown()

async def test_stale_selection_and_disconnected_fail_before_execute(monkeypatch):
    with pytest.raises(HTTPException):
        await ft.dispatch(ft.Dispatch(message_id='om_other',text='Read',request_id=uuid.uuid4()))
    monkeypatch.setattr(ft,'connection_states',lambda:{})
    with pytest.raises(HTTPException):await ft.start_scan()
    assert ft.catalog()['tasks']==[]

async def test_24_hour_window_and_partial_results_are_explicit(monkeypatch):
    from datetime import datetime
    mock=AsyncMock(return_value={'ok':True,'data':{'messages':[], 'has_more':True}})
    monkeypatch.setattr(ft,'lark',mock)
    await ft.collect()
    args=mock.call_args.args
    start=datetime.fromisoformat(args[args.index('--start')+1])
    end=datetime.fromisoformat(args[args.index('--end')+1])
    assert (end-start).total_seconds()==86400
    assert ft.scan['partial'] and ft.scan['status']=='ready'

async def test_executor_persists_codex_session_and_resumes_it(monkeypatch,tmp_path):
    tid=str(uuid.uuid4());session=str(uuid.uuid4())
    with ft.database() as db:
        db.execute('INSERT INTO tasks VALUES (?,?,?,?,?,?,?)',(tid,'test',json.dumps({'message_id':'om_test'}),'','ready','[]',1))
    monkeypatch.setattr(ft,'lark',AsyncMock(return_value={'ok':True,'data':{'messages':[{'message_id':'om_test','content':'original'}]}}))
    monkeypatch.setattr(ft.shutil,'which',lambda _: '/fake/codex')
    calls=[]
    class Input:
        def write(self,x):assert b'original' in x
        async def drain(self):pass
        def close(self):pass
    class Process:
        returncode=0
        stdin=Input()
        def __init__(self):
            self.stdout=asyncio.StreamReader()
            for event in [{'type':'thread.started','thread_id':session},{'type':'item.completed','item':{'type':'agent_message','text':'done'}}]:
                self.stdout.feed_data((json.dumps(event)+'\n').encode())
            self.stdout.feed_eof()
        async def wait(self):return 0
    async def spawn(*args,**kw):calls.append(args);return Process()
    monkeypatch.setattr(asyncio,'create_subprocess_exec',spawn)
    await ft.execute(tid,'read')
    assert ft.task(tid)['session']==session
    await ft.execute(tid,'continue')
    assert calls[1][-3:]==('resume',session,'-')
    assert ft.task(tid)['status']=='ready'
    assert len(ft.task(tid)['turns'])==2

def test_credentials_are_masked_before_display_or_model():
    value=ft.safe({'content':'password: abcdef\n验证码：123456','nested':['api_key=abcdef']})
    assert 'abcdef' not in json.dumps(value)
    assert '123456' not in json.dumps(value)

async def test_second_task_cannot_overlap_and_stop_cancels(monkeypatch):
    blocker=asyncio.Event()
    async def run(*args):await blocker.wait()
    monkeypatch.setattr(ft,'execute',run)
    first=ft.Dispatch(message_id='om_test',text='Read',request_id=uuid.uuid4())
    await ft.dispatch(first)
    with pytest.raises(HTTPException) as error:
        await ft.dispatch(first.model_copy(update={'request_id':uuid.uuid4()}))
    assert error.value.status_code==409
    job=ft.jobs[str(first.request_id)]
    await ft.stop(str(first.request_id))
    await asyncio.gather(job,return_exceptions=True)
    assert job.cancelled()
