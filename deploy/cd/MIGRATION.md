# PD 拉取式 CD 上線遷移操作卡（CD-5c）

最後更新：2026-12-11
狀態：待由 asst-pd 執行、t8 協助，須先有本人同意（先於 mac-mini 隔離環境完成同機排練，備妥收據經 HA 轉本人同意後，再於盤外時段動正式機；本文件 PR 本身**不執行**任何正式機操作、不安裝 plist、不修改 `registry.json`）。
關聯方案：[README.md](README.md)｜3002 預覽契約：[local-preview-3002.md](../../docs/runbooks/local-preview-3002.md)

---

## 0. 前置條件與操作邊界

- **執行者**：由 asst-pd 執行、t8 協助，須先有本人同意（先於 mac-mini 隔離環境完成 §0.2 同機排練，備妥收據經 HA 轉本人同意後再動正式機）。
- **先決條件**：
  1. 本票（CD-5c）已合併至 `qw2811569/portfolio-dashboard` 的 `main`，且目標公開 SHA 的 CI（`verify-local`、`backlog-tracker`）全綠。
  2. `local.jcv.cd-puller.plist` 已就緒或正在獨立導入（不由本操作卡修改）。
  3. `/Volumes/JCV-Projects/runtime/_cd/registry.json` 內 `qw2811569/portfolio-dashboard` 目前維持 `"enabled": false`。
  4. 私有覆蓋檔 `~/.config/jcv/portfolio-dashboard/private-overlay.json` 已由 HA 放妥且權限為 `0600`（**禁止印出其內容或憑證**）。
- **操作時段**：避開 PD 盤中窗（平日 08:15–13:45）及 Podcast 放料窗，於盤外時段操作。
- **工具鏈**：預設使用 `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/{node,npm}`（不依賴 `~/.nvm`），可透過 `PD_MIG_TOOLCHAIN_BIN` 覆寫。
- **防誤執行與隔離守門規範**：
  - 以下所有可執行 shell 指令段皆包在 `( set -euo pipefail; … )` 子 shell 內並自帶完整變數宣告；任一步失敗立即中止且不關閉終端機。
  - 每段開頭先檢查隔離變數是否「全不設（正式模式）」或「8 個核心變數全設且無任何一項指回正式路徑／label／埠 3000／3002／系統 `launchctl`（排練模式）」，**只要排練變數只設了一部分即立即中止**，並於每段開頭印出本次使用的根目錄、label 與埠。

### 0.1 環境變數表（正式預設 vs 隔離排練）

#### 8 個核心隔離變數（正式全不設；排練必全設，缺一即中止）

| 變數名稱                   | 正式預設值                                          | 隔離排練範例                                               |
| -------------------------- | --------------------------------------------------- | ---------------------------------------------------------- |
| `PD_MIG_RT`                | `/Volumes/JCV-Projects/runtime/portfolio-dashboard` | `$REHEARSAL_ROOT/runtime/portfolio-dashboard`              |
| `PD_MIG_CD_ROOT`           | `/Volumes/JCV-Projects/runtime/_cd`                 | `$REHEARSAL_ROOT/runtime/_cd`                              |
| `PD_MIG_LAUNCH_AGENTS_DIR` | `$HOME/Library/LaunchAgents`                        | `$REHEARSAL_ROOT/LaunchAgents`                             |
| `PD_MIG_API_LABEL`         | `local.jcv.pd-api`                                  | `local.jcv.pd-api.rehearsal`                               |
| `PD_MIG_WEB_LABEL`         | `com.portfolio.local-server`                        | `com.portfolio.local-server.rehearsal`                     |
| `PD_MIG_API_PORT`          | `3000`                                              | `18300`（自選空埠，不得為 `3000` 或 `3002`）               |
| `PD_MIG_WEB_PORT`          | `3002`                                              | `18302`（自選空埠，不得為 `3000`、`3002` 或同 `API_PORT`） |
| `PD_MIG_LAUNCHCTL_BIN`     | `/bin/launchctl`                                    | `$REHEARSAL_ROOT/bin/fake-launchctl`                       |

#### 9 個選用覆寫變數（若設任一項，亦須同時設滿上述 8 個核心隔離變數）

| 變數名稱                        | 正式預設值                                                    | 隔離排練預設／建議                                                                        |
| ------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `PD_MIG_BACKUP_BASE`            | `$HOME/Library/Logs/pd-cd-migration-backups`                  | 排練模式自動落入 `$PD_MIG_RT/migration-backups`（不寫 `$HOME/Library/Logs`）              |
| `PD_MIG_OVERLAY_FILE`           | `$HOME/.config/jcv/portfolio-dashboard/private-overlay.json`  | 排練模式自動落入 `$PD_MIG_RT/private-overlay.json`                                        |
| `PD_MIG_MIRROR_URL`             | `https://github.com/qw2811569/portfolio-dashboard.git`        | 可改為本機 bare repo 路徑（例如 `$REHEARSAL_ROOT/origin.git`）                            |
| `PD_MIG_LAUNCHD_DOMAIN`         | `gui/$(id -u)`                                                | `gui/$(id -u)`（或替身 `launchctl` 自訂 domain）                                          |
| `PD_MIG_WEB_HOST`               | 空字串（維持正式 `::` 雙棧契約，不傳 `--host`）               | 排練可設 `127.0.0.1`（避免綁 wildcard 搶正式機介面）                                      |
| `PD_MIG_TOOLCHAIN_BIN`          | `/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin` | 本機 `$(dirname "$(command -v node)")`                                                    |
| `PD_MIG_CD_PULLER_DIR`          | `/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current`     | 預設即指向已安裝的只讀 `cd-puller`；離線測試亦可覆寫                                      |
| `PD_MIG_DEPLOY_ENV_DIR`         | 沿用原 API plist 的 `DEPLOY_ENV_DIR`                          | 排練可覆寫；§4.1 強制排練下 `DEPLOY_ENV_DIR` 必須位於 `$PD_MIG_RT` 內（否則中止）         |
| `PD_MIG_STORAGE_LOCAL_DATA_DIR` | 沿用原 API plist 的 `STORAGE_LOCAL_DATA_DIR`                  | 排練可覆寫；§4.1 強制排練下 `STORAGE_LOCAL_DATA_DIR` 必須位於 `$PD_MIG_RT` 內（否則中止） |

