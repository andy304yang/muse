"""Private, persistent reports delivered by the account's trusted local worker."""
import os
import sqlite3
import time
from contextlib import contextmanager
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, ConfigDict
from core.paths import data_dir

router = APIRouter(prefix='/api/reports')

class ReportInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: str = Field(pattern=r'^[a-zA-Z0-9_-]{1,100}$')
    title: str = Field(min_length=1, max_length=150)
    body: str = Field(min_length=1, max_length=16000)


@contextmanager
def database():
    path = data_dir() / 'daily-reports.sqlite3'
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    os.close(fd)
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute('CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL, created_at REAL NOT NULL)')
    try:
        with db:
            yield db
    finally:
        db.close()


def recent_reports():
    with database() as db:
        return [dict(row) for row in db.execute('SELECT * FROM reports ORDER BY created_at DESC, id DESC LIMIT 7')]


@router.post('')
def deliver(report: ReportInput):
    if not report.title.strip() or not report.body.strip():
        raise HTTPException(422, 'Empty report')
    with database() as db:
        prior = db.execute('SELECT title, body FROM reports WHERE id=?', (report.id,)).fetchone()
        if prior:
            if prior['title'] != report.title or prior['body'] != report.body:
                raise HTTPException(409, 'Report id already exists with different content')
            return {'ok': True, 'id': report.id, 'duplicate': True}
        db.execute('INSERT INTO reports VALUES (?, ?, ?, ?)', (report.id, report.title, report.body, time.time()))
    return {'ok': True, 'id': report.id, 'duplicate': False}
