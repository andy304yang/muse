"""Read-only metadata for an authenticated permanent phone session.

An explicit allowlist keeps credentials, QR payloads, page evidence and local
paths out of the mobile catalog. Reading never opens a website or runs a skill.
"""
import hashlib
from urllib.parse import urlsplit, urlunsplit
from core import settings
from core.connections import SERVICES, browser
from core.custom_connections import records, public_item
from core.skill_loader import discover_skills


def connection_metadata(item: dict) -> dict:
    result = {key: item.get(key) for key in ("id", "name", "state", "message", "skill")}
    if str(item.get("id", "")).startswith("ugc-"):
        url = urlsplit(item.get("url") or "")
        address = urlunsplit((url.scheme.lower(), url.netloc.lower(), url.path.rstrip("/"), url.query, ""))
        identity = str(item.get("name", "")).strip().lower() + "\n" + address
        result["service_key"] = "custom:" + hashlib.sha256(identity.encode()).hexdigest()
    else:
        result["service_key"] = "builtin:" + str(item.get("id", ""))
    return result


def workspace_snapshot() -> dict:
    connections = [browser.state(service) for service in SERVICES]
    connections.extend(public_item(item) for item in records())
    skills = discover_skills(settings.get_skills_dir(), settings.get_enabled_skills())
    return {
        "connections": [connection_metadata(item) for item in connections[:200]],
        "skills": [{"name": skill.name, "description": skill.description[:2000], "enabled": skill.enabled}
                   for skill in skills[:200]],
    }


async def cloud_device_snapshot() -> dict:
    """Expose worker readiness only; never send credentials or loopback viewer URLs."""
    import asyncio
    from fastapi import HTTPException
    from core.cloud_gateway import configuration, forward
    base = {"name": "我的云电脑"}
    try:
        configuration()
    except HTTPException:
        return {**base, "state": "unconfigured", "message": "请先在电脑端配置此账号的云电脑。"}
    try:
        code, state = await asyncio.wait_for(forward("GET", "api/cloud-worker/status"), timeout=7)
        if code == 200 and isinstance(state, dict) and state.get("ready") is True:
            name = state.get("name")
            return {"name": name[:80] if isinstance(name, str) and name else base["name"], "state": "ready", "message": "你的云端设备已连接。"}
    except Exception:
        pass
    return {**base, "state": "unavailable", "message": "云电脑暂时无法连接，请稍后刷新。"}
