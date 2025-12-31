# D3 首頁四格與六筆 raw Number 退場複審原文

Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/DASHBOARD-PAGE-DESIGN-LOCK.md 契約 6/7、HOLDINGS-PAGE-DESIGN-LOCK.md 契約 8；docs/decisions/2026-10-16-raw-number-ast-ratchet.md。

最終判定為 R3：correctness 10／regression-safety 10／coverage 10，六筆指定 subject hash ACCEPT。R2 曾因 pragma 與過期 subject 拒絕，原文保留如下。以下逐字存檔；static、CI 與正式執行範圍分開驗收。

## R3 最終簽字（Claude Code 原文）

Original SHA256: 08fdb1b0afe8fb6332b8040543af777bc1f06dbde9d720449ef73ab909e7b72f

````text
# #1060 D3 窄審 R3 — Claude Code（Anthropic）

- reviewer：Claude Code（claude-opus-5-5）；implementer：Codex（OpenAI）。本檔是 R3 原文，只看 E 與六筆新 subject hash；接續 `.tmp/fix-1060/claude-r2-review.md`（已完整重讀）。
- methodology=static-diff+targeted-runtime（byte 重建比對、TypeScript parser 直接讀 pragma、repo hash 函式唯讀重算 subject；無 live-ssh，未碰 VM）
- cwd `/home/chenkuichen/app/test.worktrees/fix-1060`；HEAD／base `092d16d316755c5f3df026ea51e0eb47f5f079fb`；host jcv-code-dev；shared-context revision 84 PASS。時間 2026-10-24(Sat) 02:44 +0800。
- 未改產品、未 commit/push/merge、未讀 .env*/token/P2 data、未碰 VM、未再派工。未跑全套 static／vitest、未跑 raw-number ratchet、未等 CI；不宣稱正式部署。

## 結論（先講）

**E 採納、已關閉。三分 correctness 10／regression-safety 10／coverage 10。六筆退場逐筆 ACCEPT（綁下表 hash）。**

排隊前主責還要補兩件收據（不是程式缺陷，不扣分，但缺了 static/CI 應該會擋）：

1. `reviewRefs` 指向的 `docs/reviews/2026-10-24-d3-raw-number-retirements.md` 目前仍不存在。
2. 六筆 event 的 `cross_model_review` 仍是 `null`；照鐵律 17，receipt 缺這欄＝fail closed。請把本檔的 ACCEPT 原文寫進去，不要改寫成摘要。

## 審查對象 bytes

```
8acdc542bcd7d7407a798f1abfd8d35ff7951cb665b08f0ce3b1987c12f78b4e  src/components/holdings/HoldingsPanel.jsx
ae23115e284d7833bea74e2921e19df59ad503790a5055dd9e5449f978c564ba  tests/e2e/dashboardMetricMeaning.spec.mjs
a13b6e2ddf5f7cb9c5dc4379a4a8737ed4841a93c729b113c8809864a99bd3ca  config/raw-number-ratchet-dispositions.json
b62439b913e59fc52cda63c9b34761bea2dd47ab0e4d6132ad1b3d6dd69aee51  .tmp/fix-1060/retirement-subjects.json
```

之後若再改任何 165 個 subject 檔，下表 ACCEPT 自動作廢，要重產重簽。

## E：採納，已關閉

證據三條：

1. **只差 pragma 那一行**：`sha256sum -c claude-r2-repro/run3-source-sha.txt` 七檔裡六檔 OK，只有 `HoldingsPanel.jsx` FAILED。把現行檔第 1 行 `// @ts-check` 搬回 import 區塊後面（R2 看到的第 6 行位置）重算，sha＝`e1a324c7ba8e006311970e3e4a25d5bc577c452190648be9247441cc483178ee`，跟 run3 完全相同。所以除了 pragma 位置，這個檔跟 run3 沒有任何其他 byte 差異。
2. **pragma 真的生效**：用 repo 內 TypeScript 6.0.2 的 `ts.createSourceFile` 直接讀 `checkJsDirective`（這是 tsc 決定要不要型別檢查這個檔的欄位）：
   - `HoldingsPanel.jsx` 現行 → `true`
   - `HoldingsPanel.jsx` run3 重建版 → `null`（就是 R2 抓到的失效）
   - `tests/e2e/dashboardMetricMeaning.spec.mjs` 現行 → `true`