> **各步驟輸入變數**：`SHA_V1`、`SHA_V2`、`BACKUP_DIR`、`OLD_SHA` 可在執行前先 `export`，或直接把該段開頭預設 `<...>` 換成實際值；若仍為 `<...>` 佔位符，腳本會立即中止。

### 0.2 同機排練（動正式機前必跑）

經 HA 轉本人同意動正式機前，必須先在隔離暫存目錄（例如 `.tmp/cd-5c/rehearsal/`）、非 `3000`/`3002` 空埠與替身 `launchctl`（實作 `print`、`bootout`、`bootstrap`、`kickstart -k`，不得呼叫 `/bin/launchctl`）跑完 **§§1 → 7 全流程（含 §7 退回與從 `archive/` 還原）**。開始第 1 節前須先在隔離根目錄備妥下列前置項目（勿複製正式 `.env.local` 或資料檔）：

- `$PD_MIG_LAUNCH_AGENTS_DIR` 內的兩支初始排練 plist（其中 API plist 的 `DEPLOY_ENV_DIR` 與 `STORAGE_LOCAL_DATA_DIR` 必須指到 `$PD_MIG_RT` 內部的隔離資料夾，例如 `$PD_MIG_RT/rehearsal-env` 與 `$PD_MIG_RT/rehearsal-data`），並由替身 `launchctl` 拉起模擬「遷移前舊版服務」。
- `$PD_MIG_CD_ROOT/registry.json`（`enabled: false`、`allowed_runtime_roots` 指到 `$PD_MIG_RT`）、`0600` 測試用 `$PD_MIG_RT/private-overlay.json`（不含任何真實名稱或憑證），以及替身 `$PD_MIG_LAUNCHCTL_BIN`。

```sh
# 排練環境範例（先在隔離根目錄匯出全部 8 個核心變數與選用覆寫）
export REHEARSAL_ROOT="$(pwd)/.tmp/cd-5c/rehearsal"
export PD_MIG_RT="$REHEARSAL_ROOT/runtime/portfolio-dashboard"
export PD_MIG_CD_ROOT="$REHEARSAL_ROOT/runtime/_cd"
export PD_MIG_LAUNCH_AGENTS_DIR="$REHEARSAL_ROOT/LaunchAgents"
export PD_MIG_API_LABEL="local.jcv.pd-api.rehearsal"
export PD_MIG_WEB_LABEL="com.portfolio.local-server.rehearsal"
export PD_MIG_API_PORT="18300"
export PD_MIG_WEB_PORT="18302"
export PD_MIG_LAUNCHCTL_BIN="$REHEARSAL_ROOT/bin/fake-launchctl"
export PD_MIG_WEB_HOST="127.0.0.1"
```

1. 依序執行 **§1（封存）→ §2.1（建／更 mirror）→ §2.2（npm 快取）→ §3（建置首版）→ §4.1–4.2（改 plist 與健檢）→ §5（`state.json` 雙寫與 `preflight`）→ §6.1–6.6（自動還原演練與 `--dry-run`）→ §7（緊急退回與從 `archive/` 搬回）**，並確認每段印出的 `[pd-mig] mode=rehearsal ...` 皆指向隔離目錄與自選埠。
2. 排練結束後停掉替身 `launchctl` 帶起的程序，封存收據至 `.tmp/cd-5c/`。
3. 待本人明確同意動正式機後，**務必先清空全部 `PD_MIG_*` 環境變數**（確認 `env | grep '^PD_MIG_'` 無任何輸出）再開跑正式機第 1～6 節。

---

## 1. 封存現行兩支 plist、舊版 release 與現狀紀錄

