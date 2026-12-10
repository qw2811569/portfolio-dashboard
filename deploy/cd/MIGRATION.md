# PD 拉取式 CD 上線遷移操作卡（CD-5b）

最後更新：2026-12-11
狀態：待 HA 於盤外時段執行（本文件隨 CD-5b PR 進版控，PR 本身**不執行**任何正式機操作、不安裝 plist、不修改 `registry.json`）。
關聯方案：[README.md](README.md)｜3002 預覽契約：[local-preview-3002.md](../../docs/runbooks/local-preview-3002.md)

---

## 0. 前置條件與操作邊界

- **先決條件**：
  1. 本票（CD-5b）已合併至 `qw2811569/portfolio-dashboard` 的 `main`，且目標公開 SHA 的 CI（`verify-local`、`backlog-tracker`）全綠。
  2. `local.jcv.cd-puller.plist` 已就緒或正在獨立導入（不由本操作卡修改）。
  3. `/Volumes/JCV-Projects/runtime/_cd/registry.json` 內 `qw2811569/portfolio-dashboard` 目前維持 `"enabled": false`。
  4. 私有覆蓋檔 `~/.config/jcv/portfolio-dashboard/private-overlay.json` 已由 HA 放妥且權限為 `0600`（**禁止印出其內容或憑證**）。
