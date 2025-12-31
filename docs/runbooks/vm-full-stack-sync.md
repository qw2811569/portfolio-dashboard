# VM Full-Stack Sync Runbook

**Status**: active
**Updated**: 2026-10-24
**Purpose**: verify the primary production runtime as a full stack after an authorized deployment. A frontend `dist/` hash match is not enough. VM identity and repo roles come from `~/.config/jcv-development/AI_CONTEXT.md`; this runbook does not authorize deployment or production tests.

## When To Run

- After any push to `main` that changes `src/`, `api/`, `scripts/`, `deploy/`, `package*.json`, or runtime docs.
- After an authorized runtime release on the primary VM; bigstock is retired and receives no mirror.
- Before telling the user a VM is fixed.
- When browser QA and the primary runtime disagree; development, staging, production and CI have separate roles.

## Current VM Matrix

> 🜕 **2026-08-25：下表的 bigstock 那一列已死，整列不要照做。** 該機器 2026-05-21 起擱置、
> 2026-07-26 由 owner 再確認棄用（環境角色以共用頁為準）。
> **本檔底下所有 `ssh chenkuichen@35.236.155.62` 的指令一律不要執行**——
> 其中包含 `pm2 delete jcv-api`，那是對一台已棄用主機的破壞性操作。
> 現行唯一 primary VM 是 `jcv-dev`。

| VM         | URL                               | API repo                                                                            | Static root                                                                  | Storage policy                                                     |
| ---------- | --------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `jcv-dev`  | `http://34.80.207.76/`            | source `/home/chenkuichen/app/portfolio-dashboard` · runtime `/var/www/app/current` | `/var/www/app/current/dist` 🜕 原寫 source tree 的 dist，b3b Phase B 之後不對 | GCS primary                                                        |
| `bigstock` | `https://35.236.155.62.sslip.io/` | `/home/chenkuichen/app/portfolio-dashboard`                                         | `/var/www/app/current/dist`                                                  | **RETIRED — historical only**; no mirror, IAM work or verification |

~~**bigstock exception due**: 2026-05-15.~~ 🜕 **這條例外已隨機器棄用而作廢**（見本節檔頭）。不要再排「補 bigstock IAM 切回 GCS primary」的工——那個前置事件不會發生。原文保留供追溯： Either grant bucket IAM to the bigstock compute service account and switch it back to GCS primary, or update this runbook with a new dated decision.

## Post-merge Deploy Gate

Normal path:

1. Merge PR.
2. Push `origin/main`.
3. `jcv-dev` webhook auto-deploys from `main`.

Expected webhook evidence lines can include current exact log strings and equivalent command output:

- `worktree is dirty before deploy` / `dirty files:` when dirty worktree auto-stash starts
- `dirty worktree blocked` / `git stash failed` if the webhook cannot safely stash and must stop
- `auto-stashed` / `git stash push`
- `deep-scan gate: pass`
- `deep-scan gate: missing-report`
- `deep-scan gate: skipped-by-commit-marker`
- `deep-scan gate blocked deploy` / `blocksDeploy=true`
- `build succeeded`
- `dropped stash`

If deploy is blocked, inspect `.tmp/deep-scan/latest.json` and fix the P0 list first. Once the PR actually fixes the flagged P0, put `[skip deep-scan]` in the commit message header so the repair deploy can bypass the stale blocking report. Do not use the marker for ordinary deploys.

## Command

Run from local repo root after `npm run build` or `npm run verify:local` has produced `dist/`.

```bash
VM_PROFILE=jcv-dev \
npm run verify:vm:fullstack
```

The script reads `STORAGE_DIAG_TOKEN` from local env or the remote repo `.env.local` over SSH and sends it as `x-storage-diag-token`. If the token is missing, verification must fail. Do not make `/api/__diag/storage` public to make verification easier.

`jcv-dev` currently uses plain HTTP. Treat its `STORAGE_DIAG_TOKEN` as a dev-only secret and rotate it before any launch / public handoff where the HTTP endpoint remains exposed.

~~For bigstock:~~ 🜕 **該機器已棄用，這段驗證不要跑**（保留供追溯）：

