> 当前应用显示名称为 **jerry助手**（2026-10-22）。Mac 产物为 `jerry助手.app`；iOS 保留内部产物名 `Dodo.app`，桌面显示名为 `jerry助手`。历史记录中的旧名不代表当前显示名称。

# Dodo 嘟嘟 — Mac developer build

From the repository root:

```sh
bash scripts/dev-mac.sh --prepare-desktop
bash scripts/mac-doctor.sh
bash scripts/dev-mac.sh
# Optional: Wi-Fi only, without the private cellular relay:
bash scripts/dev-mac.sh --lan
```

The launcher and doctor automatically use a repository-local Rust toolchain at
`.toolchains/cargo` and `.toolchains/rustup` when present, without changing shell
profiles. Otherwise they use tools already on PATH. Prepare Rust/Cargo and Xcode
command line tools if the doctor reports them missing. Prepare the server virtual environment using the root README;
this launcher never installs server ML/GPU packages. It incrementally compiles the
native debug shell, signs it with a valid Apple Development certificate, and opens
it through LaunchServices alongside Vite. No frontend production build, installer,
release build or DMG is produced. The desktop window automatically starts the
Python sidecar and displays the pairing QR code. An existing healthy service is reused. A conflicting process
is reported without being killed. Quit the desktop app to stop its owned children.
Do not run a separate backend on the same port while using desktop start/stop.

When `.local-state/relay.json` exists, the default launcher restores both Wi-Fi
and cellular connectivity. TURN settings are read from that private configuration.
Use `--remote` to require the relay, `--lan` for Wi-Fi only, or `--local` for
loopback only. Relaunch after changing network mode; frontend hot reload does not
change the backend launch environment.

## Hot development and stable identity

Use `bash scripts/dev-mac.sh` for daily work, not `npm run tauri dev` directly.
The latter bypasses the signed shell/LaunchServices launcher.

- Frontend HTML/TypeScript/CSS: Vite hot update or automatic page reload; the native process is unchanged.

Cloud takeover UI verified on 2026-10-19: a successful ACK now shows
“已接管 · 查看桌面” and “已接管 · 可直接操作”, instead of leaving a disabled
“接管云电脑” button. The button can reopen a collapsed viewer without claiming
again. Pending takeover stays disabled across allocation polling; a failed
heartbeat clears the manual indicator and offers an explicit retry. Mac Dodo's
actual cloud browser accepted test keyboard input, and collapse/reopen retained
the same desktop. TypeScript and four focused cloud-task UI tests passed.

- Python source: Uvicorn/watchfiles automatically restarts the server. Active Agent
  tasks, in-memory connection status and phone sessions can be interrupted. Do not
  edit while a task needs to keep running. Persistent settings and cookies are not reset.
- Rust/native config: quit the development app and rerun the same command. Cargo
  incrementally recompiles and the same certificate signs the updated shell.
- Skill Markdown is read by the existing loader. Bundled Skill changes still obey
  template-migration/preservation rules; user-modified installed Skills are not overwritten.

The signed shell stays at `src-tauri/target/debug/Dodo 嘟嘟 开发版.app` with bundle ID
`com.sprix.privatecomputer.dev`. On first run, exactly one valid Apple Development
identity is selected and its public name/fingerprint is pinned in
`.local-state/development-signing.json`. Revoked identities are rejected. A missing
pinned identity is an error, never an ad-hoc fallback or silent identity switch.
Set `JERRY_SIGNING_IDENTITY` to an explicit valid certificate name/fingerprint only
when intentionally changing identity. Private keys remain in macOS Keychain.

The shell is reused without copying/signing when native code, Info.plist and icon
are unchanged. Quit the app or press Ctrl+C in its launcher to end the session;
the debug-only lifecycle hook invokes normal sidecar cleanup. Python reload and
this lifecycle hook are disabled in release binaries.

The first transition from the old ad-hoc/terminal-launched app to this development
identity may require permission once. Frontend/Python edits do not alter the native
identity. Permission retention across native updates still depends on macOS and
compatible signature requirements; it is not a promise that TCC never prompts.

## Backend contract

