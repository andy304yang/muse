# CLI subscription execution

Select **Codex 订阅（免 API Key）** for desktop or cloud tasks. On iPhone, the local settings action **本地使用 Codex 订阅** switches both conversation and execution to the authenticated desktop CLI; the cloud conversation reports its own model independently.

The proxy invokes official `codex exec`, with ChatGPT login required, stateless history, read-only sandbox, and its own shell/apps disabled. jerry助手 remains responsible for executing tools and enforcing its control lease/confirmations. API-key environment variables are removed from the CLI child. No private OAuth backend is called by the active Codex proxy path. Login tokens stay with Codex.

Default target for new configuration: `gpt-6.1-terra`. Settings → Codex 订阅 → CLI 模型 selects and persists `codex_model`; explicit saved choices are preserved. Cloud configuration is independent and uses the existing sync button.

2026-11-02 live acceptance: PATH CLI 0.153.4 rejected Terra; the same login succeeded with the desktop-bundled 0.165.0-alpha.1.2 and npm 0.166.0. The proxy now resolves the bundled official CLI on macOS (override with `JERRY_CODEX_BINARY`, otherwise fall back to PATH), including login/version checks. The development settings are switched to Terra. Model availability depends on the signed-in account. Explicit unsupported models fail; there is no API-key fallback. The current Codex session adapter can pass validated image input through temporary `--image` files, in addition to text/accessibility/DOM operations. Unsupported inputs fail explicitly. Voice transcription is separate from CLI model inference.

## Cloud using the Mac subscription

After choosing this mode, run `python3 scripts/install-cli-subscription-bridge.py`. It installs two per-user macOS LaunchAgents: the loopback proxy and an SSH reverse tunnel. The cloud's `127.0.0.1:3458` forwards to the Mac's loopback proxy. Nothing is exposed on a public listening address, and no provider login credentials are copied to the cloud.

Mac must remain awake and online. Both LaunchAgents reconnect/restart automatically while the user is logged in. Cloud settings must record `desktop_provider=codex` and `cli_requires_mac=true`; the phone and desktop display this dependency. CLI login expiration, model rejection, limits, or disconnection stop inference rather than choosing another provider.

To stop this setup, unload the two plists under `~/Library/LaunchAgents/` with labels `com.jerry-assistant.codex-subscription` and `com.jerry-assistant.cloud-cli-bridge`. This does not delete the user's Codex login. The dedicated cloud CLI can instead be authenticated independently if the provider permits login there; independent cloud authentication was not available in this environment (device login returned HTTP 403).

## iPhone connection codes

On the Mac home page, choose **生成 8 位连接码**. On the phone connection page, choose **输入连接码**. Codes expire after five minutes and are consumed once; issuing a code preserves the existing permanent pairing authorization. The phone receives current connection addresses through the configured HTTPS relay without entering a model API key.

This deployment uses the phone's saved cloud gateway or pairing relay. A brand-new installation without a configured relay still needs initial QR setup (or a build configured with `EXPO_PUBLIC_PAIRING_RELAY_URL`). Codes are scoped to that gateway, not a global discovery service. The public relay accepts only code redemption, applies attempt limits, and does not expose code generation or general local administration.

## Validation

- Proxy: `npm run build --prefix contop-cli-proxy` and `node --test contop-cli-proxy/tests/subscription.test.mjs`.
- Backend: related local-chat, mobile-cloud-chat, settings, model resolution tests.
- Phone: typecheck, Jest, signed iPhone build and real-device checks.
- Real execution: local Chrome and cloud Browser Use separately opened a public example page and returned its observed title through CLI subscription.

## WorkBuddy / CodeBuddy integration assessment (2026-11-02)

Tencent CodeBuddy documents a headless `codebuddy -p` interface with structured output and session resume: https://www.codebuddy.cn/docs/cli/headless . That is a possible future provider adapter; it is not installed or integrated in this change. Model and subscription availability must be checked with its own account; GPT availability cannot be assumed.

WorkBuddy connector documentation describes WorkBuddy invoking external CLI/MCP tools, which is the opposite direction to Jerry invoking its model: https://open.workbuddy.cn/docs/connector . The existing `/opt/homebrew/bin/workbuddy` points to `@workbuddy/cli` and exposes jobs/CRM/dispatch operations, not a model inference command. Do not wire that executable into the model proxy or reuse its credentials.
