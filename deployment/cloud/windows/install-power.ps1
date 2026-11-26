# Run on the existing Hangzhou Windows host after staging this directory.
# Updates the already-authorized MCP service; does not shut down Windows.
$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\JerryCloud'
$python = "$root\windows-mcp-venv\Scripts\python.exe"
if (-not (Test-Path $python)) { throw 'Existing Jerry Windows MCP installation required' }
if (-not (Test-Path "$root\mcp-token")) { throw 'Existing authentication token required' }
Get-ScheduledTask -TaskName 'Jerry-Windows-MCP' -ErrorAction Stop | Out-Null
& $python -m py_compile "$PSScriptRoot\windows-power.py"
if ($LASTEXITCODE -ne 0) { throw 'Power component validation failed' }
$backup = "$root\start-mcp.before-power-$(Get-Date -Format yyyyMMddHHmmss).ps1"
Copy-Item "$root\start-mcp.ps1" $backup
Copy-Item "$PSScriptRoot\windows-power.py" "$root\windows-power.py" -Force
Stop-ScheduledTask -TaskName 'Jerry-Windows-MCP'
try {
    Copy-Item "$PSScriptRoot\start-mcp.ps1" "$root\start-mcp.ps1" -Force
    Start-ScheduledTask -TaskName 'Jerry-Windows-MCP'
} catch {
    Copy-Item $backup "$root\start-mcp.ps1" -Force
    Start-ScheduledTask -TaskName 'Jerry-Windows-MCP'
    throw
}
Write-Output 'Launcher updated. Verify authenticated GET /jerry/power; no shutdown was requested.'