- **操作時段**：避開 PD 盤中窗（平日 08:15–13:45）及 Podcast 放料窗，於盤外時段操作。
- **工具鏈**：固定使用 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/{node,npm}`，不依賴 `~/.nvm`。
- **防誤執行規範**：以下所有 shell 指令段皆包在 `( set -euo pipefail; … )` 子 shell 內並自帶完整變數宣告；任一步失敗立即中止該段且不關閉終端機，也不依賴前一段的 shell 狀態。

---

## 1. 封存現行兩支 plist、舊版 release 與現狀紀錄

在 mac-mini 一般帳號終端機先封存現況（禁止輸出 `.env*` 或 token 內容）：

```sh
(
  set -euo pipefail
  UID_NUM=$(id -u)
  BACKUP_DIR="$HOME/Library/Logs/pd-cd-migration-backups/$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$BACKUP_DIR"

  cp -p "$HOME/Library/LaunchAgents/local.jcv.pd-api.plist" "$BACKUP_DIR/local.jcv.pd-api.plist.before"
  cp -p "$HOME/Library/LaunchAgents/com.portfolio.local-server.plist" "$BACKUP_DIR/com.portfolio.local-server.plist.before"

  launchctl print "gui/$UID_NUM/local.jcv.pd-api" | grep -E 'state =|pid =|last exit code =|program =' > "$BACKUP_DIR/pd-api.print.txt"
  launchctl print "gui/$UID_NUM/com.portfolio.local-server" | grep -E 'state =|pid =|last exit code =|program =' > "$BACKUP_DIR/local-server.print.txt"

  curl -fsS http://127.0.0.1:3000/healthz > "$BACKUP_DIR/healthz.before.json"
  stat -f '%Su %Sp %N' "$HOME/.config/jcv/portfolio-dashboard/private-overlay.json"

  # 完整備份遷移前的舊 release 目錄（例如 releases/d704b021…）到 archive/（不可放在 releases/ 底下）：
  # cd-puller 每次換版會自動清理 releases/ 內多餘的 40 碼舊版（僅保留 3 版），放在 archive/ 才能確保 §7 退回永遠有舊版可還原。
  OLD_REL=$(/usr/bin/python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["releasePath"])' "$BACKUP_DIR/healthz.before.json")
  test -d "$OLD_REL"
  mkdir -p /Volumes/JCV-Projects/runtime/portfolio-dashboard/archive
  cp -a "$OLD_REL" "/Volumes/JCV-Projects/runtime/portfolio-dashboard/archive/$(basename "$OLD_REL")"
  echo "BACKUP_DIR=$BACKUP_DIR"
  echo "OLD_SHA=$(basename "$OLD_REL")"
)
```

確認 `private-overlay.json` 權限為 `0600`，記下印出的 `BACKUP_DIR` 與 `OLD_SHA`，並確認遷移前舊 release 已完整封存至 `/Volumes/JCV-Projects/runtime/portfolio-dashboard/archive/`。

---

## 2. npm 快取預熱（SSD 共用快取）

為避免第一次自動換版在冷快取下觸及 480 秒預算，先對目標公開 SHA（將 `<SHA_V1>` 換為當前 `main` HEAD 的 40 碼 SHA）預熱 `/Volumes/JCV-Projects/runtime/_cd/npm-cache`：

```sh
(
  set -euo pipefail
  SHA_V1="<SHA_V1>"
  export PATH="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin:$PATH"
  export npm_config_cache="/Volumes/JCV-Projects/runtime/_cd/npm-cache"
  mkdir -p "$npm_config_cache" /Volumes/JCV-Projects/runtime/_cd/staging

  SRC_MIRROR="/Volumes/JCV-Projects/runtime/_cd/mirrors/qw2811569__portfolio-dashboard.git"
  WARM_DIR=""
  trap 'if [ -n "$WARM_DIR" ]; then rm -rf "$WARM_DIR"; fi' EXIT
  WARM_DIR=$(mktemp -d /Volumes/JCV-Projects/runtime/_cd/staging/warm-XXXXXX)

  git -C "$SRC_MIRROR" archive "$SHA_V1" | tar -x -C "$WARM_DIR"
  (cd "$WARM_DIR" && npm ci --ignore-scripts --no-audit --no-fund)
  (cd "$WARM_DIR" && rm -rf node_modules && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
)
```

---

## 3. 用含 `pd-cd.mjs` 的公開 SHA 手動打包首版 release

正式機現行若跑舊私有庫 SHA（例如無 `deploy/cd/pd-cd.mjs`），不可當成 `cd-puller` 的基準。必須以已合併 CD-5b（含 `deploy/cd/pd-cd.mjs`）的公開庫 SHA `<SHA_V1>` 手動打包與驗證；僅在建置、`--verify` 與 `verify_sha256sums` 全部通過後才原子切換 `current` symlink：

```sh
(
  set -euo pipefail
  SHA_V1="<SHA_V1>"
  export PATH="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin:$PATH"
  export npm_config_cache="/Volumes/JCV-Projects/runtime/_cd/npm-cache"

  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  NPM_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/npm"
  SRC_MIRROR="/Volumes/JCV-Projects/runtime/_cd/mirrors/qw2811569__portfolio-dashboard.git"
  RUNTIME_ROOT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"
  CUR_LINK="$RUNTIME_ROOT/current"
  REL_V1="$RUNTIME_ROOT/releases/$SHA_V1"

  mkdir -p /Volumes/JCV-Projects/runtime/_cd/staging
  SRC_V1=""
  trap 'if [ -n "$SRC_V1" ]; then rm -rf "$SRC_V1"; fi' EXIT
  SRC_V1=$(mktemp -d /Volumes/JCV-Projects/runtime/_cd/staging/init-v1-XXXXXX)

  git -C "$SRC_MIRROR" archive "$SHA_V1" | tar -x -C "$SRC_V1"
  (cd "$SRC_V1" && "$NPM_BIN" ci --ignore-scripts --no-audit --no-fund)

  # 不傳 --no-private-overlay，預設套用 ~/.config/jcv/portfolio-dashboard/private-overlay.json
  "$NODE_BIN" "$SRC_V1/scripts/build-pd-release.mjs" \
    --source "$SRC_V1" \
    --out-root "$RUNTIME_ROOT/releases" \
    --sha "$SHA_V1" \
    --overlay-receipt "$RUNTIME_ROOT/receipts/overlay-$SHA_V1.json" \
    --node-bin "$NODE_BIN" \
    --npm-bin "$NPM_BIN"

  "$NODE_BIN" "$SRC_V1/scripts/build-pd-release.mjs" --verify "$REL_V1"
  /usr/bin/python3 -I - "$REL_V1" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0, "/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current")
import cd_puller
ok, detail = cd_puller.verify_sha256sums(Path(sys.argv[1]))
print({"ok": ok, "detail": detail})
if not ok:
    raise SystemExit(1)
PY

  # 前述驗證全數通過後，才原子建立 current symlink 指向首版公開 release（尚未重啟 plist 前服務仍跑舊目錄）
  /usr/bin/python3 -I /Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current/cd_puller.py \
    atomic-link --target "$REL_V1" --link "$CUR_LINK"
  readlink -f "$CUR_LINK"
)
```

---

## 4. 兩支 plist 改指 `current`

> **為何必須同時調整環境變數**：
>
> - **拿掉 `APP_BUILD_SHA`**：`local.jcv.pd-api` 舊 plist 寫死了 `APP_BUILD_SHA=<舊 SHA>`；若不移除，換版後 `resolveRuntimeReleaseIdentity` 會比對出 `APP_BUILD_SHA != .jcv-release-manifest.json.targetSha` 而拒啟（mismatch 拋錯）。改指 `current` 後，版本完全由每個不可變 release 內的 `.jcv-release-manifest.json` 決定。
> - **評估 `LOAD_LOCAL_DOTENV=1`**：CD-5b 已把 `scripts/vercel-api-server-runtime.mjs` 的 `evaluateExpectedRepoDir` 與 `shouldLoadLocalDotEnv` 改為先做 `realpathSync` 再比對，實測從 `current/...` symlink 啟動時即使不設 `LOAD_LOCAL_DOTENV=1` 也能正確載入 `.env.local`。但建議在正式 plist **仍保留／明確加上 `LOAD_LOCAL_DOTENV=1`** 作為防禦深度，避免未來若改經啟動 wrapper 或不同 `argv[1]` 形式執行時再次靜默略過 `.env.local`。

### 4.1 更新 `local.jcv.pd-api.plist` 與 `com.portfolio.local-server.plist`

```sh
(
  set -euo pipefail
  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  CUR_LINK="/Volumes/JCV-Projects/runtime/portfolio-dashboard/current"
  API_PLIST="$HOME/Library/LaunchAgents/local.jcv.pd-api.plist"
  WEB_PLIST="$HOME/Library/LaunchAgents/com.portfolio.local-server.plist"

  /usr/bin/python3 -I - "$API_PLIST" "$WEB_PLIST" "$CUR_LINK" "$NODE_BIN" <<'PY'
import plistlib
import sys
from pathlib import Path

api_plist = Path(sys.argv[1])
web_plist = Path(sys.argv[2])
cur_link = sys.argv[3]
node_bin = sys.argv[4]

with api_plist.open("rb") as f:
    api_doc = plistlib.load(f)
api_doc["ProgramArguments"] = [
    node_bin,
    f"{cur_link}/scripts/vercel-api-server.mjs",
]
api_doc["WorkingDirectory"] = cur_link
api_env = dict(api_doc.get("EnvironmentVariables") or {})
api_env.pop("APP_BUILD_SHA", None)
api_env["EXPECTED_REPO_DIR"] = cur_link
api_env["LOAD_LOCAL_DOTENV"] = "1"
api_doc["EnvironmentVariables"] = api_env
with api_plist.open("wb") as f:
    plistlib.dump(api_doc, f, sort_keys=True)

with web_plist.open("rb") as f:
    web_doc = plistlib.load(f)
# 保留 :: 雙棧契約：不加 --host、不加 StartInterval、不加 AbandonProcessGroup
web_doc["ProgramArguments"] = [
    node_bin,
    f"{cur_link}/scripts/local-preview-server.mjs",
    "serve",
    "--root",
    f"{cur_link}/dist",
    "--port",
    "3002",
]
web_doc["WorkingDirectory"] = cur_link
web_doc.pop("StartInterval", None)
web_doc.pop("AbandonProcessGroup", None)
web_doc["RunAtLoad"] = True
web_doc["KeepAlive"] = True
web_doc["ThrottleInterval"] = 30
with web_plist.open("wb") as f:
    plistlib.dump(web_doc, f, sort_keys=True)
PY

  plutil -lint "$API_PLIST"
  plutil -lint "$WEB_PLIST"
)
```

### 4.2 重新載入並執行首版 healthcheck

> **時間參數註記**：兩支 plist 的 `ThrottleInterval` 皆為 `30` 秒；`pd-cd.mjs healthcheck` 預設逾時為 `40000` ms（高於 30 秒節流，且低於 `cd_puller.py` 的 60 秒單階段上限），可容納短暫重啟節流。

```sh
(
  set -euo pipefail
  SHA_V1="<SHA_V1>"
  UID_NUM=$(id -u)
  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"
  API_PLIST="$HOME/Library/LaunchAgents/local.jcv.pd-api.plist"
  WEB_PLIST="$HOME/Library/LaunchAgents/com.portfolio.local-server.plist"

  launchctl bootout "gui/$UID_NUM/local.jcv.pd-api" || true
  launchctl bootout "gui/$UID_NUM/com.portfolio.local-server" || true

  # 等待兩個 job 完全卸載且 3000 / 3002 無殘留 listener（上限 30 秒，逾時即停下走 §7）
  BOOTOUT_OK=0
  for i in $(seq 1 30); do
    if ! launchctl print "gui/$UID_NUM/local.jcv.pd-api" >/dev/null 2>&1 \
      && ! launchctl print "gui/$UID_NUM/com.portfolio.local-server" >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:3002 -sTCP:LISTEN >/dev/null 2>&1; then
      BOOTOUT_OK=1
      break
    fi
    sleep 1
  done
  if [ "$BOOTOUT_OK" -ne 1 ]; then
    echo "bootout 等待逾時（30 秒內未卸完或埠未釋放），停止切換並依 §7 退回" >&2
    exit 1
  fi

  launchctl bootstrap "gui/$UID_NUM" "$API_PLIST"
  launchctl bootstrap "gui/$UID_NUM" "$WEB_PLIST"

  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" \
    healthcheck \
    --release "$RT/releases/$SHA_V1" \
    --sha "$SHA_V1" \
    --link "$RT/current"
)
```

---

## 5. `state.json` 雙寫基準

必須**同時**寫入 `repos["qw2811569/portfolio-dashboard"].last_completed_sha` 與 `components["pd-web"]`（含 `repo` 與 `current_sha`）。若只寫前者，第一次自動換版時 `{prev_sha}` 與 `{prev_release_dir}` 會是空的，導致 `preflight` 拒絕且沒有可退回的前一版。

因 `state.json` 為五庫共用且 `local.jcv.cd-puller` 排程可能同時讀寫，腳本在**讀檔前**必須先對 `/Volumes/JCV-Projects/runtime/_cd/cd.lock` 取得與 `cd_puller.py` `GlobalCdLock` 相同的獨佔非阻塞鎖（`fcntl.flock(LOCK_EX | LOCK_NB)`、`O_NOFOLLOW`、`0600`），拿不到鎖就立即非零退出、什麼都不改；寫回並釋放鎖後，再重讀 `state.json` 核對兩個欄位皆等於 `<SHA_V1>` 才進 `preflight`：

```sh
(
  set -euo pipefail
  SHA_V1="<SHA_V1>"
  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"

  /usr/bin/python3 -I - "$SHA_V1" <<'PY'
import fcntl
import json
import os
import secrets
import sys
from pathlib import Path

sha = sys.argv[1]
lock_path = Path("/Volumes/JCV-Projects/runtime/_cd/cd.lock")
if lock_path.is_symlink():
    raise SystemExit(f"拒絕符號連結鎖檔：{lock_path}")
lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
os.chmod(lock_path, 0o600)
try:
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit(f"cd.lock 正在被 cd-puller 使用中，中止寫入 state.json：{lock_path}")

    state_path = Path("/Volumes/JCV-Projects/runtime/_cd/state.json")
    state_path.parent.mkdir(parents=True, exist_ok=True)
    if state_path.exists():
        doc = json.loads(state_path.read_text(encoding="utf-8"))
    else:
        doc = {"schema": "jcv.cd-state/v1", "repos": {}, "components": {}}

    doc.setdefault("repos", {})
    doc.setdefault("components", {})

    repo_key = "qw2811569/portfolio-dashboard"
    repo_state = doc["repos"].setdefault(repo_key, {})
    repo_state["last_completed_sha"] = sha
    repo_state.setdefault("ci_cache", {})
    repo_state.setdefault("blocked_shas", {})
    repo_state.setdefault("manual_gate_shas", {})

    comp_state = doc["components"].setdefault("pd-web", {})
    comp_state["repo"] = repo_key
    comp_state["current_sha"] = sha
    comp_state.setdefault("prev_sha", None)
    comp_state["consecutive_failures"] = 0
    comp_state["paused"] = False
    comp_state["pause_reason"] = None
    comp_state["paused_at_utc"] = None
    comp_state.setdefault("last_receipt", None)

    tmp = state_path.parent / f".state.json.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    tmp.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o600)
    os.replace(tmp, state_path)
finally:
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
    except OSError:
        pass
    os.close(lock_fd)

# 寫回後重讀 state.json 核對雙寫欄位皆等於 SHA_V1
saved = json.loads(Path("/Volumes/JCV-Projects/runtime/_cd/state.json").read_text(encoding="utf-8"))
got_repo_sha = saved.get("repos", {}).get("qw2811569/portfolio-dashboard", {}).get("last_completed_sha")
got_comp = saved.get("components", {}).get("pd-web", {})
if got_repo_sha != sha or got_comp.get("current_sha") != sha or got_comp.get("repo") != "qw2811569/portfolio-dashboard":
    raise SystemExit(
        f"state.json 回讀驗證失敗：last_completed_sha={got_repo_sha!r}, comp={got_comp!r}, expected={sha!r}"
    )
print({"ok": True, "last_completed_sha": got_repo_sha, "pd_web_current_sha": got_comp.get("current_sha")})
PY

  # 立即驗證 preflight 通過
  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" \
    preflight \
    --runtime-root "$RT" \
    --current-link "$RT/current" \
    --prev-sha "$SHA_V1"
)
```

---

## 6. 正式機自動還原演練（開通條件，由 HA 執行）

**演練期間前置硬規**：整個手動演練期間，`/Volumes/JCV-Projects/runtime/_cd/registry.json` 中 `qw2811569/portfolio-dashboard` **必須維持 `"enabled": false`**，避免演練切換到 `V2` 時被 `local.jcv.cd-puller` 排程搶跑介入。全部收據封存後才開啟。

### 6.1 挑選演練版本並打包 `V2`

- **`V1`（`<SHA_V1>`）**：演練當下公開庫 `main` 的最新 `HEAD`（步驟 3 已建好並上線服務）。
- **`V2`（`<SHA_V2>`）**：挑一個**較早、但已含 `deploy/cd/pd-cd.mjs` 且 CI 全綠**的公開 `main` commit 作為演練切換目標（這樣 `V1` 本身就是 `main` 最新版，開通後 `--dry-run` 才會回報 `NO_CHANGE`）。若當下 `main` 上還沒有更早且含 `pd-cd.mjs` 的 commit，才用一個較新的 CI 綠燈 commit 當 `V2`。

```sh
(
  set -euo pipefail
  SHA_V2="<SHA_V2>"
  export PATH="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin:$PATH"
  export npm_config_cache="/Volumes/JCV-Projects/runtime/_cd/npm-cache"

  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  NPM_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/npm"
  SRC_MIRROR="/Volumes/JCV-Projects/runtime/_cd/mirrors/qw2811569__portfolio-dashboard.git"
  RUNTIME_ROOT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"
  REL_V2="$RUNTIME_ROOT/releases/$SHA_V2"

  # 確認演練期間 registry 仍為 enabled=false
  /usr/bin/python3 -I - <<'PY'
import json
from pathlib import Path
reg = json.loads(Path("/Volumes/JCV-Projects/runtime/_cd/registry.json").read_text(encoding="utf-8"))
for entry in reg.get("repos", []):
    if entry.get("repo") == "qw2811569/portfolio-dashboard" and entry.get("enabled"):
        raise SystemExit("演練期間 registry enabled 必須為 false")
PY

  mkdir -p /Volumes/JCV-Projects/runtime/_cd/staging
  SRC_V2=""
  trap 'if [ -n "$SRC_V2" ]; then rm -rf "$SRC_V2"; fi' EXIT
  SRC_V2=$(mktemp -d /Volumes/JCV-Projects/runtime/_cd/staging/drill-v2-XXXXXX)

  git -C "$SRC_MIRROR" archive "$SHA_V2" | tar -x -C "$SRC_V2"
  (cd "$SRC_V2" && "$NPM_BIN" ci --ignore-scripts --no-audit --no-fund)

  "$NODE_BIN" "$SRC_V2/scripts/build-pd-release.mjs" \
    --source "$SRC_V2" \
    --out-root "$RUNTIME_ROOT/releases" \
    --sha "$SHA_V2" \
    --overlay-receipt "$RUNTIME_ROOT/receipts/overlay-$SHA_V2.json" \
    --node-bin "$NODE_BIN" \
    --npm-bin "$NPM_BIN"

  "$NODE_BIN" "$SRC_V2/scripts/build-pd-release.mjs" --verify "$REL_V2"
  /usr/bin/python3 -I - "$REL_V2" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0, "/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current")
