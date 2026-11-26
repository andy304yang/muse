async def connect_qq_mail(action: str = "open", observation_id: str = "", state: str = "", evidence_ids: str = "") -> dict:
    """Open/observe QQ Mail, then report the Agent's login assessment.

    Args:
        action: open or check returns sanitized page evidence; report saves assessment.
        observation_id: Exact ID returned by the latest open/check, required for report.
        state: For report: connected, needs_user, or unknown. Never infer from opening alone.
        evidence_ids: Comma-separated control IDs from that observation, e.g. 1,3.
    """
    from core.connections import browser
    return await browser.run("qq-mail", action, observation_id, state, evidence_ids)
