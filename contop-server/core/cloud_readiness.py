"""Read-only desktop liveness, separate from the relay process health."""
import asyncio
import os
import time

_cache = None
_checked_at = 0.0
_lock = asyncio.Lock()


async def desktop_state():
    global _cache, _checked_at
    if os.environ.get('JERRY_CLOUD_DESKTOP_KIND') != 'windows-rdp':
        return {'online': True, 'status': 'online', 'kind': 'local-desktop'}
    async with _lock:
        if _cache is not None and time.monotonic() - _checked_at < 3:
            return dict(_cache)
        from core.cloud_power import call_power
        try:
            async with asyncio.timeout(2):
                power = await call_power()  # GET only; never boots or shuts down.
            online = power.get('ok') is True and power.get('state') == 'running' and bool(power.get('boot_id'))
        except Exception:
            # The power endpoint shares a process with Windows automation.
            # A busy automation request can time out while RDP stays connected.
            from core.cloud_desktop import require_desktop
            try:
                async with asyncio.timeout(2.3):
                    await asyncio.to_thread(require_desktop)
            except Exception:
                pass
            else:
                _cache = {'online': True, 'status': 'online', 'kind': 'windows-rdp',
                          'power_status': 'unknown',
                          'message': '远程桌面已连接，电源状态暂未确认。'}
                _checked_at = time.monotonic()
                return dict(_cache)
            # Neither check could establish liveness.
            _cache = {'online': False, 'status': 'unknown', 'kind': 'windows-rdp',
                      'message': '云电脑状态暂未确认，正在重试；现有任务可能仍在执行。'}
            _checked_at = time.monotonic()
            return dict(_cache)
        _cache = {'online': online, 'status': 'online' if online else 'offline', 'kind': 'windows-rdp',
                  'message': '云电脑在线' if online else '云电脑离线，可能已关机或连接中断。请检查云服务器实例状态。'}
        _checked_at = time.monotonic()
        return dict(_cache)
