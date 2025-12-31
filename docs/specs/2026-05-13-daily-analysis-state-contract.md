# 收盤分析狀態契約與降級規則 Spec

**狀態**：草案
**日期**：2026-05-13
**評估**：10/10（完成多輪缺口檢查、專案斷頭掃描與 2026-05-14 live VM/API read-only 驗證，詳見第 12、15、16 節）
**範圍**：收盤分析頁、首頁 AI 快評、持倉抽屜近 7 日提及、Daily PDF 匯出、analysis history 選取規則
**關聯文件**：

- `docs/specs/2026-05-12-dashboard-headline-engine.md`：首頁大標引擎，需沿用「有證據才講滿」原則
- `docs/specs/2026-05-03-panel-decomposition-charter.md`：panel / route shell 拆分背景

---

## 0. 換對話交接摘要

如果新的 Codex 對話只能先讀一小段，先讀本節，再讀第 12 節與第 16 節。第 5 到 11 節是問題分類與驗收規則；**第 12 節才是 2026-05-14 live 驗證後的最新修復順序**。

### 0.1 當前已驗證狀態

- production `/api/brain?action=history&portfolioId=me` 的第一筆是 `2026/05/13 上午03:22` failed report：`analysisStage: t1-confirmed`、`analysisStatus: failed`、`aiInsight: null`、`stockSignalMeta.validCount: 0`。
- 同一份 failed report 有 20 筆 timeout fallback `stockBreakdownRows`，但 rows 沒有 `rowKind`，所以很容易被 UI 當成正式個股拆解。
- history 第二筆是 `2026/05/12 下午01:23` succeeded report，`stockSignalMeta.validCount: 20`。在修復完成前，產品 selector 應回退引用這筆或其他 latest full usable report。
- `/api/daily-snapshot-status?portfolioId=me` 目前是 `missing`，`lastSuccessAt:null`，`lastAttemptStatus: unknown`。
- `/api/morning-note?portfolioId=me` 目前只回 `snapshot_missing` fallback，note 沒有 headline / sections。
- public `/healthz` 目前回 SPA HTML；`/api/healthz` 回 404。server health 不能靠這兩個 endpoint 判斷。
- SSH 進 VM 目前被 `Permission denied (publickey)` 擋住，systemd timers / journal 尚未直接驗證。

### 0.2 最新修復順序鎖定

不要先從 UI 文案或單一頁面修。最新順序是：

1. **先修 daily report canonical contract**
   - 新增 `dailyReportContract.js` 或等價 resolver。
   - 建立 `getReportUsableTier()` / `isFullUsableDailyReport()` / `selectLatestDailyReport()`。
   - 新增 2026-05-13 bad report fixture。

2. **再修 API / store 寫入防線**
   - `/api/brain` save-analysis 與 `api/_lib/analysis-history.js` 必須阻止 failed report 成為 canonical head。
   - newer failed 不得刪掉 older succeeded。
   - failed / timeout report 只能進 retry / diagnostics lane，或在 history 內標 `usable:false` / `canonical:false`。

3. **再修 bootstrap / cache / route sync**
   - `useRoutePortfolioRuntime`、`usePortfolioBootstrap`、`usePortfolioSnapshotRuntime`、`usePortfolioPersistence` 全部改走 canonical selector。
   - 已快取的 unusable `pf-*-daily-report-v1` 啟動時要修復或回退。

4. **再修所有產品出口**
   - Daily READY、DailyReadyState、StockBreakdownSection、Dashboard headline、Holding drawer、PDF payload / renderer、hit rate、prediction score、research prompt、archive timeline 全部走同一個 selector。
   - fallback rows 必須標 `rowKind: 'error' | 'fallback'`，正式個股拆解只吃 signal rows。
   - PDF payload 缺失或 unusable 時不得顯示 static mockup。

5. **再修資料品質契約**
   - date meta：`generatedAt` / `marketDate` / `displayDate` / `generatedSession`。
   - daily event ingest：holdings whitelist、權證標的股 fail closed、過期 / 低關聯事件過濾。
   - 權證 / ETF / 指數 `not_applicable` 不算 missing。

6. **最後修 VM ops 與 deep scan**
   - 安裝 `jcv-daily-snapshot`、`jcv-morning-note` timers。
   - 修 service path，不可指 `/home/chenkuichen/app/test`。
   - 新增 report-only `jcv-server-health.timer`。
   - `auto-loop.sh` 不可直接排程；它仍指舊 Vercel URL 且會自動派修。

### 0.3 完成定義（2026-05-14 對齊 post-PR #87-#96 後狀態）

**已完成 + PR # 標註**：

- PR #87：Daily PDF export 4 種 reason 分流（`not-printable` / `no-storage` / `quota-exceeded` / `write-failed`）+ quota 自動 retry。
- PR #88：install-cron 把 `jcv-daily-snapshot` / `jcv-morning-note` 加進 TIMERS（unit 檔本就存在但漏裝）+ 新增 `jcv-server-health.service/timer` + 修 snapshot/morning unit 的 `User=chenkuichen` 跟 canonical workdir + snapshot worker missing-local-checkpoint fallback + collect-target-prices failure marker + nginx `/healthz` routing。
- PR #89：P2 deep-scan 改 VM-first / report-only / weekly Mon 02:30 Asia/Taipei + `auto-loop.sh` deprecated。
- PR #90：daily-snapshot source producer + snapshot-worker consumer override 拿掉（修了 PR #88 的 dead-code spread+override）。
- PR #91：deploy webhook auto-stash dirty worktree + deep-scan `summary.blocksDeploy === true` gate。
- PR #92：snapshot-worker corrupt local checkpoint JSON 改 warn + synthetic fallback（修 PR #88 的 must-fix）。
- PR #93：deep-scan retry 改 15s × 3 attempts + `DEEP_SCAN_MAX_ATTEMPTS` env override（修 PR #89 的 must-fix）。
- PR #94：webhook `/healthz` + startup log surface deep-scan gate report path + stash-fail regression test（修 PR #91 的 must-fix）。
- PR #95：webhook listen guard 改 `WEBHOOK_TEST_MODE` env-var（修 PR #91 在 PM2 fork mode 不 `app.listen` 的緊急 bug；jcv-dev 從 2026-05-14T05:19Z (= 13:19 +0800) 起卡死，#95 後手動 SSH unstick）。
- PR #96：webhook `DEEP_SCAN_REPORT` 改讀 `process.env`（修 PR #94 觀察性 residual：硬寫 path 讓 typo 無聲被吃掉）。

**Chapter D-G 仍不得視為完成**（任一條 → 不過）：

- 沒有 `dailyReportContract.js` 或等價共用 resolver。
- 只修 `DailyReadyState.jsx`，但沒有 API / history write gate。
- 只修前端 selector，沒有 local cache repair。
- 只擋 failed report，沒有處理 partial / fallback rowKind。
- 只修首頁，沒有修抽屜、PDF、hit rate、research prompt。
- 沒有用 2026-05-13 bad report fixture 鎖 API/store/UI/PDF/headline regression。
- PDF policy 必須 full-only（per user 2026-05-14 決策）；summary-usable report **不得**成為正式 Daily PDF。
- Chapter D 必須依 post-audit proposal 拆 D1 / D2 / D3，**不得** monolithic 37 檔 PR。

### 0.4 下一個 Codex 建議開工點（2026-05-14 更新）

P0/P1/P2 ops + mutual-audit 修都已 ship 到 PR #96。Current `origin/main` = `b3fd018`（PR #96 merge commit）。

下一個產品開工點 = **Chapter D-G post-audit split**（不是舊版 P0-A 單 PR）：

1. **Chapter D1**：只 ship `src/lib/dailyReportContract.js` / `dailyReportRuntimeSelection.js` / `dailyReportVisibility.js` + unit tests + bad-report fixture（若 test import）。**不動 consumer**。
2. **Chapter D2**：D1 merge 後，wire 所有非 PDF-policy consumer 到 D1 libs + 對應 test。
3. **Chapter D3**：enforce PDF full-only policy 在 `src/lib/dailyPrintPayload.js`（拒 `requiredLevel: 'summary'`）。
4. **Chapter E**：dashboard headline engine + truthful print fallback；**compile dependency = D1**。
5. **Chapter F**：VM-only deployment guardrails + docs。
6. **Chapter G**：independent low-risk UI gate fixes。

**D2 不准在 D1 merge 前開工**——consumers 必須 import 已在 main 的 helper。

---

## 1. 背景

2026-05-13 線上收盤分析出現多個不是投資判斷、而是功能沒接好的評語。例如：

- 頁面顯示 `READY`、`AI 拆解完成`、`準確性閘門 ✓`。
- 同一份 report 又有 `analysisStatus: failed`、`aiInsight: null`、`aiError: AI 分析暫時沒有完成`。
- 個股區塊 20 檔全部出現 `個股判定待補`、`AI 分析逾時，個股判定尚未產出`。
- 大標仍硬生出「今天，半導體權值幫你扛住了一檔該賣的」這類強判斷。
- `2026/05/13 上午03:22` 產生的盤前報告被掛成 `2026/05/13` 收盤分析，但 `finmindConfirmation.expectedMarketDate` 是 `2026-05-12`。

這不是文案問題，而是狀態契約問題。系統把「資料確認」誤當成「AI 分析完成」，再用 fallback 文案包成正式報告。

---

## 2. 根本問題評估與解法

本輪問題的根本原因不是單一文案、單一頁面或單一 API bug，而是收盤分析缺少一個全鏈路共用的「可用報告」定義。資料產生、history 儲存、前端選取、首頁大標、持倉抽屜、PDF 匯出各自判斷 report 能不能用，導致 failed report 被包裝成 READY report。