```bash
# ⛔ 已棄用主機，勿執行
VM_PROFILE=bigstock \
VM_HOST=chenkuichen@35.236.155.62 \
VM_BASE_URL=https://35.236.155.62.sslip.io \
VM_ROOT_DIR=/var/www/app/current/dist \
EXPECT_GCS_PRIMARY_COUNT=0 \
EXPECT_VERCEL_PRIMARY_COUNT=22 \
npm run verify:vm:fullstack
```

## What The Script Must Prove

`scripts/verify-vm-fullstack.mjs` checks all of these in one evidence bundle:

- Remote API repo SHA equals local `HEAD` (or `EXPECTED_GIT_SHA`).
- `pm2` process `jcv-api` is online.
- `jcv-api` cwd 是 **v2 runtime release 目錄**（`/var/www/app/current`），~~the canonical API repo~~ 🜕 b3b Phase B（2026-07-21）之後 source 與 runtime 是兩個路徑。
- `jcv-api` script is the canonical `scripts/vercel-api-server.mjs`.
- internal loopback `http://127.0.0.1:3000/healthz` comes from the current API server and reports the same git commit.
- API response header `X-Build-SHA` matches the remote API repo SHA.
- `/api/__diag/storage` is live behind `STORAGE_DIAG_TOKEN` and reports primary / shadow storage policy without exposing tokens, bucket names, project IDs, or absolute runtime paths.
- Storage primary counts match the VM policy：只有 **gcs 數**是政策（`jcv-dev` = 1、bigstock 已棄用），**vercel 數不再寫死**——由 `/api/__diag/storage` 回報的 `policies` 長度減掉 gcs 推導，並斷言 `gcs + vercel === policies.length`。（🜕 原文寫 `{gcs:1, vercel:21}` / `{gcs:0, vercel:22}`，而 store 已加到 24 個，健康的 VM 也會被判成不符。寫死總數是必然會漂的形狀。） The historical bigstock exception no longer applies.
- nginx has an `/api/` block.
- nginx `/api/` block does **not** have per-client `limit_req`.
- Served frontend `index-*.js` is reachable, matches the remote static root, and matches local `dist`. Missing local `dist/` is a failure unless `REQUIRE_LOCAL_DIST=0` is explicitly set for an exceptional read-only audit.

No script output means no verification. Do not summarize a deploy as fixed from memory.

## Known Failure Classes This Catches

### Frontend New, API Old

Symptom: UI looks updated, but API routes return old 404s like `No Vercel-compatible handler`.

Root cause seen 2026-05-01: bigstock served current `dist/`, but `pm2 jcv-api` still ran old repo `/home/chenkuichen/app` at `baaf5c0`.

> ⛔ **2026-08-25：下面這段是對已棄用主機 `35.236.155.62` 的破壞性操作，不要執行。**
> `pm2 delete jcv-api` 會砍掉 process；而該機器已於 2026-07-26 確認棄用。
> 若要對**現行**的 jcv-dev 做同類修復，位址與 cwd 都不同（見本檔 §jcv-dev 節與
> `deploy/pm2-ecosystem.config.cjs`），**不要直接改 IP 照抄**——
> jcv-dev 走 v2 release model，cwd 不是 source tree。

~~Required fix: recreate `jcv-api` from the canonical repo and ecosystem file~~（僅供追溯）：

```bash
# ⛔ 已棄用主機，勿執行
ssh chenkuichen@35.236.155.62
cd /home/chenkuichen/app/portfolio-dashboard
pm2 delete jcv-api
pm2 start deploy/pm2-ecosystem.config.cjs --only jcv-api
pm2 save
```

### Storage Policy Copied Blindly

Symptom: API routes exist but storage calls fail, e.g. target prices or daily snapshots 500.

Root cause seen 2026-05-01: bigstock copied jcv-dev GCS env, but its compute service account did not have bucket IAM.

Historical mitigation only: bigstock used Vercel Blob primary with shadow reads disabled. That host is retired; do not restore this exception or schedule IAM work. For the current primary, verify its approved storage policy through the protected `/api/__diag/storage` endpoint using the derived-count contract above.

### `/api/` Rate Limit Drops App Bootstrap

Symptom: root / holdings randomly show missing data or 503s on live VM while manual single curl succeeds.

Root cause seen 2026-05-01: nginx `limit_req ... nodelay` on `/api/` rejected cold-load bursts. Root generated ~44 API calls in the first second; Holdings generated ~69 API calls in the first second.

