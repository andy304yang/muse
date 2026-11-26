#!/bin/bash
# Shared launch policy. Never emit TURN credentials into command-line arguments.
jerry_configure_network() {
  local jerry_mode="$1" jerry_data_path="$2"
  if [[ "$jerry_mode" == auto ]]; then
    if [[ -f "$jerry_data_path/relay.json" ]]; then jerry_mode=remote; else jerry_mode=local; fi
  fi
  export CONTOP_HOST=127.0.0.1
  export CONTOP_RELAY_CONFIG=''
  export CONTOP_ICE_SERVERS='[]'
  case "$jerry_mode" in
    remote|relay-only)
      [[ -f "$jerry_data_path/relay.json" ]] || { printf 'Private relay configuration is missing.\n' >&2; return 1; }
      if [[ "$jerry_mode" == remote ]]; then export CONTOP_HOST=0.0.0.0; fi
      export CONTOP_RELAY_CONFIG="$jerry_data_path/relay.json"
      # Absence means the backend reads TURN from the private relay config.
      unset CONTOP_ICE_SERVERS
      ;;
    lan) export CONTOP_HOST=0.0.0.0 ;;
    local) ;;
    *) printf 'Unknown network mode.\n' >&2; return 2 ;;
  esac
}