在 mac-mini 一般帳號終端機先封存現況（禁止輸出 `.env*` 或 token 內容）；備份舊版 release 時若 `archive/<OLD_SHA>` 已存在會直接中止，並先複製到 `archive/` 內的暫名、以 `diff -r` 核對無誤後才 `mv` 成正式名：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  BACKUP_DIR="$BACKUP_BASE/$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$BACKUP_DIR"

  cp -p "$LAUNCH_AGENTS_DIR/$API_LABEL.plist" "$BACKUP_DIR/$API_LABEL.plist.before"
  cp -p "$LAUNCH_AGENTS_DIR/$WEB_LABEL.plist" "$BACKUP_DIR/$WEB_LABEL.plist.before"

  "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$API_LABEL" | grep -E 'state =|pid =|last exit code =|program =' > "$BACKUP_DIR/$API_LABEL.print.txt"
  "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$WEB_LABEL" | grep -E 'state =|pid =|last exit code =|program =' > "$BACKUP_DIR/$WEB_LABEL.print.txt"

  curl -fsS "http://127.0.0.1:$API_PORT/healthz" > "$BACKUP_DIR/healthz.before.json"
  stat -f '%Su %Sp %N' "$OVERLAY_FILE"

  # 完整備份遷移前的舊 release 目錄（例如 releases/d704b021…）到 archive/（不可放在 releases/ 底下）：
  # cd-puller 每次換版會自動清理 releases/ 內多餘的 40 碼舊版（僅保留 3 版），放在 archive/ 才能確保 §7 退回永遠有舊版可還原。
  OLD_REL=$(/usr/bin/python3 -IB -c 'import json,sys; print(json.load(open(sys.argv[1]))["releasePath"])' "$BACKUP_DIR/healthz.before.json")
  test -d "$OLD_REL"
  OLD_SHA=$(basename "$OLD_REL")
  ARCHIVE_DEST="$RT/archive/$OLD_SHA"
  mkdir -p "$RT/archive"
  if [ -e "$ARCHIVE_DEST" ] || [ -L "$ARCHIVE_DEST" ]; then
    echo "封存目的地已存在，中止（不覆寫）：$ARCHIVE_DEST" >&2
    exit 1
  fi

  ARCHIVE_TMP=""
  trap 'if [ -n "$ARCHIVE_TMP" ] && [ -e "$ARCHIVE_TMP" ]; then rm -rf "$ARCHIVE_TMP"; fi' EXIT
  ARCHIVE_TMP=$(mktemp -d "$RT/archive/.${OLD_SHA}.tmp.XXXXXX")
  chmod 755 "$ARCHIVE_TMP"
  cp -a "$OLD_REL/." "$ARCHIVE_TMP"
  diff -r -q --no-dereference "$OLD_REL" "$ARCHIVE_TMP"
  if [ -e "$ARCHIVE_DEST" ] || [ -L "$ARCHIVE_DEST" ]; then
    echo "封存目的地已存在，中止（不覆寫）：$ARCHIVE_DEST" >&2
    exit 1
  fi
  mv "$ARCHIVE_TMP" "$ARCHIVE_DEST"
  ARCHIVE_TMP=""

  echo "BACKUP_DIR=$BACKUP_DIR"
  echo "OLD_SHA=$OLD_SHA"
)
```

確認 `private-overlay.json` 權限為 `0600`，記下印出的 `BACKUP_DIR` 與 `OLD_SHA`，並確認遷移前舊 release 已完整封存至 `$RT/archive/$OLD_SHA`。

---

## 2. 建立／更新 bare mirror 與 npm 快取預熱

正式機目前尚未建立 `_cd/mirrors/`（2026-12-11 唯讀確認），且 `registry.json` 停用期間 `cd-puller` 不會 fetch；若直接跑 `git archive` 會失敗，因此先以與 `cd-puller` 完全相容的方式建立／更新公開庫 mirror，再做快取預熱。

### 2.1 建立／更新 bare mirror（公開庫，持 `cd.lock`）

直接透過 `/usr/bin/python3 -IB` 匯入已安裝的 `cd_puller.ensure_bare_mirror_and_fetch` 與 `cd_puller.GlobalCdLock`（持同一把 `$CD_ROOT/cd.lock`，bare repo、`+refs/heads/main:refs/remotes/cd/main`、`core.hooksPath=/dev/null`、`--no-tags`、不加 remote；公開庫傳 `token=""`，不得讀取任何憑證檔），並以 `git cat-file -e` 確認目標 SHA 存在：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  MIRROR_URL="${PD_MIG_MIRROR_URL:-https://github.com/qw2811569/portfolio-dashboard.git}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  SRC_MIRROR="$CD_ROOT/mirrors/qw2811569__portfolio-dashboard.git"

  /usr/bin/python3 -IB - "$CD_ROOT" "$CD_PULLER_DIR" "$SRC_MIRROR" "$MIRROR_URL" "$SHA_V1" <<'PY'
import json
import re
import sys
from pathlib import Path

cd_root = Path(sys.argv[1])
cd_puller_dir = sys.argv[2]
mirror_dir = Path(sys.argv[3])
git_url = sys.argv[4]
expected_sha = sys.argv[5].strip().lower()

if not re.fullmatch(r"[0-9a-f]{40}", expected_sha):
    raise SystemExit(f"SHA_V1 必須為 40 字元小寫 hex，收到：{sys.argv[5]!r}")

sys.path.insert(0, cd_puller_dir)
import cd_puller  # noqa: E402

lock = cd_puller.GlobalCdLock(cd_root / "cd.lock")
if not lock.acquire():
    raise SystemExit(f"cd.lock 正在被使用中，中止更新 mirror：{cd_root / 'cd.lock'}")
try:
    # 公開庫使用 token=""，不讀取任何憑證檔；行為與 cd-puller 完全一致
    cd_puller.ensure_bare_mirror_and_fetch(mirror_dir, git_url, "main", expected_sha, token="")
finally:
    lock.release()

print(json.dumps({"ok": True, "mirror": str(mirror_dir), "branch": "main", "sha": expected_sha}, ensure_ascii=False))
PY

  git -C "$SRC_MIRROR" cat-file -e "$SHA_V1^{commit}"
)
```

### 2.2 npm 快取預熱（SSD 共用快取）

為避免第一次自動換版在冷快取下觸及 480 秒預算，先對目標公開 SHA（將 `<SHA_V1>` 換為當前 `main` HEAD 的 40 碼 SHA，或先 `export SHA_V1=...`）預熱 `$CD_ROOT/npm-cache`：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  export PATH="$TOOLCHAIN_BIN:$PATH"
  export npm_config_cache="$CD_ROOT/npm-cache"
  mkdir -p "$npm_config_cache" "$CD_ROOT/staging"

  SRC_MIRROR="$CD_ROOT/mirrors/qw2811569__portfolio-dashboard.git"
  git -C "$SRC_MIRROR" cat-file -e "$SHA_V1^{commit}"

  WARM_DIR=""
  trap 'if [ -n "$WARM_DIR" ]; then rm -rf "$WARM_DIR"; fi' EXIT
  WARM_DIR=$(mktemp -d "$CD_ROOT/staging/warm-XXXXXX")

  git -C "$SRC_MIRROR" archive "$SHA_V1" | tar -x -C "$WARM_DIR"
  (cd "$WARM_DIR" && npm ci --ignore-scripts --no-audit --no-fund)
  (cd "$WARM_DIR" && rm -rf node_modules && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
)
```

---

## 3. 用含 `pd-cd.mjs` 的公開 SHA 手動打包首版 release

正式機現行若跑舊私有庫 SHA（例如無 `deploy/cd/pd-cd.mjs`），不可當成 `cd-puller` 的基準。必須以已合併含 `deploy/cd/pd-cd.mjs` 的公開庫 SHA `<SHA_V1>` 手動打包與驗證；僅在建置、`--verify` 與 `verify_sha256sums` 全部通過後才原子切換 `current` symlink：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  export PATH="$TOOLCHAIN_BIN:$PATH"
  export npm_config_cache="$CD_ROOT/npm-cache"

  NODE_BIN="$TOOLCHAIN_BIN/node"
  NPM_BIN="$TOOLCHAIN_BIN/npm"
  SRC_MIRROR="$CD_ROOT/mirrors/qw2811569__portfolio-dashboard.git"
  CUR_LINK="$RT/current"
  REL_V1="$RT/releases/$SHA_V1"

  git -C "$SRC_MIRROR" cat-file -e "$SHA_V1^{commit}"
  mkdir -p "$CD_ROOT/staging" "$RT/releases" "$RT/receipts"
  SRC_V1=""
  trap 'if [ -n "$SRC_V1" ]; then rm -rf "$SRC_V1"; fi' EXIT
  SRC_V1=$(mktemp -d "$CD_ROOT/staging/init-v1-XXXXXX")

  git -C "$SRC_MIRROR" archive "$SHA_V1" | tar -x -C "$SRC_V1"
  (cd "$SRC_V1" && "$NPM_BIN" ci --ignore-scripts --no-audit --no-fund)

  "$NODE_BIN" "$SRC_V1/scripts/build-pd-release.mjs" \
    --source "$SRC_V1" \
    --out-root "$RT/releases" \
    --sha "$SHA_V1" \
    --private-overlay "$OVERLAY_FILE" \
    --overlay-receipt "$RT/receipts/overlay-$SHA_V1.json" \
    --node-bin "$NODE_BIN" \
    --npm-bin "$NPM_BIN"

  "$NODE_BIN" "$SRC_V1/scripts/build-pd-release.mjs" --verify "$REL_V1"
  /usr/bin/python3 -IB - "$REL_V1" "$CD_PULLER_DIR" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
import cd_puller
ok, detail = cd_puller.verify_sha256sums(Path(sys.argv[1]))
print({"ok": ok, "detail": detail})
if not ok:
    raise SystemExit(1)
PY

  # 前述驗證全數通過後，才原子建立 current symlink 指向首版公開 release（尚未重啟 plist 前服務仍跑舊目錄）
  /usr/bin/python3 -IB "$CD_PULLER_DIR/cd_puller.py" \
    atomic-link --target "$REL_V1" --link "$CUR_LINK"
  readlink -f "$CUR_LINK"
)
```