Required current fix: `/api/` must not have per-client `limit_req`; keep rate limits on `/github/webhook` and `/internal/`.

**Separate product debt**: the cold-load API burst is still too high. Track it as product/API orchestration debt; do not treat the nginx change as final root-cause closure.

## Evidence Template

Append this to the work log or final handoff:

```text
VM full-stack verify · YYYY-MM-DD HH:mm Asia/Taipei

jcv-dev:
- command: npm run verify:vm:fullstack
- result:
- API SHA:
- API healthz source: VM loopback `127.0.0.1:3000`
- frontend asset:
- storage primary summary:
- nginx /api/ limit_req:

~~bigstock:~~ 🜕 已棄用，本欄不再需要填
- ~~command~~: VM_HOST=chenkuichen@35.236.155.62 VM_BASE_URL=https://35.236.155.62.sslip.io VM_ROOT_DIR=/var/www/app/current/dist EXPECT_GCS_PRIMARY_COUNT=0 EXPECT_VERCEL_PRIMARY_COUNT=22 npm run verify:vm:fullstack
- result:
- API SHA:
- API healthz source: VM loopback `127.0.0.1:3000`
- frontend asset:
- storage primary summary:
- nginx /api/ limit_req:
```

## §timers — systemd timers per VM（canonical inventory）

> **Source of truth：`deploy/install-cron-systemd.sh`**（TIMERS 陣列 + WARMER_DATASETS + SERVICE_ONLY_UNITS）。本表由該檔轉錄，數量對不上時以 installer 為準；live 查詢：`systemctl list-timers 'jcv-*'`。

**18 core timers**：`jcv-compute-valuations` · `jcv-collect-daily-events` · `jcv-collect-target-prices` · `jcv-collect-close` · `jcv-collect-chips` · `jcv-chips-correctness-gate` · `jcv-collect-news` · `jcv-confirm-daily-report` · `jcv-generate-daily-analysis` · `jcv-daily-snapshot` · `jcv-morning-note` · `jcv-server-health`（daily 02:00 Asia/Taipei·report-only）· `jcv-finmind-health` · `jcv-deep-scan`（weekly Mon 02:30·report-only·產出 `.tmp/deep-scan/latest.json` 餵 webhook `blocksDeploy` gate）· `jcv-podcast-snapshot` · `jcv-collect-corporate-action-preannouncements`（Mon-Fri 07:30 Asia/Taipei·PR-HPI-2b 預告表歸檔）· `jcv-holdings-price-index`（daily 03:30 Asia/Taipei·在 `jcv-daily-snapshot` 之後）· `jcv-benchmark-lane-verify`（daily 04:30 Asia/Taipei·GCS authoritative read；可同日重跑）

**+5 FinMind warmer instances**：`jcv-warm-finmind-dataset@{price,institutional,shareholding,valuation,margin}.timer`

另有兩個 service template：warmer template 與 service-only 的 `jcv-unit-failure-alert@.service`。合計 **23 timer units／20 service units／43 unit files**（source expected：installer TIMERS 18 + warmers 5；18 normal services + 2 templates）。本次只改 source、**沒有在 jcv-dev 執行 installer**，所以不得把 23 冒充 live 數；live 仍只接受安裝後的 `systemctl list-timers 'jcv-*'` 與 installed-unit 收據。先前文件記錄的 20 只是舊收據，不代表本次已重驗。bigstock 已棄用，不再對稱。

HPI canary 要讓 alert 只印 payload 時，使用 repo 內的 drop-in 範本；dry-run 只設在 alert template，不設在 runner：

```bash
sudo install -d /etc/systemd/system/jcv-unit-failure-alert@.service.d
sudo install -m 0644 deploy/systemd/jcv-unit-failure-alert@.service.d/dry-run.conf.example /etc/systemd/system/jcv-unit-failure-alert@.service.d/dry-run.conf
sudo systemctl daemon-reload
systemctl cat jcv-unit-failure-alert@.service
```

Canary 結束要移除 runtime drop-in 並反證 production unit 沒有 dry-run env：

```bash
sudo rm /etc/systemd/system/jcv-unit-failure-alert@.service.d/dry-run.conf
sudo systemctl daemon-reload
systemctl cat jcv-unit-failure-alert@.service
```

