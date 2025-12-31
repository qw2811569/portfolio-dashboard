# 研究輸出的日期語意 — 請求截止日、報告完成日、提案建立時刻、價格截至日未知（#1105）

- **日期**：2026-09-28(Mon)
- **狀態**：Adopted（`api/research.js` 產生的日期與 `api/analyst-reports.js` 的發布日時區；**不**宣稱 semantic-class closure，見 §5）
- **觸發**：issue #1105。`api/research.js` 以 `new Date().toLocaleDateString('zh-TW')` 當研究紀錄日期並餵 AI「今天是」，沒有 timeZone，VM（TZ 未設＝UTC）在台北 00:00–08:00 印前一天；而且研究輸出旁就是請求帶來的部位價格。同 class 先例：`docs/decisions/2026-09-08-report-valuation-asof.md`（它在 §2 DISCOVERY 把本檔列為同 class 未關）。
- **設計共識**：`.tmp/1105-research-date/consensus.md` R1–R27，Codex／Claude 兩方，R26／R27 明文 `DESIGN SIGN-OFF: YES`。
- **相關**：`docs/decisions/2026-08-22-weekly-scheduled-portfolio-research.md`（研究將由週五收盤後的 cron 觸發、輸出給 `/api/report`；本檔 §4 給它的第 3、4 步補約束）；`docs/decisions/2026-06-14-post-close-data-freshness-contract.md`。

## 1. 裁決

1. **請求截止日**：入口取一次 `requestStartedAt`，`requestAsOf = formatTaipeiDate(...)`，只當 shared-research 的資料截止日。它不是報告日期。
2. **報告日期**：每份報告的 `date` 由它自己的 `timestamp` 推台北曆日（`formatTaipeiDate`，ISO `YYYY-MM-DD`，與 `getTaipeiClock().marketDate` 同值）。單股兩種模式的 `timestamp` 移到最後一個 AI 回應之後（原本在第一個 AI 呼叫之前）；組合／evolve 本來就在 AI 之後。長請求跨台北午夜時，截止日與報告日可以不同。
3. **提案**：brain proposal 的 `id`（`brain-proposal-<ms>`）、`createdAt`、`date` 取同一個建立瞬間；knowledge proposal 的評分基準與 `createdAt` 共用 `api/research.js` 傳入的 `now`（它沒有 `date` 欄位）。
4. **evolve prompt**：「今天是」改為「本次研究執行時（台北）：X」，X 在組 prompt 時取。
5. **價格**：server 不知道請求帶來的價格是哪天的收盤，所以不推算、不新增價格日欄位（沒有來源就不宣告）。每個送給 AI、印出數字現價的 prompt 行都加「【部位價格由請求端提供·截至日未知】」。報告裡的 `priceAtResearch` 同義：來源是請求端，截至日未知；repo 內目前沒有讀取者，repo 外可能有。
6. **既有紀錄（持股抽屜）**：`src/lib/holdingDetailDossier.js` 只校正「本 API 舊碼寫出的 UTC 錯日」這一種形狀，其他一律保留原 `date`。三個條件同時成立才校正：(a) `mode`／`roundMode` 屬本 API；(b) `timestamp` 是毫秒整數，且在 `1_600_000_000_000` 與「現在＋1 天」之間；(c) 該瞬間的 UTC 曆日 ≠ 台北曆日，且原 `date` 嚴格解析（round-trip）後等於那個 UTC 曆日。校正值為台北曆日；同日不改格式。
7. **`api/analyst-reports.js formatPublishedAt`**：補 `timeZone: 'Asia/Taipei'`。它只把新聞發布瞬間換算成正確的台北曆日；「新聞日被當成目標價日」的語義屬 #1170。

## 2. 鐵律 11 五欄