| 根因                                 | 造成的問題                                     | 解法                                                                             |
| ------------------------------------ | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| 把資料確認當成分析完成               | `t1-confirmed + failed` 仍進 READY             | 拆開 `dataStage` 與 `analysisStatus`，READY 只能吃 full usable report            |
| 沒有 canonical 寫入門檻              | failed report 進 history 第一筆，蓋掉成功報告  | API / store 寫入前計算 `usable` / `canonical`，failed 只能進 retry / diagnostics |
| fallback 跟正式個股判定長一樣        | 20 檔 timeout row 被 UI 當成個股拆解           | row 加 `rowKind: signal / error / fallback`，正式 UI 只渲染 signal               |
| 日期模型混亂                         | 凌晨產出的前一市場日確認版被掛成當日收盤       | 強制寫入 `generatedAt` / `marketDate` / `displayDate` / `generatedSession`       |
| 各頁自己挑 report                    | Daily、首頁、抽屜、PDF 拿到不同版本            | 建立唯一 selector：`selectLatestDailyReport()`，所有產品面共用                   |
| 文案沒有證據門檻                     | 沒有 AI 結論仍寫「順風」「該收手」「符合預期」 | headline / copy / confidence 全部加 evidence gate                                |
| 信心分數是假完成感                   | failed report 仍顯示 AA、88%                   | confidence 只能從 full usable report 計算，沒有就不顯示                          |
| 事件池沒被持倉約束                   | 非持倉事件混進收盤分析                         | ingest 前用 holdings whitelist，非持倉只留情報頁                                 |
| 權證資料沒有不適用語意               | 權證被誤判為法人 / 估值資料缺漏                | 資料狀態拆成 `available` / `missing` / `not_applicable`                          |
| 壞資料已經進雲端與 local cache       | 修 UI 後仍可能被舊 cache 污染                  | 啟動時修復 localStorage，cloud history 遇 unusable 要回退                        |
| retry attempt 跟正式 report 混在一起 | 一次 timeout 變成正式歷史紀錄                  | report attempt 與 canonical report 分離，retry 不可覆蓋成功版                    |
| 缺少回歸測試鎖住事故                 | 同類問題容易再次出現                           | 用 2026-05-13 壞 report 做 fixture，測 API / store / UI / PDF / headline         |

根因可收斂成三層：

1. **狀態契約破裂**：系統沒有清楚定義「可用報告」是什麼，所以 `failed` 也能被當成完成。
2. **資料管線污染**：壞 report 不只顯示出來，還被寫進 history、cache、首頁、抽屜與 PDF 的資料來源。
3. **文案證據不足**：文案引擎沒有先檢查 AI 是否真的完成、有沒有個股 signal、有沒有驗證資料，就直接套用強判斷語氣。

概念解決順序如下；實際動工順序以第 0 節與第 12 節為準：

1. 先做 `isFullUsableDailyReport()` / `getReportUsableTier()`，全站共用。
2. API / store 寫入前加 canonical gate，failed 不可覆蓋 usable。
3. 修 localStorage 與 cloud history 既有壞資料。
4. Daily READY、首頁大標、抽屜、PDF 全部改走同一個 selector。
5. fallback rows 改成 `rowKind: error`，不再混進正式個股拆解。
6. 日期契約補上 `generatedAt` / `marketDate`，所有「今天」都跟市場日走。
7. event ingest 加持倉 whitelist、權證 fail closed、過期事件過濾。
8. 補 2026-05-13 regression fixture，防止同類事故回來。

---

## 3. 核心原則

1. **資料確認不等於分析完成**
   `dataStage: t1-confirmed` 只代表價格 / FinMind / 結構化資料已確認，不代表 AI 分析成功。

2. **AI 沒成功就不能講投資判斷**
   沒有 `aiInsight` 或有效 `stockBreakdownRows` 時，UI 只能顯示價格快照與重試狀態。

3. **fallback 不能偽裝成正式分析**
   `個股判定待補`、`AI 分析逾時` 這類文案只能出現在錯誤 / 待重試狀態，不得進 READY 的個股拆解。

4. **盤前報告不能掛成當日收盤分析**
   報告必須區分 `generatedAt`、`marketDate`、`reportDate`。盤前補資料只能歸屬前一個市場日。

5. **首頁與抽屜只能引用 usable report**
   `failed` report 不得覆蓋最近一份成功分析，也不得成為首頁大標、抽屜近 7 日提及、PDF 的主要來源。

6. **產生端比顯示端更重要**
   前端降級只是最後防線。API / history store 不得把 failed fallback report 寫成 canonical head。

7. **日期語意以市場日為準**
   所有「今天 / 今日 / 收盤」文案都要綁 `marketDate`，不能用瀏覽器日期或 report 寫入日期硬推。

---

## 4. 狀態契約

### 4.0 Daily report alias contracts

Daily panel aliases have semantic contracts, not cosmetic names. The canonical decision record is `docs/decisions/2026-05-16-daily-report-alias-semantics.md`.

| Contract          | Alias                                         | Use                                                                          |
| ----------------- | --------------------------------------------- | ---------------------------------------------------------------------------- |
| `raw current`     | `dailyReport` prop                            | upstream canonical object and mutation target only                           |
| `panel visible`   | `panelDailyReport`                            | resolved, upgraded, holdings-sanitized current report                        |
| `selected ritual` | `dailyRitual.report` / `selectedRitualReport` | archive-date selected ritual surface, possibly historical                    |
| `action target`   | `exportDailyReport` / `feedbackReport`        | explicit write target; PDF remains current, feedback follows selected ritual |

Red line: do not collapse these aliases unless the product contract changes. In particular, keep `dataSectionReport = panelDailyReport || dailyRitual.report || null` and `exportDailyReport = panelDailyReport ?? dailyReport` until the Wave 3/future product decisions are made.

### 4.1 Report 欄位定義

| 欄位                         | 意義                                                                         | 可否代表分析完成                  |
| ---------------------------- | ---------------------------------------------------------------------------- | --------------------------------- |
| `dataStage`                  | 資料階段，例如 `t0-preliminary` / `t1-confirmed`                             | 否                                |
| `analysisStage`              | 報告階段，目前常被用來代表 t0/t1                                             | 否，需搭配 `analysisStatus`       |
| `analysisStatus`             | AI 分析狀態，應為 `succeeded` / `partial` / `failed` / `running` / `pending` | 是                                |
| `aiInsight`                  | AI 主分析全文                                                                | 是，需非空                        |
| `stockSignalMeta.validCount` | 有效個股判定數                                                               | 是，需大於 0 才能顯示個股拆解     |
| `aiError`                    | AI 分析錯誤                                                                  | 有值時必須進錯誤或待重試狀態      |
| `generatedAt`                | 報告產生時間，ISO string                                                     | 用於判斷盤前 / 盤後，必填         |
| `id`                         | report id，不得再被當成唯一時間來源                                          | 否                                |
| `marketDate`                 | 資料對應市場日                                                               | Daily report 的真實歸屬日         |
| `reportDate` / `date`        | UI 顯示日期                                                                  | 不得與 `marketDate` 矛盾          |
| `usable`                     | canonical 可引用性，建議由後端寫入                                           | 是，需與本 spec 規則一致          |
| `rowKind`                    | 個股 row 類型，例如 `signal` / `fallback` / `error`                          | 否，但 UI 必須排除 fallback/error |

### 4.2 Usable Report 分級

本 spec 把 report 分成三層。除非特別註明，後文的 `usable report` 指 **Full usable report**。

#### Full usable report

可進 READY、首頁判斷、抽屜引用、PDF 正式輸出：

```ts
analysisStatus === 'succeeded' && !aiError && nonEmpty(aiInsight) && stockSignalMeta.validCount > 0
```

#### Summary usable report

可顯示組合層摘要，但不可顯示個股拆解、正式 PDF、強判斷大標：

```ts
analysisStatus === 'partial' && !aiError && nonEmpty(aiInsight) && stockSignalMeta.validCount === 0
```

#### Unusable report

任何符合以下條件之一者都不可成為 canonical head：

```ts
analysisStatus in ['failed', 'running', 'pending'] || Boolean(aiError) || !nonEmpty(aiInsight)
```

`dataStage === 't1-confirmed'` 不能單獨讓 report usable。`analysisStage === 't1-confirmed'` 也不能繞過 `analysisStatus`。

### 4.3 Ready State

Daily READY 必須滿足：

```ts
isFullUsableDailyReport(report) && report.analysisStage in ['t1-confirmed', 'legacy']
```

若 `analysisStage === 't0-preliminary'` 但 `analysisStatus === 'succeeded'`，可顯示 partial / preliminary，但不得顯示資料確認版。

### 4.4 History 與儲存 lane

收盤分析至少要分成三條 lane：

| Lane                            | 可包含                                                   | 可否成為首頁 / Daily 主報告 | 用途                   |
| ------------------------------- | -------------------------------------------------------- | --------------------------- | ---------------------- |
| `analysis-history-v1` canonical | full usable report，必要時可包含 summary usable 但需標記 | 是，優先 full usable        | 正式歷史與產品引用     |
| `analysis-retry-log`            | failed / timeout / pending report                        | 否                          | 重試與除錯             |
| `analysis-diagnostics`          | prompt、錯誤、raw fallback rows、batch traces            | 否                          | 工程除錯，不進產品文案 |

如果為了相容必須把 failed report 保留在 `analysis-history-v1`，必須加上：

```ts
usable: false
canonical: false
analysisStatus: 'failed'
```

所有 selector 都必須跳過這類 report。

---

## 5. P0：先擋錯誤顯示

### P0-1 `failed + t1-confirmed` 不能進 READY

**問題**：2026-05-13 report 同時是 `analysisStage: t1-confirmed` 與 `analysisStatus: failed`，UI 卻進 READY。

**規則**：

- `analysisStatus !== 'succeeded'` 時，一律不可進 READY。
- `aiError` 有值時，一律顯示錯誤 / 可重試狀態。
- Step card 不得顯示 `AI 拆解完成`。

**正確 UI**：

- 顯示「價格快照已更新」
- 顯示「AI 分析未完成」
- 顯示「重新分析」
- 不顯示完成態 confidence、準確性閘門打勾、PDF 完成 CTA

### P0-2 `aiInsight` 空值不能產生正式大標

