# Hangzhou Windows desktop transport

Jerry's existing authenticated Mac/phone gateway remains on the Tencent relay.
The desktop service runs FreeRDP fullscreen inside display :2, so both clients
see the same Windows session. Existing control leases still arbitrate input.

Windows runs the installed Chrome with a separate JerryCloud profile. The
browser debug port listens only on 127.0.0.1:9223. A restricted SSH account
forwards it to relay 127.0.0.1:19223. Do not expose either port publicly.
The Windows scheduled tasks Jerry-Cloud-Tunnel (SYSTEM, startup) and
Jerry-Cloud-Browser (Administrator, interactive logon) keep these services up.

Relay worker environment:

```
JERRY_CLOUD_CDP=http://127.0.0.1:19223
JERRY_CLOUD_DESKTOP_KIND=windows-rdp
JERRY_CLOUD_NAME=杭州 Windows 云电脑
```

Enable jerry-cloud-windows.service and disable jerry-cloud-browser.service.
rdp-session.py reads the private 0600 windows-rdp.json from the worker's
.contop directory. Pin the independently verified RDP certificate; credentials
and private SSH keys must never be committed.

Windows browser tasks operate Jerry Browser, not another ordinary Chrome
profile. Login in that browser. Native Windows apps use the optional
Windows-MCP adapter below; Linux execution tools do not control those apps.
CLI subscription model execution still needs the Mac online; the direct phone
cloud desktop connection itself does not.

Rollback: stop/disable jerry-cloud-windows, restore the backed-up cloud.env
and worker files, enable/start jerry-cloud-browser and restart the worker.

## Windows-MCP

The optional native-app adapter uses CursorTouch/windows-mcp 0.8.8, Python
3.14, with telemetry disabled. Install via install-mcp.ps1. The service binds
127.0.0.1:8091 and requires a random bearer token stored in the protected
ProgramData/JerryCloud/mcp-token file. Only Snapshot, App, Click, Type and
Scroll are enabled, alongside the upstream read-only ControlStatus tool.
No PowerShell, registry or file tools are exposed.

After permission to activate desktop access, stage start-mcp.ps1 and updated
start-tunnel.ps1; permit only the additional relay loopback port 18091 in both
SSH authorized_keys and sshd PermitListen. enable-mcp.ps1 registers the
interactive Administrator task. The worker needs JERRY_WINDOWS_MCP_URL set to
http://127.0.0.1:18091/mcp and JERRY_WINDOWS_MCP_TOKEN set to the same token.
Do not include either token value or private keys in reports or Git.

Jerry wraps all three native app tools with its shared control lease. UIA
observations are short-lived, single-use for input, and cleared on every action.
Observe again after app switching, manual takeover, or any input. Text input
does not automatically press Enter. The app has to expose UIA controls; missing
controls must be reported rather than claiming successful automation.

### Live acceptance — 2026-10-29

Installed version 0.8.8 with Python 3.14.10 on the Hangzhou Windows Server
2022 desktop. The relay port was verified to listen on loopback only, and an
unauthenticated MCP request returned HTTP 401. Jerry cloud chat exercised the
native tools against the real interactive desktop:

- QQ: opening by app name failed; clicking its observed taskbar control
  succeeded, and the foreground login screen exposed QR and login controls.
- WeChat: launch succeeded and the login screen's QR, file-transfer and
  proxy controls were readable.
- Feishu: restore/switch and reading login controls succeeded. Maximize was
  not confirmed and must not be treated as successful.

The upstream service reported USER_CONTROL twice; the agent reobserved rather
than blindly retrying. All apps remained at their login screens. No messages,
credentials, login confirmations or settings were submitted. Logged-in chat
and file workflows, iPhone acceptance, and long-running reliability remain
unverified. Input targets are exact coordinates from fresh UIA observations,
not arbitrary coordinates or numeric element labels.