3. **沒有其他未宣告差異**：`find -newer run3-source-sha.txt`（排除 node_modules／.tmp／.git）只有 5 個檔：`HoldingsPanel.jsx`、`dashboardMetricMeaning.spec.mjs`、`raw-number-ratchet-dispositions.json`，以及 `docs/status/ai-activity{,-log}.json`（`.gitignore:66-67`，AI 活動紀錄，不進版控）。其餘改動檔（useAppRuntime.js、useAppRuntimeWorkflows.js、package.json、其他 config／tests）修改時間都早於 run3。

限制：e2e spec 是新檔（intent-to-add，沒有 index blob），我手上沒有它 run3 時的 sha，所以「它只搬了 pragma」我只能確認 pragma 已生效、檔頭順序合理，無法 byte 級證明沒有其他改動。它是測試檔、不在 subject closure 內、不影響 R2 對產品行為的判定。

## 六筆退場 subject：逐筆核對

腳本（唯讀、用 repo 的 `hash`／`sourceClosure`／`retirementOracle` 重算，不寫任何檔）：`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1060/4fc36d48-764c-4fd4-b680-be5e7be58a5e/scratchpad/subject-r3.mjs`，輸出同目錄 `subject-r3.out.json`。

每筆都核對了這些項目，六筆全部成立：

- `hash(subjectManifest)` ＝ `retirement-subjects.json` 存的值（storedMatches=true）
- manifest 檔案清單 ＝ 現在重算的 `sourceClosure`，165 檔、順序相同（listSame=true）；`HoldingsPanel.jsx` 在 closure 內，e2e spec 不在
- 165 檔逐檔 hash 對現行 bytes：drift=[]
- `resolutionHash`、`oracleHash` 對現行重算相同；`policyVersion=raw-number-ast-v2`
- `eventId`＝`hash([censusId,'D3-1060-code-deleted'])`、`fromEvidenceHash`＝census unit 的 `evidenceHash`；`kind=code-deleted`、`action=retire`、`priorEvent=null`、`override=[]`
- 凍結 census `config/raw-number-c-census.json` 與 base 相同

dispositions 檔與 base 的結構差異也逐鍵比過：`live` 361→355（只少這六筆）、`events` 0→6（只多這六筆）、`helperEntries` 不變，非目標的 live 列 byte 相同。另外 `proposals` 0→6：是 01:49 `ratchet-prepare.log` 寫入的六筆待審 proposal（`kind=retirement`、`sourceManifestHash=dcf2f180…`，prepare 時整個 universe 的 hash）。`git grep` 只有 `raw-number-state.mjs:213-222` 的 append-only 檢查讀它，沒有 gate 拿它當核准依據；prepare 本身印「proposals are pending; prepare never approves retirement」。這早於 R2，R2 漏提，在此補記；不是新差異、不是 override，不影響簽字。

實質退場理由沿用 R2 已核對成立的結論：六個 unit 都是 `DashboardPanel.jsx` 裡 `buildWeeklyHitRateHelper` 的 `Number(...)`，隨函式整個刪除；接替的 `recentHitMeaning` 用 `Number.isInteger(x) && x >= 0` 與 `Number.isFinite(rate)`，缺值不再當 0。這不是 #941 結案。

| censusId | 新 subjectManifestHash | 判定原文 |
|---|---|---|
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | 40f9d2241a9946cbbb0c78c9b4fb2aed2b88e66dddbf0b344202f1c6874a0103 | ACCEPT：subject 對現行 165 檔 drift=[]、清單＝重算 closure、resolution／oracle 相符；`Number(details.fallbackCount) \|\| 0` 隨 `buildWeeklyHitRateHelper` 刪除，code-deleted 退場成立。 |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | e548824646eb6659a620a1576fce0144738e5e9acf82097b3970d933106b4ead | ACCEPT：subject 對現行 165 檔 drift=[]、清單＝重算 closure、resolution／oracle 相符；`Number(details.scoredEntries) \|\| fallbackCount` 隨 `buildWeeklyHitRateHelper` 刪除，code-deleted 退場成立。 |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | bf20eb49ad856ac4f0e423694097c06e6aac909fd19dd96cb06edb784349b4ee | ACCEPT：subject 對現行 165 檔 drift=[]、清單＝重算 closure、resolution／oracle 相符；`Number(details.assessmentHits)` 隨 `buildWeeklyHitRateHelper` 刪除，code-deleted 退場成立。 |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | b64fc388b8ab560bd468a70aeaa130ee0c5dee29fc573e02ae8e3368c7f90682 | ACCEPT：subject 對現行 165 檔 drift=[]、清單＝重算 closure、resolution／oracle 相符；`Number(details?.scoredEntries) \|\| 0` 隨 `buildWeeklyHitRateHelper` 刪除，code-deleted 退場成立。 |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | 36bbe5882132dcb1e34299fce5785dda62b7d15ca77179bf4fe2643b4784b955 | ACCEPT：subject 對現行 165 檔 drift=[]、清單＝重算 closure、resolution／oracle 相符；`Number(details.assessmentTotal)` 隨 `buildWeeklyHitRateHelper` 刪除，code-deleted 退場成立。 |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | a937a669ed5a538cdcd418611225c252ddda911c1920918831069b8dbd3de304 | ACCEPT：subject 對現行 165 檔 drift=[]、清單＝重算 closure、resolution／oracle 相符；`Number(details?.consideredEntries) \|\| 0` 隨 `buildWeeklyHitRateHelper` 刪除，code-deleted 退場成立。 |

