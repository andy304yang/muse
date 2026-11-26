"""Install the pinned upstream MCP release into jerry助手's private local state."""
import hashlib
import json
import platform
import urllib.request
from pathlib import Path

VERSION = "v2.5.5"
SHA256 = "fad3633fda4a8060e66e2941bc8fc5460326c7cb4e58a32485a9e2c9408e95a8"
SOURCE = "https://github.com/xpzouying/xiaohongshu-mcp"


def main():
    if (platform.system(), platform.machine()) != ("Darwin", "arm64"):
        raise SystemExit("此安装入口目前仅支持 Apple Silicon Mac。")
    root = Path(__file__).resolve().parents[1] / ".local-state/xiaohongshu-mcp"
    binary = root / "bin/xiaohongshu-mcp"
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    root.chmod(0o700)
    binary.parent.mkdir(exist_ok=True, mode=0o700)
    if not binary.exists() or hashlib.sha256(binary.read_bytes()).hexdigest() != SHA256:
        url = f"{SOURCE}/releases/download/{VERSION}/xiaohongshu-mcp-darwin-arm64"
        with urllib.request.urlopen(url, timeout=90) as response:
            content = response.read()
        if hashlib.sha256(content).hexdigest() != SHA256:
            raise SystemExit("下载文件校验失败，未安装。")
        temporary = binary.with_suffix(".download")
        temporary.write_bytes(content)
        temporary.chmod(0o700)
        temporary.replace(binary)
    (root / "version.json").write_text(json.dumps({"source": SOURCE, "version": VERSION, "sha256": SHA256}))
    print(f"已安装小红书 MCP {VERSION}。在 jerry助手 连接页点击 MCP 扫码登录。")


if __name__ == "__main__":
    main()
