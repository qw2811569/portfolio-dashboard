#!/usr/bin/env bash

set -euo pipefail

MODE="${1:-}"
KEEP_RELEASES="${KEEP_RELEASES:-5}"
# 保留數必須是正整數，且不得為 0。2026-08-27 實測（7 個既有 release + 1 個新部署）：
#
#     KEEP=5                     rc=0  剩 5 個  current OK   正常
#     KEEP=abc                   rc=1  剩 8 個  current OK   set -u 意外擋下
#     KEEP=0                     rc=0  剩 0 個  current 斷   ← 靜默全刪，還 exit 0
#     KEEP=-1                    rc=1  剩 0 個  current 斷
#     KEEP=10000000000000000000  rc=1  剩 0 個  current 斷   ← bash 算術溢位
#
# `0` 最危險：`count > 0` 成立、`remove_count = count`，把剛剛 symlink 過去的
# 那一個也刪掉，`current` 變斷掉的 symlink，而 deploy 回報成功。
# 上界四位數：`(( ))` 是 signed 64-bit，超過 2^63 會回繞成負數。
if [[ ! "$KEEP_RELEASES" =~ ^[1-9][0-9]{0,3}$ ]]; then
  echo "vm-atomic-deploy: KEEP_RELEASES='${KEEP_RELEASES}' 不是 1-9999 的整數 —— 不清理，也不部署。" >&2
  echo "  這個值決定 rm -rf 幾個 release。拿不準就不要動它（預設 5）。" >&2
  exit 64
fi

prepare_release() {
  local source_dir="${2:-}"
  local target_root="${3:-/var/www/app}"
  local release_name="${4:-}"
  local releases_dir="${target_root%/}/releases"
  local release_dir="${releases_dir}/${release_name}"
  local partial_dir="${releases_dir}/.${release_name}.partial"

  if [[ ! -d "$source_dir" ]]; then
    echo "source dir not found: $source_dir" >&2
    exit 66
  fi
  if [[ ! "$release_name" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "invalid release name: $release_name" >&2
    exit 64
  fi
  mkdir -p "$releases_dir"
  if [[ -f "${release_dir}/.jcv-release-manifest.json" ]]; then
    echo "$release_dir"
    return
  fi
  rm -rf -- "$partial_dir" "$release_dir"
  mkdir -p "$partial_dir"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete --exclude='/.git/' --exclude='/.tmp/' "${source_dir%/}/" "${partial_dir}/"
  else
    cp -a "${source_dir%/}/." "${partial_dir}/"
    rm -rf -- "${partial_dir}/.git" "${partial_dir}/.tmp"
  fi
  # A killed copy leaves only .partial. The candidate name does not exist until the copy completes.
  mv "$partial_dir" "$release_dir"
  echo "$release_dir"
}

activate_release() {
  local release_dir="${2:-}"
  local target_root="${3:-/var/www/app}"
  local releases_dir="${target_root%/}/releases"
  local current_link="${target_root%/}/current"
  local next_link="${target_root%/}/.current.next.$$"
  case "$release_dir" in
    "${releases_dir}/"*) ;;
    *) echo "release escapes target root: $release_dir" >&2; exit 64 ;;
  esac
  if [[ ! -f "${release_dir}/.jcv-release-manifest.json" ]]; then
    echo "release manifest missing: $release_dir" >&2
    exit 66
  fi
  ln -s "$release_dir" "$next_link"
  mv -Tf "$next_link" "$current_link"
  echo "$release_dir"
}

