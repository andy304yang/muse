#!/bin/sh
set -eu
project_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
runtime_dir=${1:-${CONTOP_DATA_DIR:-"$HOME/.contop"}/browser-use}
python3 -m venv "$runtime_dir"
if command -v uv >/dev/null 2>&1; then
  uv --no-config pip install --python "$runtime_dir/bin/python" -r "$project_dir/deployment/browser-use-requirements.txt"
else
  "$runtime_dir/bin/python" -m pip install -r "$project_dir/deployment/browser-use-requirements.txt"
fi
printf 'Browser Use runtime: %s/bin/python\n' "$runtime_dir"