import cd_puller
ok, detail = cd_puller.verify_sha256sums(Path(sys.argv[1]))
print({"ok": ok, "detail": detail})
if not ok:
    raise SystemExit(1)
PY
)
```

### 6.2 記錄換版前 PID 並切換至 `V2`

```sh
(
  set -euo pipefail
  SHA_V2="<SHA_V2>"
  UID_NUM=$(id -u)
  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"

  launchctl print "gui/$UID_NUM/local.jcv.pd-api" | grep -E 'pid =|state ='
  launchctl print "gui/$UID_NUM/com.portfolio.local-server" | grep -E 'pid =|state ='

  "$NODE_BIN" "$RT/releases/$SHA_V2/deploy/cd/pd-cd.mjs" activate --target "$RT/releases/$SHA_V2" --link "$RT/current"
  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" healthcheck --release "$RT/releases/$SHA_V2" --sha "$SHA_V2" --link "$RT/current"
)
```

### 6.3 模擬失敗並驗證 healthcheck 抓得出錯

以不符的期望 SHA（例如對比線上 `V2` 卻指定 `<SHA_V1>`）執行 `healthcheck --timeout-ms 2000`，確認回傳**非零結束碼**（證明錯誤不會被放行）：

```sh
(
  set -euo pipefail
  SHA_V1="<SHA_V1>"
  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"

  if "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" healthcheck \
    --release "$RT/releases/$SHA_V1" --sha "$SHA_V1" --link "$RT/current" --timeout-ms 2000; then
    echo "預期 healthcheck 應失敗卻通過" >&2
    exit 1
  fi
  echo "EXPECTED_HEALTHCHECK_REJECTED_OK"
)
```

### 6.4 執行 rollback 回 `V1`

```sh
(
  set -euo pipefail
  SHA_V1="<SHA_V1>"
  NODE_BIN="/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"

  "$NODE_BIN" "$RT/releases/$SHA_V1/deploy/cd/pd-cd.mjs" activate --target "$RT/releases/$SHA_V1" --link "$RT/current"
  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" healthcheck --release "$RT/releases/$SHA_V1" --sha "$SHA_V1" --link "$RT/current"
)
```

### 6.5 獨立外部驗收（須全部符合）

- `readlink -f "$RT/current"` 等於 `$RT/releases/<SHA_V1>`
- `curl -fsS http://127.0.0.1:3000/healthz` 回 `ok: true`、`gitCommit == <SHA_V1>`、`releasePath == $RT/releases/<SHA_V1>`
- `curl -fsS http://127.0.0.1:3002/release-manifest.json` 回 `targetSha == <SHA_V1>`
- `launchctl print "gui/$(id -u)/local.jcv.pd-api"` 與 `com.portfolio.local-server` 皆顯示**PID 與換版前不同且 `state = running`**，等待 **60 秒**後再各查一次確認 **PID 未再變動且仍為 `state = running`**（註：`vercel-api-server.mjs` 未攔截 `SIGTERM`，`kickstart -k` 後 launchd 會記為被訊號終止，不會是 `last exit code = 0`）

