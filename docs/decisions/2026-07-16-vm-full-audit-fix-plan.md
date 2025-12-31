# 2026-07-16 · VM + Repo 全面稽核與修復計畫（三方簽字定案）

> 🜕 **「尚未動工」是 2026-07-16 的快照，不是現況。** 本檔最後一節（`## 2026-08-07 現況註記`）
> 逐條記載 ①③④⑤⑦⑨ 已落地、⑥⑩⑪ 部分或未達驗收、⑧ 已找到 root cause 並修復（PR #765-#779）。
> 落在檔頭的人會以為整份還沒開始做。是否仍 open 請回查現行 source、後續 decision 與
> `docs/audits/2026-07-project-backlog/`，**不要拿本檔前段當 active queue**。
>
> **狀態（原文，2026-07-16）**：計畫已定案並經三方明文簽字；**尚未動工，等 user 點頭**。
> **背景**：user 回報「昨天顯示正確日期，十分鐘後跳回 6/11 的資料」。當時剛交出一份 15 條的 code 稽核，**完全沒抓到這件事**——因為只讀 code，沒人看 VM。
> **參與**：Codex(gpt-5.6-sol xhigh) · Qwen-A(qwen3.7-max) · Qwen-B(deepseek-v4-pro) · Qwen-C(kimi-k2.7-code) · Claude
> **原始證據**（`.tmp/` gitignore，會消失）：`.tmp/vm-full-audit/{GROUND-TRUTH.md,findings.md,SCORECARD.md}` — 關鍵結論已萃取到本檔

## 三方簽字

Codex / Qwen-B / Qwen-C 均貼出：「我同意 Round 2 的共識清單含 D1/D2/D3 的裁決。保留意見：無」

## 嚴重度判準（本輪確立 · 未來沿用）

**沒有 user-facing consumer，就不能給 user-facing 的嚴重度。**
不得把「受害功能」的嚴重度搬給「無 consumer 的監控器」。（Codex 對 A2 的裁決）

---

## 修復順序（已定案）

### 第 0 層 · 需 user 授權，兩件互相獨立

| # | 項目 | 根因 | 修法 | Owner |
|---|---|---|---|---|
| ① | **TLS 缺口（P0 安全）** | VM `/etc/nginx/sites-enabled/jcv-dev.conf` 只 `listen 80`、`443/ssl_certificate` 命中 0、`auth_basic` 10 條 → Basic Auth 明碼傳輸。repo `deploy/nginx-jcv.conf` **已有 TLS**，是 VM config 漂走。另：static root 指 mutable repo `dist`，非 atomic `/var/www/app/current/dist` | VM config 對回 repo；簽憑證；80 導 443 | user/ops + Codex |
| ② | **Anthropic 額度耗盡** | `credit balance is too low` @ `generate-daily-analysis.js:2014`；6/25 起每日失敗；最後成功 AI narrative = **2026/06/24** | **user 儲值**（非 code bug） | **user** |

### 第 1 層 · 必須最先修（否則後續 patch 不保證載入）

| # | 項目 | 根因 | 修法 | Owner | 驗收 |
|---|---|---|---|---|---|
| ③ | **deploy webhook 自殺** | `vm-deploy-webhook.mjs:56-59` `PM2_ONLY` 含自己 → `:259-285` reload 時 PM2 送 SIGINT 殺掉正在部署的自己 → `:287-324` nginx sync/stash drop/`record.status='succeeded'` **永遠跑不到**。VM 實測 **870 starts / 0 successes / 323 stashes / .git 1.2GiB** | webhook 移出 `PM2_ONLY`；後半流程移到自我 reload 之前，或 detach 後再重載自己 | **Codex** | webhook log 出現 **871 starts / 1 success**；stash 不再累積 |

### 第 2 層 · 正在餵 user 假資料（③ 後可平行；單線則 ④ 優先）

