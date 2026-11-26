#!/bin/bash
# Stable signed development shell + Vite HMR. No installer or TCC changes.
set -euo pipefail
jerry_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
if [[ -x "$jerry_repo/.toolchains/cargo/bin/cargo" ]]; then
  export RUSTUP_HOME="$jerry_repo/.toolchains/rustup"
  export CARGO_HOME="$jerry_repo/.toolchains/cargo"
  export PATH="$CARGO_HOME/bin:$PATH"
fi
jerry_action=run
jerry_network_mode=auto
for jerry_arg in "$@"; do
  case "$jerry_arg" in
    --lan) jerry_network_mode=lan ;;
    --remote) jerry_network_mode=remote ;;
    --relay-only) jerry_network_mode=relay-only ;;
    --local) jerry_network_mode=local ;;
    --check) jerry_action=check ;;
    --build) jerry_action=build ;;
    --prepare-desktop) jerry_action=prepare ;;
    -h|--help)
      printf '%s\n' \
        'Usage: bash scripts/dev-mac.sh [--remote | --relay-only | --lan | --local] [--check | --prepare-desktop | --build]' \
        'Default: signed development shell + Vite HMR + Python reload, data in .local-state.' \
        '--lan: bind backend to 0.0.0.0 for a phone on the same trusted Wi-Fi; no tunnel.' \
        '--relay-only: keep the admin listener on loopback and enable the restricted private signaling relay.' \
        '--remote: enable Wi-Fi plus the configured private relay for cellular access.' \
        'Default: restore private relay when relay.json exists; otherwise local-only. --local disables remote access.' \
        '--check: read-only prerequisites; never launches the app or requests permissions.' \
        '--prepare-desktop: npm ci in contop-desktop only; does not prepare the Python backend.' \
        '--build: compile a local .app developer bundle without a DMG or starting the app.' \
        'Overrides: CONTOP_DATA_DIR (absolute), CONTOP_PORT, UV_PROJECT_ENVIRONMENT, JERRY_SIGNING_IDENTITY.' \
        'CONTOP_SKIP_BOOTSTRAP defaults to 1; prepare backend dependencies separately per README.'
      exit 0 ;;
    *) printf 'Unknown option: %s\n' "$jerry_arg" >&2; exit 2 ;;
  esac
done
export CONTOP_DATA_DIR="${CONTOP_DATA_DIR:-$jerry_repo/.local-state}"
export CONTOP_PORT="${CONTOP_PORT:-8765}"
source "$jerry_repo/scripts/mac-network.sh"
jerry_configure_network "$jerry_network_mode" "$CONTOP_DATA_DIR"
export CONTOP_SKIP_BOOTSTRAP="${CONTOP_SKIP_BOOTSTRAP:-1}"
export UV_PROJECT_ENVIRONMENT="${UV_PROJECT_ENVIRONMENT:-$jerry_repo/contop-server/.venv}"
if [[ "$jerry_action" == prepare ]]; then
  cd "$jerry_repo/contop-desktop"
  exec npm ci
fi
if [[ "$jerry_action" == build ]]; then
  export APPLE_SIGNING_IDENTITY
  APPLE_SIGNING_IDENTITY="$(node "$jerry_repo/scripts/mac-signing.mjs")"
  cd "$jerry_repo/contop-desktop"
  exec npm run tauri -- build --bundles app
fi
bash "$jerry_repo/scripts/mac-doctor.sh"
if [[ "$jerry_action" == check ]]; then exit 0; fi
umask 077
mkdir -p "$CONTOP_DATA_DIR"
printf '\nStarting jerry助手 开发版. The app starts its server automatically.\n'
if [[ "$CONTOP_HOST" == 0.0.0.0 ]]; then
  printf 'LAN enabled; pair your phone on the same Wi-Fi using the Mac LAN address (not localhost).\n'
fi
exec node "$jerry_repo/scripts/mac-dev.mjs"