ACCEPT 只綁上表六個 hash；不預簽任何其他 hash。寫 `cross_model_review` 欄與 review doc 不會動到 subject（dispositions 檔與 review doc 都不在 165 檔 closure 內，drift=[] 已證 dispositions 不在其中），所以補收據不會讓本簽字失效。

## 三分（只評本檔「審查對象 bytes」）

- **correctness 10**：產品行為與 R2 run3 相同（六檔 sha 一致、HoldingsPanel 只差 pragma 位置），R2 的 10 延續。
- **regression-safety 10**：R2 唯一扣分 E 已由 parser 直接證明恢復（`checkJsDirective` null→true）；沒有發現其他相對 run3 的產品 source 差異。
- **coverage 10**：R2 的 10 延續；本輪沒有新行為，不需新測試。

**真 10/10/10，可排隊**；前提是主責補上「結論」那兩件收據，並由主責跑 final static 與 required CI（我未跑，也不代替）。主責收據 targeted-final5（329 pass）、failed-files-rerun（8 檔 537 pass）、tap-tests-final（25 pass）、browser-final2（兩 persona 375px）我只讀未重跑；browser-final2 在 E 修法之前，但 E 只動註解位置，不影響執行期行為。
````

## R2 反例與修正（Claude Code 原文）

Original SHA256: 395f19922dd516d1bb22cf4fcd9dff6ecef526d78879d868d91a2dd17eb0a06d

````text
# #1060 D3 窄審 R2 — Claude Code（Anthropic）

- reviewer：Claude Code（claude-opus-5-5）；implementer：Codex（OpenAI）。本檔是 R2 原文，不代簽 R1（R1 未交正式報告）。
- methodology=static-diff+targeted-runtime
- cwd `/home/chenkuichen/app/test.worktrees/fix-1060`；base `092d16d316755c5f3df026ea51e0eb47f5f079fb`；host jcv-code-dev；shared-context revision 84 PASS。
- 未改產品、未 commit/push/merge、未讀 .env*/token/P2 data、未碰 VM、未再派工；未跑全套 static/vitest、未跑 raw-number ratchet、未宣稱 CI 或正式機。

## 結論（先講）

**目前不可排隊。** 三分：correctness 10／regression-safety 9／coverage 10。

- 審查途中我的重現測出 A、B 兩個真缺陷；主責同步修了，修 A 時又出一個回歸 D；D 也已修好。三者在最終 bytes 上我重跑驗證都對了。
- 還剩兩件會擋排隊：
  1. **E（regression-safety −1）**：`src/components/holdings/HoldingsPanel.jsx:1-6` 新 import 插在 `// @ts-check` 前面，TypeScript 只認檔案最前面的 pragma，所以這個檔的型別檢查開關被關掉了。最小修法：把 `import { confirmedMetricField, holdingTypeBreakdown, metricBookMatches } …` 整塊移到 `// @ts-check` 那行下面。
  2. **退場 subject 過期**：A/B/D 改了 subject 內 3 個檔，六筆退場的 subjectManifestHash 已不是現行 bytes，所以逐筆 REJECT（只因過期，實質理由成立，見最後一節）。E 修完後重產 subject，再送一次跨模型簽字。

## 審查對象（最終 bytes，run3 期間未變）

`.tmp/fix-1060/claude-r2-repro/run3-source-sha.txt`：