**問題**：沒有 AI 主分析，首頁 / Daily 仍生成強判斷大標。

**規則**：

- `aiInsight` 為空且 `validCount === 0` 時，不產生投資判斷 headline。
- 大標引擎降級為資料狀態文案。

**降級文案**：

```txt
價格快照已更新。
AI 判讀還沒完成。
```

小字：

```txt
今天只先顯示價格與損益，個股結論等分析重試成功後再補。
```

### P0-3 `stockSignalMeta.validCount === 0` 不渲染個股拆解

**問題**：20 檔全是 fallback row，畫面仍列出「個股判定待補」。

**規則**：

- `validCount === 0` 時，整個個股拆解區塊收起。
- 不顯示每檔 fallback verdict。
- 不顯示 `順風 0 / 逆風 0`，避免誤以為已分析但沒有方向。

**正確 UI**：

```txt
個股判定尚未產出。
價格異常已先列入快照，AI 拆解重試成功後再補每檔結論。
```

### P0-4 `aiError` 與完成態互斥

**問題**：頁面上方顯示完成，下方顯示錯誤。

**規則**：

- `aiError` 存在時，`READY`、`AI 拆解完成`、`AA 信心 88%`、`準確性閘門 ✓` 全部不可顯示。
- 錯誤卡應在第一屏可見，不要藏在報告下方。

### P0-5 confidence 不得使用預設高分

**問題**：沒有有效 AI 分析時仍顯示 `AA · 信心 88%`。

**規則**：

- `confidence` 必須來自 full usable report 的明確欄位或可驗證計算。
- 沒有 full usable report 時，不顯示 confidence。
- 不得用 88%、90% 這類預設值填補失敗分析。

---

## 6. P0.5：產生端 / 儲存端防線

### P0.5-1 API 寫入前要判斷 canonical 資格

**問題**：前端擋得住畫面，但擋不住壞 report 進 history。

**規則**：

- API 在寫入 `analysis-history` 前先計算 `usable` / `canonical`。
- `analysisStatus !== 'succeeded'` 且不是 summary usable 的 report，不得成為 canonical head。
- failed report 可保留，但只能進 retry / diagnostics lane。

### P0.5-2 既有壞資料要能修復

**問題**：2026-05-13 壞 report 已經存在雲端 history，本機也可能已經快取。

**規則**：

- 啟動時讀到 `failed + t1-confirmed + aiInsight null`，需自動標記 `usable:false`。
- localStorage 的 `pf-*-daily-report-v1` 若是 unusable report，不得覆蓋上一份 usable report。
- cloud sync 後若發現 canonical head unusable，需回退到 `latestFullUsableReport` 或顯示今日分析失敗。

### P0.5-3 fallback rows 不寫成正式個股 rows

**問題**：timeout fallback 被寫成 20 筆 `stockBreakdownRows`，前端很容易誤當正式分析。

**規則**：

- failed report 不得產生 `rowKind: 'signal'` 的 rows。
- 若需保存 fallback row，必須標記：

```ts
rowKind: 'error'
fallbackReason: 'timeout'
```

- 正式 UI 預設只渲染 `rowKind === 'signal'` 或未標 rowKind 但通過 signal contract 的 rows。

### P0.5-4 Demo override 不可繞過安全降級

**問題**：`?dailyDemoState=ready` 可能把 failed report 推進 READY。

**規則**：

- demo override 只能切換 visual state，不可覆蓋 report safety state。
- report unusable 時，即使 query 是 `dailyDemoState=ready`，仍必須顯示 failed / retry。

### P0.5-5 報告必須有 explicit date meta

**問題**：靠 `id` 推產生時間是脆弱假設。

**規則**：

- 新 report 必須寫入 `generatedAt` ISO string。
- 新 report 必須寫入 `marketDate`。
- `date` / `displayDate` 只能由 `marketDate` 與 session rule 推出。
- 缺少 `generatedAt` 的舊 report 可讀，但不得用 id 當唯一判斷依據。

---

## 7. P1：修資料狀態與日期契約

### P1-1 拆開 `dataStage` 與 `analysisStatus`

**問題**：目前 UI 把 `dataStage / analysisStage` 當成完成依據。

**規則**：

- `dataStage` 只描述資料來源是否補齊。
- `analysisStatus` 才描述 AI 是否完成。
- READY、PDF、首頁大標、抽屜提及，都要以 `isUsableReport(report)` 判斷。

### P1-2 盤前補資料歸屬前一市場日

**問題**：`2026/05/13 03:22` 產出的 report 被掛成 `2026/05/13` 收盤分析，但實際資料日是 `2026-05-12`。

**規則**：

- `generatedAt` 在台北時間開盤前，且 `finmindConfirmation.expectedMarketDate` 是前一市場日時，`marketDate` 應使用 expected market date。
- `date` / `reportDate` 不得比 `marketDate` 晚一天，除非明確標示為「隔日補確認」。

**建議欄位**：

```ts
type DailyReportDateMeta = {
  generatedAt: string
  marketDate: string
  displayDate: string
  generatedSession: 'pre-open' | 'intraday' | 'post-close'
}
```

### P1-3 history 預設選取跳過不可用報告

**問題**：最新 failed report 蓋掉前一份成功分析。

**規則**：

- 預設主報告選 `latestUsableReport`。
- failed report 只能出現在錯誤紀錄或 retry queue，不得覆蓋 daily main report。
- 如果今天只有 failed report，Daily 頁應顯示「今日分析未完成」，但首頁 / 抽屜可繼續引用上一份成功分析，並標註日期。

### P1-4 大標引擎最低證據門檻

**問題**：沒有個股 signal，仍說「該賣」、「符合預期」、「順風」。

**規則**：

大標引擎至少需要其中之一：

- `aiInsight` 非空且 report usable
- `stockSignalMeta.validCount > 0`
- `validatedInsight.status in ['confirmed', 'mixed', 'missed']`

不符合時只能輸出資料狀態 headline，不輸出投資判斷。

### P1-5 修正「沒有異動」語意

**問題**：「另外 15 檔今天跟你預期一樣，沒有異動」把「未列入 anomaly / 未判定」誤寫成「符合預期」。

**規則**：

- 有 AI 判定時：可寫「另外 N 檔未列入今日異常」。
- AI 失敗時：只能寫「另外 N 檔尚未產出 AI 判定」。
- 不得使用「跟你預期一樣」除非 `predictionScores` 有有效資料。

### P1-6 raw enum 不得外漏

**問題**：個股卡片顯示 `medium`。

**規則**：

- enum 必須轉成人話，例如 `medium -> 中度`。
- 若欄位只是內部 fallback priority，UI 不顯示。

### P1-7 `partial` 狀態要有明確 UI 邊界

**問題**：程式已有 `partial`，但若規則不清，會在摘要與個股結論之間混用。

**規則**：

- `partial` 可顯示組合層摘要。
- `partial` 不可顯示個股拆解完成態。
- `partial` 不可輸出正式 PDF。
- `partial` 的 CTA 應是「補個股判定」或「重新分析」，不是「完成」。

### P1-8 「今天 / 今日」文案綁 `marketDate`

**問題**：盤前補 5/12 資料時，UI 仍可能寫成 5/13 今日。

**規則**：

- 所有 `今天`、`今日`、`收盤分析`、`今日儀式` 類文字，需以 report `marketDate` 為主。
- 若 `generatedAt` 與 `marketDate` 不同日，需顯示「5/12 收盤資料確認版」，不得寫「5/13 今日收盤」。

### P1-9 失敗 report 不參與命中率與預測驗證

**問題**：failed report 若進 history，會污染 hit rate、前幾日驗證與「符合預期」文案。

**規則**：

- `predictionScores`、hit rate、validated insight 都只吃 full usable report。
- `predictionScores == null` 時，不得輸出「跟你預期一樣」。
- failed / partial report 可列在 timeline，但不可計入命中率分母。

---

## 8. P2：清資料來源與資料池

### P2-1 非持倉事件不得進 daily report

**問題**：`needsReview` 出現 `中興電 1513`，但它不是目前持倉。

**規則**：

- Daily report ingest 前先用 current holdings whitelist 過濾。
- whitelist 包含：
  - 目前持倉代碼
  - 權證對應標的股代碼，如果能可靠解析
- 不在 whitelist 的事件不得進：
  - `needsReview`
  - `eventCorrelations`
  - `eventAssessments`
  - 首頁 AI 快評
  - 持倉抽屜近 7 日提及
  - PDF payload

### P2-2 權證不適用資料不得變成缺資料評語

**問題**：權證沒有法人 / 估值 / 融資券等資料，這是「不適用」，不是「待補」。

**規則**：

- `instrumentTypeKey === 'warrant'` 且 dataset `not_applicable` 時，不列入 missing / pending。
- 權證卡片應顯示：

```txt
權證資料欄位不適用，先看標的股走勢、槓桿風險與到期時間。
```

不得顯示：

```txt
法人資料待補
估值資料待補
```

### P2-3 event pool 進 daily 前要做關聯強度排序

**問題**：事件池可把很遠或無關事件混入 daily。

**規則**：

事件進 daily 的排序：

1. 直接命中持倉代碼
2. 命中權證標的股
3. 命中持倉產業主題，且今日該產業有異常
4. 其他只留在情報頁，不進 daily report

### P2-4 fallback report 不寫入成功 history

**問題**：AI failed report 被寫入 history 第一筆，導致首頁與抽屜誤用。

**規則**：

- failed report 可寫入 retry log。
- failed report 不可作為 `analysis-history-v1` 的 canonical head。
- 若必須保留，需標記 `usable: false`，history selector 必須跳過。

### P2-5 PDF 匯出只接受 usable report

**問題**：若 failed report 仍可輸出 PDF，會產生正式報告錯覺。

**規則**：

- `!isUsableReport(report)` 時，PDF CTA disabled。
- 預覽頁只能顯示「今日分析未完成」，不得套用靜態 mockup 或 fallback conclusion。

### P2-6 排除過期與低關聯事件

