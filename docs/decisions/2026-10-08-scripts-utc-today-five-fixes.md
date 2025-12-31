# scripts：五支不再拿 UTC 日當「今天」（#25 拆出的 A）

- **日期**：2026-10-08(Thu)
- **狀態**：Proposed。從 PR #1254 拆出（三方共識：Claude R22／R25、Pi R23 裁決、Codex R24，討論全文 `.tmp/scripts-utc-today-r20/discussion.md`，本機不進 git）。五支的 exact-pre-fix 曾由 Codex R5（非實作者）在原分支驗收；拆到現在的 main 之後要由 Codex 在新 exact SHA 重驗（A2、A3），**不以舊記錄代替**。
- **相鄰契約**：[2026-06-14-post-close-data-freshness-contract](2026-06-14-post-close-data-freshness-contract.md)
- **另案**：「全樹日期寫法分類 gate」（原 #1254 的另一半）改採「有界盤點＋綁原始碼的人工審查＋小型語法反證」，scope lock 進行中；**本文件不包含它，也不宣稱已關閉這一整類問題**。

## 1. 問題

scripts 有幾處用 `new Date().toISOString().slice(0, 10)`（UTC 日）當「今天」，台北 00:00–08:00 這樣得到前一天：

- 兩支 Gemini news importer 在新聞缺日期時補「匯入當下的 UTC 日」，存成事件的事實日。換成台北今天一樣是捏造——缺日期不代表新聞發生在今天。
- `check-eslint-disable-expiry`、`verify-mutation-attestation` 的期限比 UTC 日：台北凌晨還把昨天到期的條目當有效，晚 8 小時才擋。
- `gemini-usage-status.sh` 用主機本機日去搜 UTC timestamp 的 log 前綴：台北 00:00–08:00 搜不到當天、算錯軟預算。

## 2. 契約

1. **news 事實日**：`date` 是新聞發生那天。缺、不是字串、空白、不是合法曆日（`normalizeTradingDayKey` 驗）→ **不匯入**，逐則印原因與跳過數（`scripts/lib/news-fact-date.mjs`，兩個入口共用）。合法日期照原字串保留；不判交易日，週末新聞照收。`createdAt／updatedAt` 的 UTC instant 不動。research importer 的 id 用原本位置，前面跳過不讓後面位移。
2. **期限是台北日曆、含到期日當天**：`expires=YYYY-MM-DD` 與 ignored-pollution policy 的 expiry，在那個台北日仍有效，翌日台北 00:00 起過期。兩支都用 `formatTaipeiDate`、比較保留 `<`、訊息標明台北日曆。nightly 的 eslint expiry 仍是 warn-only。這是**補明**原本沒寫的時區，不是聲稱舊規則已如此。
3. **usage 是 UTC 日桶**：log 由 `gemini_log_launch` 寫 UTC timestamp，status 也用 `date -u` 分桶，文案寫 `Date (UTC)`、`UTC-day launches`。它是 wrapper 啟動次數的本機軟預算，不是 Gemini API quota 的重置時間。

## 3. 鐵律 11 五欄

- **INVARIANT**：(a) 台北含到期日當天、翌日台北 00:00 失效；(b) usage 以 UTC 日桶計數；(c) 缺或不合法的 source date 不冒充事實日。分項寫，不用「都換台北」代替。
- **DISCOVERY**（修前 `f9df818d` 的語法錨點，`git grep -n "toISOString().slice(0, 10)" f9df818d -- <這四支>` 與 `git grep -n 'date +"%Y-%m-%d"' f9df818d -- scripts/gemini-usage-status.sh`）：
  ```
  scripts/check-eslint-disable-expiry.mjs:34:const today = new Date().toISOString().slice(0, 10)
  scripts/import-gemini-news.js:95:      date: fact.date || new Date().toISOString().slice(0, 10),
  scripts/import-gemini-research.js:210:    date: fact.date || new Date().toISOString().slice(0, 10),
  scripts/verify-mutation-attestation.mjs:286:  const today = new Date().toISOString().slice(0, 10)
  scripts/gemini-usage-status.sh:12:TODAY_LOCAL="$(date +"%Y-%m-%d")"
  ```
  這只是**這五處**的錨點，不是 `scripts/` 全樹的窮盡清單；全樹盤點是另案 gate 的工作。
- **SURFACES**：news→`src/data/events.json`（non-render；只證到 importer，未證 UI 讀到）；eslint expiry 的 JSON／文字／`--strict` exit；attestation policy 的 failure 與 exit；usage 的 Date／count／軟預算文案。
- **BOUNDARY_MATRIX**：`tests/scripts/scripts-calendar-contract.test.js`、`tests/scripts/verify-mutation-attestation.test.js`：台北 23:59:59／00:00／07:59:59／08:00、跨年、閏日 × 主機 TZ（UTC、Honolulu、Taipei）；expiry 昨／今（等號仍有效）；fact.date 合法歷史／週末／缺／空白／2-30／true／陣列／物件；UTC log 在日界兩側、軟預算三段、沒有 log／空 log／多個 model；attestation 另含跨年、閏日。固定時鐘：`tests/fixtures/fixed-clock-preload.mjs`（node `--import`）與假 `date`，從程序外跑。
- **MUTATION_EVIDENCE**：原分支上實作方自測（五支各自整檔還原成修前版本 → 見證紅；六顆窄 mutation 全紅）與 Codex R5 的 exact-pre-fix 驗收，都綁在**原分支**的 SHA。拆到 main 後的收據待 Codex 在新 exact SHA 重跑；這一欄在那之前**不算已驗**。

## 4. 不在範圍

- 全樹日期寫法分類 gate 與它的 manifest：另案（見文件頭「另案」）。這支合併後，`scripts/` 新寫的 UTC 今天**沒有**自動攔截，直到另案 gate 落地。
- R1 找到的其他同類候選（`import-gemini-research.js` targets 分支、`audit-data-coverage.mjs`、`generate-gap-report.js`、`verify-twse-market-data.mjs`、`import-knowledge.py`、`ai-state.sh` 內嵌 python、`backup-to-vm.mjs` 的 `exportedAt.slice(0, 10)`、podcast 三支）：未修、未驗。