```
654ad1419a1f26004a3f38ae9ad42eb63a8fffeb83739a1c3b273ea0f5ccca05  src/components/overview/DashboardHeroMetrics.jsx
00ccd3bbab33d8c037ce267e47b005cae773d9ba07fd6bf83f45e932415ef2f9  src/components/overview/DashboardPanel.jsx
90bbf6d66c3260ba5d36812e508c31b9d627267ee53ff0494e9dbe8a2ea2aa8e  src/lib/dashboardMetricMeaning.js
e1a324c7ba8e006311970e3e4a25d5bc577c452190648be9247441cc483178ee  src/components/holdings/HoldingsPanel.jsx
00d51ad08dc35d38b732550254b7b48f7682d562957d60cad47c6a0663e60fc5  src/hooks/usePortfolioPanelsContextComposer.js
3021ea37cca3e4cef1d7c37295d4cdcbb9201e6a145e3028ad0287923d221c01  src/hooks/usePortfolioDerivedData.js
eaab50199b9de91ccc7455904fa1f0a6e94033815bdbc7ac4fb157ca80ca868c  tests/components/dashboardMetricMeaning.test.jsx
```

DashboardPanel.jsx 在我審查期間被主責改了兩次（A/B 修法、D 修法）；本報告的判定以 run3 那份 sha 為準。之後若再改任何 subject 檔，本報告對那些行的判定不自動延續。

## 檢查範圍

- 契約原文：DASHBOARD LOCK 契約 6（共同前提 1–6、四張表逐列、期間附註、時間、selector）、契約 7（詞幹＋九列表＋界線）、HOLDINGS LOCK 契約 8（計數集合、分類、格式、單一類別、樣式、selector）；盤後 R1–R6。
- 原始碼：`src/lib/dashboardMetricMeaning.js` 全檔；`src/components/overview/DashboardHeroMetrics.jsx` 全檔；DashboardPanel／HoldingsPanel／useAppRuntime／useAppRuntimeWorkflows／usePortfolioDerivedData／usePortfolioPanelsContextComposer 的 git diff；相依讀取 `dailyReportRuntimeSelection.js`、`dashboardWeeklyHitRate.js`、`holdings.js` normalizer、`holdingsGlanceMetrics.js`、`instrumentTypes.js`、`usePortfolioReadingsRuntime.js` 的 edit/settle 路徑、`useMarketData.js` 的 cache 日期政策。
- runtime：只跑一支自寫檔 `.tmp/fix-1060/claude-r2-repro/tests/d3-r2-repro.test.jsx`（scratch config，不進 repo），三次：run1＝A/B 修法前、run2＝A/B 修後 D 回歸、run3＝最終。兩 persona（`me`／`9990`）都跑。觀察在 `observed.txt`（run3 另存 `observed-run3.txt`）。
- 另讀主責收據：targeted-final4.log（8 failed，即 D）、targeted-final5.log（329 passed）、pi-c-boundary.md。
- 額外 tsc 實驗（scratchpad，非 repo）：import 在 pragma 前 → 型別錯誤不報（exit 0）；pragma 在前 → 報 TS2339（exit 2）。

## 逐條回應初判

初判「F1/F2/F3/F5 已履約、F4 已縮回」：**F1/F2/F3/F5/F4 本身採納**，但初判漏了 A、B（已修）與 E（未修）。

| # | 我的發現 | 證據 | 現況 |
|---|---|---|---|
| A | 歷史紀錄（analysisHistory）讀取中／失敗、行情不全時，今日損益小字印「沒有數字，不代表沒有變動」，等於宣稱 walk-back 已完成；契約 6 第一列要「目前無法確認這格的數字，先別據此判斷。」composer 已算出 `dashboardDailyOutcome.status`，但沒有任何 consumer 讀它。 | run1：`history=loading … today= — / 沒有數字，不代表沒有變動` | **已修**：`DashboardHeroMetrics.jsx:13,74` 改看 `todayPnlReadConfirmed`；run3 兩 persona 都印第一列 |
| B | 「qty 字串混入」：日報路徑 `summarizeHoldingsGlance(holdings…)` 吃正規化後的整本，raw `qty:'2'` 被轉成 2 算進今日損益，持倉總值卻排除它。 | run1：`today= +$105 … total= 30` | **已修**：`DashboardPanel.jsx:1854` 改吃 `metricHoldings`；run3 `today= +$5 … total= 30` |
| D | A 的第一版修法把持倉讀取中／失敗也當成已確認（`!dashboardMetricRead ? true` 且沒有接持倉閘），回到第二列；這是相對 base 的回歸。 | run2：`holdings=loading history=confirmed … today= — / 沒有數字，不代表沒有變動`；主責 targeted-final4.log 8 failed | **已修**：`DashboardPanel.jsx:1942` `dailyReadConfirmed = holdingsReadConfirmed && (…)`，傳入點 `:1980`、`:2015`；run3 印第一列；targeted-final5.log 329 passed（主責收據，我未重跑該 7 檔） |
| C | 沒有代碼的 raw 列（qty>0）：持倉清單看不到（`holdings.js:196-197` 丟列），分類卻印「股票 2」、首頁印「1 檔未計價」。 | run1/run3：`displayedRows=1 breakdown= 股票 2`、`total= 40 / 1 檔未計價` | **我讓步**：採納 Pi（pi-c-boundary.md）原話「前提 3 … 未明定 code 必填」「保留 raw 缺價曝險有契約依據」。三格集合一致、沒有把未知曝險消掉；清單丟列是既有 normalizer 的事，另案追，不算本 PR 缺陷 |
| E | `HoldingsPanel.jsx` 的 `// @ts-check` 被擠到第 6 行。 | tsc 實驗如上 | **未修**（見結論） |