| # | 項目 | 根因 | 修法 | Owner | 驗收 |
|---|---|---|---|---|---|
| ④ | **32 天假平線（P1 · 最嚴重 user-facing）** | production systemd 跑 `agent-bridge-standalone/workers/snapshot-worker.mjs:653` → `buildPortfolioSnapshot(pid, holdings, **null**, date)`；`quotes=null` → `snapshot-portfolios.js:404` 沿用 holdings stored price；canonical `resolveSnapshotQuotes()` 在 worker **grep 命中 0**。VM 實測 `portfolios/me/snapshots/2026-06-15…07-16.json` **32 份 totalValue 全 93,926、pricedCount=20、missingPriceCount=0、pricing.asOf=None**（謊報完整）。→ `api/portfolio-benchmark-zscore.js:69-125` 拿假平線比真 0050 → `anxietyMetrics.js:236,251,271`「今天漲跌正常嗎？」 | worker 改走 canonical `/api/cron/snapshot-portfolios`，或在 worker 內呼叫 `resolveSnapshotQuotes()` 並傳 `options.pricing`。**根治=刪掉 worker 分裂路徑** | **Claude** | **GCS totalValue 逐日不同 + `pricing.asOf` 存在 + 真的看圖表不是平線**。⚠️ 32 份髒快照需 backfill，**但先確認新寫入正確再 backfill** |
| ⑤ | **agent-bridge PM2 online 是假的** | PM2 wrapper 用 dynamic import 載 `server.mjs` → `IS_MAIN_MODULE` false → `startServer()` 從沒被呼叫 → PM2 IPC 讓空程序掛 online → 9527 無 listener → `/agent-bridge/` 502。uptime 停 **6/15** | wrapper 直接呼叫 `startServer()`，不靠 `IS_MAIN_MODULE` | **Codex** | `curl /agent-bridge/` 非 502 |

### 第 3 層 · 監控治本

| # | 項目 | 根因 | 修法 | Owner |
|---|---|---|---|---|
| ⑥ | **canonical job registry**（④⑤ 與 marker split-brain 的共同架構成因：無單一 job registry / entrypoint / backend / artifact 契約） | (a) `server-health-report.mjs:23-36` `REQUIRED_TIMERS` **手抄 12 支，VM 實有 20 支 → 漏 8**（含唯一真壞的 generate-daily-analysis、finmind-health、5 支 warm）(b) cron 注入 adapter 寫 **GCS**、`server-health-report.mjs:12-13` 直讀 **Vercel Blob** → 8 個假 stale (c) 根在 `src/lib/cronLastSuccess.js:50-102` 直接 `import('@vercel/blob')` **繞過 storage adapter** | `REQUIRED_TIMERS` 改**自動列舉**（手抄一定再漏）；server-health 改走 adapter | **Claude** |

> **Codex 但書**：三者**直接根因不同**（Blob bypass / quotes=null / IS_MAIN_MODULE mismatch），**不能靠一個 patch 合併結案**。

### 第 4 層 · 誠實性

| # | 項目 | 根因 |
|---|---|---|
| ⑦ | confirm 把 `analysisStatus:failed` 標 `t1-confirmed`（6/25→7/14 每份） | `buildConfirmedReport` 未檢查 `analysisStatus` |
| ⑧ | hero 混用 market-as-of 與 report-as-of | `DashboardPanel.jsx:1998` `heroResolvedTradingDay = holdingsResolvedTradingDay \|\| resolvedTradingDay`；`HoldingsPanel.jsx:240-252` 同病 |
| ⑨ | hero 部分冒充完整 | `DashboardPanel.jsx:1993` `hasAnyPnl ? true`；`holdingsGlanceMetrics.js:281-313` 任一檔有值即 true |
| ⑩ | dynamic pid **半套 contract**（非全 404） | `tracked-stocks.js:19-21` local 判斷**忽略 NODE_ENV**；VM 無 VERCEL env → production 仍接受任意 pid（`:54-63`），其他 endpoint `requirePortfolio` fail-closed → 部分成功部分 404 |
| ⑪ | warm partial 回 HTTP 200 綠燈 | `warm-finmind-dataset.js:426-438` deferred/partial 仍 200；VM 實測 shareholding **2489/3167 timeout** 被 systemd 綠燈掩蓋 |