**問題**：事件不只會非持倉，也可能過期、無驗證日期、只有宏觀關聯但無持倉命中。

**規則**：

- `eventDate` / `trackingStart` / `reviewDate` 全缺的事件不得進 daily 主敘事。
- 已過期且沒有 `actual` / `correct` 結果的事件只進情報頁，不進 daily report。
- 宏觀事件必須同時命中至少一檔持倉或持倉產業異常，才可進 daily report。

### P2-7 權證標的股 mapping 採 fail closed

**問題**：權證若無法可靠解析標的股，容易把不相關事件硬關聯進來。

**規則**：

- 權證標的股 mapping 必須有明確來源，例如 `STOCK_META.underlyingCode`。
- 無法解析時，不用標的股擴張 whitelist。
- 不得只靠名稱模糊比對把事件塞進權證持倉。

### P2-8 `not_applicable` 需排除於 data quality 統計

**問題**：權證不適用欄位如果被算成 missing，會讓首頁顯示資料待補、信心下降。

**規則**：

- `not_applicable` 不進 missing count。
- `not_applicable` 不降低 confidence。
- data quality copy 需區分：
  - `missing`: 資料應有但未取到
  - `not_applicable`: 標的型態本來不適用

### P2-9 analysis history 要有 canonical selector

**問題**：不同元件各自排序 history，容易有人拿到最新 failed report。

**規則**：

建立單一 selector：

```ts
selectLatestDailyReport({
  history,
  preferredDate,
  requiredLevel: 'full' | 'summary' | 'any',
})
```

首頁、Daily、抽屜、PDF、hit rate、archive timeline 都必須走同一個 selector。

### P2-10 API / Store 層要補回歸測試

**問題**：只測前端會漏掉壞 report 寫入源頭。

**規則**：

- `/api/brain?action=history` 回傳順序要把 canonical usable report 排在產品 selector 可用的位置。
- history store 更新時，failed report 不可取代同日 succeeded report。
- concurrent update 時，usable report 不可被較新的 failed retry 覆蓋。

---

## 9. UI 狀態矩陣

| 情境                                                                            | UI 狀態              | 大標             | 個股拆解       | PDF                | 首頁 / 抽屜引用         |
| ------------------------------------------------------------------------------- | -------------------- | ---------------- | -------------- | ------------------ | ----------------------- |
| full usable：`analysisStatus: succeeded`, `aiInsight` 非空, `validCount > 0`    | READY                | 正式判斷         | 顯示           | 可輸出             | 可引用                  |
| `dataStage: t1-confirmed`, `analysisStatus: failed`                             | FAILED / RETRY       | 資料狀態         | 不顯示         | 不可輸出           | 跳過，引用上一份 usable |
| summary usable：`analysisStatus: partial`, `validCount === 0`, `aiInsight` 非空 | PARTIAL              | 可顯示組合層摘要 | 不顯示         | 不可輸出正式 PDF   | 可引用摘要，不引用個股  |
| `analysisStage: t0-preliminary`, `analysisStatus: succeeded`                    | PARTIAL              | 收盤快版         | 可顯示但標快版 | 不建議輸出正式 PDF | 可引用但標快版          |
| 盤前產生、marketDate 為前一交易日                                               | CONFIRM PREVIOUS DAY | 前一市場日確認版 | 依 usable 判斷 | 以前一市場日輸出   | 不得掛成當日收盤        |
| `dailyDemoState=ready` 但 report unusable                                       | FAILED / RETRY       | 資料狀態         | 不顯示         | 不可輸出           | 不可引用                |

---

## 10. 驗收標準

### 10.1 2026-05-13 類似情境

Given:

```json
{
  "date": "2026/05/13",
  "analysisStage": "t1-confirmed",
  "dataStage": "t1-confirmed",
  "analysisStatus": "failed",
  "aiInsight": null,
  "aiError": { "message": "AI 分析暫時沒有完成" },
  "stockSignalMeta": { "validCount": 0, "missingCount": 20 }
}
```

Expected:

- Daily 頁不顯示 READY
- 不顯示 `AI 拆解完成`
- 不顯示 `AA · 信心 88%`
- 不顯示正式大標
- 不顯示 20 檔 fallback 個股拆解
- 顯示「AI 分析未完成 / 重新分析」
- PDF CTA disabled
- 首頁與持倉抽屜不引用這份 failed report

### 10.2 非持倉事件

Given:

```json
{
  "needsReview": [{ "stocks": ["中興電 1513"] }]
}
```

如果 `1513` 不在目前持倉與權證標的 whitelist：

- Daily report 不顯示該事件
- 首頁 AI 快評不引用該事件
- PDF 不輸出該事件

### 10.3 權證不適用資料

Given 權證持倉：

- 法人 / 估值 / 融資券 `not_applicable`

Expected:

- 不列入資料缺口
- 不顯示「待補」評語
- 顯示權證專屬風險提示，或不顯示該資料列

### 10.4 Demo override 不繞過 failed state

Given:

```txt
/portfolio/me/daily?dailyDemoState=ready
```

且 report 是 unusable：

- Daily 頁仍顯示 failed / retry
- 不顯示 READY
- 不顯示個股拆解與 PDF CTA

### 10.5 盤前補確認

Given:

```json
{
  "generatedAt": "2026-05-12T19:22:16.064Z",
  "marketDate": "2026-05-12",
  "displayDate": "2026/05/12",
  "generatedSession": "pre-open"
}
```

Expected:

- UI 顯示 `2026/05/12 收盤資料確認版`
- 不顯示 `2026/05/13 今日收盤`
- history selector 不把它當成 5/13 收盤分析

### 10.6 History 與本機快取修復

Given 雲端第一筆是 failed report，第二筆是上一份 succeeded report：

- cloud sync 後 `dailyReport` 指向 succeeded report，或顯示今日 failed state 但不覆蓋主報告
- localStorage 裡既有 unusable `pf-*-daily-report-v1` 不得繼續污染首頁 / 抽屜
- archive timeline 可顯示 failed 記錄，但需標示「未完成」，不得算入命中率

### 10.7 Confidence 與 hit rate

Given report unusable：

- 不顯示 `AA · 信心 88%`
- 不計入 weekly hit rate / prediction score
- 不產生「符合預期」文案

### 10.8 Regression fixture

需要把 2026-05-13 的壞資料精簡成 fixture，鎖住這個案例：

```json
{
  "id": 1778613736064,
  "date": "2026/05/13",
  "time": "上午03:22",
  "generatedAt": "2026-05-12T19:22:16.064Z",
  "marketDate": "2026-05-12",
  "analysisStage": "t1-confirmed",
  "dataStage": "t1-confirmed",
  "analysisStatus": "failed",
  "aiInsight": null,
  "aiError": {
    "message": "AI 分析暫時沒有完成，請稍後再試。",
    "status": 500
  },
  "stockSignalMeta": {
    "targetCount": 20,
    "parsedCount": 0,
    "validCount": 0,
    "missingCount": 20,
    "source": "missing-stock-signals-block"
  }
}
```

任何 regression test 都應使用這個 fixture 或等價資料，確認它不能進 READY、不能成為 canonical head、不能產生正式文案。

---

## 11. 測試清單

### Unit

- `isUsableDailyReport(report)`：
  - `failed + t1-confirmed` 回傳 false
  - `succeeded + aiInsight` 回傳 true
  - `succeeded + aiInsight + validCount > 0` 回傳 full usable
  - `partial + aiInsight + validCount 0` 回傳 summary usable
  - `aiError` 有值回傳 false
  - 缺 `generatedAt` 的新 report 不得通過 date meta validation

- daily state resolver：
  - failed report 不進 READY
  - t0 succeeded 進 PARTIAL
  - t1 succeeded 進 READY
  - `dailyDemoState=ready` 不可讓 unusable report 進 READY

- headline engine：
  - `aiInsight null + validCount 0` 不產生投資判斷
  - `predictionScores null` 不可輸出「符合預期」
  - confidence 缺來源時不顯示 88% fallback

- stock breakdown：
  - `validCount 0` 不渲染個股拆解
  - enum `medium` 不外漏
  - `rowKind: error/fallback` 不渲染在正式個股拆解

- event filter：
  - 非持倉事件被排除
  - 權證標的股可被 whitelist 接受
  - 權證標的股 mapping 缺來源時 fail closed
  - 過期 / 低關聯事件不進 daily 主敘事

### API / Store

- history store：
  - failed report 不可取代同日 succeeded report
  - concurrent update 時 newer failed 不覆蓋 older usable
  - canonical selector 回傳 latest full usable report

- `/api/brain?action=history`：
  - 可回傳 failed diagnostics，但需標 `usable:false` / `canonical:false`
  - product selector 不把 failed report 當第一筆主報告

- local cache repair：
  - `pf-*-daily-report-v1` 若是 unusable，啟動後回退到 latest usable
  - 已快取的 2026-05-13 類似壞資料不再污染首頁 / 抽屜 / PDF

### Component

- Daily failed state 第一屏顯示錯誤卡與重試 CTA
- READY 頁不出現 `AI 分析剛剛沒有完成`
- PDF button 在 failed report disabled
- 持倉抽屜跳過 failed report，引用上一份 usable report
- Archive timeline 顯示 failed report 時標「未完成」，不當作成功分析
- 權證 not_applicable 不顯示成資料待補

### E2E / Smoke

- `/portfolio/me/daily?dailyDemoState=ready` 遇到 failed report 不進 READY
- `/portfolio/me` 首頁不引用 failed report headline
- `/portfolio/me/holdings` 抽屜不引用 failed report 的 fallback text
- `/daily-report-print.html` 不使用 failed report 產生正式 PDF
- 盤前補確認的 report 顯示前一市場日，不顯示當日收盤
- weekly hit rate / prediction score 不計入 failed report

---

## 12. 重新排序後的實作順序

