"""Check transport readiness only; this does not establish model inference health."""
import httpx


async def mac_subscription_ready(base_url: str) -> bool:
    try:
        async with httpx.AsyncClient(timeout=3, trust_env=False) as client:
            response = await client.get(base_url.rstrip("/").removesuffix("/v1") + "/health")
            response.raise_for_status()
            return response.json().get("session_active") is True
    except (httpx.HTTPError, ValueError, AttributeError):
        return False
