#!/bin/sh
set -eu
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
runtime=${1:-${CONTOP_DATA_DIR:-"$HOME/.contop"}/openadapt}
uv venv --python 3.12 --allow-existing "$runtime"
uv pip install --python "$runtime/bin/python" -r "$repo/deployment/cloud/openadapt-requirements.txt"
"$runtime/bin/playwright" install chromium