逐項回應 brief 點名的四類：

- **資料版本／期間錯配**：holdings 選取帶 requestId/dataVersion，`metricReadMatches` 逐欄比對；日報走 `confirmedMetricField` 的 analysisHistory 選取；命中率 details 帶自己的版本與 `resolvedTradingDay`。F2「新完整行情勝過舊完整日報」以 `normalizedHoldingsResolvedTradingDay >= quoteMetricDay` 決定，兩邊都經 `toMarketDateString`，字串比較成立；同日日報優先，較舊行情不會蓋掉較新日報。`dashboardMetricRead.resolvedTradingDay` 先取 cache 再取 sync，與 `useMarketData.js` 註解的讀取政策一致。**沒有找到剩餘錯配。**
- **qty 字串混入**：持倉總值、未計價數、分類、行情今日損益、待處理計數、風險行、日報今日損益（B 修後）都走同一個 raw 有效集合。**已無混入。**
- **合法分類被藏掉**：R1 的缺成本、成本是數字字串、代碼前後有空白三例都有測試；`metricBookMatches` 比 normalize 後的 code/qty/cost，兩邊同一個 normalizer，沒有 NaN 不等的情形。讀取中／失敗／零持倉不印，符合契約 8。**沒有找到被藏的合法分類。**
- **提醒說錯排除範圍**：提醒行的覆蓋數取 `heroDailyCoverage`（行情路徑＝有效集合）；已知部分→「有部位未計入…」、不可核對→「先別把不完整…」；兩句都沒提目標價。**符合契約 7 字面。** 附帶觀察（不扣分）：行情只到一部分時，大字顯示的是累積損益，提醒句的「這個損益讀數」指的是沒有顯示出來的單日讀數；契約字面允許，日後要改需改 LOCK。

其他已核對：四張表每一列與程式分支逐列對過；退役文案 9 句在 `src` 全部 0 筆；移除的 5 筆 no-promise 例外，原句在 `DashboardPanel.jsx` 都已 0 筆；契約 8 樣式 11px／`C.textMute` 帶 `-- ticket=D3 reason=…`；分類同數量用 code point 排序（含 BMP 外字元測試）；tap inventory 新增一筆 `dashboard-recent-hit-details-toggle`（44px），finite-flow baseline 只刪不增（242→239）。

## 三分（只評 run3 那份 bytes）

- **correctness 10**：A/B/D 修後，四張表、契約 7 九列、契約 8 各規則都對得上；C 依契約原文讓步。
- **regression-safety 9**：扣在 E。其餘：D 修法沒有放寬 8 條舊斷言；舊承諾句與其例外一起拿掉，不是加白名單。
- **coverage 10**：A/B/C 兩 persona 都有新測試；D 由 dashboardReadings 自然入口測試抓到（final4 紅、final5 綠）。A/B 的新測試輸入與我 run1 相同，run1 在修法前的 bytes 上印出舊錯值，所以這些測試對修法前的版本會紅，有牙齒。限制：主責的 mutations-final3 早於 A/B/D，沒有對新分支重跑突變；我用 run1/run3 前後對照補這一塊。

不是 10/10/10，所以**不可排隊**。E 修完、subject 重產後，請送 R3 窄審，我只看 E 那幾行與新 hash。