- **INVARIANT**：本 API 產生的研究輸出上的日期，只能是 (a) 該物件建成瞬間的台北曆日，或 (b) 有來源的資料截止日；部位價格旁不得只有生成日——價格截至日未知就寫未知；結果與 process TZ 無關。
- **DISCOVERY**（main `88998c83`，修法前）：
  - `rg -n "toLocaleDateString\(|toLocaleString\(|toLocaleTimeString\(" api --glob '!*test*'` → 5 行：`api/analyst-reports.js:88`（本檔修）、`api/report.js:467,487`（數字千分位，非日期）、`api/research.js:757`（本檔修）、`api/_lib/chips/focus-builder.js:40`（數字）。以 ESLint `no-browser-local-datetime` 對 `api/**/*.js` 量：145 檔、違規 2 處＝上述兩處；修法後 0。
  - `rg -n "Date\s*\(|Date\.now\s*\(|Date\.parse\s*\(|performance\.now\s*\(" api/research.js src/lib/knowledgeEvolutionRuntime.js` → 13 行，逐 hit 處置：`research.js:125`（proposal createdAt，改）、`:684`（讀歷史物件排序，不生成時間，排除）、`:757`（刪）、`:764`（改為入口一次取時）、`:900`／`:947`（移到 AI 之後）、`:1273`（proposal id，改）、`:1294`（已在 AI 之後，保留位置）；`knowledgeEvolutionRuntime.js:248`（參數預設，保留，改由呼叫端傳入）、`:373`（createdAt，改用 `now`）、`:145`／`:151`／`:237`（其他 log／評分路徑，不在研究輸出上，排除）。
  - `api/research.js` 相對 import 21 檔中有取時間或解析日期的 8 檔；其中 `src/lib/brainRuntime.js:1518,1533`（`date: item.date || toSlashDate()`）經 `api/research.js:385-386 buildResearchBrainContext` 進 prompt：**排除**——只進 prompt、不寫輸出；是前端也在用的共用 helper，改補日語義屬策略大腦資料，不在本檔。其餘逐一查過、不在研究輸出上產生時間欄位：`api/_lib/shared-research.js:432` 在 `publishSharedResearchPacket`（本 API 不呼叫），`:523` 只在截止日無效時補值（本 API 傳有效的 `requestAsOf`），`:53`／`:67`／`:99` 是驗證與篩選；`src/lib/dossierUtils.js:642,894` 在本 API 沒 import 的函式裡（它只用 `buildFinMindChipContext`）；`api/_lib/portfolio-policy.js:134,160` 是授權 token 的秒級時間；`src/lib/knowledgeBase.js:530 trackUsage` 在沒有 `window` 時直接 return；`src/lib/numericUtils.js:30` 是註解；`src/lib/datetime.js` 是日期工具本身。
- **SURFACES**：報告 `date`／`timestamp`（single local-fast、single full、portfolio、evolve）；brain proposal `id`／`createdAt`／`date`；knowledge proposal `createdAt`；evolve prompt；含價的 prompt 行（`formatStockPnlSummary` 與 dossier 持倉行各三個分支；出現在 single 三輪、portfolio 快掃與逐檔）；持股抽屜 `latestResearchSlice`；`/api/analyst-reports` 的 `publishedAt`。
- **BOUNDARY_MATRIX**：process TZ ∈ {UTC, Asia/Taipei, America/Los_Angeles} × {台北 00:30 跨午夜、07:59、08:00、10:00、跨年}（single local-fast）；single full 第三輪跨午夜；portfolio／evolve 截止日、proposal、報告三個時刻分居三天；含價 prompt 的一般／缺成本／零成本分支；抽屜 ①a 真實秒級、①b 敵意混單位、未來 timestamp、② 早兩天、③ 打平後由校正決定最新、④ 同日斜線原樣、⑤ mode 不符、⑥ UTC 同日早一天、不存在的日期（2026-02-29）、跨年正例；RSS 台北 00:30 發布 × 三種 TZ。
- **MUTATION_EVIDENCE**：見 §3（實作者跑、Codex 獨立驗；未殺與等價照實標）。

## 3. Gate 與 mutation

`npm run check:generated-date-contract`（接在 `verify:local:static`；原名 `check:research-date-contract`，因 `tests/scripts/verify-chain-wiring.test.js` 的反向 witness——static 串接不得含 `research` 字樣，防止已遷往 jcv-self-media 的研究語料 gate 被接回——在 CI 紅而改名，內容不變）：`eslint api/`（api 專用區塊新增 `no-browser-local-datetime`）→ `node scripts/check-generated-date-sinks.mjs`（`api/research.js`、`api/analyst-reports.js` 不得以 ISO 字串切片取 UTC 日；只宣稱這兩檔、這四種寫法）→ `tests/api/research-date-contract.test.js`、`tests/lib/holdingDetailDossier.researchDate.test.js`、`tests/lib/knowledgeEvolutionRuntime.test.js`、`tests/api/analyst-reports.handler.test.js`。static step 在 CI 的 `dashboard == 'true'` 時執行；本檔改到的路徑都在該 filter 內。

校準（封存 `.tmp/1105-research-date/cal1/`；worktree detached 於 `ac95f024`；每支錨點命中 1 次且 bytes 有變，跑完 `git checkout --` 並斷言工作樹乾淨；BASE 兩次 `57/0` 之後才跑 mutant；失敗讀 vitest JSON 的 `failureMessages`）：