Validation: 23 adapter/control-handoff tests and 2 desktop label tests passed.

## Native login QR cards

`core/qr_login.py` handles allowlisted 微信/QQ/飞书 login windows. The model
calls `windows_wait_for_login` when observation reports `login_required`.
The tool publishes a bounded `agent_login_qr` event directly to the owner's
chat; cropped PNG bytes and decoded QR payloads never enter the model response
or daily-report observer. Desktop and iOS render the same card, updated in
place. Only the latest attempt retains image bytes, with a 45-second freshness
TTL renewed by observation. While waiting, expiry or a missed capture keeps
the previous image visible with an expiry/refresh message until replacement;
completion, cancellation and errors remove it.

The shared control lease pauses task time while waiting. QR expiry refreshes
the card without ending the task; the default wait has no login deadline.
Explicit cancellation and manual takeover remain available.
A manual takeover invalidates the waiter; it never reclaims a user's live
control session. Only an observed refresh-QR control is clicked. Upstream
USER_CONTROL backoff is retried for snapshots, never for mutations. Full UIA
reads verify the foreground app. Screenshot-only reads may reuse its QR
control coordinates for at most 30 seconds within the unchanged lease because
upstream fast snapshots omit window metadata. Standard QR codes are cropped
from detected positions. Branded QQ codes use a bounded crop around the
observed control with a contrast check, without reconstructing a login URL.

Login success requires two full observations of the app's main navigation,
without login markers. A vanished QR, closed window or blank screen is not
success. Upon verification the paused call returns, allowing the original
agent task to continue after fresh observation. CAPTCHA and unsupported login
screens still use manual help. This is native-app support, not a universal
website or payment-code detector.

2026-10-29 acceptance: QQ and WeChat QR cards were visually observed in the
Mac Jerry chat against the actual Hangzhou Windows clients. The updated iOS
Release was signed with the existing profile, installed on the paired iPhone,
and its newest-task auto-scroll was observed. Phone QR visual acceptance is
still pending because iPhone Mirroring disconnected while the phone was in
use. The owner explicitly requested display-only tests: no account was logged
in and real post-login task continuation remains unverified. Backend tests
cover two-observation success, cancellation, timeout and manual takeover.
Feishu OCR can split Chinese labels into single words; words are combined only
within the same screen row, sorted by X. Decoded Feishu QR pixels must lie in
the observed passport login column, between its login title and remember-login
checkbox. This does not broaden capture to arbitrary background codes.

Feishu final acceptance: the real expired QR was refreshed through its freshly
observed refresh control, then a PNG card (8,724 base64 characters) appeared
in Mac Jerry with AX label `飞书登录二维码`. Evidence is saved locally under
`.local-state/windows-mcp/evidence/{qq,wechat,feishu}-login-card.png`.
All 47 focused backend tests pass. The iPhone later reported "未找到 iPhone",
so no phone QR screenshot is claimed. Display-only test tasks were stopped.

### Hybrid observations (2026-10-30)

`windows_screenshot` returns a fast screenshot with a single-use observation
ID; `windows_input` accepts in-bounds image pixel coordinates for that ID,
including `double_click`. `windows_observe` retains exact-control targeting
when text or controls need inspection. Both use the same upstream ownership
gate and Jerry lease. Failed actions are never blindly retried.

Windows screenshots are kept transiently on the execution agent, removed
from persisted tool results, and attached as real JPEG model input on the next
turn. The Codex subscription proxy accepts bounded inline PNG/JPEG inputs,
writes private per-request temporary files, passes `--image` to the official
CLI and deletes them on process exit. It never fetches URLs or arbitrary local
files. Other subscription providers still reject image input explicitly.
The QR-card transport itself remains separate from model input; ordinary
visual observations may of course contain the application's visible login UI.

