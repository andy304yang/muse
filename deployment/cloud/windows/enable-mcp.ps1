# Run after staging start-mcp.ps1 and mcp-token in the existing protected directory.
$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\JerryCloud'
if (-not (Test-Path "$root\windows-mcp-venv\Scripts\windows-mcp.exe")) { throw 'MCP is not installed' }
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -WindowStyle Hidden -File C:\ProgramData\JerryCloud\start-mcp.ps1'
$principal = New-ScheduledTaskPrincipal -UserId 'Administrator' -LogonType Interactive -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'Jerry-Windows-MCP' -Action $action -Principal $principal -Settings $settings -Trigger (New-ScheduledTaskTrigger -AtLogOn -User 'Administrator') -Force | Out-Null
Start-ScheduledTask 'Jerry-Windows-MCP'
Stop-ScheduledTask 'Jerry-Cloud-Tunnel'
Get-CimInstance Win32_Process -Filter "Name='ssh.exe'" | Where-Object { $_.CommandLine -like '*jerry-windows-link@81.71.29.84*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-ScheduledTask 'Jerry-Cloud-Tunnel'
Write-Output 'Jerry Windows MCP task started; encrypted tunnel restarted.'