- **共 31 支；必殺 30 支全殺**（其中 2 支是 Codex R28 指出原測試殺不到、補 witness 後才殺，見下一項）：報告日期（改回無時區 `toLocaleDateString`、UTC 切片、改用截止日——single local-fast／full／portfolio 三處、單股兩處時間戳改回入口）；提案（brain proposal 取入口時刻、knowledge proposal 取入口時刻、evolve prompt 改回「今天是」截止日）；含價 prompt 標示六個分支各一支；knowledge helper 的 createdAt 與 30 天評分改用系統時鐘；`analyst-reports` 去 timeZone；抽屜整段不校正、拿掉 (a)、拿掉 (b)、只拿掉下界、只拿掉上界、拿掉 `u_ts≠d_ts`、拿掉 `d_raw===u_ts`、(c) 退回「同日或早一天」、寬鬆解析。改回無時區的那支在 UTC 下紅在**日期值**（前一天），不只是格式。
- **原測試存活 3 支：2 支補 witness 後可殺，1 支等價**。brain proposal 的 `createdAt` 另取 `new Date()`、以及不把 `now` 傳給 knowledge helper：我原本判為等價，Codex R28 指出兩次讀時鐘之間有同步工作（proposal 評估、進入 helper），時鐘可能在中間跨過台北午夜；補了「在評估之後／進入 helper 時把時鐘從台北 23:59:59.999 推到 00:00:00.000」的 witness，兩支都紅在 `createdAt`（`'2026-09-27T16:00:00.000Z'` 對 `'2026-09-27T15:59:59.999Z'`）。真等價的只有「把 `d_raw===u_ts` 放寬成台北日前一天」：`u_ts≠d_ts` 時兩者恆等（2026–2027 每 15 分鐘 23,360 個時刻 0 例外）。
- **靜態層**：無時區的 `toLocale*`（研究報告、`analyst-reports`）由 ESLint 抓到；UTC 切片由 sink 掃描抓到、ESLint 抓不到。
- **M9 受控紅綠**：乾淨綠 → 在 `api/analyst-reports.js` 植入無時區 `toLocaleDateString` 紅（診斷指向該規則與植入檔）→ 保留植入、只拿掉 api 區塊這條規則綠 → 放回再紅。改名前以 `npm run check:research-date-contract` 跑一次（`.tmp/1105-research-date/cal1/m9.log`），改名後以 `npm run check:generated-date-contract` 在 head `4cdd5e81` 重跑一次（`.tmp/1105-research-date/cal1/m9-renamed.log`），兩次結果相同。
- **正常入口**（改名前、在 `ac95f024` 植入 mutant 後跑完整 `npm run verify:local:static`）：UTC 切片那支與「報告日期改用截止日」那支，都是前 35 支 script 通過、第 36 支當時名為 `check:research-date-contract` 的這支 gate 開始後失敗——前者紅在 sink 掃描（當時的 log 前綴 `[check-research-date-sinks] FAIL`），後者紅在行為測試（跨午夜與跨年兩格）。log：`.tmp/1105-research-date/cal1/normal-*.log`。改名後未重跑正常入口，只重跑了 M9 與改名 readback。

## 4. 給 2026-08-22 週五排程研究的約束

- 第 3 步（`jcv-weekly-research` timer）組研究請求時，部位價格要來自有日期的收盤快照，並把快照日帶給研究；在那之前，本檔 §1.5 的「截至日未知」標示不得拿掉。
- 第 4 步（`/api/report` 讀研究產出）不得在沒有價格日時印 `priceAtResearch` 或 `stockSummaries[].stock` 的價格；研究報告的 `date` 是研究完成日，不是價格日。

## 5. 誠實邊界（不宣稱的事）

- **沒關的出口**：目標價日期的來源（手動／OCR 用登錄日、RSS 用新聞日、合併衝突）見 #1170；研究抽取把 AI 研究內容寫回 dossier（研究日冒充目標價發布日與基本面更新日、AI 目標價被當成一家券商）見 #1171。所以本檔不宣稱「生成日冒充資料日」整個 class 已關。
- **抽屜校正只認形狀**：repo 內研究歷史只來自本 API（GET `/api/research`、研究流程、portfolio 快照），但快照與 localStorage 可被改寫，形狀相符的外來資料也會被校正。
- **漏校正**：舊碼的日期取自請求開始，組合／evolve 的 timestamp 取自 AI 之後；若一次請求跨過 UTC 午夜（台北 08:00），舊日期比 timestamp 的 UTC 日早一天，本規則不校正它（寧可漏改也不錯改）。
- **撤回的設計項**：設計輪 R3／R15 曾要把 `src/lib/researchPromptSummary.js:55` 的日期標成「研究生成日」。實作時查明它唯一的 production API 呼叫點是 `api/research.js:1058 buildResearchHistoryPromptSummary(analysisHistory)`（另有評估腳本 `scripts/eval_brain.mjs:127`，同樣餵 `analysisHistory`），吃的是每日分析歷史，那個日期本來就對；標成研究生成日反而錯，故不實作。

## 6. 檔案

`api/research.js`、`api/analyst-reports.js`、`src/lib/holdingDetailDossier.js`、`src/lib/knowledgeEvolutionRuntime.js`、`eslint.config.js`、`scripts/check-generated-date-sinks.mjs`、`package.json`、上列四支測試、本檔、`docs/decisions/2026-08-22-weekly-scheduled-portfolio-research.md`（加 §4 的指回）、`docs/decisions/by-topic/freshness.md`、`docs/decisions/index.md`。