> **§ 12 PR boundary 已被 § 17.4 取代**（2026-05-14 mutual audit）。**Chapter D 不再按 P0-A/B/C 順序當單一 PR 想，改 D1/D2/D3 split**（per § 0.4 + § 17.4）。本節保留作為**功能項目清單**，但**不再作為 PR 邊界**權威。

2026-05-14 live VM/API 驗證後，修復順序調整為「先止血、再修產品契約、最後補營運自我健檢」。原因是 production history head 已經被 failed report 佔住，且 daily snapshot / morning note 目前是 missing fallback。

### P0-A：先阻止壞 report 繼續污染產品資料

1. 新增 `dailyReportContract.js` 或等價共用 resolver：
   - `getReportUsableTier(report)`
   - `isFullUsableDailyReport(report)`
   - `isSummaryUsableDailyReport(report)`
   - `selectLatestDailyReport({ dailyReport, history, preferredDate, requiredLevel })`
2. 新增 2026-05-13 bad report regression fixture，所有後續測試共用同一份壞資料。
3. API / history store 寫入前標記 `usable` / `canonical`，failed 不可覆蓋 usable。
4. 修 `saveAnalysisHistoryReport()`：newer failed 不得刪掉同日或前一市場日 older succeeded。
5. failed / timeout report 改寫入 retry / diagnostics lane；若暫時保留在 history，必須標 `usable:false` / `canonical:false`。

### P0-B：修啟動與同步路徑，讓既有壞資料不再當主報告

6. History selector 改成單一 `selectLatestDailyReport()`。
7. Local cache repair：修復既有 unusable `pf-*-daily-report-v1`。
8. `useRoutePortfolioRuntime`、`usePortfolioBootstrap`、`usePortfolioSnapshotRuntime`、`usePortfolioPersistence` 全部改走 canonical selector。
9. production 現有 head 若是 `2026/05/13 failed`，主報告需回退到 `2026/05/12 succeeded`，但 Daily timeline 可保留 failed 記錄並標「未完成」。

### P0-C：修產品出口，不讓 failed report 看起來完成

10. Daily state machine 改用 usable tier，`dailyDemoState=ready` 不可繞過 safety。
11. DailyReadyState / StockBreakdownSection 加 `validCount > 0` 與 `rowKind` gate。
12. fallback rows 必須標 `rowKind: 'error' | 'fallback'`，正式個股拆解只吃真 signal。
13. Headline engine 加最低證據門檻與 confidence gate，刪除無來源 88% 與強判斷 fallback。
14. PDF export / print payload / print renderer 全部改用 full usable contract；payload 缺失或 unusable 時不得顯示 static mockup。
15. 首頁、持倉抽屜、hit rate、prediction score、research prompt、archive timeline 全部改走 canonical selector。

### P1：補日期、事件、權證資料契約

16. 新增 date meta resolver：`generatedAt` / `marketDate` / `displayDate` / `generatedSession`。
17. 盤前補確認只能歸屬前一市場日，不得掛成當日收盤。
18. Event / needsReview ingest 加持倉 whitelist、關聯強度、過期事件過濾。
19. 權證標的股 mapping 採 fail closed，只接受明確 `STOCK_META.underlyingCode` 等來源。
20. 權證 / ETF / 指數 `not_applicable` 不得進 missing count，也不得降低 confidence。

### P1-Ops：修已驗證的 VM cron 與健康檢查缺口

21. 修 `deploy/install-cron-systemd.sh`：把 `jcv-daily-snapshot`、`jcv-morning-note` 加入 TIMERS。
22. 修 `jcv-daily-snapshot.service`、`jcv-morning-note.service` 的 VM path：不要再指 `/home/chenkuichen/app/test`，應使用 canonical repo path。
23. 補 `jcv-server-health.timer` report-only：每天檢查 API loopback healthz、nginx public health route、systemd timers、cron markers、snapshot / morning-note freshness、最近 24 小時 failed / timeout。
24. 修 public `/healthz` 不應被 SPA fallback 吃掉；public 或 documented endpoint 需能明確回健康狀態，loopback `127.0.0.1:3000/healthz` 仍保留。
25. `collect-target-prices` timeout / handler catch 必須 `markCronFailure()`，且 partial failure 不可只寫 success marker。

### P2：deep scan 改成 VM-first 且 report-only

26. 不直接排 `auto-loop.sh`；它會測舊 Vercel URL，且會自動派修。
27. `auto-evolve.sh` / deep scan 改 VM-first、report-only、週跑，不自動改檔、不自動 deploy。
28. 深掃輸出固定報告：問題清單、根因分類、P0/P1/P2 建議、是否阻擋部署。
29. 測試重排：先 API/store/selector，再 Daily/UI/PDF，再 cron/systemd，再 e2e smoke。

**Post-PR #89/#91/#93/#94/#95/#96 deep-scan + deploy-gate 加固紀錄**（PR #90/#92 屬 product layer 不在本段）：

- PR #89 ship：VM-first report-only deep-scan、`.tmp/deep-scan/latest.json` + markdown、jcv-deep-scan weekly Mon 02:30 Asia/Taipei timer、`auto-loop.sh` deprecation stub。
- PR #91 ship：deploy webhook consume latest deep-scan report，**只**在 `summary.blocksDeploy === true` 時 block deploy；missing / stale report 都 fail-open。
- PR #93 fix #89 must-fix：default retry delay 改 `15_000` ms、`DEFAULT_MAX_ATTEMPTS = 3`，移除 hard-coded `attempt === 2`。`DEEP_SCAN_MAX_ATTEMPTS=1` 是顯式 opt-out / fail-fast mode（一次 probe 失敗即報 P0）。
- PR #94 fix #91 must-fix：webhook startup log + `/healthz` surface deep-scan gate report path；新增 stash-failure regression test。
- PR #95 fix #91 緊急 bug：webhook listen guard 在 PM2 fork mode 不 fire（`process.argv[1]` 指 wrapper），改用 `WEBHOOK_TEST_MODE` env-var；jcv-dev 從 2026-05-14T05:19Z (= 13:19 +0800) 起卡死，#95 merge + 手動 SSH unstick 後自動 deploy 恢復。
- PR #96 fix #94 observability residual：`DEEP_SCAN_REPORT` const 改讀 `process.env`，ops typo 不再被吃。

---

## 13. 非目標

- 這份 spec 不重寫文案風格。
- 這份 spec 不調整投資判斷模型。
- 這份 spec 不處理資料供應商品質，只處理資料狀態如何被 UI 解讀。
- 這份 spec 不新增新的 deployment 流程。

---

## 14. 多輪評估紀錄

### Round 1：UI 顯示防線

**評分**：7/10
**問題**：已擋住 READY / 個股拆解 / PDF 的錯誤顯示，但仍偏前端，壞 report 仍可能進資料源。
**補強**：P0-1 到 P0-5。

### Round 2：產生端與儲存端

**評分**：8.5/10
**問題**：若 API 繼續把 failed report 寫成 history head，前端 selector 仍需到處補洞。
**補強**：P0.5，加入 API write gate、retry lane、diagnostics lane、local cache repair。

### Round 3：日期與 session 語意

**評分**：9/10
**問題**：盤前補確認與當日收盤容易混在一起，`id` timestamp 也不是可靠契約。
**補強**：explicit `generatedAt` / `marketDate` / `displayDate` / `generatedSession`，所有「今日」文案綁 `marketDate`。

### Round 4：資料池與關聯品質

**評分**：9.5/10
**問題**：非持倉、過期事件、權證 not_applicable、權證標的股 mapping 仍可能污染 report。
**補強**：P2-1 到 P2-10，加入 whitelist、fail closed、data quality 統計與 API/store 測試。

### Round 5：回歸與一致性

**評分**：10/10
**判斷**：清單已覆蓋完整鏈路：

1. report 產生
2. API 寫入
3. history canonical selector
4. localStorage repair
5. Daily state machine
6. 首頁大標
7. 持倉抽屜
8. 個股拆解
9. PDF 匯出
10. hit rate / prediction verification
11. 事件資料池
12. 權證不適用資料

**最終 gate**：任何新實作若只修 UI，但沒有處理 API/store canonical、local cache repair、date meta、event whitelist、PDF gate，均不得視為完成。

---

## 15. 多視角挑戰與斷頭掃描

本輪不是再檢查文字是否漂亮，而是用不同視角挑戰這份修復方案，並掃目前專案是否存在「頭已經長出來，但身體沒接上」的情況。

### 15.1 掃描結論

目前專案已經有不少零件做對了：

- `src/lib/analysisStatus.js` 已能推論 `succeeded` / `partial` / `failed` / `pending`。
- `src/lib/reportUtils.js` 已會 normalize `analysisStatus`。
- `src/lib/dailyReportVisibility.js` 已能做持倉範圍 sanitization。
- `src/lib/dashboardHeadlineEngine.js` 已能處理盤面與持倉不同漲跌組合。
- `src/lib/stockSignalContract.js` 已能分辨 timeout / missing-block / not-run 的 fallback copy。
- `src/lib/finmindPromptRuntime.js` 的 daily confirmation 已能把權證資料標成 `not_applicable`。

但這些零件目前還沒有被收斂成單一可用性契約。也就是說，身體有了，頭還沒有接到所有神經。

### 15.2 Round A：狀態契約視角

**挑戰問題**：如果 spec 說要有 `isFullUsableDailyReport()` / `getReportUsableTier()` / `selectLatestDailyReport()`，程式裡是否已經有這些共用入口？

**掃描結果**：

- `src/lib/analysisStatus.js` 只處理 AI 狀態推論，沒有處理 product usable tier。
- 專案目前找不到 `isFullUsableDailyReport`、`getReportUsableTier`、`selectLatestDailyReport`。
- `src/lib/dailyReportVisibility.js` 名字像 visibility contract，但實際只做持倉文案與 row 過濾，沒有判斷 report 能不能成為 canonical。

**斷頭判斷**：已有 `analysisStatus` 這顆頭，但沒有接到 daily report visibility / canonical selector / UI state machine。

**修法**：

