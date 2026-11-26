"""Keep URL session credentials out of model messages and IPC results."""

import re

_SENSITIVE = frozenset(
    {
        "sid",
        "sessionid",
        "session_id",
        "session",
        "access_token",
        "refresh_token",
        "auth_token",
        "api_key",
        "token",
        "password",
        "secret",
        "code",
    }
)
_QUERY = re.compile(
    r"([?&](?:amp;)?(?:" + "|".join(sorted(_SENSITIVE)) + r")=)[^&#\s\"'<>]+",
    re.IGNORECASE,
)


def redact_data(value):
    if isinstance(value, str):
        return _QUERY.sub(lambda match: match[1] + "[redacted]", value)
    if isinstance(value, list):
        return [redact_data(item) for item in value]
    if isinstance(value, dict):
        return {
            key: "[redacted]" if key.lower() in _SENSITIVE else redact_data(item)
            for key, item in value.items()
        }
    return value