### 6.6 封存收據、移走演練用 `V2` release 後才開通 `registry.json`

- 演練收據封存完成後、開啟 `registry.json` 前，必須先把 `$RT/releases/<SHA_V2>` **移到 `archive/`**（勿直接刪除，且不可留在 `releases/` 內，否則之後自動換版執行 `build-pd-release.mjs` 若遇到目標 SHA 目錄已存在會拒絕覆寫）。
- 持 `cd.lock` 將 `/Volumes/JCV-Projects/runtime/_cd/registry.json` 的 `qw2811569/portfolio-dashboard` 改為 `"enabled": true`，並先跑一次 `--dry-run` 確認輸出（若 `V1` 為 `main` 最新 `HEAD` 則為 `NO_CHANGE`、`api_calls: 0`）：

```sh
(
  set -euo pipefail
  SHA_V2="<SHA_V2>"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"

  if [ -e "$RT/releases/$SHA_V2" ]; then
    mkdir -p "$RT/archive"
    mv "$RT/releases/$SHA_V2" "$RT/archive/$SHA_V2"
  fi

  /usr/bin/python3 -I - <<'PY'
import fcntl
import json
import os
import secrets
from pathlib import Path

lock_path = Path("/Volumes/JCV-Projects/runtime/_cd/cd.lock")
if lock_path.is_symlink():
    raise SystemExit(f"拒絕符號連結鎖檔：{lock_path}")
lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
os.chmod(lock_path, 0o600)
try:
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit(f"cd.lock 正在被 cd-puller 使用中，中止修改 registry.json：{lock_path}")

    reg = Path("/Volumes/JCV-Projects/runtime/_cd/registry.json")
    doc = json.loads(reg.read_text(encoding="utf-8"))
    for r in doc.get("repos", []):
        if r.get("repo") == "qw2811569/portfolio-dashboard":
            r["enabled"] = True
    tmp = reg.parent / f".registry.json.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    tmp.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o644)
    os.replace(tmp, reg)
finally:
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
    except OSError:
        pass
    os.close(lock_fd)
PY

  /usr/bin/python3 -I /Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current/cd_puller.py run \
    --registry /Volumes/JCV-Projects/runtime/_cd/registry.json --dry-run
)
```

