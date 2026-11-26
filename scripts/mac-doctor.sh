#!/bin/bash
# Read-only developer prerequisites. Never requests TCC, captures a screen,
# starts an agent, downloads dependencies, or prints settings/credentials.
set -uo pipefail
jerry_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
if [[ -x "$jerry_repo/.toolchains/cargo/bin/cargo" ]]; then
  export RUSTUP_HOME="$jerry_repo/.toolchains/rustup"
  export CARGO_HOME="$jerry_repo/.toolchains/cargo"
  export PATH="$CARGO_HOME/bin:$PATH"
fi
export CONTOP_DATA_DIR="${CONTOP_DATA_DIR:-$jerry_repo/.local-state}"
export CONTOP_PORT="${CONTOP_PORT:-8765}"
export CONTOP_HOST="${CONTOP_HOST:-127.0.0.1}"
export UV_PROJECT_ENVIRONMENT="${UV_PROJECT_ENVIRONMENT:-$jerry_repo/contop-server/.venv}"
jerry_errors=0
ok() { printf '[OK] %s\n' "$*"; }
fail() { printf '[BLOCKED] %s\n' "$*"; jerry_errors=$((jerry_errors + 1)); }
printf 'jerry助手 — Mac development doctor\n'
if [[ "$(uname -s)" == Darwin ]]; then ok "macOS $(uname -m)"; else fail 'macOS is required for the native desktop path'; fi
for jerry_tool in node npm cargo rustc uv; do
  if command -v "$jerry_tool" >/dev/null 2>&1 && "$jerry_tool" --version >/dev/null 2>&1; then
    ok "$jerry_tool available"
  else
    fail "$jerry_tool missing or not executable with the selected toolchain"
  fi
done
if xcode-select -p >/dev/null 2>&1 && xcrun --find clang >/dev/null 2>&1; then
  ok 'Xcode command line tools found'
else
  fail 'Xcode command line tools missing; install them manually before native builds'
fi
if command -v node >/dev/null 2>&1; then
  node --input-type=module -e '
    import fs from "node:fs";
    import path from "node:path";
    import os from "node:os";
    const canonical = p => {
      if (fs.existsSync(p)) return fs.realpathSync(p);
      return path.join(canonical(path.dirname(p)), path.basename(p));
    };
    const data = process.env.CONTOP_DATA_DIR;
    if (!path.isAbsolute(data)) process.exit(1);
    const resolved = canonical(data);
    const legacy = canonical(path.join(os.homedir(), ".contop"));
    const port = Number(process.env.CONTOP_PORT);
    const valid = resolved !== os.homedir() && resolved !== path.parse(resolved).root
      && resolved !== legacy && !resolved.startsWith(legacy + path.sep)
      && /^[1-9]\d*$/.test(process.env.CONTOP_PORT) && Number.isInteger(port) && port > 1024 && port < 65535
      && ["127.0.0.1", "0.0.0.0"].includes(process.env.CONTOP_HOST)
      && Number(process.versions.node.split(".")[0]) >= 20;
    process.exit(valid ? 0 : 1);
  ' && ok 'Node >=20, isolated absolute data path, host and port validated' \
    || fail 'Need Node >=20, dedicated absolute CONTOP_DATA_DIR outside ~/.contop, host 127.0.0.1/0.0.0.0 and port 1025–65534'
fi
if [[ -x "$jerry_repo/contop-desktop/node_modules/.bin/tauri" ]]; then
  ok 'Desktop npm dependencies present (build still required)'
else
  fail 'Desktop dependencies absent: run bash scripts/dev-mac.sh --prepare-desktop'
fi
jerry_python="$UV_PROJECT_ENVIRONMENT/bin/python"
if [[ -x "$jerry_python" ]]; then
  if "$jerry_python" -c 'import sys, importlib.util; sys.exit(0 if sys.version_info >= (3,12) and all(importlib.util.find_spec(x) for x in ["uvicorn", "fastapi", "aiortc", "mss", "pyautogui", "PIL", "litellm", "qrcode"]) else 1)' >/dev/null 2>&1; then
    ok 'Python >=3.12 and core module specs found (not an agent or model readiness check)'
    if "$jerry_python" -c 'import watchfiles' >/dev/null 2>&1; then
      ok 'Python watchfiles available for development reload'
    else
      fail 'Python watchfiles missing: prepare the server dev dependency group with uv sync --group dev --extra macos --inexact'
    fi
  else
    fail 'Server venv is incomplete; prepare backend dependencies per README'
  fi
  if (cd "$jerry_repo/contop-server" && "$jerry_python" -c 'import os; from pathlib import Path; from core.settings import get_settings_path; assert get_settings_path().resolve().parent == Path(os.environ["CONTOP_DATA_DIR"]).resolve()' >/dev/null 2>&1); then
    ok 'Backend settings honor CONTOP_DATA_DIR'
  else
    fail 'Backend isolation contract unverified: core.settings.get_settings_path() must honor CONTOP_DATA_DIR'
  fi
else
  fail 'Server venv missing; prepare backend dependencies per README'
fi
if command -v lsof >/dev/null 2>&1 && [[ "$CONTOP_PORT" =~ ^[1-9][0-9]*$ ]] && (( CONTOP_PORT > 1024 && CONTOP_PORT < 65535 )); then
  for jerry_port in "$CONTOP_PORT" "$((CONTOP_PORT + 1))" 1420; do
    if lsof -nP -iTCP:"$jerry_port" -sTCP:LISTEN -t >/dev/null 2>&1; then
      fail "Port $jerry_port occupied; stop the owner yourself or choose another CONTOP_PORT (Vite uses 1420)"
    else
      ok "Port $jerry_port free"
    fi
  done
fi
printf '\nData: %s\nBind: %s:%s\n' "$CONTOP_DATA_DIR" "$CONTOP_HOST" "$CONTOP_PORT"
printf '%s\n' \
  '[MANUAL] Screen Recording and Accessibility are NOT verified by this script.' \
  'The default launcher uses signed jerry助手 开发版 via LaunchServices; first-time authorization is manual in System Settings > Privacy & Security.' \
  'HTTP health, desktop permission preflight, provider credentials, phone video, and same-session takeover are separate checks.' \
  'No credentials were read, no TCC request was made, and no computer operation was performed.'
if (( jerry_errors > 0 )); then
  printf '\n%d prerequisite(s) blocked.\n' "$jerry_errors"
  exit 1
fi
printf '\nDevelopment prerequisites passed; computer-use readiness remains unverified.\n'
