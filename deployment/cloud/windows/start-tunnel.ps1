$ErrorActionPreference='Continue'
while ($true) {
    & "$env:WINDIR\System32\OpenSSH\ssh.exe" -NT -i C:\ProgramData\JerryCloud\tunnel_key -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=C:\ProgramData\JerryCloud\known_hosts -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -R 127.0.0.1:19223:127.0.0.1:9223 -R 127.0.0.1:18091:127.0.0.1:8091 jerry-windows-link@81.71.29.84 2>&1 | Out-File C:\ProgramData\JerryCloud\tunnel-last.log -Encoding utf8
    Start-Sleep -Seconds 5
}