commit_release() {
  local release_dir="${2:-}"
  local target_root="${3:-/var/www/app}"
  local run_id="${4:-}"
  local deploy_log="${target_root%/}/deploy-history.log"
  local current_link="${target_root%/}/current"
  local current_release=""
  current_release="$(readlink -f "$current_link")"
  if [[ "$current_release" != "$release_dir" ]]; then
    echo "refusing history append: current is $current_release, expected $release_dir" >&2
    exit 65
  fi
  if [[ ! -f "${release_dir}/.jcv-release-manifest.json" ]]; then
    echo "release manifest missing: $release_dir" >&2
    exit 66
  fi
  if [[ -f "$deploy_log" ]] && grep -Fq " runId=${run_id} " "$deploy_log"; then
    echo "$release_dir"
    return
  fi
  local target_sha=""
  target_sha="$(node -e 'const fs=require("fs"); const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); process.stdout.write(String(m.targetSha||""))' "${release_dir}/.jcv-release-manifest.json")"
  printf '%s runId=%s sha=%s release=%s verified=true\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$run_id" "$target_sha" "$release_dir" >> "$deploy_log"
  echo "$release_dir"
}

# Extra protected paths beyond current/previous, colon-separated. The caller
# computes these from live PM2 state (bash cannot see PM2), because a release
# that no running process points at is the only kind that is safe to delete.
#
# 2026-07-20 outage: cleanup ran with only current+previous protected while the
# webhook was still pinned to a commissioning-era release that matched neither.
# It was deleted; every later deploy then died at `Command failed (127)` and the
# API refused to boot — 32 days of 502. The deploy state machine still calls
# cleanup BEFORE the webhook reload (`vm-deploy-state-machine.mjs`), so at
# cleanup time the running pin is by definition the OLD one.
#
# Also realpath both sides: `current` is a symlink, and env-sourced pins may or
# may not be resolved. String equality on unresolved paths silently protects
# nothing.
# `realpath -m` 的可攜替代品。**解不出來就回非 0，呼叫端必須 fail-closed。**
#
# 2026-08-27 Codex R14：macOS 的 BSD realpath 沒有 `-m`，`realpath: illegal option -- m`，
# 連合法的 `keep=2` cleanup 都跑不完。
#
# 2026-08-27 Codex R15：第一版的 fallback 註解寫「走到這裡代表連父目錄都不在磁碟上，
# 沒有 symlink 可解」——**那句是假的，而且直接造成誤刪**。路徑的**前綴**還是可以是
# symlink。實測（隔離沙箱）：
#
#     alias -> real-target                       （alias 是 symlink）
#     guard = $box/alias/missing/../releases/r0  （missing 不存在）
#
#   舊版：`-d "$p"` 假、`-d "$(dirname)"` 也假（missing 擋住），落到純字串正規化，
#   把 `missing/..` 抵銷掉後得到 `.../alias/releases/r0`——**沒有解開 alias**。
#   而 `find` 列出來的是 `.../real-target/releases/r0`，兩邊對不起來，
#   受保護的 r0 就被 `rm -rf` 了，之後才印 PROTECTED PATH DISAPPEARED 並 exit 70。
#   **在刪完之後才響的 witness 不叫 fail-closed。**
#
# 現在改成逐段往下走：
#   走得到的每一段都用 `cd -P` 落地（symlink 在這裡被真正解開）
#   一旦進入「不存在」的區段就只做純附加
#   在不存在的區段裡再碰到 `..`  → **回 65**，因為那已經無法忠實解析
#
# `set -f` 是必要的：`local parts=($p)` 會對路徑裡的 `*` 做 pathname expansion。
# 取 `cd -P` 之後的實體路徑。**不能**用裸的 `$(… pwd -P)`：command substitution 會剝掉所有尾端換行，
# 目錄名本身結尾的換行也一起被剝，回傳一個不存在的截短路徑——受保護的 current 跟候選就對不上，
# 正在上線的 release 被刪而且 rc 0（Codex #1257 重建輪 R1-F1：target 是 symlink、指向名字結尾帶換行的
# 實體目錄）。這裡在輸出尾巴補一個 x 再拿掉，路徑 bytes 原樣保留；路徑含換行一律不支援、回 65，
# 呼叫端照「解不出來」處理（不清理）。
physical_dir_lossless() {
  local out
  out="$(cd -P -- "$1" >/dev/null 2>&1 && pwd -P && printf x)" || return 65
  out="${out%$'\n'x}"
  [[ "$out" == *$'\n'* ]] && return 65
  printf '%s' "$out"
}