---

## 7. 緊急退回步驟

若遷移後服務異常需退回遷移前（直接指向舊 release、不經 `current`）。若舊 release（例如 `d704b021…`）已被 `cd-puller` 的保留策略從 `releases/` 刪除，須先從步驟 1 封存的 `archive/` 搬回：

```sh
(
  set -euo pipefail
  UID_NUM=$(id -u)
  BACKUP_DIR="<步驟 1 建立的備份目錄>"
  OLD_SHA="<步驟 1 封存的舊版目錄名，例如 d704b021...>"
  RT="/Volumes/JCV-Projects/runtime/portfolio-dashboard"

  # 1. 先持 cd.lock 關閉 PD 自動換版（拿不到鎖或失敗即非零中止，不往下執行 bootout）
  /usr/bin/python3 -I - <<'PY'
import fcntl
import json
import os
import secrets
from pathlib import Path

lock_path = Path("/Volumes/JCV-Projects/runtime/_cd/cd.lock")
if lock_path.is_symlink():
    raise SystemExit(f"拒絕符號連結鎖檔：{lock_path}")
lock_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
lock_fd = os.open(str(lock_path), os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
os.chmod(lock_path, 0o600)
try:
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        raise SystemExit(f"cd.lock 正在被 cd-puller 使用中，中止修改 registry.json：{lock_path}")

    reg = Path("/Volumes/JCV-Projects/runtime/_cd/registry.json")
    doc = json.loads(reg.read_text(encoding="utf-8"))
    found = False
    for r in doc.get("repos", []):
        if r.get("repo") == "qw2811569/portfolio-dashboard":
            r["enabled"] = False
            found = True
    if not found:
        raise SystemExit("registry.json 找不到 qw2811569/portfolio-dashboard")
    tmp = reg.parent / f".registry.json.{os.getpid()}.{secrets.token_hex(4)}.tmp"
    tmp.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.chmod(tmp, 0o644)
    os.replace(tmp, reg)
finally:
    try:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
    except OSError:
        pass
    os.close(lock_fd)
PY

  # 2. 若舊 release 已從 releases/ 被清除，先從 archive/ 搬回原位
  if [ ! -d "$RT/releases/$OLD_SHA" ]; then
    test -d "$RT/archive/$OLD_SHA"
    cp -a "$RT/archive/$OLD_SHA" "$RT/releases/$OLD_SHA"
  fi

  # 3. 卸載新版 plist，等兩服務完全退出且埠釋放（上限 30 秒）再還原步驟 1 備份
  launchctl bootout "gui/$UID_NUM/local.jcv.pd-api" || true
  launchctl bootout "gui/$UID_NUM/com.portfolio.local-server" || true

  ROLLBACK_WAIT_OK=0
  for i in $(seq 1 30); do
    if ! launchctl print "gui/$UID_NUM/local.jcv.pd-api" >/dev/null 2>&1 \
      && ! launchctl print "gui/$UID_NUM/com.portfolio.local-server" >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:3000 -sTCP:LISTEN >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:3002 -sTCP:LISTEN >/dev/null 2>&1; then
      ROLLBACK_WAIT_OK=1
      break
    fi
    sleep 1
  done
  if [ "$ROLLBACK_WAIT_OK" -ne 1 ]; then
    echo "退回 bootout 等待逾時（30 秒內未卸完或埠未釋放），請人工排查 listener 後再 bootstrap" >&2
    exit 1
  fi

  cp -p "$BACKUP_DIR/local.jcv.pd-api.plist.before" "$HOME/Library/LaunchAgents/local.jcv.pd-api.plist"
  cp -p "$BACKUP_DIR/com.portfolio.local-server.plist.before" "$HOME/Library/LaunchAgents/com.portfolio.local-server.plist"
  plutil -lint "$HOME/Library/LaunchAgents/local.jcv.pd-api.plist"
  plutil -lint "$HOME/Library/LaunchAgents/com.portfolio.local-server.plist"

  launchctl bootstrap "gui/$UID_NUM" "$HOME/Library/LaunchAgents/local.jcv.pd-api.plist"
  launchctl bootstrap "gui/$UID_NUM" "$HOME/Library/LaunchAgents/com.portfolio.local-server.plist"

  # 4. 確認兩服務恢復舊版且埠歸屬單一
  lsof -nP -iTCP:3000 -sTCP:LISTEN
  lsof -nP -iTCP:3002 -sTCP:LISTEN
  curl -fsS http://127.0.0.1:3000/healthz
  curl -fsSI http://127.0.0.1:3002/
)
```
