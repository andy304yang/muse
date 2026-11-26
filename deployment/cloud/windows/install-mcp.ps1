$ErrorActionPreference = 'Stop'
$root = 'C:\ProgramData\JerryCloud'
New-Item -ItemType Directory -Force "$root\mcp-runtime" | Out-Null
Start-Transcript -Path "$root\mcp-install.log" -Append
$env:UV_INSTALL_DIR = "$root\mcp-runtime"
Invoke-RestMethod https://astral.sh/uv/install.ps1 | Invoke-Expression
$uv = "$root\mcp-runtime\uv.exe"
& $uv venv --python 3.14 "$root\windows-mcp-venv"
if ($LASTEXITCODE -ne 0) { throw 'Python environment installation failed' }
$env:UV_HTTP_TIMEOUT = '30'
$p = Start-Process $uv -ArgumentList "pip install --python $root\windows-mcp-venv\Scripts\python.exe --index-url https://mirrors.aliyun.com/pypi/simple windows-mcp==0.8.8" -RedirectStandardError "$root\mcp-pip.log" -RedirectStandardOutput "$root\mcp-pip-out.log" -Wait -PassThru
if ($p.ExitCode -ne 0) { throw 'Windows MCP installation failed; see mcp-pip.log' }
& "$root\windows-mcp-venv\Scripts\python.exe" -c "import importlib.metadata;print(importlib.metadata.version('windows-mcp'))"
Stop-Transcript
