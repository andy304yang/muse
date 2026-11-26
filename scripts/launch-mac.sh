#!/bin/bash
# Launch the built .app through LaunchServices so TCC sees the app identity.
# No system permission changes, global environment writes, or process killing.
set -euo pipefail
jerry_repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
jerry_network_mode=auto
jerry_bundle="$jerry_repo/contop-desktop/src-tauri/target/release/bundle/macos/jerry助手.app"
jerry_installed="$HOME/Applications/jerry助手.app"
if [[ -d "$jerry_installed" ]]; then jerry_bundle="$jerry_installed"; fi
for jerry_arg in "$@"; do
  case "$jerry_arg" in
    --lan) jerry_network_mode=lan ;;
    --remote) jerry_network_mode=remote ;;
    --relay-only) jerry_network_mode=relay-only ;;
    --local) jerry_network_mode=local ;;
    --development) jerry_bundle="$jerry_repo/contop-desktop/src-tauri/target/debug/jerry助手 开发版.app" ;;
    *) printf 'Usage: bash scripts/launch-mac.sh [--development] [--lan | --remote | --relay-only | --local]\n' >&2; exit 2 ;;
  esac
done
[[ -d "$jerry_bundle" ]] || { printf 'Selected application bundle has not been built.\n' >&2; exit 1; }
jerry_data="${CONTOP_DATA_DIR:-$jerry_repo/.local-state}"
[[ "$jerry_data" = /* ]] || { printf 'CONTOP_DATA_DIR must be absolute.\n' >&2; exit 1; }
source "$jerry_repo/scripts/mac-network.sh"
jerry_configure_network "$jerry_network_mode" "$jerry_data"
printf 'Launching the built Mac app. If it is already running, quit it first for launch configuration changes to take effect.\n'
jerry_network=(--env 'CONTOP_ICE_SERVERS=[]' --env 'CONTOP_RELAY_CONFIG=')
if [[ -n "$CONTOP_RELAY_CONFIG" ]]; then
  [[ -f "$jerry_data/relay.json" ]] || { printf 'Private relay configuration is missing.\n' >&2; exit 1; }
  unset CONTOP_ICE_SERVERS
  jerry_network=(--env "CONTOP_RELAY_CONFIG=$jerry_data/relay.json")
fi
exec /usr/bin/open \
  --env "CONTOP_DATA_DIR=$jerry_data" \
  --env "CONTOP_PORT=${CONTOP_PORT:-8765}" \
  --env "CONTOP_HOST=$CONTOP_HOST" \
  --env "CONTOP_SKIP_BOOTSTRAP=1" \
  "${jerry_network[@]}" \
  --env "OTEL_SDK_DISABLED=true" \
  "$jerry_bundle"
