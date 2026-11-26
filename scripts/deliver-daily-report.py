#!/usr/bin/env python3
"""Deliver a reviewed report to this installation's private Jerry cloud worker."""
import argparse
import json
import subprocess
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--id', required=True)
parser.add_argument('--title', required=True)
parser.add_argument('--file', required=True)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
config = json.loads((root / '.local-state/cloud.json').read_text())
body = Path(args.file).read_text()
if not body.strip() or len(body) > 16000:
    raise SystemExit('Report must contain 1–16000 characters')
payload = json.dumps({'id': args.id, 'title': args.title, 'body': body}, ensure_ascii=False)
# The credential is read only on the cloud host and never printed or sent to the phone.
remote = '''import json,sys,urllib.request
payload=json.load(sys.stdin)
env=dict(line.strip().split("=",1) for line in open("/home/jerry-cloud/.contop/cloud.env") if "=" in line and not line.startswith("#"))
headers={"Authorization":"Bearer "+env["JERRY_CLOUD_TOKEN"],"Content-Type":"application/json"}
request=urllib.request.Request("http://127.0.0.1:8875/api/reports",data=json.dumps(payload).encode(),headers=headers,method="POST")
ack=json.load(urllib.request.urlopen(request,timeout=15))
request=urllib.request.Request("http://127.0.0.1:8875/api/local-chat/status",headers=headers)
state=json.load(urllib.request.urlopen(request,timeout=15))
verified=any(r["id"]==payload["id"] and r["body"]==payload["body"] for r in state.get("reports",[]))
if not ack.get("ok") or not verified: raise SystemExit("Delivery could not be verified")
print(json.dumps({"ok":True,"id":payload["id"],"verified":True,"duplicate":ack.get("duplicate",False)}))
'''
import shlex
command = 'sudo -n /opt/jerry-cloud/.venv/bin/python -c ' + shlex.quote(remote)
result = subprocess.run(['ssh', '-i', config['ssh_key'], '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', config['ssh_user']+'@'+config['ssh_host'], command], input=payload, text=True, timeout=40, capture_output=True)
if result.returncode:
    raise SystemExit('Jerry cloud report delivery failed; report retained locally. Check worker connectivity and authentication.')
print(result.stdout.strip())