Login inspection now reads UIA without vision, then captures the fast frame,
and retries initial read-only recognition up to three times inside the same
lease. This avoids sending transient recognition failures back through repeated
model turns. Waiting has no default timeout and keeps the last image during
refresh. Only verified login, explicit stop, manual takeover or an actual error
ends that waiter.

The RDP transport uses a 16-bit low-bandwidth profile with compression,
wallpaper/animation suppression and bounded automatic reconnection. This does
not disable certificate pinning or the Windows-MCP control gate. It reduces
presentation overhead but cannot guarantee stability on a lossy network.

For Codex desktop turns the CLI bridge now explicitly defaults to low reasoning
when the caller supplies no effort, while honoring supported explicit effort.
The model selection is unchanged. Windows snapshots retry bounded transient
CONTROL_UNAVAILABLE or missing-image responses internally; input actions are
never automatically replayed. End-to-end acceptance timing includes all model
turns and final response, separate from adapter-only timings.

Current user-selected desktop mode: screenshot + coordinate input only. The agent tool catalog exposes windows_screenshot, windows_input and windows_wait_for_login; UIA observe and named-app launch are no longer offered to the model. QR monitoring retains private UIA checks for safe login/refresh detection. Low reasoning remains enabled; this does not remove model latency.

For explicit open-app intents, the execution agent preloads a fresh screenshot
under its control lease before the first model call. windows_input executes one
validated action and returns a fresh post-action screenshot, with a new one-use
observation token. The model must verify the image before claiming success.
A failed verification capture returns partial/action_status=success so the
model reobserves instead of replaying the action. This removes the two model
turns previously spent asking to take screenshots.

## Explicit shutdown button (deployed 2026-11-02)

Mac and iOS expose **关闭云电脑** only for the cloud desktop. A read-only
preflight obtains the current power-service generation; the user must confirm
before the client sends POST `/api/cloud-worker/shutdown`. A stale confirmation
is rejected. The worker fences input, cancels/drains the current task, then calls
a fixed authenticated endpoint on Windows. It never invokes a model or a shell
on the Mac/Linux worker. Network errors are not retried or labeled powered off.

Stage `windows-power.py` beside `start-mcp.ps1` under
`C:\ProgramData\JerryCloud`, then update the existing `Jerry-Windows-MCP` task
launcher. The wrapper keeps the existing loopback port and authentication and
adds `/jerry/power`; it exposes no new model tool, public port, or credentials.
Deploy `core/cloud_power.py`, `cloud_worker.py`, `core/mobile_cloud.py` and
`core/cloud_gateway.py` to their corresponding local/cloud runtimes. The mobile
bridge supports both local pairing and direct cloud pairing.

Read-only acceptance: GET `/jerry/power` must return 401 without authorization,
200 plus `state=running` with the existing token. Confirm the button opens a
confirmation and Cancel produces no shutdown POST. Do **not** use an actual
shutdown as a deployment smoke test. The fixed Windows command is
`shutdown.exe /s /t 0` (no `/f`); unsaved applications may prevent shutdown.
`requested` means command accepted, not verified power-off. Starting the ECS
instance again is currently performed in the Alibaba Cloud console.

Deployment acceptance (2026-11-02): Hangzhou Windows Cloud Assistant execution
`t-hz071ve45vl14w0` completed with exit 0. Authenticated status returned running;
unauthenticated status returned 401. The worker files were backed up under
`/opt/jerry-cloud/backups/power-20261102` before deployment. The signed Mac dev
app was rebuilt/relaunched, and its real confirmation dialog was opened and
cancelled successfully. A negative `confirmed:false` request returned 400,
followed by running status with the same service generation. The iPhone build
was installed; its real native confirmation alert was opened through Devices >
Cloud devices > Shutdown and cancelled successfully, returning to the live desktop.
Final status remained running with the same service generation. Screenshots are
recorded locally in `.local-state/power-acceptance/`.
No confirmed shutdown request was sent; actual Windows shutdown is untested.
