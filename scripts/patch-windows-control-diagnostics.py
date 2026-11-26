#!/usr/bin/env python3
"""Add bounded, read-only health fields to Windows MCP ControlStatus.

Apply while the Windows MCP service is stopped. Existing authentication, tool
annotations, returned status keys, and all input/control guards remain unchanged.
Accepts either a Windows path or the matching /mnt/c path from WSL. No exception
messages, held-key values, credentials, screenshots, or user data are returned.
"""
import argparse
from datetime import datetime
from pathlib import Path
import shutil

MARKER = '# Jerry: read-only control health diagnostics v1.'
ORIGINAL = '        return get_controller().status()\n'
REPLACEMENT = '''        controller = get_controller()
        return _jerry_control_snapshot(controller)
'''
HELPER = '''

# Jerry: read-only control health diagnostics v1.
def _jerry_control_snapshot(controller) -> dict:
    """Best-effort raw status: no control lock, tick, notify, or repair calls."""
    import time
    now = time.monotonic()
    state = controller._state
    if controller._fast_takeover:
        state = "user"
    elif controller._fast_pending and state == "ai":
        state = "takeover_pending"
    wait = (max(0.0, max(controller._last_user, controller._last_physical_event) + 10.0 - now)
            if state == "user" else 0.0)
    return {
        "state": state,
        "generation": controller._generation,
        "wait_seconds": wait,
        "health": _jerry_control_health(controller),
    }


def _jerry_control_health(controller) -> dict:
    """Sample health without repairing, resetting, arming, or changing a guard."""
    import time
    from windows_mcp.desktop import control_overlay, control_win32

    now = time.monotonic()

    def age(value):
        return now - value if isinstance(value, (int, float)) and value > 0 else None

    def error_type(error):
        return type(error).__name__ if error is not None else None

    thread = controller._thread
    monitor_age = age(controller._thread_beat)
    monitor_alive = bool(thread and thread.is_alive())
    health = {
        "snapshotConsistency": "best_effort_unlocked",
        "monitor": {
            "threadAlive": monitor_alive,
            "heartbeatAgeSeconds": round(monitor_age, 3) if monitor_age is not None else None,
            "healthy": bool(monitor_alive and monitor_age is not None and 0 <= monitor_age <= 1.0),
            "startupErrorType": error_type(controller._startup_error),
        },
        "emergency": bool(controller._emergency),
        "rotating": bool(controller._rotating),
        "visualPaused": bool(controller._visual_paused),
    }
    # Do not wait on a possibly stalled overlay lock just to inspect it.
    if not control_overlay._lock.acquire(blocking=False):
        health["overlay"] = {"probeAvailable": False, "lockBusy": True, "healthy": None}
    else:
        try:
            indicator = control_overlay._instance
            overlay_age = age(indicator.heartbeat) if indicator else None
            overlay_alive = bool(indicator and indicator.thread.is_alive())
            stopping = bool(indicator and indicator.stopping)
            error = indicator.error if indicator else None
            # Same health conditions as control_overlay.is_healthy().
            health["overlay"] = {
                "probeAvailable": True,
                "lockBusy": False,
                "present": indicator is not None,
                "threadAlive": overlay_alive,
                "heartbeatAgeSeconds": round(overlay_age, 3) if overlay_age is not None else None,
                "stopping": stopping,
                "errorType": error_type(error),
                "healthy": bool(overlay_alive and not stopping and error is None
                                and overlay_age is not None and 0 <= overlay_age <= 1.0),
            }
        finally:
            control_overlay._lock.release()
    try:
        health["interactiveDesktop"] = bool(control_win32._interactive_desktop())
        health["interactiveDesktopErrorType"] = None
    except Exception as error:
        health["interactiveDesktop"] = None
        health["interactiveDesktopErrorType"] = error_type(error)
    return health
'''


def patch(control_status_file: Path) -> bool:
    source = control_status_file.read_text(encoding='utf-8')
    if MARKER in source:
        if REPLACEMENT not in source:
            raise RuntimeError('Diagnostic marker exists without the expected tool body')
        return False
    if source.count(ORIGINAL) != 1 or 'name="ControlStatus"' not in source:
        raise RuntimeError('Unexpected ControlStatus implementation; refusing patch')
    updated = source.replace(ORIGINAL, REPLACEMENT, 1).rstrip() + HELPER + '\n'
    compile(updated, str(control_status_file), 'exec')
    backup = control_status_file.with_name(
        control_status_file.name + '.before-control-health-'
        + datetime.now().strftime('%Y%m%d%H%M%S%f')
    )
    shutil.copy2(control_status_file, backup)
    # Preserve the existing file's ownership and ACL by writing in place.
    control_status_file.write_text(updated, encoding='utf-8')
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--control-status-file', type=Path, required=True)
    args = parser.parse_args()
    print('patched' if patch(args.control_status_file) else 'already patched')