---

## 4. 兩支 plist 改指 `current`

> **為何必須同時調整環境變數**：
>
> - **一起移除 `APP_BUILD_SHA`、`GIT_SHA`、`APP_OVERLAY_DIGEST` 三個鍵**：`resolveRuntimeReleaseIdentity` 會同時核對 `APP_BUILD_SHA`／`GIT_SHA` 是否等於 `.jcv-release-manifest.json.targetSha`，以及 `APP_OVERLAY_DIGEST` 是否等於 `overlayDigest`；若任一鍵仍釘死舊值，自動換版切換 `current` 後 API 服務會因 mismatch 拒啟。改指 `current` 後，版本與覆蓋摘要完全由每個不可變 release 內的 `.jcv-release-manifest.json` 決定。
> - **保留／明確加上 `LOAD_LOCAL_DOTENV=1`**：`scripts/vercel-api-server-runtime.mjs` 的 `evaluateExpectedRepoDir` 與 `shouldLoadLocalDotEnv` 已先做 `realpathSync` 再比對，實測從 `current/...` symlink 啟動時即使不設 `LOAD_LOCAL_DOTENV=1` 也能正確載入 `.env.local`；但仍建議明確加上 `LOAD_LOCAL_DOTENV=1` 作為防禦深度，避免未來改經不同 `argv[1]` 形式執行時靜默略過 `.env.local`。

### 4.1 更新 API 與 Web 兩支 plist

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  NODE_BIN="$TOOLCHAIN_BIN/node"
  CUR_LINK="$RT/current"
  API_PLIST="$LAUNCH_AGENTS_DIR/$API_LABEL.plist"
  WEB_PLIST="$LAUNCH_AGENTS_DIR/$WEB_LABEL.plist"
  WEB_HOST="${PD_MIG_WEB_HOST:-}"
  OVERRIDE_DEPLOY_ENV_DIR="${PD_MIG_DEPLOY_ENV_DIR:-}"
  OVERRIDE_STORAGE_LOCAL_DATA_DIR="${PD_MIG_STORAGE_LOCAL_DATA_DIR:-}"

  /usr/bin/python3 -IB - "$API_PLIST" "$WEB_PLIST" "$CUR_LINK" "$NODE_BIN" "$API_PORT" "$WEB_PORT" "$WEB_HOST" "$_PD_MIG_MODE" "$RT" "$OVERRIDE_DEPLOY_ENV_DIR" "$OVERRIDE_STORAGE_LOCAL_DATA_DIR" <<'PY'
import os
import plistlib
import sys
from pathlib import Path

api_plist = Path(sys.argv[1])
web_plist = Path(sys.argv[2])
cur_link = sys.argv[3]
node_bin = sys.argv[4]
api_port = sys.argv[5]
web_port = sys.argv[6]
web_host = sys.argv[7]
mig_mode = sys.argv[8]
rt_root = sys.argv[9]
override_deploy_env_dir = sys.argv[10].strip()
override_storage_dir = sys.argv[11].strip()

with api_plist.open("rb") as f:
    api_doc = plistlib.load(f)
api_doc["ProgramArguments"] = [
    node_bin,
    f"{cur_link}/scripts/vercel-api-server.mjs",
]
api_doc["WorkingDirectory"] = cur_link
api_env = dict(api_doc.get("EnvironmentVariables") or {})
# 一併移除固定版本／覆蓋層三鍵，避免換版後 resolveRuntimeReleaseIdentity 因與新 manifest 不符而拒啟
for key in ("APP_BUILD_SHA", "GIT_SHA", "APP_OVERLAY_DIGEST"):
    api_env.pop(key, None)
api_env["PORT"] = api_port
if override_deploy_env_dir:
    api_env["DEPLOY_ENV_DIR"] = override_deploy_env_dir
if override_storage_dir:
    api_env["STORAGE_LOCAL_DATA_DIR"] = override_storage_dir
if mig_mode == "rehearsal":
    rt_real = Path(os.path.realpath(rt_root))
    for env_key in ("DEPLOY_ENV_DIR", "STORAGE_LOCAL_DATA_DIR"):
        raw_val = str(api_env.get(env_key) or "").strip()
        if not raw_val:
            raise SystemExit(f"排練模式中止：API plist 缺少 {env_key}（不可沿用預設或空白路徑）")
        val_real = Path(os.path.realpath(os.path.expanduser(raw_val)))
        try:
            val_real.relative_to(rt_real)
        except ValueError:
            raise SystemExit(f"排練模式中止：{env_key}={raw_val!r} 不在隔離根目錄 {rt_root!r} 內")
api_env["EXPECTED_REPO_DIR"] = cur_link
api_env["LOAD_LOCAL_DOTENV"] = "1"
api_doc["EnvironmentVariables"] = api_env
with api_plist.open("wb") as f:
    plistlib.dump(api_doc, f, sort_keys=True)

with web_plist.open("rb") as f:
    web_doc = plistlib.load(f)
# 正式模式不設 WEB_HOST（維持 :: 雙棧契約，不加 --host）；僅排練可覆寫為 127.0.0.1
web_args = [
    node_bin,
    f"{cur_link}/scripts/local-preview-server.mjs",
    "serve",
    "--root",
    f"{cur_link}/dist",
    "--port",
    web_port,
]
if web_host:
    web_args.extend(["--host", web_host])