### 第 5 層 · P2

LogPanel `realized||0`（`:572` vs 誠實的 `:465`；全 repo **無 producer 寫 `realized`**）· Header 總市值無 guard（`Header.jsx:1135`）· Watchlist as-of producer 在非 runtime 樹 · 國定假日誤判（`overviewCompare.js:114`，`twse-holidays.js` 已存在）· `silentDropLog.js:204-227` CAS 無 backoff · modal 375px · fallback 每次重列不回寫 index · log rotation · ROOT-A 216 處 grandfathered

---

## 🔴 未解：user 的「10 分鐘後跳回 6/11」

**三方一致裁決「未解」。不做根因宣稱。**

已用實測**排除**的假說：
- marker split-brain 造成 → 前端對 server-health **零讀取**（Claude 驗）+ Codex D7 獨立同意
- 「最後可用報告是 6/11」→ Codex 拿 VM 真實 30 筆 index **實跑 selector → 選到 2026/07/14**（failed + t1-confirmed + data-only），不是 6/11 也不是 6/24
- fallback 30 筆 ≠ index 30 筆 → Codex 實測 `onlyIndex=[]`、`onlyFallback=[]` **完全同集合**
- migrated timestamp 群內亂序 → GCS millisecond metadata **逐筆遞增**（6/11 = `08:48:23.102Z`）
- 部署造成 10 分鐘翻轉 → 13:53 vs 20:23 差 **6.5 小時**；瀏覽器不會因 pm2 reload 換 bundle；runtime 無 10 分鐘 poll
- `.env` vs `.env.local` 衝突 → `local-env.js:28-49` 只填不存在的 key → `.env.local` 勝
- 報告檔搬遷遺失 → 1095 檔一份沒少
- 32 天平線造成 → 平線起 **6/15**，不是 6/11

**收口所需**：症狀重現時的**瀏覽器端證據**（localStorage `MARKET_PRICE_CACHE`/`MARKET_PRICE_SYNC` + Network `/api/` 回應 + build SHA + tab identity）。

---

## 分工（Claude 定案，未問 user）

| 項目 | 主辦 | Review |
|---|---|---|
| ③ webhook / ⑤ agent-bridge / ① TLS | **Codex**（VM-side ops per memory `feedback_vm_upload_is_codex_job`） | Claude + Qwen |
| ④ 假平線 / ⑥ registry | **Claude** | Codex + Qwen |
| ⑦-⑪ 誠實性 | Claude + Codex 平行（不同檔） | 三方 |
| **fail-on-revert 測試** | **Qwen 主辦**，三方都寫 | — |
| ② Anthropic 儲值 | **user** | — |

## 正確性閘門（結構性，非「小心一點」）

**今天已證明「小心」無效**：11 條主張錯誤（含 Claude 3 條），而 32 天假平線在整整一個月的 code 稽核中存活。

每條修復必須：
1. **fail-on-revert 測試**（`cp` 備份 mutation 驗證，**不用 `git checkout`**——會洗掉未 commit 修復）
2. **真資料驗收**，非「測試綠了就算」（見上表各項驗收欄）
3. **producer + consumer 兩側都掃**（今日 Qwen-B/C 皆犯「producer 修了、consumer 又 `?? 0` 回去」）
4. **三方互評 10/10/10**
5. ④ 特有陷阱：**修完寫入正確 ≠ 圖表正確**，32 份髒快照未 backfill 前圖表仍是平線 → **驗收要看真圖表**

## 本輪記分（為何每條都必須自驗）

