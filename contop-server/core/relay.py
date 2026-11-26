"""Opt-in private relay: a signaling-only listener and restricted SSH reverse tunnel.

Never forwards the normal admin HTTP listener. Cloud-side compromise must not
turn a loopback tunnel into access to pairing/settings/model credentials.
"""
import asyncio
import json
import logging
import os
import re
import stat
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI
import uvicorn

logger = logging.getLogger(__name__)


def load_relay_config() -> dict | None:
    name = os.environ.get("CONTOP_RELAY_CONFIG")
    if not name:
        return None
    path = Path(name)
    if not path.is_absolute() or path.is_symlink():
        raise ValueError("Relay config must be an absolute non-symlink path")
    if stat.S_IMODE(path.stat().st_mode) & 0o077:
        raise ValueError("Relay config must be private (0600)")
    try:
        config = json.loads(path.read_text())
        url = urlsplit(config["signaling_url"])
        if (url.scheme != "wss" or not url.hostname or url.username or url.password
                or url.query or url.fragment or url.path != "/ws/signaling"):
            raise ValueError()
        ssh = config["ssh"]
        if not re.fullmatch(r"[a-zA-Z0-9.-]+", ssh["host"]) or ssh["host"].startswith("-"):
            raise ValueError()
        if not re.fullmatch(r"[a-z_][a-z0-9_-]*", ssh["user"]):
            raise ValueError()
        for key in ("local_port", "remote_port"):
            if type(ssh[key]) is not int or not 1024 <= ssh[key] <= 65535:
                raise ValueError()
        for key in ("identity_file", "known_hosts_file"):
            if not Path(ssh[key]).is_absolute():
                raise ValueError()
        if not isinstance(config["ice_servers"], list) or not config["ice_servers"]:
            raise ValueError()
    except (ValueError, TypeError, KeyError, AttributeError):
        raise ValueError("Invalid private relay configuration") from None
    return config


def signaling_only_app(handler) -> FastAPI:
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.add_api_websocket_route("/ws/signaling", handler)
    from core.pairing_code import redeem_code
    app.add_api_route("/pairing/code/redeem", redeem_code, methods=["POST"])
    return app


def ssh_command(config: dict) -> list[str]:
    ssh = config["ssh"]
    return [
        "/usr/bin/ssh", "-F", "/dev/null", "-N", "-T",
        "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
        "-o", "StrictHostKeyChecking=yes", "-o", "ExitOnForwardFailure=yes",
        "-o", "ServerAliveInterval=20", "-o", "ServerAliveCountMax=3",
        "-o", "ConnectTimeout=10", "-o", "LogLevel=ERROR",
        "-o", f"UserKnownHostsFile={ssh['known_hosts_file']}",
        "-i", ssh["identity_file"],
        "-R", f"127.0.0.1:{ssh['remote_port']}:127.0.0.1:{ssh['local_port']}",
        f"{ssh['user']}@{ssh['host']}",
    ]


class EmbeddedServer(uvicorn.Server):
    @contextmanager
    def capture_signals(self):
        # The parent Mac server owns process signals and graceful shutdown.
        yield


class RelayRuntime:
    def __init__(self, config: dict, handler):
        self.config = config
        self.server = EmbeddedServer(uvicorn.Config(
            signaling_only_app(handler), host="127.0.0.1", port=config["ssh"]["local_port"],
            lifespan="off", access_log=False, log_level="warning", proxy_headers=False,
            ws_max_size=131072, ws_max_queue=8,
        ))
        self.server_task = None
        self.tunnel_task = None
        self.process = None

    async def start(self):
        self.server_task = asyncio.create_task(self.server.serve())
        try:
            for _ in range(100):
                if self.server.started:
                    self.tunnel_task = asyncio.create_task(self._supervise())
                    return self
                if self.server_task.done():
                    await self.server_task
                    raise RuntimeError("Relay listener failed")
                await asyncio.sleep(0.05)
            raise RuntimeError("Relay listener startup timed out")
        except BaseException:
            await self.close()
            raise

    async def _supervise(self):
        while True:
            try:
                self.process = await asyncio.create_subprocess_exec(
                    *ssh_command(self.config), stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                code = await self.process.wait()
                logger.warning("Private signaling tunnel exited (%d); retrying", code)
            except OSError:
                logger.warning("Private signaling tunnel could not start; retrying")
            await asyncio.sleep(5)

    async def close(self):
        if self.tunnel_task:
            self.tunnel_task.cancel()
            await asyncio.gather(self.tunnel_task, return_exceptions=True)
        if self.process and self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), 5)
            except asyncio.TimeoutError:
                self.process.kill()
                await self.process.wait()
        self.server.should_exit = True
        if self.server_task:
            await asyncio.gather(self.server_task, return_exceptions=True)


async def start_private_relay(handler):
    config = load_relay_config()
    if config is None:
        return None
    return await RelayRuntime(config, handler).start()