web_doc["ProgramArguments"] = web_args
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
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  NODE_BIN="$TOOLCHAIN_BIN/node"
  API_PLIST="$LAUNCH_AGENTS_DIR/$API_LABEL.plist"
  WEB_PLIST="$LAUNCH_AGENTS_DIR/$WEB_LABEL.plist"

  "$LAUNCHCTL_BIN" bootout "$LAUNCHD_DOMAIN/$API_LABEL" || true
  "$LAUNCHCTL_BIN" bootout "$LAUNCHD_DOMAIN/$WEB_LABEL" || true

  # 等待兩個 job 完全卸載且目標埠無殘留 listener（上限 30 秒，逾時即停下走 §7）
  BOOTOUT_OK=0
  for i in $(seq 1 30); do
    if ! "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$API_LABEL" >/dev/null 2>&1 \
      && ! "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$WEB_LABEL" >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
      BOOTOUT_OK=1
      break
    fi
    sleep 1
  done
  if [ "$BOOTOUT_OK" -ne 1 ]; then
    echo "bootout 等待逾時（30 秒內未卸完或埠未釋放），停止切換並依 §7 退回" >&2
    exit 1
  fi

  "$LAUNCHCTL_BIN" bootstrap "$LAUNCHD_DOMAIN" "$API_PLIST"
  "$LAUNCHCTL_BIN" bootstrap "$LAUNCHD_DOMAIN" "$WEB_PLIST"

  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" \
    healthcheck \
    --release "$RT/releases/$SHA_V1" \
    --sha "$SHA_V1" \
    --link "$RT/current" \
    --api-url "http://127.0.0.1:$API_PORT" \
    --web-url "http://127.0.0.1:$WEB_PORT"
)
```

---

## 5. `state.json` 雙寫基準

必須**同時**寫入 `repos["qw2811569/portfolio-dashboard"].last_completed_sha` 與 `components["pd-web"]`（含 `repo` 與 `current_sha`）。若只寫前者，第一次自動換版時 `{prev_sha}` 與 `{prev_release_dir}` 會是空的，導致 `preflight` 拒絕且沒有可退回的前一版。

因 `state.json` 為五庫共用且 `local.jcv.cd-puller` 排程可能同時讀寫，腳本在**讀檔前**必須先對 `$CD_ROOT/cd.lock` 取得與 `cd_puller.py` `GlobalCdLock` 相同的獨佔非阻塞鎖（`fcntl.flock(LOCK_EX | LOCK_NB)`、`O_NOFOLLOW`、`0600`），拿不到鎖就立即非零退出、什麼都不改；寫回並釋放鎖後，再重讀 `state.json` 核對兩個欄位皆等於 `<SHA_V1>` 才進 `preflight`：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  NODE_BIN="$TOOLCHAIN_BIN/node"

  /usr/bin/python3 -IB - "$SHA_V1" "$CD_ROOT" <<'PY'
import fcntl
import json
import os
import re
import secrets
import sys
from pathlib import Path

sha = sys.argv[1].strip().lower()
if not re.fullmatch(r"[0-9a-f]{40}", sha):
    raise SystemExit(f"SHA_V1 必須為 40 字元小寫 hex，收到：{sys.argv[1]!r}")

cd_root = Path(sys.argv[2])
lock_path = cd_root / "cd.lock"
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

    state_path = cd_root / "state.json"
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
saved = json.loads((cd_root / "state.json").read_text(encoding="utf-8"))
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

## 6. 正式機自動還原演練（開通條件，由 asst-pd 執行、t8 協助，須先有本人同意）

**演練期間前置硬規**：整個手動演練期間，`$CD_ROOT/registry.json` 中 `qw2811569/portfolio-dashboard` **必須維持 `"enabled": false`**，避免演練切換到 `V2` 時被 `local.jcv.cd-puller` 排程搶跑介入。全部收據封存後才開啟。

### 6.1 挑選演練版本並打包 `V2`

- **`V1`（`<SHA_V1>`）**：演練當下公開庫 `main` 的最新 `HEAD`（步驟 3 已建好並上線服務）。
- **`V2`（`<SHA_V2>`）**：挑一個**較早、但已含 `deploy/cd/pd-cd.mjs` 且 CI 全綠**的公開 `main` commit 作為演練切換目標（這樣 `V1` 本身就是 `main` 最新版，開通後 `--dry-run` 才會回報 `NO_CHANGE`）。若當下 `main` 上還沒有更早且含 `pd-cd.mjs` 的 commit，才用一個較新的 CI 綠燈 commit 當 `V2`（若 `<SHA_V2>` 不在現有 mirror 內，先以 `SHA_V1="$SHA_V2"` 重跑 §2.1 更新 mirror）。

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V2="${SHA_V2:-<SHA_V2>}"
  export PATH="$TOOLCHAIN_BIN:$PATH"
  export npm_config_cache="$CD_ROOT/npm-cache"

  NODE_BIN="$TOOLCHAIN_BIN/node"
  NPM_BIN="$TOOLCHAIN_BIN/npm"
  SRC_MIRROR="$CD_ROOT/mirrors/qw2811569__portfolio-dashboard.git"
  REL_V2="$RT/releases/$SHA_V2"

  # 確認演練期間 registry 仍為 enabled=false
  /usr/bin/python3 -IB - "$CD_ROOT" <<'PY'
import json
import sys
from pathlib import Path
reg = json.loads((Path(sys.argv[1]) / "registry.json").read_text(encoding="utf-8"))
for entry in reg.get("repos", []):
    if entry.get("repo") == "qw2811569/portfolio-dashboard" and entry.get("enabled"):
        raise SystemExit("演練期間 registry enabled 必須為 false")
PY

  git -C "$SRC_MIRROR" cat-file -e "$SHA_V2^{commit}"
  mkdir -p "$CD_ROOT/staging" "$RT/releases" "$RT/receipts"
  SRC_V2=""
  trap 'if [ -n "$SRC_V2" ]; then rm -rf "$SRC_V2"; fi' EXIT
  SRC_V2=$(mktemp -d "$CD_ROOT/staging/drill-v2-XXXXXX")

  git -C "$SRC_MIRROR" archive "$SHA_V2" | tar -x -C "$SRC_V2"
  (cd "$SRC_V2" && "$NPM_BIN" ci --ignore-scripts --no-audit --no-fund)

  "$NODE_BIN" "$SRC_V2/scripts/build-pd-release.mjs" \
    --source "$SRC_V2" \
    --out-root "$RT/releases" \
    --sha "$SHA_V2" \
    --private-overlay "$OVERLAY_FILE" \
    --overlay-receipt "$RT/receipts/overlay-$SHA_V2.json" \
    --node-bin "$NODE_BIN" \
    --npm-bin "$NPM_BIN"

  "$NODE_BIN" "$SRC_V2/scripts/build-pd-release.mjs" --verify "$REL_V2"
  /usr/bin/python3 -IB - "$REL_V2" "$CD_PULLER_DIR" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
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
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V2="${SHA_V2:-<SHA_V2>}"
  NODE_BIN="$TOOLCHAIN_BIN/node"

  "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$API_LABEL" | grep -E 'pid =|state ='
  "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$WEB_LABEL" | grep -E 'pid =|state ='

  "$NODE_BIN" "$RT/releases/$SHA_V2/deploy/cd/pd-cd.mjs" activate \
    --target "$RT/releases/$SHA_V2" \
    --link "$RT/current" \
    --launchctl-bin "$LAUNCHCTL_BIN" \
    --launchd-domain "$LAUNCHD_DOMAIN" \
    --api-label "$API_LABEL" \
    --web-label "$WEB_LABEL"

  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" healthcheck \
    --release "$RT/releases/$SHA_V2" \
    --sha "$SHA_V2" \
    --link "$RT/current" \
    --api-url "http://127.0.0.1:$API_PORT" \
    --web-url "http://127.0.0.1:$WEB_PORT"
)
```

