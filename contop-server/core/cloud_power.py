"""Explicit cloud power API; intentionally absent from the agent tool registry."""
from urllib.parse import urlsplit, urlunsplit
import httpx
from core.windows_mcp import configuration


async def call_power(action='status', **arguments):
    url, token = configuration()
    parsed = urlsplit(url)
    url = urlunsplit((parsed.scheme, parsed.netloc, '/jerry/power', '', ''))
    # Fixed authenticated route, no RDP or model required, never retry writes.
    async with httpx.AsyncClient(timeout=12, trust_env=False) as client:
        headers = {'Authorization': 'Bearer ' + token}
        response = await (client.get(url, headers=headers) if action == 'status'
                          else client.post(url, headers=headers, json=arguments))
        response.raise_for_status()
        data = response.json()
    if not isinstance(data, dict) or data.get('ok') is not True:
        raise RuntimeError('Windows power action not confirmed')
    return data
