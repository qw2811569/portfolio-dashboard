# #1529 main 整合：Claude 原文與 Codex 回應

## Claude R1 原文（逐字保留）

```text
# #1529 從 main 重建整合 · Claude R1 窄審原文

- Reviewer：Claude Code，實際模型 `claude-opus-5-5`（Opus 5.5，1M context）。Implementer：Codex GPT。
- 時間：2026-10-27(Tue) 00:40 +0800；host `jcv-code-dev`（開發機）；shared-context revision 94 check PASS；未碰 VM／正式／queue-head／merge-backlog；未讀 `.env*`／token／P2 data。
- 執行根：`/home/chenkuichen/app/test.worktrees/prefix-1529`；HEAD＝base `eff70589a863319599aafefc88174390d2a34c7c`；old＝`a3591662d8bee7b2bf3501236d2e73a0397beb90`。
- 候選＝`git diff base`（14 個 tracked 檔）＋2 個 untracked（`tests/design-fidelity/watchlist.test.jsx`、`tests/e2e/watchlistInstrumentType.spec.mjs`）。審查時 `config/raw-number-ratchet-dispositions.json` sha256＝`f0564cba67a170fad677f4cc0392c04af1b1a9573156d976441e237515619b55`。我所有腳本跑前跑後都比過候選 bytes 與 `git status`，沒有改動。

## 結論

**ACCEPT**。correctness 10／regression-safety 10／coverage 10。

這個 ACCEPT 只簽下面表格的三個 exact `subjectManifestHash`，以及本輪候選內容。full `verify:local:static` 和 exact-head CI 我沒跑，也不能跑：簽字還沒綁之前，raw gate 依設計一定是 FAIL。這兩項由「綁定後硬條件」和 `pr:merge` 的 exact-head gate 負責，不算在我的分數裡。

| censusId | eventId | subjectManifestHash | 裁決 |
|---|---|---|---|
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `a0e9d3037a254a3a87926c41a9bc6b1dfe87fcae6ecd1abc8af63ce4d3160d7d` | `aadc3c92c0c2592aad620ef8285ba9797fafe1c2e64e588a8ce9bb30f71749af` | ACCEPT |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `b398bd86ad168ecf505bd6fc1c2d137fc404179027203a8e8847755472fff1b9` | `ad325054998828ac0f524b13841b7acccbde4a4590ef9af07662ad746fae56cf` | ACCEPT |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `036a0c769f9fea682d98cdb696fb45eb7f4996e9cc77746f97b307e9923ef516` | `483a6ddbc081b6bbb442d2de135cfc88f04eeb5e85b6faaeca897f0d8ec48197` | ACCEPT |

這三個 hash 是我從 dispositions 現檔獨立算出來的，再跟 `.tmp/prefix-1529/new-subjects.json` 逐筆比對，三筆都相同。

## 方法標記與獨立收據（都在 `.tmp/prefix-1529/`）

| 方法 | 做了什麼 | 收據（sha256 前 12 碼） |
|---|---|---|
| static-diff | 逐檔讀 diff、LOCK 契約 2、§1c、gate 原始碼 | 本文 |
| consumer-native（我自己跑） | 唯讀腳本 `claude-independent-rerun.mjs`：checker 同款 universe、雙向反事實、runtime closure、三筆 `runConsumerWitness`（head 與 base 各跑一次）、`subjectFresh`、oracle、findingHash | `claude-independent-rerun.json` 432cccf6c248；`claude-rerun-{9d2aaf63,a2586c95,b11eb37e}.json` |
| exhaustive | `toNullableNumber(s)` 對比 `Number(s)`，`s` 窮舉所有符合 `^\d{1,4}$` 的字串 | `claude-equivalence.json` 0118487018b0 |
| gate-native 端到端（我自己跑） | 在 scratchpad 開一個 shared clone，套上候選、模擬綁定 → 跑 `--update` → local check 與 `CI=1` check，外加兩個負向對照 | `claude-e2e-bind-sim.log` 9ece92bd3f12 |
| static 子集（我自己跑，static-slot） | 20 項與 delta 相關的 verify:local:static 步驟，另跑 finite-flow ratchet、eslint、prettier | `claude-delta-static.log` f4c5992217b2；`claude-finite-flow.log` c576d3578534 |
| package | 用自己的 python 驗證，偵測重複 key | `claude-package-proof.json` 24518d7946c0 |
| targeted、loopback-browser（主責跑，我只讀 log） | `targeted.log`：exit 0，4 files／154 passed，00:22:28 開跑。`browser.log`：exit 0，375px 與 1280px 2 passed。候選最後一次寫入在 00:21:43，兩者都在之後才跑 | 主責檔 |
| **未驗** | full `verify:local:static`、GitHub CI、production build | — |

## 逐點回應 Codex 原文

**1.**「功能/測試10檔逐byte同 a3591662d；UI遵 WATCHLIST LOCK契約2，未改LOCK。」
**採納。** 8 個 tracked 檔 `git diff a3591662d` 為空；2 個 untracked 檔 sha256 與 old 相同；WATCHLIST LOCK、NAV LOCK、§1c 決議都不在候選 diff 裡。LOCK 契約 2 的 oracle 逐項對到測試：
- (1) 六個選項、DOM 順序、label、初值 `''`、與「名稱」同 style：`tests/design-fidelity/watchlist.test.jsx` 「places exactly six native options…」。
- (2) 預選 `指數`／`' 權証 '`→`權證`，`undefined`／`不明`／`index`／`['指數']`／`true` 一律 `''`：「saves an untouched legacy declaration」的 it.each 七組。
- (3)(a)–(f) 用真的 `useWatchlistActions`、`normalizeWatchlist`、`projectWatchlistQuote` 存入、讀回、重開：add／legacy／clear／collision 四組，靠 `expectType` 驗 stored、projected、重開預選三處。
- (4) 搜尋，含陽性對照：「keeps search…」。
- (5) `WatchlistRow` 與 `WatchlistFocus` 的完整 textContent 相同：同上。
- (6) 375px 與 desktop 真瀏覽器：主責 `browser.log` 2 passed。

實作對到 §1c 第 10–12 點：
- `src/lib/watchlistUtils.js:9-12`：封閉集合，`權証` 正規化成 `權證`，非字串一律回 `''`。
- `src/lib/watchlistUtils.js:79`：不合法就不寫 key。
- `src/hooks/useWatchlistActions.js:38` 寫入後，在 `:57` 經 `normalizeWatchlist` 收斂，所以 `未指定` 存檔時不會留下 `type` 欄位。
- `src/lib/weeklyExportViewModel.js:96-97`：先判斷類型再看快照。行情列一律印「不適用」；非行情列有手動參考價時保留手動參考價。
- `isSkippedClosePriceInstrumentType('')` 回 false（`src/lib/instrumentTypes.js:36-37,111-118`），所以未宣告的列輸出逐字不變。

另外查過 `upsertWatchlist` 的呼叫者：只有 `WatchlistPanel.jsx:74` 這條路，傳的是完整 form。`holdingsStore.js:56` 同名 action 沒有任何呼叫者。所以不存在「其他入口帶不完整 draft，把使用者宣告的 type 洗掉」的路徑。

**2.**「package從eff70589a重建，main117入口完整+1，逐object無重key。」
**採納。** 我自己驗：重複 key＝0；除了 `scripts` 以外的 key 全部等於 main；新增 script 只有 `check:watchlist-instrument-type`，內容與 old 相同；`verify:local:static` 從 117 節變 118 節，拿掉新節後與 main 完全相同；插入位置（`check:weekly-export-cumulative-labels` 之後、`check:weekly-export-ranking` 之前）與 old 相同；這支 script 指到的 4 個測試檔都存在。

**3.**「衝突隔離重現，GitHub舊CI僅cancelled無assertion；raw gate在不帶舊baseline的線性套用樹仍重現3組BLOCKED。」
**採納，但有限定。**
- `merge-tree-conflicts.log` exit 1，衝突只在 `package.json` 與 tap inventory。
- `raw-update.log` 與原 queue log 第 37–50 行同型：3 組 `UNOBSERVABLE_ON_NULL`＋`STALE_EVIDENCE(resolution-map)` BLOCKED。
- 「舊 CI 是 cancelled」這點我只讀了 `github-old-run.log`（`log not found`），沒有自己重查 GitHub，這點標為「讀收據」。

**4.**「resolution-proof.json：main三subjectFresh=true且全部bound檔案不變；map只加WatchlistEditor和watchlistPanelHelpers→watchlistUtils兩條，沒有移除。tests不在預設src掃描，所以不是新增fidelity測試致map變。」
**採納，並補強**（這也回應 brief 的反駁 prompt）：
- **checker 同款 universe**：照 `scripts/check-raw-number-ratchet.mjs:124-128` 的 base∪head `extra` 兩段掃描來算。base map＝`f30bc11b…`，head map＝`d5ca307c…`，與 Codex 的 plain `universe(hr)` 結果完全相同（`plainEqualsCheckerStyle: true`）。Codex 的 `resolution-proof.mjs` 沒有帶 `extra`，跟 checker 的算法不同。這次結果剛好相同，所以不影響結論；但以後的 proof 應該直接用 checker 同款算法。
- **雙向反事實**：
  - base＋只換這兩個 importer 檔＝`d5ca307c…`，正好等於 head。所以這兩條 import 是「足夠」的原因。
  - head 把這兩個檔換回 base 版＝`f30bc11b…`，正好等於 base。所以這兩條 import 也是「必要」的原因。
  - 其他 3 個 src 改動（`useWatchlistActions.js`、`watchlistUtils.js`、`weeklyExportViewModel.js`）對 map 是零影響。`weeklyExportViewModel.js` 只是在同一個 specifier 多加一個 named import，map 的 entry 是 `{file, specifier, target}`，所以不變。
- **tests 進不了 universe**：`reader().files()` 只列 `src/`（`scripts/lib/raw-number-source.mjs:140,148-149,173`）；queue 只從這份清單和它們的 import 擴張（`:248,258,282`），src 沒有任何檔 import tests。實測 head universe 裡 `tests/*`＝`[]`，base 與 head 都是 461 檔。
- **runtime closure 不變**：`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、consumer module 這 4 檔，在 base 與 head 的 sha256 完全相同。
- 「全部 bound 檔案不變」這句只在 fixture 重生**之前**成立。現在對 main 的 prior event 跑 `subjectFresh`，結果是 `[as-of-<id>.json, resolution-map]`：fixture 是本輪合法重生的，map 是上面那兩條 import 造成的。兩者都在預期內。

**5.**「consumer重新跑出的三份收據仍UNOBSERVABLE_ON_NULL，不是M3_KILLED；現有11cases獨立expected，regex/date validation使NULL輸入不進3個nullable operand。」
**結論採納，機制描述修正。**
- 我自己重跑：三筆 `rerunHeadStatus=UNOBSERVABLE_ON_NULL`，killed＝0，兩邊 exit 都是 0，11 個 case 全部 `difference:false`；4 個 NULL_ZERO case 兩邊 probe 數都是 0。重跑結果與 commit 進來的收據 JSON 完全相等（`rerunHeadEqualsCommittedReceipt: true`），`mutantHash` 也相等。所以收據是真的重跑產物，不是手改的。
- base 樹上重跑結果同樣是 UNOBSERVABLE，boundaries 與 head 完全相同。
- 11 個 case 的 expected 是我按曆法自己手寫的（2024 閏年 2/29 合法、2026-02-29 不合法、月或日為 0 不合法），然後才跟收據的 manifest 比對，結果相同。
- **機制更正**：NULL_ZERO 輸入不是被 regex 擋掉的。`null`、`false` 經 `String(value || '')` 變成 `''`，`' '` trim 後也是 `''`，三者都在 `src/lib/asOfPresentation.js:46-47` 的 `if (!raw) return null` 就先返回了。regex（`:49-52`）的作用是另一件事：保證 3 個 operand（`:54-56`）一定是 `\d{1,4}` 的數字字串。
- **窮舉證明**：這個值域共 11,110 個字串，`toNullableNumber(s)` 與 `Number(s)` 用 `Object.is` 比較，差異 0。換句話說，`toNullableNumber(...)` 換成 `Number(...)` 這個 mutant，在所有走得到的輸入上都跟原式一樣，屬於「等價 mutant」。不是測試寫得不夠所以殺不死，而是根本不可能有 consumer 殺得死它。所以 UNOBSERVABLE 是誠實的結果，override 合理。
- 既有 override 的 rationale 寫「Regex rejects NULL_ZERO inputs before numeric captures」，把功勞歸給 regex，歸因不精確，但結論正確。我**不要求**改它：rationale 不受機器綁定（`check-raw-number-ratchet.mjs:566-575` 只檢查它不是空字串），保持逐字照抄才能證明 override 沒有被擴張。精確機制記在這份原文裡，主責會把它複製成 evidenceRef。

**6.**「不得聲稱CI=1會獨立重跑UNOBSERVABLE consumer（verifyWitnessReceipt只接受M3_KILLED）。」
**採納。**
- 重跑只發生在 `verifyWitnessReceipt(...)` 為 true 的分支裡（`scripts/check-raw-number-ratchet.mjs:485-501`），而 `verifyWitnessReceipt` 要求 `status === 'M3_KILLED'`（`scripts/lib/raw-number-witness.mjs:248-254`）。所以 UNOBSERVABLE 的收據在 CI 裡永遠不會重跑，直接落到 `:505` 產生 finding，再靠 override 接受。
- 端到端模擬 step4 的 `CI=1` 也是 `REVIEW_ACCEPTED rc=0`，跟 local 結果相同。也就是說，CI 綠燈不代表 consumer 被重跑過；本輪唯一的動態 witness 是上面第 5 點我自己的重跑。

**7.**「三新revalidate精確沿用main prior.override（code/findingHash/positions/rationale），不擴張容許；原events/helperEntries/policy全部值保留；等Claude真原文對exact subject簽署才由主責綁cross_model_review。」
**採納。**
- 前 15 筆 events 與 main 完全相同（逐筆 JSON 相等）。`version`、`policyVersion`、`live`、`helperEntries`、`proposals` 也全部相等。文字 diff 只有新增、沒有刪除。
- 新的三筆：`priorEvent` 都是 main 上該 unit 的最後一筆；`kind`、`fromEvidenceHash`、`contractRefs`、`witnessRefs`、`targetRefs`、`override` 都跟 prior 相同；subject 的檔案集合也跟 prior 相同，hash 變的只有該 unit 的 fixture。
- 我照 checker 的公式（`:549-575`）獨立重算 `{code, positions}` 的 findingHash，三筆都對上 override；positions 也完全相同；`subjectFresh=[]`；oracle 與事件記錄一致，base 與 head 的 oracle 也相同；checker 要求的 `requiredFiles` 一個不缺、也沒有多。
- **負向對照有效（gate-native）**：step5 拿掉一筆綁定，那個 unit 變成 `UNOBSERVABLE_ON_NULL BLOCKED`＋`REVIEW_REQUIRED BLOCKED`，rc=1。step6 把 override span 往外擴 1，那個 unit 變成 BLOCKED，rc=1。

**8.**「想被反駁：source import map這種全域依賴是否讓簽字只屬這棵樹而不能承諾後續FIFO main？我的判斷是會；應揭露風險，不放寬gate。」
**同意，並補一個具體的並行衝突。**
- `subjectManifest.resolutionHash` 是整張 src import map 的 hash（`scripts/lib/raw-number-state.mjs:351-352`），而我簽的 `subjectManifestHash` 包含它。只要 #1529 合併前 main 上任何一條 src import 邊有增減，這三筆就會重新變 stale。
- 這時 `historical` 路徑救不回來，因為它要求 `local` 裡只有 `STALE_EVIDENCE`（`check-raw-number-ratchet.mjs:580-587`），而這三筆還會帶著 `UNOBSERVABLE_ON_NULL`。結果就是 BLOCKED。這是 fail-closed，安全上沒有問題，代價只是要重審。
- **具體並行衝突**：我在 process list 看到並行的 #1550 brief，並唯讀核對了 `prefix-1550` 的 dispositions：它也對同樣這三個 censusId 各加一筆 revalidate（resolutionHash `cfb01cd6…`）。兩支 PR 不能都直接沿用自己的簽字：誰先合，另一支就必須從新的 main 重建，三筆重新跑 revalidate，再讓 Claude 重簽。請主責在 queue 順序上處理這件事，不要用 union 解衝突後沿用舊簽字。
- 要讓 freshness 只依賴 closure 範圍內的 resolution entries，是改 gate 本身，需要另開 issue、另走跨模型審查，**不得**在本 PR 裡放寬。

**9.**「另請挑戰本輪原樣carry10檔是否漏main新增consumer交互。」
**查過，沒有漏。**
- old base `092d16d31` 到 `eff70589a` 之間，main 有 9 個 commit、18 個 src/api 檔，沒有任何 watchlist、weeklyExport、instrumentTypes 的檔。
- 兩個共用 consumer（`useAppRuntimeCoreLifecycle.js`、`usePortfolioDerivedData.js`）的 main 改動裡沒有任何 watchlist 相關行。
- #1518／#1519 的 stored-null 拒絕不受影響，因為 `type` 從不寫成 null：不合法時整個 key 都不寫。
- 新增的 `watchlistPanelHelpers → watchlistUtils` 邊沒有造成新的模組循環。`watchlistUtils → datetime → constants → watchlistUtils` 這個循環 main 本來就有，而且 `constants.js:187` 是在 arrow function 裡延遲呼叫。新常數 `WATCHLIST_INSTRUMENT_TYPES` 只在函式被呼叫時才讀到，與原本就有的 `DECIMAL_NUMBER_STRING` 同一種模式。主責的真瀏覽器載入了完整模組圖，2 passed。
- 主責跑的 browser spec 也涵蓋 weekly 下載和備份 round trip。

**10.**「目前targeted/browser仍排slot；正式static/CI尚未驗，不能用舊PR的綠當本輪綠。」
**採納，並更新現況。**
- targeted 現在 exit 0（154 passed）；browser 現在 exit 0（2 passed）。兩者都在候選最後一次寫入之後才跑。
- 我另外跑的 20 項 static 子集全部 rc=0：header-price-sync、fidelity-skips、dead-invocations、structure-guards（436 passed）、unreachable-src、weekly-labels、weekly-model（96 passed）、append-only-prettier、workflow-readme、ci-step-budgets、critical-checkjs、no-raw-error-ui、locale、freshness-copy、no-promise-copy、runtime-entry、fast-refresh、e2e-evidence、lint、typecheck。
- 另外：finite-flow `PASS flows=241/99`，不需要更新它的 baseline；`prettier --check` 全部符合；eslint 0 error，2 個 warning 在 base 本來就有，只是行號被新程式碼推後 18 行。
- full static 和 CI 仍未驗，我沒有用舊 PR 的綠燈充當本輪結果。

## 候選目前還缺的東西（不是缺陷，是綁定後才能做的必要步驟）

`config/raw-number-ratchet-baseline.json` 還沒更新。原因是 5 個 src 檔改了內容，baseline 記錄的 `fileCoverage[].sourceHash` 已經過時，所以 checker 會報 `STALE_BASELINE`。brief 說「baseline 重生」，實際上候選只重生了 tap inventory。這一步現在做不了：簽字綁定前 `REVIEW_REQUIRED` 還在擋，`--update` 這時拒絕寫 baseline（`check-raw-number-ratchet.mjs:685-723`，只有 `STALE_BASELINE` 算 soft，可以忽略）。

模擬結果顯示綁定後可以完成：`--update` rc=0，baseline 只改 5 行，就是 `WatchlistEditor.jsx`、`useWatchlistActions.js`、`watchlistPanelHelpers.js`、`watchlistUtils.js`、`weeklyExportViewModel.js` 的 sourceHash。這 5 個值與 old PR `a3591662d` 的 baseline 完全相同；`entries` 和其他欄位與 main 完全相同，代表 debt 沒有增加。之後 local 與 `CI=1` check 都是 `REVIEW_ACCEPTED rc=0`。

## 綁定後硬條件（給主責；任一步不符就停，我的簽字作廢）

1. 把本文原文複製到 `docs/reviews/2026-10-27-prefix-1529-ratchet-revalidation.md`。這正是三筆 event 的 `reviewRefs` 指向的路徑。
2. 三筆 event 各寫入 `cross_model_review={"reviewerModel":"claude-opus-5-5","implementerModel":"Codex GPT","subjectManifestHash":<上表>,"verdict":"ACCEPT","evidenceRef":"docs/reviews/2026-10-27-prefix-1529-ratchet-revalidation.md"}`。除此之外不得動 `subjectManifest`、`override` 或 fixture 的任何 byte。
3. 跑 `node scripts/check-raw-number-ratchet.mjs --update --base eff70589a863319599aafefc88174390d2a34c7c`。baseline 的 diff 必須正好是上面那 5 行 sourceHash，而且等於 old PR 的值；多出任何其他差異就停。
4. 對 dispositions 和 baseline 跑 prettier，然後重跑 local check 與 `CI=1` check，兩者都必須是 `REVIEW_ACCEPTED`。
5. 跑 full `verify:local:static`，再經 `npm run pr:create` 與 `npm run pr:merge` 走 exact-head CI。
6. 如果 main 在合併前前進了，而且動到任何 src import 邊（例如 #1550 先合），這份簽字自動失效：要重建、重跑 revalidate、重審，不得沿用。

## 評分

- correctness **10**：功能逐條符合 LOCK 契約 2 和 §1c 第 10–13 點；三筆 override 是等價 mutant，已窮舉證明；subject 新鮮度、oracle、findingHash 都經獨立重算，並由 gate-native 端到端模擬驗證。
- regression-safety **10**：main 的 package、15 筆 events 和 policy 全部保留；map 只多兩條邊，且雙向反事實證明了這點；runtime closure 不變；沒有遺漏 main 新增 consumer 的交互；static 子集 20 項、finite-flow、lint、typecheck 都通過；兩個負向對照都正確地擋下。
- coverage **10**：LOCK oracle (1)–(6) 都有對應測試；§1c 用 type × priceSource × 價格 × 快照四個維度的矩陣測，另驗股票、ETF、未宣告、非法值輸出逐字不變；persistence 邊界有測；witness 的 11 個 case 有獨立 expected，再加上值域窮舉。
- 不在分數內：full static、CI、production build。這三項由綁定後硬條件第 5 步和 `pr:merge` 負責。

```

## Codex 對原文的回應

- 採納第 4 點：本輪 plain universe 與 checker 的 base∪head extra 算法結果相同，由 Claude 的雙向反事實補證；不將 plain 算法泛用成永遠等價。全部 bound bytes 不變指 fixture 重生之前；重生之後預期三個 receipt bytes 和全域 map 改變。
- 採納第 5 點的機制更正：NULL_ZERO 先在 `String(value || '').trim()` 與 `if (!raw)` 返回，regex 另外確保可達 operand 是數字字串。原 override rationale 保留，精確機制以本輪審查記錄為準。
- 駁回「綁定後硬條件」第 5 點的 `pr:merge` 動作：本人本輪明確要求不 merge，該要求優先。本輪只跑完整 static、prepush、`pr:create` 與唯讀 exact-head required checks；不啟 merge/queue。
- 駁回第 5 點把現檔稱作「commit 進來的收據」及 JSON 欄名 `rerunHeadEqualsCommittedReceipt` 所暗示的 commit 證明：Claude 審查時 HEAD 仍是 base，候選尚未 commit。獨立報告只證明當時候選 receipt 的 bytes；commit 後另逐檔比對確認。
- 隔離 clone 的 stub 綁定只證明 gate 正反向行為，不能當本候選真跨模型簽署或 CI witness。本輪候選只綁上表真原文，並另跑原生 local／CI=1／full static。
- 同意簽署只屬本棵 import map；後續 main 改邊就重驗，不藉 union 併接舊簽字、不修改 gate。