### 6.3 模擬失敗並驗證 healthcheck 抓得出錯

以不符的期望 SHA（例如對比線上 `V2` 卻指定 `<SHA_V1>`）執行 `healthcheck --timeout-ms 2000`，確認回傳**非零結束碼**（證明錯誤不會被放行）：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  NODE_BIN="$TOOLCHAIN_BIN/node"

  if "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" healthcheck \
    --release "$RT/releases/$SHA_V1" \
    --sha "$SHA_V1" \
    --link "$RT/current" \
    --api-url "http://127.0.0.1:$API_PORT" \
    --web-url "http://127.0.0.1:$WEB_PORT" \
    --timeout-ms 2000; then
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
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V1="${SHA_V1:-<SHA_V1>}"
  NODE_BIN="$TOOLCHAIN_BIN/node"

  "$NODE_BIN" "$RT/releases/$SHA_V1/deploy/cd/pd-cd.mjs" activate \
    --target "$RT/releases/$SHA_V1" \
    --link "$RT/current" \
    --launchctl-bin "$LAUNCHCTL_BIN" \
    --launchd-domain "$LAUNCHD_DOMAIN" \
    --api-label "$API_LABEL" \
    --web-label "$WEB_LABEL"

  "$NODE_BIN" "$RT/current/deploy/cd/pd-cd.mjs" healthcheck \
    --release "$RT/releases/$SHA_V1" \
    --sha "$SHA_V1" \
    --link "$RT/current" \
    --api-url "http://127.0.0.1:$API_PORT" \
    --web-url "http://127.0.0.1:$WEB_PORT"
)
```

### 6.5 獨立外部驗收（須全部符合）

（以下變數於正式模式預設為正式根目錄、`3000`／`3002`、系統 `/bin/launchctl` 與正式兩支 label；排練模式對應各隔離變數。）

- `readlink -f "$RT/current"` 等於 `$RT/releases/<SHA_V1>`
- `curl -fsS "http://127.0.0.1:$API_PORT/healthz"` 回 `ok: true`、`gitCommit == <SHA_V1>`、`releasePath == $RT/releases/<SHA_V1>`
- `curl -fsS "http://127.0.0.1:$WEB_PORT/release-manifest.json"` 回 `targetSha == <SHA_V1>`
- `"$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$API_LABEL"` 與 `"$LAUNCHD_DOMAIN/$WEB_LABEL"` 皆顯示**PID 與換版前不同且 `state = running`**，等待 **60 秒**後再各查一次確認 **PID 未再變動且仍為 `state = running`**（註：`vercel-api-server.mjs` 未攔截 `SIGTERM`，`kickstart -k` 後 launchd 會記為被訊號終止，不會是 `last exit code = 0`）

### 6.6 封存收據、移走演練用 `V2` release 後才開通 `registry.json`

- 演練收據封存完成後、開啟 `registry.json` 前，必須先把 `$RT/releases/<SHA_V2>` **移到 `archive/`**（勿直接刪除，且不可留在 `releases/` 內，否則之後自動換版執行 `build-pd-release.mjs` 若遇到目標 SHA 目錄已存在會拒絕覆寫）。
- 持 `cd.lock` 將 `$CD_ROOT/registry.json` 的 `qw2811569/portfolio-dashboard` 改為 `"enabled": true`，並先跑一次 `--dry-run` 確認輸出（若 `V1` 為 `main` 最新 `HEAD` 則為 `NO_CHANGE`、`api_calls: 0`）：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  SHA_V2="${SHA_V2:-<SHA_V2>}"

  if [ -e "$RT/releases/$SHA_V2" ]; then
    if [ -e "$RT/archive/$SHA_V2" ] || [ -L "$RT/archive/$SHA_V2" ]; then
      echo "archive 目的地已存在，中止（不覆寫）：$RT/archive/$SHA_V2" >&2
      exit 1
    fi
    mkdir -p "$RT/archive"
    mv "$RT/releases/$SHA_V2" "$RT/archive/$SHA_V2"
  fi

  /usr/bin/python3 -IB - "$CD_ROOT" <<'PY'
import fcntl
import json
import os
import secrets
import sys
from pathlib import Path

cd_root = Path(sys.argv[1])
lock_path = cd_root / "cd.lock"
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

    reg = cd_root / "registry.json"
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

  /usr/bin/python3 -IB "$CD_PULLER_DIR/cd_puller.py" run \
    --registry "$CD_ROOT/registry.json" --dry-run
)
```

---

## 7. 緊急退回步驟

若遷移後服務異常需退回遷移前（直接指向舊 release、不經 `current`）。若舊 release（例如 `d704b021…`）已被 `cd-puller` 的保留策略從 `releases/` 刪除，須先從步驟 1 封存的 `archive/` 經暫名複製與 `diff -r` 核對後再 `mv` 搬回原位：

