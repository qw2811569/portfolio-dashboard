#!/usr/bin/env bash
# 本機預覽 3002 的檢查／前景入口（PD-20）
#
#   bash scripts/ensure-server.sh               只檢查：127.0.0.1:3002 的 / 是否 200 且等於 dist/index.html
#   source scripts/ensure-server.sh             同上，以 return 交回狀態，呼叫端繼續執行（不改呼叫端的 shell 選項）
#   bash scripts/ensure-server.sh --foreground  啟動前檢查後 exec 前景 server（供手動或唯一主管使用；不可 source）
#
# 舊版每 60 秒被 launchd 叫起、`nohup npx serve … &` 背景啟動並讀寫共用 /tmp/local-server.pid、
# 必要時 kill 該 PID。該作法已移除：這支不寫也不讀任何 pidfile、不對任何程序送訊號、不背景啟動、
# 不現場 build、不用 npx。保活只由 config/launchd/com.portfolio.local-server.plist.template
# 這唯一主管負責；見 docs/runbooks/local-preview-3002.md。

_pd_ensure_server_main() {
  local root_dir port url dist_dir server_js node_bin
  root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  # 測試可用 PD_PREVIEW_PORT／PD_PREVIEW_DIST 指向非 3002 測試埠與合成 dist；正式不設。
  port="${PD_PREVIEW_PORT:-3002}"
  url="http://127.0.0.1:${port}"
  dist_dir="${PD_PREVIEW_DIST:-${root_dir}/dist}"
  server_js="${root_dir}/scripts/local-preview-server.mjs"

  _pd_find_node() {
    if [[ -n "${PD_PREVIEW_NODE:-}" ]]; then
      printf '%s\n' "$PD_PREVIEW_NODE"
    elif [[ -x "/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node" ]]; then
      printf '%s\n' "/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
    elif command -v node >/dev/null 2>&1; then
      command -v node
    elif [[ -x "$HOME/.nvm/versions/node/v24.13.1/bin/node" ]]; then
      printf '%s\n' "$HOME/.nvm/versions/node/v24.13.1/bin/node"
    else
      return 1
    fi
  }

  case "${1:-}" in
    --foreground)
      if [[ "${_PD_ENSURE_SOURCED:-0}" == 1 ]]; then
        echo "[ensure-server] ❌ --foreground 會 exec 取代目前 shell，不可用 source 執行" >&2
        return 64
      fi
      if [[ ! -f "$dist_dir/index.html" ]]; then
        echo "[ensure-server] ❌ 缺 ${dist_dir}/index.html；先自行 build，這裡不現場 build" >&2
        return 78
      fi
      node_bin="$(_pd_find_node)" || {
        echo "[ensure-server] ❌ 找不到 node" >&2
        return 78
      }
      exec "$node_bin" "$server_js" serve --root "$dist_dir" --port "$port"
      ;;
    "")
      node_bin="$(_pd_find_node)" || {
        echo "[ensure-server] ❌ 找不到 node" >&2
        return 1
      }
      if [[ -f "$dist_dir/index.html" ]] &&
        "$node_bin" "$server_js" verify --root "$dist_dir" --url "$url" >/dev/null 2>&1; then
        echo "[ensure-server] ✅ 預覽正常 (${url}，內容等於 ${dist_dir}/index.html)"
        return 0
      fi
      echo "[ensure-server] ❌ ${url} 未回應或內容不是本 repo 的 dist/index.html" >&2
      echo "[ensure-server]    不會自動拉起或終止任何程序；保活由 launchd 唯一主管負責，見 docs/runbooks/local-preview-3002.md" >&2
      return 1
      ;;
    *)
      echo "用法：bash scripts/ensure-server.sh [--foreground]" >&2
      return 64
      ;;
  esac
}

if (return 0 2>/dev/null); then
  _PD_ENSURE_SOURCED=1 _pd_ensure_server_main "$@"
  return $?
fi
set -euo pipefail
_pd_ensure_server_main "$@"
exit $?
