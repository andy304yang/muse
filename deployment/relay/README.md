> 当前品牌名为 **Dodo 嘟嘟**（2026-10-20 更名）。下文历史验收记录、既有部署路径和兼容标识中的旧名称保留供追溯。

# Jerry personal relay

Owner-approved deployment: 2026-10-16, Tencent Lighthouse 81.71.29.84.
Existing website services/ports stay unchanged. No model API credentials are
uploaded to this server. The cloud gateway terminates WSS and therefore sees
signaling metadata and pairing tokens in memory; WebRTC media/data use DTLS.
Do not describe this as trustless signaling or a production security audit.

## Components

- Public `wss://pippet.cn:9443/ws/signaling`: bounded signaling-only Python gateway.
- Mac outbound SSH as `jerry-tunnel`, remote forwarding only:
  cloud `127.0.0.1:18765` → Mac `127.0.0.1:18766`.
- Mac 18766 has only the authenticated WebSocket route. No settings, keys, QR,
  docs, or admin routes; normal Mac admin listener is never forwarded.
- Authenticated coturn: TCP/UDP 3478; relay UDP 49160–49199.
- Services `jerry-signaling` and `jerry-turn`: separate non-admin users, quotas,
  CPU/memory limits. Default `coturn.service` remains masked.
- Secret files in ignored `.local-state/relay.json` and `relay-deploy/`.
  Never publish them, the generated bootstrap, logs containing secrets, or QR.

## Mac and iPhone

Quit the Mac app, then run `bash scripts/dev-mac.sh` for development or
`bash scripts/launch-mac.sh` for the built app. Both launchers automatically restore
the relay when the private config exists; the app starts its server automatically.
Use `--remote` to require the relay, `--lan` for Wi-Fi only, or `--local` to disable
remote access.
Standard LaunchServices launch is required for macOS TCC identity. Enable both
Screen Recording and Accessibility for the actual Jerry app; restart afterward.
Keep Mac awake and connected to the internet. Closing its server stops remote access.

Install the signed iPhone build, use **重新扫码更新配置**, and scan the Mac's permanent
QR. Old saved pairing payloads do not gain relay credentials automatically.
Do not Forget Connection or use Generate Temp QR for this setup.
The initial relay phone build incorrectly removed `signaling_url` when saving
permanent pairing. The follow-up fix preserves it (first scan and refresh scan
regression tests); install the fixed build and scan again to replace the old
stored payload. Updating the binary alone cannot recover an already erased URL.
After re-pairing, disable Wi-Fi **in iPhone Settings**, leave cellular enabled,
reconnect and verify live video and mouse movement after **我来接管**. Only that
human check confirms the actual carrier path; local synthetic checks do not.

## Verification and operations

`contop-server/.venv/bin/python deployment/relay/verify.py` tests public TLS,
admin-route isolation, missing-token rejection, and authenticated TURN-only
bidirectional data through both UDP and TCP. It does not control the computer.

Server read-only checks: `systemctl is-active jerry-signaling jerry-turn`,
`ss -lntup`, `df -h /`, and `curl https://pippet.cn:9443/health`.
Health means gateway running, not Mac/phone connection readiness.

The current pippet.cn certificate expires **2026-11-05**. Renewal belongs to the
existing website setup. **After successful certificate renewal, restart only
`jerry-signaling.service`**, because systemd LoadCredential snapshots the files
at service startup. No automatic Jerry reload hook has been installed.

Rollback without deleting data: stop/disable only `jerry-signaling` and
`jerry-turn`; quit Mac app and relaunch `--lan`. Remove only the two explicitly
labelled Jerry UDP firewall rules if desired. Do not alter existing broad TCP
rules, SSH service, website configuration or certificates as part of rollback.

## Known limits / security follow-up

- Existing IPv4/IPv6 TCP 1–65535 firewall allowance predates this deployment and
  was preserved to avoid disrupting other services. This is a security risk.
- Previously observed host security alerts remain unresolved; personal testing
  only. Treat cloud host as not yet security-audited.
- Relay is on a shared 3 Mbps server; bandwidth/quotas may limit frame rate.
- No promise of unattended Mac wake, login-screen control, automatic launch on
  login, or phone background execution. The Mac app/server must stay running.
- Production should use isolated hosting, revocable per-device TURN credentials,
  certificate renewal monitoring and independently audited access controls.
