# shellcheck shell=bash
# model-handoff 身分 opt-in 的共用檢查與收尾；launch-claude.sh、launch-codex.sh source 這支。
#
# 設計與簽字：.tmp/model-handoff-reopen/discussion.md R9 C（R8 第 4 點）、R12 Codex 簽 S2a。
#
# 設了 MODEL_HANDOFF_IDENTITY_FD（即使是空字串）就是 opt-in。整組設定不完整時，必須在啟動 provider **之前**
# 拒絕：舊版在 adapter 讀不到時會靜默改走一般執行，等於沒有結構化證據卻照樣派工（R8 第 4 點）。
#
# 已知限制（不在 S2a 範圍）：provider 啟動時 fd 3 是關著的（`3>&-`），所以 provider 與它開的
# shell 寫不到 receipt；但 provider 以同一個使用者身分執行，理論上找得到 launcher 暫存的
# 結構化輸出檔並改寫它。這支擋的是設定錯誤、fallback 與 fd 3 偽造，不是惡意 provider。

# opt-in 的判準是「變數有設」，不是「值非空」：設成空字串也算要求身分 handoff，交給 preflight 拒絕
# （Codex R14：`${VAR:-}` 判斷會讓空字串繞過 preflight、provider 照跑）。
model_handoff_identity_requested() {
  [[ -n "${MODEL_HANDOFF_IDENTITY_FD+set}" ]]
}

# $1 = launcher 名稱（錯誤訊息用）；$2 = 放 model pin 的環境變數名（CLAUDE_MODEL／CODEX_MODEL）；
# $3 = redact 腳本
#
# provider 啟動之後，launcher 只剩這幾步：`"$BASH" <redact>`（結構化輸出 redact 成檔、stderr）→ `cat` 那個檔
# → `node <adapter>` 讀**同一個** redact 過的檔（model_handoff_identity_emit）→ 刪暫存目錄。它們讀的檔（redact、adapter）與 opt-in 才需要的指令（node）
# 都在這裡先驗（Codex R26：redact 缺檔時 provider 已經跑了）。驗不了的是執行期的失敗（I/O 錯、工具自己崩潰）：
# 那會讓 fd 3 沒有 receipt 或 launcher 非零結束，probe 一律判 unverified。`rm`、`mktemp`、`cat` 這類基本工具
# 一般派工路徑也在用，這裡不另外驗。
model_handoff_identity_preflight() {
  local who="$1" pin_var="$2" redact="${3-}" pin
  if [[ "${MODEL_HANDOFF_IDENTITY_FD:-}" != "3" ]]; then
    echo "$who: MODEL_HANDOFF_IDENTITY_FD 只支援 3（receipt 固定寫到 fd 3），拿到 '${MODEL_HANDOFF_IDENTITY_FD:-}'；拒絕啟動 provider" >&2
    return 2
  fi
  if ! { : >&3; } 2>/dev/null; then
    echo "$who: fd 3 沒有開著，receipt 無處可寫；拒絕啟動 provider" >&2
    return 2
  fi
  if [[ ! -f "${MODEL_HANDOFF_IDENTITY_ADAPTER:-}" || ! -r "${MODEL_HANDOFF_IDENTITY_ADAPTER:-}" ]]; then
    echo "$who: 讀不到 MODEL_HANDOFF_IDENTITY_ADAPTER（'${MODEL_HANDOFF_IDENTITY_ADAPTER:-}'）；拒絕啟動 provider" >&2
    return 2
  fi
  if [[ -z "${MODEL_HANDOFF_EXPECTED_MODEL:-}" ]]; then
    echo "$who: identity handoff 需要 MODEL_HANDOFF_EXPECTED_MODEL；拒絕啟動 provider" >&2
    return 2
  fi
  pin="${!pin_var:-}"
  # pin 原樣比對，格式與 adapter／probe 同一條允許清單（PIN_FORMAT）：ASCII model id 字元（Codex R22：
  # bash 的 [[:space:]] 與 JS 的 \s 對 U+FEFF 判斷不同）。字元直接列舉、不用 A-Z 這種範圍——
  # 範圍的意義受 locale 排序影響，列舉不會。
  local alnum='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  local pin_format="^[$alnum][$alnum._:/@+-]{0,127}\$"
  if ! [[ "$MODEL_HANDOFF_EXPECTED_MODEL" =~ $pin_format ]]; then
    echo "$who: MODEL_HANDOFF_EXPECTED_MODEL 必須是 ASCII model id（[A-Za-z0-9._:/@+-]，不含空白）；拒絕啟動 provider" >&2
    return 2
  fi
  if [[ "$pin" != "$MODEL_HANDOFF_EXPECTED_MODEL" ]]; then
    echo "$who: $pin_var 必須等於 MODEL_HANDOFF_EXPECTED_MODEL（要求的 model 就是要驗的 model）；拒絕啟動 provider" >&2
    return 2
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "$who: identity handoff 需要 node 執行 adapter；拒絕啟動 provider" >&2
    return 2
  fi
  if [[ ! -f "$redact" || ! -r "$redact" ]]; then
    echo "$who: 讀不到 redact 腳本（'$redact'），provider 的輸出沒辦法過濾；拒絕啟動 provider" >&2
    return 2
  fi
}

# 印出實際要執行的 provider 與 argv（真探測要保存；argv 沒有 brief，brief 走 stdin）
# $1 = launcher 名稱；其餘 = 要執行的指令與參數
model_handoff_identity_announce() {
  local who="$1"
  shift
  local resolved
  resolved="$(command -v "$1" 2>/dev/null || true)"
  printf '%s: identity handoff provider=%s argv=' "$who" "${resolved:-$1}" >&2
  printf ' %q' "$@" >&2
  printf '\n' >&2
}

# provider 成功結束之後才呼叫：adapter 把 receipt 寫到 fd 3，並印出 adapter 自己的 exit status。
# adapter 失敗時 fd 3 沒有 receipt——呼叫端（runner）把「沒有 receipt」當成沒驗到。
# $1 = launcher 名稱；$2 = provider（anthropic／openai）；$3 = 結構化輸出檔
model_handoff_identity_emit() {
  local who="$1" provider="$2" structured="$3" adapter_rc=0
  node "$MODEL_HANDOFF_IDENTITY_ADAPTER" --provider "$provider" --input "$structured" \
    --expected-model "$MODEL_HANDOFF_EXPECTED_MODEL" >&3 || adapter_rc=$?
  echo "$who: identity adapter exit $adapter_rc" >&2
}