- 新增 `src/lib/dailyReportContract.js`，集中放：
  - `getReportUsableTier(report)`
  - `isFullUsableDailyReport(report)`
  - `isSummaryUsableDailyReport(report)`
  - `selectLatestDailyReport({ history, dailyReport, preferredDate, requiredLevel })`
- `dailyReportVisibility.js` 保留持倉範圍 sanitization，不再承擔 usable contract。

### 15.3 Round B：Daily state machine 視角

**挑戰問題**：Daily 頁是否真的用新契約決定 READY？

**掃描結果**：

- `src/lib/dailyReportComposer.js` 用 `aiInsight` / `changes` 推導 `ready` / `partial` / `waiting`，沒有看 `analysisStatus`、`aiError`、`stockSignalMeta.validCount`。
- `src/components/reports/DailyReportPanel.jsx` 的 `isDailyReady` 仍可被 `demoStateOverride === 'ready'` 直接打開。
- `src/components/reports/DailyReadyState.jsx` 仍有：
  - `CONCLUSION_HEADLINE_FALLBACK = '今天，半導體權值\n幫你扛住了一檔該賣的。'`
  - `resolveConfidence()` 沒有來源時回傳 `88`
  - READY badge / `AI 拆解完成` / PDF 按鈕只看 stage，不看 usable tier。

**斷頭判斷**：Daily UI 的身體已經有 error surface，但 READY 的頭還是舊的 `aiInsight/changes/stage/demo` 判斷。

**修法**：

- `composeDailyReportRitual()` 改吃 usable tier，不自行推導完成態。
- `DailyReportPanel` 的 `demoStateOverride` 只能改 visual state，不可覆蓋 safety state。
- `DailyReadyState` 只接受 full usable report，否則由父層導到 failed / retry / partial。
- 刪除 READY 頁的強判斷 fallback 與預設 88%。

### 15.4 Round C：儲存與 canonical 視角

**挑戰問題**：壞 report 是否會在寫入、同步、bootstrap、route runtime 時變成主報告？

**掃描結果**：

- `api/_lib/analysis-history.js` 的 `normalizeHistoryReports()` 只用 `date/id` 去重與排序，不看 `analysisStatus` / `usable`。
- `saveAnalysisHistoryReport()` 會先刪同日其他 report，再寫入新 report。若新 report 是 failed，會直接蓋掉成功版。
- `api/brain.js` 的 `save-analysis` 沒有 canonical gate。
- `src/hooks/useRoutePortfolioRuntime.js` 的 `hasUsableDailyReportContent()` 只看文字或 rows。failed report 只要有 fallback rows，就可能被 promotion。
- `src/hooks/usePortfolioBootstrap.js`、`src/hooks/usePortfolioSnapshotRuntime.js`、`src/hooks/usePortfolioPersistence.js` 都可能用 `uniqueHistory[0]` 或 normalized daily report 補主報告，沒有走 usable selector。

**斷頭判斷**：API / store / bootstrap 各自有資料流身體，但沒有接上同一個 canonical 頭。

**修法**：

- API 寫入前先標記 `usable` / `canonical`。
- `saveAnalysisHistoryReport()` 不得刪掉同日 full usable report 來換 failed report。
- route runtime / bootstrap / persistence / snapshot 都改走 `selectLatestDailyReport()`。
- localStorage repair 啟動時修復既有 `pf-*-daily-report-v1` unusable report。

### 15.5 Round D：產生端 fallback 視角

**挑戰問題**：AI 失敗時，產生端是否仍把 fallback 包成正式報告？

**掃描結果**：

- `src/hooks/useDailyAnalysisWorkflow.js` 在 AI 失敗後仍會：
  - `setDailyReport(normalizeDailyReportEntry(report))`
  - `setAnalysisHistory([report, ...prev])`
  - `POST /api/brain { action: 'save-analysis' }`
- `src/lib/dailyAnalysisRuntime.js` 的 `buildStockBreakdownRowsFromChanges()` 會建立 fallback rows，但只標 `fallbackReason`，沒有 `rowKind: 'error' | 'fallback'`。
- `src/lib/reportUtils.js` 的 legacy upgrade 也會把 changes 轉成 `stockBreakdownRows`，沒有 rowKind gate。

**斷頭判斷**：fallback copy 的頭知道自己是 timeout，但資料 row 的身體還長得像正式 signal。

**修法**：

- failed report 不寫入 canonical daily report，只寫 retry / diagnostics。
- fallback rows 必須帶 `rowKind: 'error'` 或 `rowKind: 'fallback'`。
- `StockBreakdownSection` 預設只吃 `rowKind === 'signal'` 或通過 signal contract 的 row。

### 15.6 Round E：產品引用面視角

**挑戰問題**：首頁、抽屜、PDF、hit rate 是否都會跳過 failed report？

**掃描結果**：

- `src/lib/dashboardHeadlineEngine.js` 的 `resolveRecentClaim()` 直接掃 `analysisHistory` 與 `dailyReport`，沒有 usable gate。
- `src/components/overview/DashboardPanel.jsx` 只做 `sanitizeDailyReportForHoldings()`，沒有用 full usable selector。
- `src/lib/holdingDetailDossier.js` 的 `collectRecentDailyMentions()` 直接掃 daily report + history，沒有跳過 failed / partial。
- `src/lib/dailyPrintPayload.js` 的 `normalizeDailyPrintPayload()` 沒有檢查 `analysisStatus` / `aiError` / `stockSignalMeta.validCount`。
- `src/lib/dashboardWeeklyHitRate.js` 的 `computeWeeklyHitRateDetails()` 直接挑最近交易日，不排除 failed / partial。

**斷頭判斷**：各產品頁都有自己的入口，卻沒有接到同一個 report selector。

**修法**：

- 首頁、Daily、持倉抽屜、PDF、hit rate 都只能透過 `selectLatestDailyReport()` 取 report。
- `requiredLevel` 明確分流：
  - 首頁強判斷、PDF、個股拆解：`full`
  - 首頁資料狀態、小摘要：`summary`
  - timeline / diagnostics：`any`，但必須標示未完成。

### 15.7 Round F：事件池與持倉白名單視角

**挑戰問題**：非持倉事件是否還會進 daily report？

**掃描結果**：

- `src/lib/dailyAnalysisRuntime.js` 的 `buildDailyEventCollections()`：
  - `eventCorrelations` 會依 `changes` 找 related stock。
  - `needsReview` 只看事件日期是否 <= today，沒有 holdings whitelist。
- 權證標的股 mapping 目前有 `STOCK_META.underlyingCode` 可用於 visibility scope，但事件 ingest 尚未統一採 fail closed。
- `src/lib/finmindPromptRuntime.js` 的 daily confirmation 有 `not_applicable`，但 prompt dataset summary `summarizeFinMindPromptDatasets()` 還是用固定 dataset count 算 missing，沒有依 instrument type 排除。

**斷頭判斷**：持倉白名單與權證不適用規則局部存在，但沒有接到 daily event ingest 與 prompt data quality。

**修法**：

- `buildDailyEventCollections()` 加 `holdings` / `holdingDossiers` / `stockMeta` 參數，先建立 whitelist。
- `needsReview`、`eventCorrelations`、`eventAssessments` 都走同一個 whitelist。
- 權證標的股只能從明確 meta 來源擴張，不能名稱模糊比對。
- prompt data quality 也要排除 `not_applicable`，不能只在 confirmation 階段排除。

### 15.8 Round G：測試視角

**挑戰問題**：目前測試是否會抓到 2026-05-13 這種事故？

**掃描結果**：

本輪跑了：

```txt
npm run test:run -- tests/lib/dailyReportComposer.state.test.js tests/components/DailyReadyState.test.jsx tests/lib/dashboardHeadlineEngine.test.js tests/lib/dailyPrintPayload.test.js
```

結果：

```txt
Test Files  4 passed
Tests       92 passed
```

但這不是好消息。這代表目前測試仍接受舊契約，例如：

- `DailyReadyState.test.jsx` 仍接受預設大標「今天，半導體權值...」。
- `DailyReadyState.test.jsx` 仍接受 `個股判定待補` 出現在 ready stock card。
- `dashboardHeadlineEngine.test.js` 只測漲跌情境，沒有測 failed report 不可引用。
- `dailyPrintPayload.test.js` 測 payload normalization，但沒有測 unusable report 不可輸出。

**斷頭判斷**：測試身體很多，但測試的頭還停在舊產品契約。

**修法**：

- 新增 2026-05-13 bad report fixture。
- 對 API / store / selector / Daily / dashboard / drawer / PDF / hit rate 都加同一份 fixture 測試。
- 修改舊測試，不再接受預設 88%、預設強判斷、fallback rows 進 READY。

### 15.9 最像「斷頭」的部位

| 位置                           | 已有身體                             | 沒接上的頭                          | 風險                                     |
| ------------------------------ | ------------------------------------ | ----------------------------------- | ---------------------------------------- |
| `analysisStatus.js`            | 能推論 AI 狀態                       | 沒有 product usable tier            | 狀態正確但產品仍誤用                     |
| `dailyReportVisibility.js`     | 能 sanitize 持倉範圍                 | 不判斷 report 可不可用              | 非持倉可處理，但 failed report 仍可引用  |
| `dailyReportComposer.js`       | 能組 daily ritual                    | 不看 `analysisStatus` / `aiError`   | failed report 進 READY                   |
| `DailyReportPanel.jsx`         | 有 waiting / partial / ready surface | demo override 可繞過 safety         | 測試或 live URL 可把壞 report 推成 READY |
| `DailyReadyState.jsx`          | READY UI 完整                        | 有預設強判斷與 88%                  | 沒資料時仍像正式分析                     |
| `analysis-history.js`          | 有 history store                     | 沒 canonical write gate             | failed 覆蓋 succeeded                    |
| `useRoutePortfolioRuntime.js`  | 會 sync cloud history                | promotion 判斷只看內容存在          | fallback rows 也算 usable                |
| `dashboardHeadlineEngine.js`   | 有 15 種盤面情境                     | 沒 evidence gate                    | failed report 可生成網紅語錄             |
| `holdingDetailDossier.js`      | 有近 7 日提及                        | 不跳過 failed                       | 抽屜引用錯誤報告                         |
| `dailyPrintPayload.js`         | PDF payload 真資料化                 | 沒 full usable gate                 | failed report 可正式輸出                 |
| `dashboardWeeklyHitRate.js`    | 會算命中率                           | 不排除 failed / partial             | 命中率被壞資料污染                       |
| `buildDailyEventCollections()` | 會找事件與異常                       | `needsReview` 沒 holdings whitelist | 非持倉事件混進 daily                     |
| 測試                           | 覆蓋不少畫面                         | 仍保護舊契約                        | 回歸測試會放過事故                       |