同日修好後手動重跑仍會被 marker suppression；確定要重新告警時，先刪 `AGENT_BRIDGE_DATA_ROOT/unit-failure-alerts/jcv-holdings-price-index.service-YYYY-MM-DD.json`，再執行 `sudo systemctl reset-failed jcv-holdings-price-index.service && sudo systemctl start jcv-holdings-price-index.service`。

Benchmark lane verifier 可在同一台北日期手動補驗。**不要用 `systemctl start jcv-benchmark-lane-verify.service`**：正式 unit 固定傳 `--scheduled`，那樣的人工補驗會被算成一次排程驗證（decision §2.3 v31 G6：manual run 永不計入告警門檻），可能提早開出 P2。手動補驗走與正式 unit 相同環境、但**不帶 `--scheduled`** 的 transient unit；CLI 自行以 `$WORKSPACE_ROOT/.tmp/locks/` 的 `flock -n` 與 timer 互斥：

```bash
UNIT="jcv-benchmark-verify-manual-$(uuidgen)"
sudo systemd-run --unit="$UNIT" --uid=chenkuichen --wait --collect \
  --property=TimeoutStartSec=900 \
  --working-directory=/home/chenkuichen/app/portfolio-dashboard \
  --property=EnvironmentFile=/home/chenkuichen/app/portfolio-dashboard/.env.local \
  --property=EnvironmentFile=-/etc/agent-bridge/secrets.env \
  --setenv=WORKSPACE_ROOT=/home/chenkuichen/app/portfolio-dashboard \
  /usr/bin/node /var/www/app/current/scripts/verify-benchmark-price-return.mjs
journalctl -u "$UNIT" -o cat --no-pager | tail -1   # stdout 摘要一行；完整收據在 GCS snapshot/benchmark-verify/receipts/<runId>.json
```

verifier 在 04:30 啟動是排程，不是 snapshot／HPI runner 完成證明；兩者可能晚到。verifier 以 GCS authoritative read 判每個 storage date，可同日重跑補驗，失敗 exit 1 會觸發 `jcv-unit-failure-alert@jcv-benchmark-lane-verify.service`。本 pair 不用 `After=`／`Wants=` 排序來代替完成證據。

HPI runner 的手動執行一律經 systemd（decision §3.7 G6）：unit 是 `KillMode=mixed`，stop 時只先 TERM supervisor、由它收掉 worker，逾時才由 systemd KILL 整個 cgroup。直接在 shell 跑 `node …/compute-holdings-price-index.mjs`，supervisor 若被 SIGKILL，子程序沒有 cgroup 收尾。要指定日期就用 transient unit，設定與正式 unit 相同：

```bash
# 每次一個新的 unit 名稱：同名 unit 的 journal 會累積歷次執行，第二次起會讀到兩筆收據；
# 用 uuidgen 而不是時間戳——同一秒啟動兩次，秒級時間戳會撞名
UNIT="jcv-hpi-manual-$(uuidgen)"
sudo systemd-run --unit="$UNIT" --uid=chenkuichen --wait --collect \
  --property=KillMode=mixed --property=TimeoutStopSec=60 \
  --working-directory=/home/chenkuichen/app/portfolio-dashboard \
  --property=EnvironmentFile=/home/chenkuichen/app/portfolio-dashboard/.env.local \
  --property=EnvironmentFile=-/etc/agent-bridge/secrets.env \
  --setenv=WORKSPACE_ROOT=/home/chenkuichen/app/portfolio-dashboard \
  /usr/bin/node /var/www/app/current/scripts/compute-holdings-price-index.mjs --mode shadow --target-date YYYY-MM-DD
# 收據是 stdout 唯一一行 JSON，但 unit journal 還有 systemd 與 stderr 的行（包括 stdout 寫不出去時
# stderr 那行「receipt was: {…}」），tail -1 或字串比對都會選錯；這支只認「整行就是合法收據」且恰好一筆
journalctl -u "$UNIT" -o cat --no-pager | node /var/www/app/current/scripts/hpi-journal-receipt.mjs
```

省略 `--target-date` 時取台北「今天之前」的最後一個交易日（G8），所以 22:00 收盤封存後想補跑當天，要明給當天日期，而且先確認當天的 evidence 與 close 已封存（`journalctl -u jcv-collect-close` 看到成功）；日期合法不代表資料已封存。晚於台北今天的日期一律 `invalid_target`。

