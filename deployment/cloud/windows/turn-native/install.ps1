$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = 'C:\ProgramData\JerryCloud'
$turnRoot = "$root\turn-native"
$localService = '*S-1-5-19'
if (!(Test-Path "$root\jerry-turn.exe") -or !(Test-Path "$root\turn-native.json")) { throw 'Stage the executable and private configuration first' }
Stop-ScheduledTask 'Jerry-Native-TURN' -ErrorAction SilentlyContinue
Get-Process jerry-turn -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$root\*" } | Stop-Process -Force
New-Item -ItemType Directory -Path "$turnRoot\logs" -Force | Out-Null
& icacls $root /grant ($localService+':(X)') | Out-Null
& icacls $turnRoot /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' ($localService+':(OI)(CI)RX') | Out-Null
Copy-Item "$root\jerry-turn.exe" "$turnRoot\jerry-turn.exe" -Force
Copy-Item "$root\turn-native.json" "$turnRoot\config.json" -Force
& icacls "$turnRoot\config.json" /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F' ($localService+':R') | Out-Null
& icacls "$turnRoot\logs" /grant ($localService+':(OI)(CI)M') | Out-Null
$exe = "$turnRoot\jerry-turn.exe"
$action = New-ScheduledTaskAction -Execute $exe -Argument "-config $turnRoot\config.json -log-file $turnRoot\logs\service.log" -WorkingDirectory $turnRoot
$principal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Jerry-Native-TURN' -Action $action -Principal $principal -Settings $settings -Trigger (New-ScheduledTaskTrigger -AtStartup) -Force | Out-Null
Remove-NetFirewallRule -Name Jerry-Native-TURN-UDP,Jerry-Native-TURN-TCP -ErrorAction SilentlyContinue
New-NetFirewallRule -Name Jerry-Native-TURN-UDP -DisplayName 'Jerry authenticated TURN UDP' -Direction Inbound -Action Allow -Protocol UDP -LocalPort 3478,'49160-49199' -Program $exe -Profile Any | Out-Null
New-NetFirewallRule -Name Jerry-Native-TURN-TCP -DisplayName 'Jerry authenticated TURN TCP' -Direction Inbound -Action Allow -Protocol TCP -LocalPort 3478 -Program $exe -Profile Any | Out-Null
Start-ScheduledTask 'Jerry-Native-TURN'
Write-Output 'TURN task installed as LOCAL SERVICE; provider firewall not changed'
