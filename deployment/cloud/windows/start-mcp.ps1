$env:ANONYMIZED_TELEMETRY = 'false'
$env:PYTHONIOENCODING = 'utf-8'
$env:WINDOWS_MCP_AUTH_KEY = (Get-Content 'C:\ProgramData\JerryCloud\mcp-token' -Raw).Trim()
$env:WINDOWS_MCP_TOOLS = 'Snapshot,App,Click,Type,Scroll'
& 'C:\ProgramData\JerryCloud\windows-mcp-venv\Scripts\python.exe' 'C:\ProgramData\JerryCloud\windows-power.py' serve --transport streamable-http --host 127.0.0.1 --port 8091 *>> 'C:\ProgramData\JerryCloud\mcp-server.log'