| Variable | Default |
| --- | --- |
| `CONTOP_DATA_DIR` | Absolute repository `.local-state` directory |
| `CONTOP_PORT` | `8765`; desktop Away Mode helper reserves `8766` |
| `CONTOP_HOST` | `0.0.0.0` when private `relay.json` exists or `--lan` is selected; otherwise `127.0.0.1` |
| `CONTOP_SKIP_BOOTSTRAP` | `1` (backend must honor this) |
| `UV_PROJECT_ENVIRONMENT` | Absolute `contop-server/.venv` directory |

The backend must resolve **all** persistent settings, logs, skills, tokens and
state through `CONTOP_DATA_DIR`, without using `~/.contop`. Desktop startup checks
`core.settings.get_settings_path()` against that directory before importing the
server. This checks settings compatibility, not every backend write. Requests
from desktop go to `127.0.0.1` through Rust, with no browser Origin header; backend
loopback/Host validation must allow those administrative requests.

The desktop Away Mode helper at `CONTOP_PORT + 1` separately checks the socket
peer is loopback, exactly one Host matches `localhost`, `127.0.0.1` or `[::1]`
with that listener's explicit port, and Origin is absent or one well-formed
HTTP(S) loopback origin. Duplicate Host/Origin and external or `null` origins
receive 403 before any route dispatch. Python requests need no Origin header.
This is a browser/rebinding boundary, not authentication against other local
processes; do not publish this helper through a proxy that rewrites Host.

Tauri also uses the isolated directory for settings, tokens, setup markers, and
proxy logs. `desktop-sidecar.log` captures startup errors; treat logs as private.
Do not share settings, tokens or logs without reviewing/redacting them.

## Permissions and acceptance

The Home card uses only `CGPreflightScreenCaptureAccess` and
`AXIsProcessTrusted`. It never requests TCC, captures a screen or sends input.
These results describe the desktop process, not necessarily the Python sidecar.
The doctor deliberately leaves TCC unverified.

Manually open System Settings → Privacy & Security → Screen Recording (or Screen
& System Audio Recording) and Accessibility. Authorize the actual launching
terminal/application/Python host identified by macOS and restart it if needed.
Then manually verify phone pairing, live video of the current logged-in Mac
session, task pause, manual same-session takeover, and resume. HTTP health is not
proof of these capabilities, model credentials, or end-to-end readiness.

## Build and packaging boundary

```sh
cd contop-desktop
npm run build
npm run build:mac
```

The default config bundles only the upstream LICENSE as a resource, so source-tree
development does not require downloading release binaries. It uses bundle ID `com.sprix.privatecomputer`
and disables the updater plugin, permission, endpoint and public key. The local
`.app` build command uses the pinned signing identity, without hardened runtime.
It refuses ad-hoc fallback. This is not a notarized or self-contained DMG. Release resource staging, architecture matching
(the upstream staging script currently selects arm64 binaries on all Macs),
signing/notarization and permissions on a packaged app remain release work.
`build:mac` produces a local `.app` under `src-tauri/target/release/bundle/macos/`.
The `.app` does **not** contain the Python sidecar or its dependencies: it resolves
the server from this repository at its compiled source path, uses the server
virtual environment, and still needs `uv` available. Keep the repository in
place. The launcher supplies `.local-state` and the backend environment contract;
opening the `.app` directly without those variables uses the dedicated
`~/.sprix-private-computer` data directory. Use `dev:mac` for the isolated
repository development session. Do not distribute this developer `.app` as a
self-contained installed app; no DMG is produced or claimed.

Derived from Contop. The upstream MIT license and copyright
`Copyright (c) 2026 Slopedrop` remain in the repository LICENSE; retain them in
redistributed copies. Upstream authorship in Cargo.toml is preserved.

## 2026-10-20 Dodo更名验收

正式包`src-tauri/target/release/bundle/macos/Dodo 嘟嘟.app`与开发包`src-tauri/target/debug/Dodo 嘟嘟 开发版.app`均已重新构建并通过codesign严格校验、登记到LaunchServices。原Bundle ID及数据不变。旧包已移至`.local-state/brand-backup`作为可恢复备份，不再用旧入口启动。构建日志`.local-state/dodo-mac-build.log`、`.local-state/dodo-mac-dev-build.log`（仓库根目录）。本轮保留Mac服务关闭状态。桌面构建及9项菜单/开发脚本检查通过。