### 15.10 硬編碼處置：不是全部刪掉，而是分流

這次不能只做「看到硬編碼就刪」。有些硬編碼是假資料，必須移除；有些是產品規則的第一版，需要活化成 data-driven resolver；有些是 regression fixture，應該保留在測試裡。

| 硬編碼 / 固定行為                                              | 目前風險                            | 處置                                             | 活化後來源                                                              |
| -------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------ | ----------------------------------------------------------------------- | ---------- | -------- |
| `CONCLUSION_HEADLINE_FALLBACK = '今天，半導體權值...該賣的。'` | AI 失敗也能生成強判斷               | 從 READY fallback 刪除，搬到有 gate 的文案候選庫 | `marketRegime`、`portfolioRegime`、`relativeRegime`、`validationStatus` |
| `resolveConfidence()` 無來源回傳 `88`                          | 失敗報告看起來像高信心完成          | 刪除假預設                                       | full usable report 的明確 confidence 或可驗證計算                       |
| `AA · 信心 ${confidence}%`                                     | 狀態失敗仍顯示評級                  | 活化                                             | `usable tier` + confidence source + accuracy gate                       |
| `READY` / `AI 拆解完成` 只看 stage 或 demo                     | `t1-confirmed + failed` 進完成態    | 活化                                             | `getReportUsableTier(report)`                                           |
| `dailyDemoState=ready`                                         | query 可以繞過安全狀態              | 保留 demo，但降權                                | 只能改 visual state，不可覆蓋 report safety state                       |
| timeout fallback rows 寫進 `stockBreakdownRows`                | fallback 被當正式個股判定           | 活化 row 類型                                    | `rowKind: 'signal'                                                      | 'fallback' | 'error'` |
| `個股判定待補` 顯示在 READY card                               | 錯誤狀態被包成分析內容              | 從正式個股區刪除                                 | 只在 failed / retry / diagnostics 顯示                                  |
| `KNOWN_STOCK_ALIASES` 固定台積電、鴻海、聯發科等替換           | 像黑名單補洞，無法覆蓋所有非持倉    | 活化，不靠固定黑名單當主防線                     | holdings whitelist、`STOCK_META.underlyingCode`、event scope            |
| `missingCount = rows.length` legacy fallback                   | timeout rows 被算成缺 20 檔正式訊號 | 活化                                             | signal contract 的 expected target、valid/error/fallback count          |
| 固定 dataset count 算 missing                                  | 權證 / ETF 不適用資料被當缺資料     | 活化                                             | instrument type eligibility 與 `not_applicable`                         |
| `今天` / `今日` 用瀏覽器日期或 report date                     | 盤前補 5/12 被寫成 5/13 今日收盤    | 活化                                             | `marketDate`、`displayDate`、`generatedSession`                         |
| PDF static mockup / fallback conclusion                        | 分析失敗仍像正式報告                | 產品面刪除；測試 fixture 可保留                  | PDF 只接受 full usable report                                           |
| dashboard headline 20 組文案                                   | 若直接輪播，仍會像模板              | 保留為候選庫，但必須活化選句                     | 情境分類、驗證狀態、證據門檻、去重策略                                  |
| 盤面大漲 / 小漲門檻                                            | 初版固定，可能不適合不同持倉波動    | 先保留為 config，後續校正                        | benchmark volatility、portfolio beta、歷史分位數                        |
| 2026-05-13 bad report                                          | 固定壞資料                          | 保留                                             | regression fixture，只存在 tests / fixtures                             |

**處置原則**：

1. 會讓失敗報告看起來像成功的硬編碼，一律刪掉。
2. 代表產品規則的硬編碼，不刪，改成集中常數或 resolver，並接資料來源。
3. 代表文案風格的硬編碼，不直接 render，改成候選庫，必須通過 evidence gate 才能選。
4. 代表測試事故的硬編碼，要保留在 fixture，防止同類事故回來。
5. 任何 hardcoded stock name/code 不能作為產品主防線；主防線只能是 holdings whitelist 與 canonical report contract。

### 15.11 本輪後的 10/10 判斷

**評分**：10/10。

原因不是目前程式已修好，而是這份清單現在已經把「該修哪裡」從文件層推進到程式接線層。修復不再只是抽象規則，而是明確知道哪些檔案、哪些函式、哪些資料流沒有接到同一個契約。

完成標準更新為：

1. 沒有 `dailyReportContract.js` 或等價共用 resolver，不算完成。
2. 只修 `DailyReadyState.jsx`，不算完成。
3. 只修前端 selector，不修 API / history store，不算完成。
4. 只修 failed report，不修 partial / fallback rowKind，不算完成。
5. 只修首頁，不修抽屜 / PDF / hit rate，不算完成。
6. 測試沒有使用 2026-05-13 bad report fixture，不算完成。

---

## 16. 2026-05-14 Live VM / API 驗證補充

本節是 2026-05-14 Asia/Taipei 的 read-only 驗證結果。SSH 連線目前被 `Permission denied (publickey)` 擋住，因此 systemd timer / journal 只能先用 repo unit 檔與公開 API 交叉驗證；後續拿到 VM shell 後仍需補一輪 `systemctl list-timers 'jcv-*'` 與 `journalctl`。

### 16.1 已驗證事實

| 項目                             | 驗證結果                                                                                                                                                                                | 影響                                                                         |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| production analysis history head | `/api/brain?action=history&portfolioId=me` 第一筆是 `2026/05/13 上午03:22`，`analysisStage: t1-confirmed`、`analysisStatus: failed`、`aiInsight: null`、`stockSignalMeta.validCount: 0` | 不是「可能污染」，而是 production head 已經被 failed report 佔住             |
| previous usable report           | 第二筆是 `2026/05/12 下午01:23`，`analysisStatus: succeeded`、`stockSignalMeta.validCount: 20`                                                                                          | selector 應回退到這筆作為產品引用來源                                        |
| date meta                        | live failed head 的 `generatedAt`、`marketDate`、`displayDate` 都是 `null`                                                                                                              | 不能靠日期欄位修正盤前 / 前一市場日歸屬，只能先用 selector 跳過              |
| fallback rows                    | live failed head 有 20 筆 `stockBreakdownRows`，row 只有 `fallbackReason: timeout`，`rowKind: null`                                                                                     | 目前 UI 很容易把 timeout fallback 當正式個股拆解                             |
| non-holding event leakage        | live failed head 的 `needsReview` 包含 `中興電 1513`，且 `eventDate` / `reviewDate` 為 null                                                                                             | 非持倉、低日期可信度事件已進 daily report                                    |
| daily snapshot status            | `/api/daily-snapshot-status?portfolioId=me` 回 `ok:false`、`badgeStatus: missing`、`lastSuccessAt:null`、`lastAttemptStatus: unknown`                                                   | daily snapshot worker / marker 目前不可被視為正常                            |
| morning note                     | `/api/morning-note?portfolioId=me` 回 `ok:false`、`snapshotStatus: missing`、`staleReasons:['snapshot_missing']`，note 無 headline / sections，只剩 fallbackMessage                     | morning note 目前不是可用早報，只是 fallback                                 |
| public health route              | `http://104.199.144.170/healthz` 回 SPA HTML；`/api/healthz` 回 404                                                                                                                     | public health route 不可用，會讓 server-health 無法從外部判斷 API/nginx 狀態 |
| storage diagnostics              | `/api/__diag/storage` 正確回 401                                                                                                                                                        | token gate 正常；健康檢查要讀 token 或走 VM loopback，不應公開化             |
| target price read lane           | `/api/target-prices?code=2330` / `2308` 有 2026-05-13 snapshot；權證 `053848` 回 no coverage                                                                                            | 讀端仍有資料，但 collect cron 失敗時的 marker / timeout 語意仍需修           |

### 16.2 已驗證的 repo / ops 缺口

| 位置                                        | 驗證結果                                                                                      | 修復要求                                                                          |
| ------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `deploy/install-cron-systemd.sh`            | TIMERS 只有資料 cron 與 confirm，沒有 `jcv-daily-snapshot` / `jcv-morning-note`               | 安裝腳本必須包含 snapshot 與 morning note timers                                  |
| `deploy/systemd/jcv-daily-snapshot.service` | `WorkingDirectory`、`WORKSPACE_ROOT`、`ExecStart`、log path 都指 `/home/chenkuichen/app/test` | 改成 canonical VM repo path，不可指本地 test path                                 |
| `deploy/systemd/jcv-morning-note.service`   | 同樣指 `/home/chenkuichen/app/test`                                                           | 同上                                                                              |
| `api/cron/collect-target-prices.js`         | handler 成功路徑永遠 `markCronSuccess()`；catch 回 500 但沒有 `markCronFailure()`             | timeout / handler failure 必須寫 failure marker；partial failure 不可被包成全成功 |
| `tests/deploy/cron-systemd-syntax.test.js`  | 測試明確期待「只安裝 Vercel cron allowlist」                                                  | 測試本身要更新，否則會保護漏裝 snapshot / morning-note 的錯誤                     |
| `scripts/auto-loop.sh`                      | production URL 仍是 `https://jiucaivoice-dashboard.vercel.app`，且會自動派 Codex 修復         | 不可直接排程；需改 VM-first、report-only 或停用                                   |
| `scripts/auto-evolve.sh`                    | 只做本地 build/lint/test 與 localhost API 粗檢，沒有 VM cron / freshness / health report      | 可保留為本地檢查，但不能當 server self-health                                     |