resolve_path_portable() {
  local p="$1"
  [[ -n "$p" ]] || return 65
  # 換行不支援（理由同 physical_dir_lossless）：輸入本身含換行就不解析
  [[ "$p" == *$'\n'* ]] && return 65
  [[ "$p" != /* ]] && p="${PWD%/}/$p"

  local had_noglob=0
  case "$-" in *f*) had_noglob=1 ;; esac
  set -f

  local oldIFS="$IFS"
  IFS='/'
  # shellcheck disable=SC2206
  local parts=($p)
  IFS="$oldIFS"
  (( had_noglob )) || set +f

  local cur="" tail="" part next
  for part in ${parts[@]+"${parts[@]}"}; do
    [[ -z "$part" || "$part" == '.' ]] && continue

    if [[ -n "$tail" ]]; then
      # 已經在「不存在」的區段。這裡的 `..` 沒辦法忠實解析——它要抵銷的那一段
      # 本身可能是 symlink，也可能根本不該存在。不猜，直接告訴呼叫端。
      [[ "$part" == '..' ]] && return 65
      tail="$tail/$part"
      continue
    fi

    if [[ "$part" == '..' ]]; then
      next="$(physical_dir_lossless "${cur:-/}/..")" || return 65
      cur="${next%/}"
      continue
    fi

    if [[ -d "${cur:-}/$part" ]]; then
      next="$(physical_dir_lossless "${cur:-}/$part")" || return 65
      cur="${next%/}"
    elif [[ -L "${cur:-}/$part" && ! -e "${cur:-}/$part" ]]; then
      # 是 symlink，但走不過去（斷掉，或 symlink loop 的 ELOOP）。
      # **這一段不能當成「不存在」**——那正是上面 R15 那個誤刪的形狀：
      # 把走不通的東西附加成字串，回傳一個沒解開的路徑，於是保護集對不上。
      return 65
    else
      # 不是目錄（不存在，或存在但是檔案）——從這裡開始都只做附加。
      tail="/$part"
    fi
  done

  # 收斂到根目錄時 cur 與 tail 都是空的：輸出 `/`，不能成功回一個空字串（Codex #1042 R1-F1）
  local out="${cur:-}${tail}"
  printf '%s\n' "${out:-/}"
}

# 原始保護路徑在檔案系統上有東西（含斷掉的 symlink），解出來的卻不存在：保護身分不可信。
# 原始路徑本來就不在（PM2 還帶著已輪替掉的舊 pin）是合法的、照常略過——見 cleanup_releases 尾端
# witness 的說明。這條擋的是「解析失真」：解出一個不存在的路徑，保護就對不上任何候選（Codex #1257 R3）。
pin_resolution_trustworthy() {
  local original="$1" resolved="$2"
  if [[ ( -e "$original" || -L "$original" ) && ! -e "$resolved" ]]; then
    return 1
  fi
}

cleanup_releases() {
  local target_root="${2:-/var/www/app}"
  local current_release="${3:-}"
  local previous_release="${4:-}"
  local keep_releases="${5:-$KEEP_RELEASES}"
  # 這裡吃的是**位置參數**，會繞過檔頭那條 KEEP_RELEASES 驗證。
  # webhook 正是走這條：`vm-deploy-webhook.mjs:138` 的
  # `Number(process.env.DEPLOY_KEEP_RELEASES || 5)` 經 `String()` 變成 $5。
  # `Number('abc')` 是 NaN、`Number('1e19')` 是 10000000000000000000——
  # 兩個都會原封不動變成字串傳進來。實測（7 個 release，current+previous 受保護）：
  #
  #     $5=5     rc=0  剩 5 個            正常
  #     $5=NaN   rc=1  剩 7 個            set -u 意外擋下
  #     $5=0     rc=0  剩 2 個            ← 靜默把 rollback 深度砍到只剩兩個
  #     $5=-1    rc=0  剩 2 個
  #     $5=1e19  rc=0  剩 2 個            ← 算術溢位
  #
  # 有 current/previous 保護所以不會全滅，但「exit 0 且悄悄砍掉 rollback 深度」
  # 跟原始事故是同一個形狀：deploy 回報成功，東西已經沒了。
  if [[ ! "$keep_releases" =~ ^[1-9][0-9]{0,3}$ ]]; then
    echo "vm-atomic-deploy: cleanup 的保留數 '${keep_releases}' 不是 1-9999 的整數 —— 不清理。" >&2
    echo "  這個值決定 rm -rf 幾個 release。呼叫端請檢查 DEPLOY_KEEP_RELEASES。" >&2
    return 64
  fi
  local extra_protected="${6:-}"
  local releases_dir="${target_root%/}/releases"

  # 身分模型（Codex #1257 R5；鐵律 16 §D3——換行從 R1 physical、R3 target、R5 列舉／pin 清單三個入口
  # 連續穿過局部修法，所以改成整體模型，不再補單一形狀）：**先拿到完整、無損的身分，才准刪**。
  #   1. 所有路徑參數在任何解析、拆分之前先擋換行（extra pin 清單用 `read -a` 拆之前就要擋，
  #      拆完只剩第一行，後面的 pin 根本到不了檢查）。
  #   2. release 列舉用 NUL 邊界寫進暫存檔，find 成功且沒有錯誤輸出才消費；整份清單任何一項含換行就
  #      整個不清理。驗完的同一份清單才拿去排序（此時已知沒有換行，換行分隔的 sort 不會失真）。
  #   3. 只刪驗過那份清單裡的原始路徑。
  # 換行一律不支援（回 65、零刪除）：production 的 release 名與路徑由 producer 產生，不會有換行。
  local framing_name="" framing_value=""
  for framing_name in target_root current_release previous_release extra_protected; do
    framing_value="${!framing_name}"
    if [[ "$framing_value" == *$'\n'* ]]; then
      echo "vm-atomic-deploy: cleanup 參數 ${framing_name} 含換行 —— 不支援，不清理。" >&2
      return 65
    fi
  done

  # R3-F1（Codex #1257 R3）：target 本身先驗，沒有 current／pin 的首次部署分支也要擋。target 路徑含換行時，
  # 下面 find 的輸出會被逐行切斷，切出來的片段若解析得出來就會被 rm -rf——刪到 releases 以外的目錄，rc 0。
  if ! resolve_path_portable "$target_root" >/dev/null; then
    echo "vm-atomic-deploy: target '${target_root}' 路徑不支援（含換行）或解析失敗 —— 不清理。" >&2
    return 65
  fi

  local protected=()
  local candidate=""
  local resolved_guard=""
  for candidate in "$current_release" "$previous_release"; do
    [[ -n "$candidate" ]] || continue
    if ! resolved_guard="$(resolve_path_portable "$candidate")"; then
      echo "vm-atomic-deploy: 解析不出受保護路徑 '${candidate}' —— **不清理**。" >&2
      echo "  受保護集合不完整時繼續刪，等於把它當成不受保護。" >&2
      return 65
    fi
    if ! pin_resolution_trustworthy "$candidate" "$resolved_guard"; then
      echo "vm-atomic-deploy: 受保護路徑 '${candidate}' 存在，解析結果 '${resolved_guard}' 卻不存在 —— **不清理**。" >&2
      return 65
    fi
    protected+=("$resolved_guard")
  done
  if [[ -n "$extra_protected" ]]; then
    # 用 read -a 依 `:` 拆：不做 pathname expansion，literal 的 `*`、`?`、`[r]0` 原樣當路徑。
    # 契約只到「冒號分隔、每段一個路徑」：路徑本身含 `:` 或換行不支援（producer 是 vm-deploy-release 的 PM2
    # pin collector，產出的是 `<target>/releases/<runId>-<sha12>`，不會有這兩種字元）
    # （舊寫法 `for extra in $extra_protected` 會先 glob，保護集被換成別的路徑——Codex #1042 R1-F2）
    local extras=()
    IFS=':' read -r -a extras <<< "$extra_protected"
    local extra=""
    for extra in ${extras[@]+"${extras[@]}"}; do
      [[ -n "$extra" ]] || continue
      if ! resolved_guard="$(resolve_path_portable "$extra")"; then
        echo "vm-atomic-deploy: 解析不出受保護路徑 '${extra}'（extra pin）—— **不清理**。" >&2
        return 65
      fi
      if ! pin_resolution_trustworthy "$extra" "$resolved_guard"; then
        echo "vm-atomic-deploy: extra pin '${extra}' 存在，解析結果 '${resolved_guard}' 卻不存在 —— **不清理**。" >&2
        return 65
      fi
      protected+=("$resolved_guard")
    done
  fi

  # F4（Codex #1042 R1-F4）：現在上線的那一個一定受保護——不靠呼叫端傳 $3，直接從 target/current 推。
  # current 存在卻解不出來（斷掉、loop）＝不清理。首次部署還沒有 current 時跳過。
  local live_current="${target_root%/}/current"
  if [[ -e "$live_current" || -L "$live_current" ]]; then
    if ! resolved_guard="$(resolve_path_portable "$live_current")"; then
      echo "vm-atomic-deploy: 解析不出現在上線的 '${live_current}' —— **不清理**。" >&2
      return 65
    fi
    if ! pin_resolution_trustworthy "$live_current" "$resolved_guard"; then
      echo "vm-atomic-deploy: 現在上線的 '${live_current}' 解析成 '${resolved_guard}' 卻不存在 —— **不清理**。" >&2
      return 65
    fi
    protected+=("$resolved_guard")
  fi

  # Snapshot which protected paths are actually on disk right now. That is the
  # set the witness at the end is allowed to assert on.
  local present_before=()
  local guard_seen=""
  for guard_seen in ${protected[@]+"${protected[@]}"}; do
    [[ -e "$guard_seen" ]] && present_before+=("$guard_seen")
  done

  # F3（Codex #1042 R1-F3）：列舉要完整才刪。find 失敗、或有任何錯誤輸出（權限、部分列舉）都不清理——
  # 把失敗的列舉當成「零個 release」回成功，跟原事故是同一個形狀
  local listing_file="" find_errors=""
  # 暫存檔建立失敗也要走明確的錯誤路徑，而且只清這一次自己建的（Codex #1257 R7-F2）
  if ! listing_file="$(mktemp)"; then
    echo "vm-atomic-deploy: 建不出列舉用的暫存檔 —— 不清理。" >&2
    return 66
  fi
  if ! find_errors="$(mktemp)"; then
    rm -f -- "$listing_file"
    echo "vm-atomic-deploy: 建不出列舉錯誤用的暫存檔 —— 不清理。" >&2
    return 66
  fi
  if ! find "$releases_dir" -mindepth 1 -maxdepth 1 -type d ! -name '.*.partial' -print0 > "$listing_file" 2> "$find_errors"; then
    echo "vm-atomic-deploy: 列不出 ${releases_dir} 的 release（$(head -c 300 "$find_errors")）—— 不清理。" >&2
    rm -f -- "$find_errors" "$listing_file"
    return 66
  fi
  if [[ -s "$find_errors" ]]; then
    echo "vm-atomic-deploy: 列舉 ${releases_dir} 時有錯誤（$(head -c 300 "$find_errors")）—— 列舉不完整，不清理。" >&2
    rm -f -- "$find_errors" "$listing_file"
    return 66
  fi
  rm -f -- "$find_errors"
  # NUL 邊界讀回完整路徑；任何一項含換行 → 整個不清理（身分模型第 2 點）
  local enumerated=()
  local entry=""
  while IFS= read -r -d '' entry; do
    if [[ "$entry" == *$'\n'* ]]; then
      echo "vm-atomic-deploy: ${releases_dir} 底下有名字含換行的項目 —— 不支援，不清理。" >&2
      rm -f -- "$listing_file"
      return 65
    fi
    enumerated+=("$entry")
  done < "$listing_file"
  rm -f -- "$listing_file"
  # 排序也要成功才往下：sort 失敗會變成「零個或少幾個 release」繼續跑（Codex #1042 R3）。
  # 這裡已知每一項都沒有換行，換行分隔的 sort 不會切壞身分；不用 GNU 才有的 `sort -z`。
  local sorted=""
  if (( ${#enumerated[@]} > 0 )); then
    if ! sorted="$(printf '%s\n' "${enumerated[@]}" | LC_ALL=C sort)"; then
      echo "vm-atomic-deploy: 排序 ${releases_dir} 的 release 失敗 —— 不清理。" >&2
      return 66
    fi
  fi
  local releases=()
  while IFS= read -r release; do
    [[ -n "$release" ]] && releases+=("$release")
  done <<< "$sorted"
  # 排序前後必須是同一份清單（數量不同＝排序或讀回出了事）
  if (( ${#releases[@]} != ${#enumerated[@]} )); then
    echo "vm-atomic-deploy: 排序後的 release 數（${#releases[@]}）跟列舉到的（${#enumerated[@]}）不一致 —— 不清理。" >&2
    return 66
  fi
  local removable=$(( ${#releases[@]} - keep_releases ))
  if (( removable <= 0 )); then return; fi
  local release=""
  local unresolved_count=0
  for release in "${releases[@]}"; do
    if (( removable <= 0 )); then break; fi
    local resolved
    if ! resolved="$(resolve_path_portable "$release")"; then
      # 待刪的那一邊解不出來也不刪：這一側 fail-closed 的方向是「留著」。但這樣容量沒清到，
      # 最後要回 degraded（非 0），不能假裝清完（Codex #1042 R1-F5）
      echo "vm-atomic-deploy: 解析不出 release 路徑 '${release}' —— 跳過不刪。" >&2
      unresolved_count=$((unresolved_count + 1))
      continue
    fi
    local skip=0
    local guard=""
    for guard in ${protected[@]+"${protected[@]}"}; do
      if [[ "$resolved" == "$guard" ]]; then skip=1; break; fi
    done
    if (( skip )); then continue; fi
    rm -rf -- "$release"
    removable=$((removable - 1))
  done

  # Witness (鐵律 16): structurally this cannot fire, so if it does the model is
  # wrong and it must be loud rather than discovered 32 days later.
  #
  # Only paths that existed when this function started are witnessed. A pin can
  # legitimately point at an already-deleted release — a PM2 entry that has not
  # been reloaded since that release rotated out still carries the old value in
  # `DEPLOY_REPO_DIR`. Verified on the live VM 2026-08-22: jcv-api's
  # `DEPLOY_REPO_DIR` pointed at a release removed days earlier while
  # `EXPECTED_REPO_DIR` was current, so the service was fine. Asserting on the
  # whole protected set would exit 70 on every deploy from then on — this guard
  # would become the outage it exists to prevent.
  local guard=""
  for guard in ${present_before[@]+"${present_before[@]}"}; do
    if [[ ! -e "$guard" ]]; then
      echo "cleanup_releases: PROTECTED PATH DISAPPEARED: $guard" >&2
      exit 70
    fi
  done

  # 有候選解不出來而沒刪：清理不完整。呼叫端（vm-deploy-state-machine 的 postVerify）會把非 0 記成
  # warning、部署結果是 succeeded-degraded，不會回滾。受保護的 release 多於保留數不算錯（那是合法的）。
  if (( unresolved_count > 0 )); then
    echo "vm-atomic-deploy: cleanup 不完整——${unresolved_count} 個 release 解析不出來而沒刪。" >&2
    return 75
  fi
}

discard_partial_release() {
  local target_root="${2:-/var/www/app}"
  local release_name="${3:-}"
  if [[ ! "$release_name" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "invalid release name: $release_name" >&2
    exit 64
  fi
  rm -rf -- "${target_root%/}/releases/.${release_name}.partial"
}

case "$MODE" in
  prepare) prepare_release "$@"; exit 0 ;;
  activate) activate_release "$@"; exit 0 ;;
  commit) commit_release "$@"; exit 0 ;;
  cleanup) cleanup_releases "$@"; exit 0 ;;
  discard-partial) discard_partial_release "$@"; exit 0 ;;
esac

# Legacy compatibility path. The disabled v2 marker continues to call the script with the
# historical positional arguments, preserving copy -> swap -> history -> prune semantics.
SOURCE_DIR="${1:-}"
TARGET_ROOT="${2:-/var/www/app}"

if [[ -z "$SOURCE_DIR" ]]; then
  echo "usage: $0 <source-dir> [target-root]" >&2
  exit 64
fi

if [[ ! -d "$SOURCE_DIR" ]]; then
  echo "source dir not found: $SOURCE_DIR" >&2
  exit 66
fi

RELEASES_DIR="${TARGET_ROOT%/}/releases"
CURRENT_LINK="${TARGET_ROOT%/}/current"
DEPLOY_LOG="${TARGET_ROOT%/}/deploy-history.log"
TIMESTAMP="$(date '+%Y%m%d%H%M%S')"
RELEASE_DIR="${RELEASES_DIR}/${TIMESTAMP}"

mkdir -p "$RELEASES_DIR"
mkdir -p "$RELEASE_DIR"

if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete "${SOURCE_DIR%/}/" "${RELEASE_DIR}/dist/"
else
  mkdir -p "${RELEASE_DIR}/dist"
  cp -a "${SOURCE_DIR%/}/." "${RELEASE_DIR}/dist/"
fi

ln -sfn "$RELEASE_DIR" "$CURRENT_LINK"

printf '%s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$RELEASE_DIR" >> "$DEPLOY_LOG"

old_releases=()
while IFS= read -r release; do
  old_releases+=("$release")
done < <(find "$RELEASES_DIR" -mindepth 1 -maxdepth 1 -type d | sort)
release_count="${#old_releases[@]}"
if (( release_count > KEEP_RELEASES )); then
  remove_count=$((release_count - KEEP_RELEASES))
  # 鉗在陣列長度內：`remove_count` 大於元素數時，迴圈會索引到不存在的位置，
  # 在 `set -u` 下是 `old_releases[$i]: unbound variable`——**而且那時東西已經刪掉了**。
  if (( remove_count > release_count )); then remove_count=$release_count; fi
  # 最後一道：不准刪掉剛剛才 symlink 過去的那一個（RELEASE_DIR）。
  #
  # **這一行到得了**（Codex #1042 R1-F6 反證了舊註解的「型別閘在就到不了」）：`sort` 是字典序，
  # 既有 release 的名字排在新 timestamp 之後時（例：`zz-future`，或 v2 的 UUID-SHA 命名），
  # 迴圈會在剛部署的那一個之前還沒刪夠。mutation 把這個 if 換成 `if false` → current 被刪、rc=0。
  # 有測試守（tests/scripts/vmAtomicDeployKeepReleases.test.js 的非 timestamp 排序案例）。
  #
  # 直接比字串就夠：兩邊都是從 $RELEASES_DIR 組出來的（`find` 的輸出與
  # `${RELEASES_DIR}/${TIMESTAMP}`），沒有 symlink 或 `..` 要解。
  # 不用 `realpath -m`——那是 GNU 專屬旗標，macOS 的 BSD realpath 會
  # `illegal option -- m`，把本機也跑得起來的這條路徑弄壞。
  removed=0
  for ((i = 0; i < release_count && removed < remove_count; i++)); do
    if [[ "${old_releases[$i]%/}" == "${RELEASE_DIR%/}" ]]; then
      echo "vm-atomic-deploy: 內部錯誤——prune 想刪掉剛部署的 release，已跳過。" >&2
      echo "  這代表 remove_count 的模型錯了，請看 KEEP_RELEASES 的驗證。" >&2
      continue
    fi
    rm -rf "${old_releases[$i]}"
    removed=$((removed + 1))
  done
  echo "vm-atomic-deploy: 保留 ${KEEP_RELEASES} 個 release，刪除 ${removed} 個。" >&2
fi

echo "$RELEASE_DIR"