## 六筆 code-deleted 退場（逐筆簽字）

核對方法：`node .tmp/fix-1060/claude-r1-repro/check-subject-drift.mjs`（唯讀，用 repo 的 `hash` 重算），結果存 `claude-r2-repro/subject-drift-final.txt`。

- 每筆 event 的 `hash(subjectManifest)` 都等於 `retirement-subjects.json` 的值（storedMatchesEvent=true），六筆共用同一份 165 檔清單。
- **但現行 bytes 已漂移 3 檔**：`src/components/overview/DashboardHeroMetrics.jsx`、`src/components/overview/DashboardPanel.jsx`、`tests/components/dashboardMetricMeaning.test.jsx`（A/B/D 修法造成）。所以下列 hash 綁的是舊版本。
- 實質核對（成立）：凍結 census `config/raw-number-c-census.json` 與 base 相同；六個 unit 都是 `DashboardPanel.jsx` 裡 `buildWeeklyHitRateHelper` 的 `Number(...)`，逐一對上 base diff 刪掉的六行；現行 `src`／`tests` 已無 `buildWeeklyHitRateHelper`；接替的 `recentHitMeaning` 用 `Number.isInteger(x) && x >= 0` 與 `Number.isFinite(rate)`，缺值或非法不再當 0，不新增 `Number(` 轉型；`assessmentHits` 不再使用，因為契約 6 禁止小字說算法。這不是 #941 結案。
- 待辦：`reviewRefs` 指向的 `docs/reviews/2026-10-24-d3-raw-number-retirements.md` 目前不存在（`docs/reviews/` 目錄也不存在），`cross_model_review` 仍為 null。

| censusId | subjectManifestHash | 判定原文 |
|---|---|---|
| 438efe5da82e136d5c7032bbd1bce704d8749bf65faaf4606ce101055f738f19 | 937889f4afa42aebdb057967d3ba508772c4690b00de6f5ad4f05bb491e7bd4c | REJECT：subject 已過期（DashboardHeroMetrics.jsx、DashboardPanel.jsx、dashboardMetricMeaning.test.jsx bytes 與 manifest 不符）。實質退場理由成立（`Number(details.fallbackCount) || 0` 隨函式刪除）；重產後對新 hash 重簽。 |
| 5804c4be222a2d2e64f0d36d72a61b9ca49319077b5d73021a3e2fdde33f3582 | 334ce5243bca7f7e959f7970753af30c86632f1e7bbba08c8efc3455e5ae7a67 | REJECT：subject 已過期（同上三檔）。實質退場理由成立（`Number(details.scoredEntries) || fallbackCount` 隨函式刪除）；重產後對新 hash 重簽。 |
| 711455cf3af836024615226a29146b3c9e65f14bc2ff8118cdc24aeff2e34de0 | 04b4663c8a9206f453cc27e8e1db75bc3746130092d8ea949bc4d3cf9f629b16 | REJECT：subject 已過期（同上三檔）。實質退場理由成立（`Number(details.assessmentHits)` 隨函式刪除）；重產後對新 hash 重簽。 |
| cf480c27fc465d936caaa3579320927cc8f09e4e5023136d7836c5c5d60456a0 | 0089364ae9b3e2f15660337d7e317817cc48c0a657e6b9168bc06704f74ccc9b | REJECT：subject 已過期（同上三檔）。實質退場理由成立（`Number(details?.scoredEntries) || 0` 隨函式刪除）；重產後對新 hash 重簽。 |
| d447b928d86ca8da2e78763531ad7488fe3b20ec02b10bc68ed753fb12fdd5ca | e03431328d2abbf0d2a4435c737f6920d47c60254f3a11726fb171fe8028d4df | REJECT：subject 已過期（同上三檔）。實質退場理由成立（`Number(details.assessmentTotal)` 隨函式刪除）；重產後對新 hash 重簽。 |
| fae265ee79f7bda6060e8d9425cd51a1c5dc7807d064e6312a76fc269bc284c7 | 8e5ed304a20e9072f3ddeda91e6a44c699592e0ef5dedd371272769768b5d760 | REJECT：subject 已過期（同上三檔）。實質退場理由成立（`Number(details?.consideredEntries) || 0` 隨函式刪除）；重產後對新 hash 重簽。 |

沒有任何一筆 ACCEPT。ACCEPT 不能預先簽給還沒產生的 hash；E 修完、subject 重產後請把六個新 hash 送 R3，我逐筆重簽。
````
