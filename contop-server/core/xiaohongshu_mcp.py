"""Local Xiaohongshu MCP login adapter. Session cookies never enter tool output."""
import asyncio
import base64
import hashlib
import os
import secrets
import signal
import socket
from pathlib import Path

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client

from core.paths import data_dir

VERSION = "v2.5.5"
SHA256 = "fad3633fda4a8060e66e2941bc8fc5460326c7cb4e58a32485a9e2c9408e95a8"
LOGIN_TOOLS = {"check_login_status", "get_login_qrcode"}


def runtime_dir():
    return data_dir() / "xiaohongshu-mcp"


def installed():
    return (runtime_dir() / "bin/xiaohongshu-mcp").is_file()


def login_result(result):
    """Normalize the pinned server's protocol; discard account names/raw errors."""
    if result.isError:
        raise RuntimeError("小红书 MCP 检查失败，请稍后重试。")
    texts = [c.text for c in result.content if c.type == "text"]
    if any(t.startswith("✅ 已登录\n") or t == "你当前已处于登录状态" for t in texts):
        return {"state": "connected", "message": "小红书 MCP 已确认登录，会话已保存在这台 Mac，重启后可继续使用。"}
    images = [c for c in result.content if c.type == "image" and c.mimeType == "image/png"]
    if images:
        pixels = base64.b64decode(images[0].data, validate=True)
        if len(pixels) > 1_000_000 or not pixels.startswith(b"\x89PNG\r\n\x1a\n"):
            raise RuntimeError("小红书 MCP 返回的二维码无效。")
        return {"state": "waiting_scan", "message": "请用手机小红书 App 扫码确认。登录成功后 MCP 会自动保存会话，再点击「检查登录」即可确认。", "_qr": pixels}
    if any(t.startswith("❌ 未登录") for t in texts):
        return {"state": "needs_user", "message": "小红书 MCP 尚未登录或会话已失效，请点击「MCP 扫码登录」。Chrome 中的登录不会自动转入 MCP。"}
    raise RuntimeError("小红书 MCP 未返回可确认的登录状态。")


class XiaohongshuMCP:
    def __init__(self):
        self.process = None
        self.url = None
        self.token = None
        self.lock = asyncio.Lock()

    async def ensure_started(self):
        if self.process is not None and self.process.returncode is None:
            return
        root = runtime_dir()
        binary = root / "bin/xiaohongshu-mcp"
        if not binary.is_file():
            raise RuntimeError("请先运行 python3 scripts/setup-xiaohongshu-mcp.py 安装本机小红书 MCP。")
        if hashlib.sha256(binary.read_bytes()).hexdigest() != SHA256:
            raise RuntimeError("小红书 MCP 文件校验不符，请重新安装。")
        root.mkdir(parents=True, exist_ok=True, mode=0o700)
        root.chmod(0o700)
        session_dir = root / "session"
        session_dir.mkdir(exist_ok=True, mode=0o700)
        session_dir.chmod(0o700)
        # Only our subprocess receives the token; never put it in argv or responses.
        self.token = secrets.token_urlsafe(32)
        env = {k: os.environ[k] for k in ("PATH", "HOME", "TMPDIR", "LANG") if k in os.environ}
        env.update(AUTH_TOKEN=self.token, COOKIES_PATH=str(session_dir / "cookies.json"))
        with socket.socket() as reservation:
            reservation.bind(("127.0.0.1", 0))
            port = reservation.getsockname()[1]
        self.url = f"http://127.0.0.1:{port}"
        fd = os.open(root / "server.log", os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "ab") as log:
            self.process = await asyncio.create_subprocess_exec(
                str(binary), "-headless=true", f"-port=127.0.0.1:{port}",
                cwd=session_dir, env=env, stdout=log, stderr=log,
                start_new_session=True, umask=0o077)
        try:
            async with asyncio.timeout(180):
                async with httpx.AsyncClient(trust_env=False, timeout=1) as client:
                    while self.process.returncode is None:
                        try:
                            response = await client.get(self.url + "/health")
                            if response.status_code == 200:
                                return
                        except httpx.HTTPError:
                            pass
                        await asyncio.sleep(0.3)
            raise RuntimeError("小红书 MCP 启动失败，请检查本机服务日志。")
        except BaseException:
            await self.close()
            raise

    async def call(self, tool):
        if tool not in LOGIN_TOOLS:
            raise ValueError("此连接只支持登录和检查登录。")
        async with self.lock:
            await self.ensure_started()
            # Explicit MCP initialize + tools/call. No business tools are exposed.
            async with asyncio.timeout(60):
                async with streamablehttp_client(
                    self.url + "/mcp", headers={"Authorization": f"Bearer {self.token}"},
                    timeout=60, sse_read_timeout=60,
                ) as (read, write, _):
                    async with ClientSession(read, write) as session:
                        await session.initialize()
                        result = await session.call_tool(tool, {})
            return login_result(result)

    async def close(self):
        process, self.process = self.process, None
        if process is not None and process.returncode is None:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                await asyncio.wait_for(process.wait(), 6)
            except ProcessLookupError:
                pass
            except TimeoutError:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                await process.wait()
        self.token = None
        self.url = None


client = XiaohongshuMCP()
