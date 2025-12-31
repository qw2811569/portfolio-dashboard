#!/usr/bin/env bash

resolve_bridge_url() {
  local raw="${1:-}"
  local prefix="${2:-/agent-bridge}"
  local url rest scheme authority path_part

  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  if [[ -z "$raw" ]]; then
    return 1
  fi

  case "$raw" in
    http://*|https://*) url="$raw" ;;
    *) url="https://$raw" ;;
  esac

  while [[ "$url" == */ ]]; do
    url="${url%/}"
  done

  prefix="/${prefix#/}"
  prefix="${prefix%/}"

  scheme="${url%%://*}"
  rest="${url#*://}"
  authority="${rest%%/*}"
  path_part=""
  if [[ "$rest" == */* ]]; then
    path_part="/${rest#*/}"
  fi
  path_part="${path_part%/}"

  if [[ -z "$scheme" || -z "$authority" || "$scheme" == "$url" ]]; then
    return 1
  fi

  case "$path_part" in
    ""|"/")
      path_part="$prefix"
      ;;
    "$prefix"|"$prefix"/*)
      path_part="$prefix"
      ;;
    *"$prefix"/*)
      path_part="${path_part%%"$prefix"/*}$prefix"
      ;;
    *"$prefix")
      ;;
    *)
      path_part="${path_part%/}$prefix"
      ;;
  esac

  while [[ "$path_part" == *"$prefix$prefix"* ]]; do
    path_part="${path_part//$prefix$prefix/$prefix}"
  done

  printf '%s://%s%s\n' "$scheme" "$authority" "$path_part"
}

resolveBridgeUrl() {
  resolve_bridge_url "$@"
}
