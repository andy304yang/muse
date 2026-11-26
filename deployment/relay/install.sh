#!/bin/bash
# Execute only on the user-approved Lighthouse host, with payload in /opt/jerry-relay.
# Does not edit Docker, existing websites, their certificates, or their ports.
set -euo pipefail
test "$(id -u)" = 0
test -f /opt/jerry-relay/gateway.py
test -f /opt/jerry-relay/tunnel.pub
test -f /opt/jerry-relay/turnserver.conf
test ! -e /etc/ssh/sshd_config.d/90-jerry-tunnel.conf
test ! -e /etc/systemd/system/jerry-signaling.service
test ! -e /etc/systemd/system/jerry-turn.service
if ss -lntup | grep -Eq ':(9443|3478|18765)\b'; then
  printf 'Reserved relay port is occupied; refusing deployment.\n' >&2
  exit 1
fi
# Prevent the package's default TURN service starting without our auth policy.
# Only mask a not-yet-installed service; never override an existing coturn service.
if dpkg-query -W -f='${Status}' coturn 2>/dev/null | grep -q 'install ok installed'; then
  printf 'Existing coturn detected; refusing to replace configuration.\n' >&2
  exit 1
fi
systemctl mask coturn.service
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
apt-get install -y --no-install-recommends coturn python3-aiohttp
id jerry-tunnel >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/jerry-tunnel --shell /usr/sbin/nologin jerry-tunnel
id jerry-relay >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin jerry-relay
install -d -m 700 -o jerry-tunnel -g jerry-tunnel /var/lib/jerry-tunnel/.ssh
{
  printf 'restrict,port-forwarding,permitlisten="127.0.0.1:18765",command="/usr/sbin/nologin" '
  cat /opt/jerry-relay/tunnel.pub
} > /var/lib/jerry-tunnel/.ssh/authorized_keys
chown jerry-tunnel:jerry-tunnel /var/lib/jerry-tunnel/.ssh/authorized_keys
chmod 600 /var/lib/jerry-tunnel/.ssh/authorized_keys
cat > /etc/ssh/sshd_config.d/90-jerry-tunnel.conf <<'SSH'
Match User jerry-tunnel
    AllowTcpForwarding remote
    AllowStreamLocalForwarding no
    PermitListen 127.0.0.1:18765
    GatewayPorts no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTTY no
    PasswordAuthentication no
    MaxSessions 0
Match all
SSH
sshd -t
systemctl reload ssh.service
install -d -m 755 /etc/jerry-relay
install -m 640 -o root -g turnserver /opt/jerry-relay/turnserver.conf /etc/jerry-relay/turnserver.conf
chmod 600 /opt/jerry-relay/turnserver.conf
cat > /etc/systemd/system/jerry-signaling.service <<'SERVICE'
[Unit]
Description=Dodo private signaling gateway (no admin API)
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=jerry-relay
Group=jerry-relay
WorkingDirectory=/opt/jerry-relay
ExecStart=/usr/bin/python3 /opt/jerry-relay/gateway.py
LoadCredential=tls-cert:/opt/letsencrypt/live/pippet.cn/fullchain.pem
LoadCredential=tls-key:/opt/letsencrypt/live/pippet.cn/privkey.pem
Restart=on-failure
RestartSec=5
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
RestrictSUIDSGID=yes
MemoryMax=96M
CPUQuota=25%
TasksMax=32
LogRateLimitIntervalSec=30s
LogRateLimitBurst=30
[Install]
WantedBy=multi-user.target
SERVICE
cat > /etc/systemd/system/jerry-turn.service <<'SERVICE'
[Unit]
Description=Dodo authenticated TURN relay
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=turnserver
Group=turnserver
ExecStart=/usr/bin/turnserver -c /etc/jerry-relay/turnserver.conf
Restart=on-failure
RestartSec=5
RuntimeDirectory=jerry-turn
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
RestrictSUIDSGID=yes
MemoryMax=128M
CPUQuota=25%
TasksMax=32
LogRateLimitIntervalSec=30s
LogRateLimitBurst=30
[Install]
WantedBy=multi-user.target
SERVICE
systemctl daemon-reload
systemctl enable --now jerry-signaling.service jerry-turn.service
systemctl is-active jerry-signaling.service jerry-turn.service
sshd -T -C user=jerry-tunnel,host=localhost,addr=127.0.0.1 | grep -E '^(allowtcpforwarding|permitlisten|gatewayports|maxsessions|passwordauthentication) '
curl --retry 5 --retry-connrefused --retry-delay 1 --max-time 10 --resolve pippet.cn:9443:127.0.0.1 -fsS https://pippet.cn:9443/health
curl --max-time 10 --resolve pippet.cn:443:127.0.0.1 -fsS -o /dev/null -w '\nPIPPET=%{http_code}\n' https://pippet.cn/
df -h /