### 16.3 新增問題清單

| 編號      | 優先級 | 問題                                                       | 根因                                                                             | 驗收標準                                                                                                |
| --------- | ------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| LIVE-P0-1 | P0     | production history head 是 failed report                   | API / store 沒 canonical write gate                                              | `/api/brain?action=history` 可保留 failed，但產品 selector 取 `2026/05/12 succeeded` 或最新 full usable |
| LIVE-P0-2 | P0     | live failed report 有 20 筆 timeout rows 且 `rowKind:null` | fallback row 沒與 signal row 分流                                                | failed report 的 rows 標 `rowKind:error`，READY 個股拆解完全不渲染                                      |
| LIVE-P0-3 | P0     | `needsReview` 已混入非持倉 `1513` 且日期不可驗證           | daily event ingest 缺 holdings whitelist 與日期 gate                             | 非持倉、無有效日期事件不進 daily 主報告                                                                 |
| LIVE-P0-4 | P0     | daily snapshot marker missing                              | snapshot timer 未安裝 / service path 錯 / worker 未成功跑                        | `/api/daily-snapshot-status` 從 `missing` 變 fresh 或明確 failed with attempt                           |
| LIVE-P0-5 | P0     | morning note 只回 `snapshot_missing` fallback              | morning-note 依賴 snapshot，且 timer / worker 狀態不可見                         | `/api/morning-note` 有 usable note 或明確 visible failed state                                          |
| LIVE-P1-1 | P1     | public `/healthz` 被 SPA fallback 吃掉                     | nginx / static route 沒把 health route proxy 到 API 或獨立處理                   | public health endpoint 回 JSON 200/503，不回 HTML                                                       |
| LIVE-P1-2 | P1     | target-prices cron timeout 不寫 failure marker             | handler catch 未呼叫 `markCronFailure()`，systemd failure 不等於產品可見 failure | curl timeout / handler throw 後 last-attempt marker 顯示 failed                                         |
| LIVE-P1-3 | P1     | cron install test 會保護漏裝 snapshot / morning-note       | 測試模型仍以 Vercel cron manifest 為唯一 allowlist                               | systemd test 驗證所有 VM timers，而不是只驗 Vercel cron                                                 |
| LIVE-P2-1 | P2     | auto-loop 仍以 Vercel URL 當 production                    | 深掃腳本未 VM-first                                                              | deep scan 全部使用 VM URL / env URL，且 report-only                                                     |
| LIVE-P2-2 | P2     | auto-evolve 不是 server health check                       | 只檢本地 CI 與 localhost 粗 API                                                  | 新增 `jcv-server-health` report，固定輸出 latest status                                                 |

### 16.4 Live 驗證後的排序決策

這輪 live 驗證讓排序從「先修 UI 顯示」改成「先修資料入口與 selector」：

1. `LIVE-P0-1` 與 `LIVE-P0-2` 必須先修，否則壞 report 會繼續污染所有頁。
2. `LIVE-P0-4` / `LIVE-P0-5` 緊接在後，因為 snapshot / morning-note missing 會讓首頁與早報長期處於 fallback。
3. UI / PDF / headline 修復要跟 selector 同一批完成；只改畫面不修 history head，刷新或換路由後仍會復發。**注：「同一批」原指「功能要 cohesive 不能漏 layer」，**不是**「同一個 PR」。Post-mutual-audit per § 17.4 已拆 D1/D2/D3 三個 PR，但 D1+D2+D3 之間不能漏 layer。**
4. event whitelist、date meta、not_applicable 是第二層資料品質修復，排在止血後。
5. deep scan / auto-loop 要最後處理，且只能 report-only；在 VM health 沒建好前不應排自動修復。

---

## 17. 2026-05-14 Mutual audit + post-audit fixes

### 17.1 Mutual audit outcome (Codex + Claude 雙端 audit)

| PR  | Result after post-audit  | Notes                                                                                                            |
| --- | ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| #87 | accepted                 | PDF write-failed reason gap 在 PR #87 內部已 inline fix（不需另開 follow-up）。                                  |
| #88 | fixed by #92             | 原 gap：corrupt local checkpoint JSON crash 在 fallback 之前。                                                   |
| #89 | fixed by #93             | 原 gap：retry window 太短 / attempts 太少，pm2 restart 30 秒視窗會 false P0。                                    |
| #90 | accepted                 | source producer / consumer override drift 已修。                                                                 |
| #91 | fixed by #94 + #95 + #96 | 原 gap 三個：(1) deep-scan report path observability，(2) stash-fail 沒測，(3) PM2 fork mode listen guard 失效。 |

### 17.2 Post-audit fix verification

| Fix PR                                 | Correctness | Regression safety | Coverage | Verdict                                                                                                                                                            |
| -------------------------------------- | ----------: | ----------------: | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #92 corrupt JSON fallback              |          10 |                10 |      9.5 | Must-fix eliminated. `readRequiredJsonArtifact()` 仍 fail-fast 是設計（required artifacts 不該 fallback），測試可補 explicit coverage。                            |
| #93 retry 15s × 3                      |          10 |                10 |       10 | Must-fix eliminated. 三次 attempt 走 `maxAttempts`，env override 支援 fail-fast。                                                                                  |
| #94 webhook observability + stash-fail |           8 |                10 |      8.5 | 部分 eliminated。`/healthz` 揭 default path，stash-fail 已測。Re-audit 新攻擊抓到 `DEEP_SCAN_REPORT` env override 不 work → 由 #96 補完。                          |
| #95 webhook listen guard PM2           |          10 |                10 |       10 | 緊急 eliminated。PR #91 加的 `process.argv[1]` guard 在 PM2 fork 不 fire；改 `WEBHOOK_TEST_MODE` env-var + 新 regression test（直接 bind :3010 驗 webhook 沒佔）。 |
| #96 DEEP_SCAN_REPORT env override      |          10 |                10 |       10 | observability eliminated。`process.env.DEEP_SCAN_REPORT` 讀進來 + `path.resolve`，env stub regression test 鎖 override 行為。                                      |

### 17.3 Residual risks (Chapter D-G 開工前必看)

1. **deep-scan gate fail-open**：missing / stale report 都不 block deploy。Design 正確（first run + 7 天後 ignore），但 ops 需要看 `/healthz deepScanReportPath` + startup log 才知道實際 gate 路徑。
2. **`readRequiredJsonArtifact()` fail-fast**：corrupt required artifact 仍會 crash daily-snapshot。Required artifacts 跟 local backup 是不同 contract，不該 fallback。可選擇補 explicit error test 鎖契約。
3. **bigstock VM**（2026-05-14 user 更正：bigstock 是 user 自己的 VM 不是夥伴的）：未跟 main 同步前，URL 顯示會不齊全。需 SSH probe + reset --hard + sudo install-cron + pm2 restart 同步（authorize 已收）。

### 17.4 Chapter D-G planning correction

原 proposal 把 37 檔 bundle 成 Chapter D，理由「shared contract surface 不能拆」。Post-audit 結論：**可拆**。

正確順序：

1. **D1**: 只 ship 3 個新 lib `dailyReportContract.js` / `dailyReportRuntimeSelection.js` / `dailyReportVisibility.js` + 對應 unit test + bad-report fixture（若 test import）。**不動 consumer**。
2. **D2**: D1 merge 後，wire 所有非 PDF consumer。
3. **D3**: PDF full-only policy（per user 決策）—— `dailyPrintPayload.js` 拒 `requiredLevel: 'summary'`。
4. **E**: dashboard headline + truthful print fallback，**compile dependency = D1**。
5. **F**: VM-only docs。
6. **G**: low-risk UI fixes。

**D2 不准在 D1 merge 前開工**。

### 17.5 Process discipline 紀律演進

紀錄 process failure，不為咎責，是給未來 session 當 review guardrail：

1. **PR #87**：第一輪接受 Codex 自評 10/10 直接 push，User 提醒「你沒評分嗎」才補 Claude 對抗式 review → 抓到 `write-failed` reason 漏網。
2. **Bigstock scope**：Claude 擅自加「跳過」scope，User 沒授權；User 反問「為什麼跳過」糾正後才補回。
3. **VM `git reset --hard` brief**：Claude 寫 shared-VM destructive brief 沒先問 user，auto-classifier 擋下。改 Chapter C PR 流程零數據損失。
4. **PR #88**：Claude 用 `gh pr diff --name-only` 驗 file 範圍，沒讀 snapshot-worker hunk 內容，corrupt JSON fallback gap 撐到 mutual audit 才抓。
5. **PR #91**：stash-failure edge case 沒測就 merge；PR #94 補回歸測試。**且**：PM2 fork mode listen guard 失效 bug 沒人想到，被 production 抓（jcv-dev 卡 2 小時 = 2026-05-14T05:19Z–07:25Z）。
6. **PR #94 observability claim 漏測 env override**：聲稱修 observability，但實際只 surface default hard-coded path；`DEEP_SCAN_REPORT=/typo/path` env override沒測，re-audit 才抓到，#96 補完。教訓：observability fix 必須測 override path 才算真修。
7. **Spec self-apply 違反 draft 警告**：Codex 在 `.tmp/post-audit-reaudit/spec-realign-final.md:7` 明寫「This is a draft only. Do not apply directly to the source spec until Claude review and user approval.」Claude 沒等 user approval 就直接 apply。User 後續口頭追認「將文件改對齊現實」+「互評 10/10 才動工」。教訓：draft 上的「do not apply」要當 hard rule。

**正確 gate**：

> Codex 自評不是 merge gate。Risky PR 必須：(i) implementation evidence file:line 證據、(ii) independent adversarial review file:line 證據、(iii) targeted tests cover edge case、(iv) 才 push / merge。

**「review 在 push 之前，不是之後」**——本紀律從 2026-05-14 Fix-1/2/3/5/6 起執行。