Webhook deploy 行為：deploy 前自動 stash dirty worktree → 讀 `summary.blocksDeploy`（P0 會 block）→ 成功後 drop stash。bypass：commit message 含 `[skip deep-scan]`（**僅限修 P0 的自封死情境**）。

## §agent-bridge — per-VM Agent Bridge 啟動

> 2026-07-26 自 claude.md 雙 VM 節遷入。每台 VM 內部 URL 慣例：持倉看板 = `/`（root nginx · ~~兩台 active~~ 🜕 現在只剩 jcv-dev 一台）· Agent Bridge = `/agent-bridge/`。

- ~~**bigstock**：active（user 日常 surface）。~~ 🜕 **已棄用**（2026-05-21 擱置、2026-07-26 確認）。此處的「兩台 active」敘述同樣作廢。
- **jcv-dev**：`deploy/pm2-ecosystem.config.cjs` 已配置 `agent-bridge` process，但 pm2 上**可能沒實際 launch**（歷史預設未 start）。要用：SSH 進 VM 後 `pm2 start deploy/pm2-ecosystem.config.cjs --only agent-bridge`；驗 `pm2 ls` + `curl -s localhost 對應 port`。

## HPI 全歷史唯讀 audit（#1118；CLI，未排程）

`npm run hpi:history:audit -- --archive <archive.json> --output-dir .tmp/hpi-audit-<run>`。可用 `--mode shadow`，預設 `canonical`；`--output-dir` 必填，一輪使用新 output-dir，既有 receipt 不覆寫。這是封存輸入的 observability，**不改 store、不觸發 revision、不加 timer**。封存由下一節的 `hpi:history:export` 從 store 唯讀匯出；audit 與匯出都只有開發機 fixture／fake GCS 驗證，沒有正式讀取或 timer 驗收。

輸入為一份 `hpi-history-archive-v1` JSON：

- `inventoryComplete: true` 是提供者對完整 native object inventory 的明確聲明；audit 不替它作證（`hpi:history:export` 只在下節 fail-closed 檢查全過時才寫 true）。`capturedAt` 使用 `Date#toISOString()`，`asOfDate` 為 `YYYY-MM-DD`。封存包不放 credentials。
- `objects` 為 `{ nativeKey: payload }`，保留 `holdings-evidence/portfolios/{pid}/` 全歷史含 supersessions、`holdings-price-index[-shadow]/portfolios/{pid}/` 必備 pipeline.json、heads/plans/observations（含 retired generations）、`close-price/`、`corporate-action-raw/`、`corporate-action-manifests/` 的原 key／payload。缺少歷史 plan／predecessor 時不能推定 seed。
- `securityMaster` 包含 `capturedAt`、`stockInfoRows`（FinMind TaiwanStockInfo 原 rows）、`warrantRows`（TaiwanStockInfoWithWarrant 原 rows）、`twseCatalogRows`（沿既有 catalog adapter 轉出的 `{code}` rows）。時間是輸入提供者的封存時點，不宣稱 live current；沿用 canonical identity 純函數，不接受預算的 envelope／identity certificate。
- `httpResponses` 為 `{ exactRequestUrl: {status, body} }`，`body` 保留原 response text；status／body 組合須能重放合法 HTTP Response（如空 204 以空字串 capture，無 body 重放）；不合法的 capture 列 unchecked／exit 2。不提供 request headers／token。`finmindResponses` 為 `{ JSON.stringify([datasetKey, code, startDate, endDate]): {data: rawRows} }`；包括 canonical builder 的 discovery window，不可只用 economic date 猜 request range。
- `quantityRatios` 為 `{ JSON.stringify([code, family, effectiveDate]): ratioArchiveResult }`；result 是 PR-HPI-2b `archiveRatioFor` 原 shape（含 objectKey、適用的 exact ratio 欄位）。缺 key 表示 ratio capture 未提供（unchecked，exit 2）；必須明確寫 `null` 才表示原環境查無 ratio，後續依 canonical certificate 規則判 coverage，禁止自行拿價格比當數量比。

