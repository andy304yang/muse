$ErrorActionPreference='Stop'
$chrome='C:\Program Files\Google\Chrome\Application\chrome.exe'
$profile='C:\Users\Administrator\AppData\Local\JerryCloud\Chrome'
try { $null=Invoke-RestMethod http://127.0.0.1:9223/json/version -TimeoutSec 2; exit 0 } catch {}
Start-Process $chrome -ArgumentList @('--user-data-dir="'+$profile+'"','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9223','--no-first-run','--no-default-browser-check','--start-maximized','https://www.baidu.com')
