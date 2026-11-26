"""Add a fixed power action to Jerry's authenticated, loopback MCP server.

Never registered as a model tool. Called only by the explicit UI shutdown API.
"""
import os
import hmac
import subprocess
import threading
import uuid

from windows_mcp import __main__ as server

_lock = threading.Lock()
_result = None
_boot = uuid.uuid4().hex


def power(action: str = 'status', confirmed: bool = False, boot_id: str = '') -> dict:
    global _result
    with _lock:
        if action == 'status':
            return {'ok': True, 'boot_id': _boot, 'state': _result or 'running'}
        if action != 'shutdown' or confirmed is not True or boot_id != _boot:
            return {'ok': False, 'error': 'Shutdown confirmation is missing or stale'}
        if _result:
            return {'ok': True, 'state': _result}
        _result = 'requested'
        def shutdown():
            global _result
            try:
                # No /f; /t 0 avoids the implicit force of a nonzero timeout.
                result = subprocess.run([os.path.join(os.environ['SystemRoot'], 'System32', 'shutdown.exe'),
                    '/s', '/t', '0'], capture_output=True, timeout=15)
                with _lock:
                    _result = 'requested' if result.returncode == 0 else 'failed'
            except Exception:
                with _lock:
                    _result = 'failed'
        timer = threading.Timer(2, shutdown)
        timer.daemon = True
        timer.start()
        return {'ok': True, 'state': _result}


def register_power(mcp):
    from starlette.responses import JSONResponse

    @mcp.custom_route('/jerry/power', methods=['GET', 'POST'])
    async def power_route(request):
        # This route uses the server's existing Bearer authentication middleware,
        # but is deliberately absent from list_tools and model tool discovery.
        token = os.environ.get('WINDOWS_MCP_AUTH_KEY', '')
        if len(token) < 32 or not hmac.compare_digest(request.headers.get('authorization', ''), 'Bearer ' + token):
            return JSONResponse({'ok': False, 'error': 'Authentication required'}, status_code=401)
        if request.method == 'GET':
            return JSONResponse(power())
        try:
            body = await request.json()
        except ValueError:
            return JSONResponse({'ok': False}, status_code=400)
        if not isinstance(body, dict):
            return JSONResponse({'ok': False}, status_code=400)
        result = power('shutdown', body.get('confirmed') is True, body.get('boot_id', ''))
        return JSONResponse(result, status_code=200 if result['ok'] else 409)


if __name__ == '__main__':
    original_build = server._build_mcp
    def build_with_power():
        mcp = original_build()
        if not getattr(mcp, '_jerry_power_registered', False):
            register_power(mcp)
            mcp._jerry_power_registered = True
        return mcp
    server._build_mcp = build_with_power
    server.main()