小型可重放 input producer 在 `tests/scripts/fixtures/hpi-history-archive.mjs`，使用 repo 的官方／FinMind封存 fixture（含 TPEx 5543、TWSE 上市股 1773、TWTB8U 4763、ETF 0050 情境）。它僅是測試 producer；從真 store 產生封存用下一節的匯出工具。新 clone 不需正式資料、環境檔或 credentials 就能跑 `npm run check:hpi-history-audit`。

稽核清單：

1. 全歷史 evidence／supersession 綁 portfolio／日期驗 schema；窗外定義為 current generation `pipelineStartDate` 至 head 截至日的最後 **30 個 economic dates** 之前（沒有 head／plan 不猜窗口），非 30 calendar days。
2. quantity-actions coverage 按 canonical builder 的 applicability／原始 bytes replay／事件 reconciliation 檢查，列出 code、periodStart/periodEnd 及 problems。retired generation 仍列入；缺 plan／predecessor 或來源無法重建，列 `certificate_unchecked`（exit 2）。本工具記錄到任何封存 seam error（包括 builder 吞掉錯誤訊息）或 builder problems 含該標記時，current／retired 都列 unchecked；完整來源證明 coverage 不足或事件不一致才列 `certificate_incomplete`（exit 1），不比較不完整 hash，沒有 TTL 契約，不因距今久就宣稱過期。
3. 對 current head 指向 generation 的全部 economic observations 重建完整 envelope，比 JCS inputHash；缺必要來源列 `input_unchecked`，不比較假 hash。只驗 current manifest bytes 並回傳 current pins（decision §2.4），不配置 vN+1；hash 涵蓋 provenance，差異可能只是 provenance 漂移，也可能是真實輸入（含 close／evidence supersession）改變，Markdown 每筆 mismatch 均提醒逐筆判讀。close supersession 僅由本項 current generation inputHash 比較觀察；不宣稱列舉 retired generation 的 close supersession。

完整 inventory 下，起點使用這個 pid／mode 的 create-only `pipeline.json.pipelineStartDate`，位於 generation 目錄之外；有 head 卻缺 pipeline.json 列 `input_unchecked`（`pipeline_missing`）。每個 plan 的 `revisionOf.oldPlanHash ?? supersedes.oldPlanHash` 必須能在封存找到 predecessor plan，否則列 `input_unchecked`（`dangling_lineage`）。pipeline.json 缺少時起點未知，不由 plan 或尚存 observation 推測。起點到 head 截至日之間的交易日，沒有任何 generation observation（不論 evidence 是否存在或持股非空）、且不在 current expected dates，列 `certificate_unchecked`（`generation_observation_gap`）；pipeline.json 缺少時，未消費非空 evidence 列 `pipeline_start_unknown` unchecked。只有早於起點（`before_pipeline`）、晚於 head（`after_head`）或非交易日（`non_trading`）的未消費非空 evidence 列資訊 `evidence_not_consumed`。current expected observation 缺件仍 unchecked，不以未消費資訊掩蓋。

輸出 `receipt.json`／`receipt.md`，包含 archive SHA256、輸入與 identity capturedAt、截至日期／星期、portfolio／generation、掃描及比較數量、三類 findings 與 unchecked。`clean` exit 0；完整檢查且有 findings exit 1；輸入 invalid、來源不齊或 scan incomplete exit 2。exclusive creation 保留既有 receipt；寫檔失敗可能只有部分輸出，process exit 2，不宣稱成功。所有狀態只涵蓋這一份 offline archive，不能用來放行正式部署，也不能取代來源完整性核對。

現行 canonical builder 沒有 `etf/tpex` applicability，TPEx ETF 沒有 certificate 時列 unchecked／exit 2，這是 builder coverage 限制，不等同封存缺件。TWSE 上市股摘要網址原本把 `{url,start,end}` 物件交給 fetch（#1384），PR #1403 已改成傳字串；正式 store 只有在 #1403 部署、runner 重算過的日期才有 TWSE 上市股官方 coverage，更早的日期沒有官方 manifest，稽核會列 unchecked（`http_capture_missing`），不是封存缺件。本 CLI 的吞錯誤 witness 仍是受控 builder seam probe。

Timer 或自動排程必須另案；本項不更動 systemd inventory／installer。

### 匯出封存（`hpi:history:export`；手動、唯讀）

`npm run hpi:history:export -- --output-dir <新目錄> [--no-security-master]`，再把產出的 `archive.json` 交給上面的 audit（正式 runner 跑 `--mode shadow`，稽核也用 `--mode shadow`）。