| Agent | 表現 |
|---|---|
| **Codex (gpt-5.6-sol)** | 最深。獨家抓到 ③④⑤（他人零觸及）；推翻 5 條他人結論（含 Claude 2 條）；**唯一實跑 selector 與集合比對的** |
| **Qwen-A (qwen3.7-max)** | 最準。4/4 全對；修正 Claude 框架（監控盲區根因是「名單漏抄」非「邏輯錯」） |
| **Qwen-B (deepseek-v4-pro)** | 2/3。silentDropLog 真；**P0 歸因假，已明文撤回** |
| **Qwen-C (kimi-k2.7-code)** | 機制真（⑧）；**日期硬套，已撤回** |
| **Claude** | 排除 6 條假線索；**開場 marker 判反**；部署假說被 Codex 殺 |

**四個獨立作業，兩個犯同一錯：找到真 bug 就接到 user 症狀上。**
→ **紀律**：「這是真 bug」需 file:line + consumer trace；「這是 user 症狀的原因」**額外**需證明該路徑確實餵到 user 看的畫面元素。

## 2026-08-07 現況註記

> 本段只記錄後續狀態；上方 2026-07-16 原文未改寫。依本次 recovery 起點
> `origin/main@59805692` 的 repo／git 證據整理，未重新探測 live VM。

### 文件定位

本檔仍屬 `docs/decisions/`：它保存一次 VM 稽核如何導出嚴重度、修復順序與
驗收契約，不是日常操作 SOP。現行 VM 操作與 timer inventory 仍由
`docs/runbooks/vm-full-stack-sync.md` 與 `deploy/install-cron-systemd.sh`
承擔。

### 原始狀態已被後續工作改變

| 項目 | 2026-08-07 判讀 | 後續證據 |
| --- | --- | --- |
| ① TLS | repo 前置已落地；本次未重做 live recheck | PR #770 建 HTTPS installer／dual-secret；PR #772 的 commit 記錄當時 live `HTTP → 308` 驗證 |
| ② Anthropic 額度 | 無法由 repo 判定，不應當成 code 待辦 | 需以帳務／runtime 證據另驗 |
| ③ webhook self-kill | 已落地 | PR #765 |
| ④ 32 天假平線 | producer／consumer 修復已落地 | PR #766；後續 PR #778 再補 MDD fully-priced guard |
| ⑤ Agent Bridge startup | 已落地 | PR #767 |
| ⑥ cron inventory／marker split-brain | **部分落地** | PR #776 自動列舉 timer 並改走 storage adapter；更強的 `job-registry.js` 設計仍未實作 |
| ⑦ failed report 被 confirm | 已落地 | PR #773 |
| ⑧ as-of 混用與「跳回 6/11」 | 後續已找到具體 root cause 並修復；上方「未解」只保留為當時狀態 | PR #768 對 row-P&L walkback 加 trading-day lag gate，並阻止不同日期 report 覆蓋 market-day hero |
| ⑨ partial today-P&L 冒充完整 | 已落地 | PR #774 |
| ⑩ dynamic pid contract | **未完整修復，明確 deferred** | PR #779 只加 PII-free DF-C observability；`2026-07-18-tracked-stocks-idor-multipersona.md` 明定 DF-B 等 multi-persona 觸發 |
| ⑪ warmer partial HTTP 200 | **未達原驗收** | 現行 handler 對 partial／deferred 仍回 HTTP 200 `success:true`；完整 warm 才推進 success marker，但 systemd HTTP 層仍可呈綠 |

因此，檔頭「尚未動工」與「10 分鐘後跳回 6/11 未解」都只是
2026-07-16 的歷史快照，不能再讀成現況。第 5 層 P2 群也不再以本檔作 active queue；
是否仍 open 應回查現行 source、後續 decision 與
`docs/audits/2026-07-project-backlog/`。

timer 名稱／數量差異詳見相依文件
`2026-07-16-cron-registry-and-wave-plan.md` 的同日現況註記；本次未發現其中具名的
五個 warmer 被刪除或改名。
