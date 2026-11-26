# WorkBuddy CLI acceptance — 2026-11-02

## Result
CLI browser authorization, persistent inference and the local Jerry task provider passed with the existing personal WorkBuddy account.

- Official full CLI: @tencent-ai/codebuddy-code2.179.2, installed under .local-state/workbuddy-cli. Desktop WorkBuddy5.9.3 uses an older2.165.0 lite CLI.
- Preserve the desktop product's account-scoped-external-link authentication protocol, WorkBuddy endpoint and WorkBuddy platform. The earlier cli-external-link experiment used legacy accounts authentication and produced401; do not restore it.
- Use a distinct authentication storage id jerry-workbuddy-cli through the vendor product configuration mechanism, and a dedicated CODEBUDDY_CONFIG_DIR. The ordinary configuration directory alone does not isolate credentials: vendor credentials use a shared public authentication directory. No credential files or browser tokens were copied; the vendor CLI owns authorization, storage and refresh.
- Selected the existing personal account on the official WorkBuddy browser page. The CLI received authorization; subsequent independent headless processes completed inference.
- First successful inference: WORKBUDDY_OK;6382 input tokens,9 output tokens; vendor billed0.91 credits. WorkBuddy desktop account menu refreshed from700 to699.09 credits, same personal trial account.
- Persistent-process acceptance through scripts/workbuddy-login.py --verify succeeded: WORKBUDDY_OK; vendor billed0.84 credits; session01a19b06-cf9a-7cfc-a420-11e0e3c63c03. Receipt is stored in .local-state/workbuddy-login-status.json, without credentials.

## UI
The settings webpage authorization button starts a bounded CLI browser flow. It uses a lock, a dedicated workspace and no credential logging. After browser authorization it sends one small test request, which consumes account credits; UI explains this. It reports verified only when a result event explicitly completes the expected reply; webpage success and exit0 alone do not count. Re-detection shows the last verified call, not a promise that authorization can never expire.

### End-user onboarding
- WorkBuddy and Codex use the same collapsible subscription connection panel. WorkBuddy exposes download, install connection component, browser login, test connection and refresh according to installation state.
- The packaged backend owns `core/workbuddy_cli.py` and its pinned dependency manifest. Installation downloads official registry packages, checks integrity, rejects unsafe archive entries and preserves an existing component on failure. Users need no separate Node/npm setup: the installed WorkBuddy Electron runtime executes the component.
- All writable component, workspace and receipt paths follow `CONTOP_DATA_DIR`; the native command locates the existing packaged backend runtime rather than a developer checkout path.
- A fresh component installation and real inference passed. The actual returned model was `hy4-preview`; the test receipt billed 0.94 credits. This reused the OS user's existing authorized account, not a newly registered account.
- Settings show the actual test model and billed credits separately. Remaining balance is unavailable in the CLI response and is explicitly labeled unavailable, with a button to view it in WorkBuddy. Missing usage is never displayed as zero.
- Verification: six focused unit tests, TypeScript/Vite production build and Rust cargo check passed; signed macOS development app launched for button-level acceptance.
- Native settings button acceptance at 2026-11-02 15:08:51 Beijing time: clicked Test connection, observed the testing state, then visible success with `hy4-preview`, 0.10 credits and component version 2.179.2. Balance remained explicitly unavailable. This verifies the actual native command, packaged helper route and UI receipt rendering together.

## Limits
These are WorkBuddy account credits, not a free general GPT API. Model availability is governed by WorkBuddy; no claim that Terra is available through it. WorkBuddy is now selectable for local Mac tasks. The adapter currently supports text and accessibility tool results; inline images explicitly require switching to GPT/Codex. Cloud execution and the Browser Use child worker are not connected to this local WorkBuddy account transport.

Official reference: https://www.codebuddy.ai/docs/zh/cli/quickstart

## Local execution provider and refresh
- Settings and local chat include WorkBuddy plus an explicit Refresh button. Availability requires the installed app, component and a verified connection receipt; unavailable accounts are labeled as requiring connection. A refresh checks state without billing another inference.
- WorkBuddyModel implements ADK BaseLlm. The vendor CLI has no built-in tools, no inherited MCP servers, disabled hooks and no inherited settings sources. It returns JSON action requests to ADK; Jerry's existing evaluator, confirmations and desktop lease execute the registered tools. Unknown tool names and malformed responses fail closed. Cancellation/timeout terminates the CLI process group; no other provider is used as a fallback.
- The CLI's json-schema output mechanism caused stop-hook continuation loops during acceptance. The adapter instead uses a single model turn, an explicit JSON protocol and local response validation.
- Real native UI acceptance: refresh exposed WorkBuddy · hy4-preview; selected it in local chat; sent a read-only window_list task; observed completed 查找应用窗口 followed by 窗口数量：114 and WorkBuddy 任务执行成功. No windows were opened, closed or controlled in this task.
- Validation: 32 focused WorkBuddy authorization/adapter and existing GPT/local-chat tests passed; production TypeScript/Vite build passed. No release package was published.