- **讀什麼**：`GCS_BUCKET_PRIVATE` 底下 `holdings-evidence/`、`holdings-price-index/`、`holdings-price-index-shadow/`、`close-price/`、`corporate-action-raw/`、`corporate-action-manifests/` 全部物件。直接用 GCS list／read（帶 generation）／head，不經 hybrid store：hybrid 讀取成功會寫本機鏡像，breaker 打開時還會拿本機 cache 當答案。任一 store 的 primary 不是 gcs 就停。匯出器不載入 dotenv，憑證由執行環境提供。
- **captures 只從已存 bytes 推**，不重打 live：每個 manifest locator 只用 `head.json` 指向的版本（孤兒 vN+1 照樣進 `objects`，但不拿來推 capture）；網址用 builder 自己的 URL 函式；TWSE 明細從 row bundle 的 `detail` 取；FinMind 值是 coverage bytes 的 `{data}`，`TaiwanStockParValueChange` 的 code 是 `''`。原本就失敗、沒存 bytes 的請求不補，稽核列 unchecked。同一個 capture key 對到兩份不同 body 時不選邊：不放進 captures，記在 `exporter.captureConflicts`，相關 certificate 會是 unchecked。
- **ratio**：正式 runner 沒接 `archiveRatioFor`，所以對 TWTB8U／TWTCAU 事件寫明確 `null`。`tests/scripts/hpi-history-export.test.js` 的 tripwire 斷言 runner 沒傳 `archiveRatioFor`；runner 接上 resolver 時它會轉紅，匯出器要改成匯出真的 ratio。
- **security master** 在匯出時 live 抓一次（FinMind 2 次＋TWSE catalog 1 次，沿用 runner 的 adapter），`securityMaster.capturedAt` 是實際抓取時間。FinMind 查詢失敗時，governor 預設會追加 silent-drop log（私人 bucket 的 CAS 寫入加本機鏡像）；匯出器改傳不落地的 recorder，只在 stderr 印一行 `[hpi-history-export] FinMind <dataset> failed (<reason>); not recorded in the silent-drop log`，runner 照舊寫 log。TWSE catalog 沒拿到 recorder，本來就不記錄。今天的 master 認不出已下市代碼，identity provenance 漂移也會讓 `input_hash_mismatch` 變多。`--no-security-master` 只匯出 store，這種封存稽核一律 incomplete（`identity_capture_missing`）。
- **fail-closed（exit 2；不建輸出目錄、不寫 archive，也不寫任何 store 或本機鏡像）**：`GCS_BUCKET_PRIVATE` 空、primary 不是 gcs、`holdings-evidence/`／`close-price/` 或兩個 HPI root 全部列出空清單（bucket 名稱設錯也會列出空的）、列得到卻讀到 404、body 不是 strict UTF-8／不是 JSON／是 JSON `null`／不是 JSON object、同一個 key 在分頁裡出現兩次、有日期的 key 晚於 `asOfDate`、security master 抓取失敗，以及一致性比對不過：結束前重列每個 prefix 比 key 集合，並對每個匯出的 key 用 head 比對讀取當下的 generation。native 語法以外的 key 不放進 `objects`，列在 `exporter.excludedKeys`，exit 1（檔案有寫，要人看）。
- **輸出**：`--output-dir` 必須是新目錄（父目錄要已存在），建成 0700；`archive.json` 以 `wx` 建立、權限 0600。`capturedAt` 是一致性比對完成的時間，`asOfDate` 是它的台北日期。stdout 只印一行 JSON 摘要（路徑、SHA256、各 prefix 物件數、excluded／conflict 數），不印 payload。不論成功或失敗，匯出唯一寫入的檔就是這個新目錄裡的 `archive.json`；stdout／stderr 的摘要與錯誤是程序輸出，不是檔。
- **隱私**：`archive.json` 含私人持股明細，不得離開執行主機，不得進 repo、PR、CI artifact；只把 audit 收據帶回。
- **正式實跑需要本人另外授權，目前未驗收**（本工具只有開發機 fake GCS 驗證）。前提：#1403 已部署且 runner 部署後至少跑過一輪；先查 FinMind 額度（`api/cron/finmind-health.js`）；避開 03:30 HPI 與 22:00 evidence／close 封存時段。
