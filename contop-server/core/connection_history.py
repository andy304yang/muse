"""Persist check results only; restored history never asserts a live login."""
import hashlib
import json
import math
import os
import tempfile

from core.paths import data_dir

LABELS = {"connected": "已确认登录", "needs_user": "需要登录或验证",
          "unknown": "未能确认登录", "waiting_scan": "等待扫码"}


def history_path(profile, service, url, mode):
    key = json.dumps([profile, service, url, mode], ensure_ascii=False)
    return data_dir() / "connection-status" / (hashlib.sha256(key.encode()).hexdigest() + ".json")


def valid(record):
    if not isinstance(record, dict) or not isinstance(record.get("state"), str) or record["state"] not in LABELS:
        return False
    stamp = record.get("checked_at")
    return type(stamp) in (float, int) and math.isfinite(stamp) and stamp > 0


def restore(path):
    try:
        record = json.loads(path.read_text())
        if not valid(record):
            return None
    except (OSError, ValueError):
        return None
    return {"state": "pending_verification", "previous_state": record["state"],
            "checked_at": record["checked_at"],
            "message": f"待验证 · 上次检查：{LABELS[record['state']]}。请打开对应网站后点击检查登录，确认当前状态。"}


def save(path, record):
    if not valid(record):
        return False
    tmp = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        fd, tmp = tempfile.mkstemp(prefix=".status-", dir=path.parent)
        with os.fdopen(fd, "w") as f:
            json.dump({"state": record["state"], "checked_at": record["checked_at"]}, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        return True
    except OSError:
        return False
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)
