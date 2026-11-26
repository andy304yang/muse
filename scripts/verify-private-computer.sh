#!/bin/bash
# Focused deterministic regression gate. Does not operate the actual desktop.
set -euo pipefail
jerry_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
export CONTOP_DATA_DIR="$jerry_repo/.local-state/verification"
export CONTOP_SKIP_BOOTSTRAP=1
export OTEL_SDK_DISABLED=true
export GEMINI_API_KEY="" OPENAI_API_KEY="" ANTHROPIC_API_KEY="" OPENROUTER_API_KEY=""
cd "$jerry_repo/contop-server"
uv run --no-sync pytest -q \
  tests/unit/test_private_api.py \
  tests/unit/test_private_paths.py \
  tests/unit/test_control_lease.py \
  tests/unit/test_execution_handoff.py \
  tests/unit/test_private_handoff_peer.py \
  tests/unit/test_private_handoff_races.py \
  tests/integration/test_private_webrtc_handoff.py
cd "$jerry_repo/contop-mobile"
npm run typecheck:app
npm test -- --runInBand \
  stores/useControlStore.test.ts \
  hooks/useWebRTC.control.test.ts \
  components/HumanControlBar.test.tsx \
  components/ManualControlOverlay.test.tsx \
  services/revokeDevice.test.ts \
  services/aiSettings.test.ts \
  services/providers/runtime.test.ts
cd "$jerry_repo/contop-desktop"
node --test tests/keyless-start.test.mjs
npm run build
printf '\nFocused checks passed. Native packages, real model calls and phone/Mac takeover still require separate verification.\n'