```sh
(
  set -euo pipefail
  _PD_MIG_CORE_SET=0
  _PD_MIG_MISSING=""
  for _v in PD_MIG_RT PD_MIG_CD_ROOT PD_MIG_LAUNCH_AGENTS_DIR PD_MIG_API_LABEL PD_MIG_WEB_LABEL PD_MIG_API_PORT PD_MIG_WEB_PORT PD_MIG_LAUNCHCTL_BIN; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_CORE_SET=$((_PD_MIG_CORE_SET + 1))
    else
      _PD_MIG_MISSING="${_PD_MIG_MISSING:+$_PD_MIG_MISSING }$_v"
    fi
  done
  _PD_MIG_AUX_SET=0
  for _v in PD_MIG_BACKUP_BASE PD_MIG_OVERLAY_FILE PD_MIG_MIRROR_URL PD_MIG_LAUNCHD_DOMAIN PD_MIG_WEB_HOST PD_MIG_TOOLCHAIN_BIN PD_MIG_CD_PULLER_DIR PD_MIG_DEPLOY_ENV_DIR PD_MIG_STORAGE_LOCAL_DATA_DIR; do
    eval "_val=\"\${$_v:-}\""
    if [ -n "$_val" ]; then
      _PD_MIG_AUX_SET=$((_PD_MIG_AUX_SET + 1))
    fi
  done
  if [ "$_PD_MIG_CORE_SET" -eq 0 ] && [ "$_PD_MIG_AUX_SET" -eq 0 ]; then
    _PD_MIG_MODE="prod"
  elif [ "$_PD_MIG_CORE_SET" -eq 8 ]; then
    _PD_MIG_MODE="rehearsal"
  else
    echo "中止：排練變數只設了一部分（核心已設 $_PD_MIG_CORE_SET/8，缺少：${_PD_MIG_MISSING:-無}），為避免誤打正式機已中止" >&2
    exit 1
  fi

  RT="${PD_MIG_RT:-/Volumes/JCV-Projects/runtime/portfolio-dashboard}"
  CD_ROOT="${PD_MIG_CD_ROOT:-/Volumes/JCV-Projects/runtime/_cd}"
  LAUNCH_AGENTS_DIR="${PD_MIG_LAUNCH_AGENTS_DIR:-$HOME/Library/LaunchAgents}"
  API_LABEL="${PD_MIG_API_LABEL:-local.jcv.pd-api}"
  WEB_LABEL="${PD_MIG_WEB_LABEL:-com.portfolio.local-server}"
  API_PORT="${PD_MIG_API_PORT:-3000}"
  WEB_PORT="${PD_MIG_WEB_PORT:-3002}"
  LAUNCHCTL_BIN="${PD_MIG_LAUNCHCTL_BIN:-/bin/launchctl}"
  LAUNCHD_DOMAIN="${PD_MIG_LAUNCHD_DOMAIN:-gui/$(id -u)}"
  TOOLCHAIN_BIN="${PD_MIG_TOOLCHAIN_BIN:-/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin}"
  CD_PULLER_DIR="${PD_MIG_CD_PULLER_DIR:-/Volumes/JCV-Projects/runtime/jcv-ops/cd-puller/current}"
  if [ "$_PD_MIG_MODE" = "rehearsal" ]; then
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$RT/migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$RT/private-overlay.json}"
    /usr/bin/python3 -IB - "$RT" "$CD_ROOT" "$LAUNCH_AGENTS_DIR" "$API_LABEL" "$WEB_LABEL" "$API_PORT" "$WEB_PORT" "$LAUNCHCTL_BIN" "$BACKUP_BASE" "$OVERLAY_FILE" "$HOME" <<'PY'
import os
import shutil
import sys
from pathlib import Path

rt, cd_root, la_dir, api_lbl, web_lbl, api_port, web_port, lctl, backup_base, overlay_file, home_dir = sys.argv[1:12]

def rp(p: str) -> Path:
    return Path(os.path.realpath(os.path.expanduser(p)))

def inside(p: str, forbidden: str) -> bool:
    try:
        rp(p).relative_to(rp(forbidden))
        return True
    except ValueError:
        return False

for name, val, forbidden in [
    ("PD_MIG_RT", rt, "/Volumes/JCV-Projects/runtime/portfolio-dashboard"),
    ("PD_MIG_CD_ROOT", cd_root, "/Volumes/JCV-Projects/runtime/_cd"),
    ("PD_MIG_LAUNCH_AGENTS_DIR", la_dir, os.path.join(home_dir, "Library", "LaunchAgents")),
    ("PD_MIG_BACKUP_BASE", backup_base, os.path.join(home_dir, "Library", "Logs", "pd-cd-migration-backups")),
    ("PD_MIG_OVERLAY_FILE", overlay_file, os.path.join(home_dir, ".config", "jcv", "portfolio-dashboard")),
]:
    if inside(val, forbidden):
        raise SystemExit(f"中止：排練模式 {name} 不得指向正式路徑：{val}")

for opt_name in ("PD_MIG_DEPLOY_ENV_DIR", "PD_MIG_STORAGE_LOCAL_DATA_DIR"):
    opt_val = os.environ.get(opt_name, "").strip()
    if opt_val and not inside(opt_val, rt):
        raise SystemExit(f"中止：排練模式 {opt_name} 必須位於隔離根目錄 PD_MIG_RT 內：{opt_val}")

prod_labels = {"local.jcv.pd-api", "com.portfolio.local-server"}
if api_lbl in prod_labels or web_lbl in prod_labels or api_lbl == web_lbl:
    raise SystemExit(f"中止：排練模式下仍有 label 指回正式值或彼此相同：{api_lbl!r}, {web_lbl!r}")

for pname, pval in (("PD_MIG_API_PORT", api_port), ("PD_MIG_WEB_PORT", web_port)):
    if not pval.isdigit() or not (1 <= int(pval) <= 65535) or pval in ("3000", "3002"):
        raise SystemExit(f"中止：排練模式下仍有變數指回正式埠 3000/3002 或無效埠：{pname}={pval!r}")
if api_port == web_port:
    raise SystemExit(f"中止：排練模式 API 與 WEB 埠不得相同：{api_port}")

resolved_lctl = os.path.realpath(shutil.which(lctl) or os.path.expanduser(lctl))
if resolved_lctl == os.path.realpath("/bin/launchctl") or lctl == "launchctl":
    raise SystemExit(f"中止：排練模式下仍有變數指回系統 launchctl：{lctl}")
PY
  else
    BACKUP_BASE="${PD_MIG_BACKUP_BASE:-$HOME/Library/Logs/pd-cd-migration-backups}"
    OVERLAY_FILE="${PD_MIG_OVERLAY_FILE:-$HOME/.config/jcv/portfolio-dashboard/private-overlay.json}"
  fi
  echo "[pd-mig] mode=$_PD_MIG_MODE RT=$RT CD_ROOT=$CD_ROOT LAUNCH_AGENTS_DIR=$LAUNCH_AGENTS_DIR API_LABEL=$API_LABEL WEB_LABEL=$WEB_LABEL API_PORT=$API_PORT WEB_PORT=$WEB_PORT LAUNCHCTL_BIN=$LAUNCHCTL_BIN"

  BACKUP_DIR="${BACKUP_DIR:-<步驟 1 建立的備份目錄>}"
  OLD_SHA="${OLD_SHA:-<步驟 1 封存的舊版目錄名，例如 d704b021...>}"
  case "$BACKUP_DIR" in
    ""|"<"*">") echo "中止：請先設定 BACKUP_DIR" >&2; exit 1 ;;
  esac
  case "$OLD_SHA" in
    ""|"<"*">"|*/*) echo "中止：請先設定有效的 OLD_SHA" >&2; exit 1 ;;
  esac

  # 1. 先持 cd.lock 關閉 PD 自動換版（拿不到鎖或失敗即非零中止，不往下執行 bootout）
  /usr/bin/python3 -IB - "$CD_ROOT" <<'PY'
import fcntl
import json
import os
import secrets
import sys
from pathlib import Path

cd_root = Path(sys.argv[1])
lock_path = cd_root / "cd.lock"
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

    reg = cd_root / "registry.json"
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

  # 2. 若舊 release 已從 releases/ 被清除，先複製到暫名並 diff -r 核對一致後才 mv 成正式名
  RESTORE_DEST="$RT/releases/$OLD_SHA"
  if [ -L "$RESTORE_DEST" ] || { [ -e "$RESTORE_DEST" ] && [ ! -d "$RESTORE_DEST" ]; }; then
    echo "releases 目標非一般目錄，中止（不覆寫）：$RESTORE_DEST" >&2
    exit 1
  fi
  if [ ! -d "$RESTORE_DEST" ]; then
    test -d "$RT/archive/$OLD_SHA"
    mkdir -p "$RT/releases"
    RESTORE_TMP=""
    trap 'if [ -n "$RESTORE_TMP" ] && [ -e "$RESTORE_TMP" ]; then rm -rf "$RESTORE_TMP"; fi' EXIT
    RESTORE_TMP=$(mktemp -d "$RT/releases/.${OLD_SHA}.restore.XXXXXX")
    chmod 755 "$RESTORE_TMP"
    cp -a "$RT/archive/$OLD_SHA/." "$RESTORE_TMP"
    diff -r -q --no-dereference "$RT/archive/$OLD_SHA" "$RESTORE_TMP"
    if [ -e "$RESTORE_DEST" ] || [ -L "$RESTORE_DEST" ]; then
      echo "還原目的地已存在，中止（不覆寫）：$RESTORE_DEST" >&2
      exit 1
    fi
    mv "$RESTORE_TMP" "$RESTORE_DEST"
    RESTORE_TMP=""
  fi

  # 3. 卸載新版 plist，等兩服務完全退出且埠釋放（上限 30 秒）再還原步驟 1 備份
  "$LAUNCHCTL_BIN" bootout "$LAUNCHD_DOMAIN/$API_LABEL" || true
  "$LAUNCHCTL_BIN" bootout "$LAUNCHD_DOMAIN/$WEB_LABEL" || true

  ROLLBACK_WAIT_OK=0
  for i in $(seq 1 30); do
    if ! "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$API_LABEL" >/dev/null 2>&1 \
      && ! "$LAUNCHCTL_BIN" print "$LAUNCHD_DOMAIN/$WEB_LABEL" >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1 \
      && ! lsof -nP -iTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
      ROLLBACK_WAIT_OK=1
      break
    fi
    sleep 1
  done
  if [ "$ROLLBACK_WAIT_OK" -ne 1 ]; then
    echo "退回 bootout 等待逾時（30 秒內未卸完或埠未釋放），請人工排查 listener 後再 bootstrap" >&2
    exit 1
  fi

  API_PLIST="$LAUNCH_AGENTS_DIR/$API_LABEL.plist"
  WEB_PLIST="$LAUNCH_AGENTS_DIR/$WEB_LABEL.plist"
  cp -p "$BACKUP_DIR/$API_LABEL.plist.before" "$API_PLIST"
  cp -p "$BACKUP_DIR/$WEB_LABEL.plist.before" "$WEB_PLIST"
  plutil -lint "$API_PLIST"
  plutil -lint "$WEB_PLIST"

  "$LAUNCHCTL_BIN" bootstrap "$LAUNCHD_DOMAIN" "$API_PLIST"
  "$LAUNCHCTL_BIN" bootstrap "$LAUNCHD_DOMAIN" "$WEB_PLIST"

  # 4. 等待兩服務啟動就緒並確認埠歸屬單一
  READY_OK=0
  for i in $(seq 1 30); do
    if lsof -nP -iTCP:"$API_PORT" -sTCP:LISTEN >/dev/null 2>&1 \
      && lsof -nP -iTCP:"$WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1 \
      && curl -fsS "http://127.0.0.1:$API_PORT/healthz" >/dev/null 2>&1 \
      && curl -fsSI "http://127.0.0.1:$WEB_PORT/" >/dev/null 2>&1; then
      READY_OK=1
      break
    fi
    sleep 1
  done
  if [ "$READY_OK" -ne 1 ]; then
    echo "退回後服務啟動逾時（30 秒內未就緒）" >&2
    exit 1
  fi

  lsof -nP -iTCP:"$API_PORT" -sTCP:LISTEN
  lsof -nP -iTCP:"$WEB_PORT" -sTCP:LISTEN
  curl -fsS "http://127.0.0.1:$API_PORT/healthz"
  curl -fsSI "http://127.0.0.1:$WEB_PORT/"
)
```
