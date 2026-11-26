import pytest
from fastapi import HTTPException
from core.daily_reports import ReportInput, deliver, recent_reports


def test_delivery_persists_and_retries_do_not_duplicate(tmp_path, monkeypatch):
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path))
    report = ReportInput(id='feishu-20261027', title='今日待办', body='核对后的真实事项')
    assert deliver(report)['duplicate'] is False
    assert deliver(report)['duplicate'] is True
    assert recent_reports()[0]['body'] == report.body
    assert len(recent_reports()) == 1
    with pytest.raises(HTTPException) as error:
        deliver(report.model_copy(update={'body': 'different'}))
    assert error.value.status_code == 409
    assert recent_reports()[0]['body'] == report.body
    assert (tmp_path / 'daily-reports.sqlite3').stat().st_mode & 0o777 == 0o600


def test_recent_reports_bounded_and_isolated(tmp_path, monkeypatch):
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path / 'one'))
    for i in range(10):
        deliver(ReportInput(id=f'report-{i}', title='日报', body='正文'))
    assert len(recent_reports()) == 7
    monkeypatch.setenv('CONTOP_DATA_DIR', str(tmp_path / 'two'))
    assert recent_reports() == []
