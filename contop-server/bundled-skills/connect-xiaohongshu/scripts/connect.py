async def connect_xiaohongshu(action: str = "open", observation_id: str = "", state: str = "", evidence_ids: str = "") -> dict:
    """Log in to Xiaohongshu through the installed local MCP and persist its session.

    Args:
        action: open shows a login QR in jerry助手; check verifies saved MCP login; refresh replaces QR.
        observation_id: Legacy browser mode only. Never supply for MCP mode.
        state: Legacy browser mode only. MCP reports the actual login state itself.
        evidence_ids: Legacy browser mode only. MCP mode needs no report action.
    """
    from core.connections import browser
    return await browser.run("xiaohongshu", action, observation_id, state, evidence_ids)
