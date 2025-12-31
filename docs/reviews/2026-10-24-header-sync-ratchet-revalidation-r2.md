# #1520 raw-number 三筆 revalidate 窄審 R2（base #1518）

- 審核方：Claude Code（`claude-opus-5-5`，Anthropic 家族）
- 實作方：依 brief 為 Codex（OpenAI 家族）；我從檔案無法鑑別實作者身分，見 §9.1
- 審核時間：2026-10-24(Sat) 18:50 +0800
- methodology：`static-diff+actual-witness-rerun+independent-diff-rerun+isolated-signed-sim`（工作樹 bytes 實算 hash；tool witness 本輪重跑；不經 tool 的隔離差分與 probe 本輪重跑；在 `git clone --shared` 隔離副本模擬簽字後跑真 checker，含 CI=1、五個反證、兩個界線示範）
- 執行根：`/home/chenkuichen/app/test.worktrees/fix-1520-ratchet-r2-20261024`，HEAD＝base `89584ededadc300446eaaec849abc59ed0084430`（#1518），舊 PR head `5f97f2020c035acd942a4f8ce2d3e14745f4c759`（#1534）
- 範圍：只審 `config/raw-number-ratchet-dispositions.json` 第 7–9 筆 `action: "revalidate"` event（censusId `9d2aaf63`／`a2586c95`／`b11eb37e`）與它們的 `UNOBSERVABLE_ON_NULL` override，以及 #1518 新 base 與本 feature 是否可交換。不審 UI、Header、契約 10 其他條款、CI、merge 或部署，也不宣稱它們通過。R1 原件 `docs/reviews/2026-10-24-header-sync-ratchet-revalidation.md` 不改。

## 結論

**ACCEPT（correctness 10／regression-safety 10／coverage 10）**，只對下表三個 subjectManifestHash 有效；override 只限下表的精確 findingHash／positions。

原因一句話：#1518 只改 `api/_lib/hybrid-store.js` 與三個 API 測試，跟本 feature 的 32 個檔沒有交集，也不在 parser 的 runtime closure 裡；三筆 receipt 這輪唯一的實質變化，是全域 `sourceManifest` 裡那一行 `hybrid-store.js` 的 hash（`3209eb60…`→`1a93cfa1…`）與跟著變的 `sourceManifestHash`。產品碼、9 個工具檔、LOCK、consumer 與 R1 簽的版本逐 byte 相同，所以 R1 的等價證明（`asOfPresentation.js:54-56` 只收到 regex 篩過的 ASCII 數字字串，NULL_ZERO 在 `:46-47` 就 `return null`）原樣成立；我本輪把 consumer 重跑、差分重跑、簽字模擬重跑，結果都與 R1 相同。

| censusId                                                           | 本輪 revalidate eventId                                            | priorEvent（R1 revalidate）                                        | **本輪 subjectManifestHash**                                       | UNOBSERVABLE_ON_NULL findingHash                                   | span          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `d51abf698836c6d76dbfb552b050744f73641a4dc1df0a811673519fecfc32ae` | `cda74c9ae0a63010b51718011a3c57c284e9d4aa3304a36177c1a688b2d26461` | `74f77512aadd529492b6527be3bfd3c3a25753d6cef063cc83d1b1a0129e280d` | `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | `[1763,1789]` |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `1648299435d1d5fda427933fa88c1469d2b3f92fdd9fa2fcd276eb532dcc0bb9` | `10adfcc8a4bee2d4d5667d1f4b7331f968cf0bfa98faae6121334f883466d19c` | `828d0faa66ac4e7d068301d6599e377c90e73815a046a48a11d107521b3b8f47` | `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | `[1806,1832]` |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `393627f79b45eead9de2e97633924823591ad36625aeebb8aee5526e567fc31e` | `6dfa67499c9e82cfd7a59cc782b91b271fb6e4ce6316411516b18a5071323d45` | `132666a45b0a9d935466a688ec0bad3d9a4766cc390f659e5280fc7a78447f21` | `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | `[1847,1873]` |

三筆的 positions 都是 `[{"file":"src/lib/asOfPresentation.js","owner":"parseAsOfMonthDay","span":<上表>,"revision":"H","roles":["UNOBSERVABLE_ON_NULL"]}]`，與 R1 revalidate 的 override 逐鍵相同（含 rationale）。R1 的 `95f4488a…`／`8eca21c3…`／`b7378aea…` 不延用到本輪三筆 event；它們只描述 R1 那三筆 event 的 manifest。

| 維度              | 分數 | 依據                                                                                                                                                                                                                            |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | §2 三個 hash 用工具 `hash` 與我自寫 sha256 各算一次、48/48 檔次對工作樹 bytes、`sha256sum -c` 18/18；§3 override 與 checker 在新 base 實際產生的 finding 逐字相同；§4 r／R_H 各 1、retired=3 不是 9；§5 consumer 與差分本輪重跑 |
| regression-safety | 10   | §7 #1518 與 32 檔 0 交集；9 個工具檔、`numericUtils.js`、`package-lock.json`、census 與 `89584eded` 逐 byte 相同；前 6 筆 event 與 5f97f202 完全相同；§6 五個反證全紅；§7 可交換性檢查                                          |
| coverage          | 10   | 四個 NULL_ZERO 案都在 witness；tool 重跑三份 receipt 與工作樹版語意相同、經 prettier 後逐 byte 相同；receipt 462 筆 sourceManifest 全部對工作樹新鮮；差分 11,152 筆、probe 33,360 次本輪重跑；兩個界線示範把機器沒驗的地方攤開  |

## 1. root-cause.md 與 brief 逐條回應

1. **新 base 只改 `api/_lib/hybrid-store.js` 與三 API tests**：concede。`git diff --stat fd6e235c6..89584eded` 正好四檔（`hybrid-store.js` 88 行、`chips-snapshot-store.test.js` 7 行、`hybrid-store-consumers.test.js` 92 行、`hybrid-store-read-contract.test.js` 196 行），沒有碰 `config/`、`scripts/`、`src/`、`package.json`。
2. **32 檔淨變更原樣線性套上**：concede。`git diff --name-only fd6e235c6 5f97f202` 與 `git diff --name-only 89584eded`（工作樹）都是 32 檔、0 交集於 #1518；工作樹對 5f97f202 只差 #1518 四檔＋dispositions（+324 行、0 行刪除）＋三份 witness（各 2 行）。其餘 28 檔與 5f97f202 逐 byte 相同。
3. **API 在 receipt 的全域 sourceManifest，所以真重跑**：concede 事實與做法，**反駁「所以必須」的推論**，見 §8.1。checker 不會因為這行過期而擋；重跑是對的衛生作法，不是機器要求。
4. **parser 四檔 runtime closure 未改**：concede。`AsOfLabel.jsx`、`asOfPresentation.js`（`0ad75888…`）、`numericUtils.js`（`07eff948…`）、`as-of-consumer.mjs`（`25a1717e…`）與 5f97f202 逐 byte 相同；B0 `1b214cd5` 的 `AsOfLabel.jsx`（`983e8817…`）與 R1 差分用的 B0 相同。
5. **append 三 revalidate，priorEvent 指向 R1 三 revalidate，active 仍 3**：concede，§4。
6. **新 exact 16 檔 subjects、cross_model_review 目前 null**：concede，§2；三筆 `cross_model_review` 確實是 `null`，`reviewRefs` 是本檔路徑。
7. **「產品碼無新 bug，主要是 metadata 與新整合 base」**：同意，但補兩條界線：本輪 metadata 的更新有一半沒有機器在驗（§8.1），而且我 R1 有一句寫得不精確（§8.2）。

## 2. 三個 subjectManifestHash 核對

- 工具 `hash`（`scripts/lib/raw-number-inventory.mjs:44-47`：字串直接 sha256，物件先 `JSON.stringify(v, null, 2) + "\n"`）與我自寫的 `createHash('sha256')` 對三個 `subjectManifest` 算出相同值，就是上表三個 hash；`.tmp/fix-1520-r2/new-subjects.json` 的值與 dispositions 檔內 manifest 逐鍵相同；`.tmp/fix-1520-r2/subjects-exact.json` 的三個 hash 也一樣。
- 16 個 manifest 檔用工具 `reader(root).read(file, true)` 與我自己的 `readFileSync`＋原始 sha256 各算一次，3 筆 × 16 檔＝48/48 相符；另把 18 個不重複檔丟給 `sha256sum -c`，18/18 OK。
- 與 R1 revalidate 的 manifest 比：檔案清單與順序相同；`policyVersion` 都是 `raw-number-ast-v2`；`resolutionHash`（`d2c7d0a4…`）與三個 `oracleHash`（`60884523…`／`18b948f9…`／`46523528…`）完全相同；每筆只有自己的 witness JSON 一檔 hash 不同（與 `new-subjects.json` 的 `changedFiles` 一致）。
- `.tmp/fix-1520-r2/finalize-subjects.mjs` 在 prettier 之後用 `readFileSync(..., 'utf8')` 重算 manifest hash。因為工具 `hash` 對字串就是原始 sha256，這和 checker 的 `subjectFresh`（`scripts/lib/raw-number-state.mjs:337-353`）算法一致；我在隔離副本跑真 checker 沒有 `STALE_EVIDENCE`，也印證這點。
- 格式化穩定：`npx prettier --check` 對三份 witness、dispositions、`asOfPresentation.js`、`AsOfLabel.jsx` 全過。
- **index 不等於工作樹**：dispositions 在 index 裡仍是 6 筆 event（git status `MM`，未 stage 的 324 行就是本輪三筆），三份 witness 是 `AM`，index 版還記著舊 `hybrid-store.js` hash。§6 的反證證明只 commit index 會變回 `STALE_EVIDENCE`，見 §9.2。

## 3. override 與 finding 的精確比對

在工作樹跑 `node scripts/check-raw-number-ratchet.mjs --report --base 89584ededadc300446eaaec849abc59ed0084430`（經 static-slot），exit 1，violations 只有 6 筆：3 筆 `UNOBSERVABLE_ON_NULL` 與 3 筆 `REVIEW_REQUIRED`，全部在 `src/lib/asOfPresentation.js`，沒有 `STALE_EVIDENCE`、`SUBJECT_MANIFEST_INCOMPLETE` 或其他 code。三筆 `UNOBSERVABLE_ON_NULL` 的 positions 就是上表，`hash({code, positions})` 正好等於三個 override 的 findingHash，`json(o.positions) === json(finding.positions)` 成立，position 檔案在 manifest 內，rationale 非空——這正是 `check-raw-number-ratchet.mjs:566` 起 `accepted` 的五個條件。三個 span 在目前 `asOfPresentation.js` 取出來分別是 `toNullableNumber(match[1])`／`[2]`／`[3]`。

沒有新增 allowlist 或改政策：`helperEntries` 仍是 `[]`；`proposals`、`live` 與 5f97f202 相同；9 個工具檔與 `89584eded` 相同；`config/raw-number-ratchet-baseline.json` 對 `89584eded` 只有 4 筆 debtKey 從 1 降到 0、0 筆增加（641→637），工作樹 baseline 的 579 筆 entries 與 report inventory 完全相同；`config/finite-flow-ratchet-baseline.json` 對 `89584eded` 只少 `AsOfLabel.jsx` 的 `Number(fallbackLag)` 一筆（242→241）。

## 4. revalidate／priorEvent 與 r 帳

- 三個 `priorEvent` 都指向同 censusId、在本筆之前最後一筆（也就是當下 active 的那筆）R1 revalidate；`targetRefs`、`contractRefs`、`witnessRefs`、`kind`、`fromEvidenceHash`、`machineFindings` 與 prior 相同。eventId 由 `hash(['1520-revalidation-89584eded', censusId])` 產生，9 個 eventId 全部不重複。
- 前 6 筆 event 與 5f97f202 的 `events` 完全相同；dispositions 其他鍵也相同；`git diff 5f97f202` 對 dispositions 是 324 行新增、0 行刪除。
- `activeEvents`（`raw-number-state.mjs:325`）以 censusId 為 key、後者覆蓋前者；report 的 `dispositionSummary` 為 `live 358／retired 3／pending 358／stale []`，`KLedger.events` 只有 3 筆，三筆 conservation 都是 `strict:true r:1 R_H:1 B:1 H:0 B0:1 originHead:0 findings:0`。
- **界線（與 R1 §4 相同，在新 base 重驗）**：`89584eded` 的 dispositions 仍是 0 筆 event、`helperEntries` 0 筆，所以這三筆在本 PR 全部是 `claims`，r=1 是**第一次**扣。成立的是「同 PR 內同 censusId 的三筆 event 只算一次」（`raw-number-retirement.mjs:676` 用 censusId 的 Set 計數），不是「已在 main 退場過、revalidation 不重扣」。
- 工具缺口（不影響本審，R1 已列）：schema 只檢查 `priorEvent` 存在於前面的 eventId（`raw-number-state.mjs:281`），沒檢查同 censusId 或是當下 active。本輪三筆我逐筆對過都正確。

## 5. witness：tool 重跑與獨立差分（本輪都重跑，不是沿用）

**tool 重跑**（`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r2-20261024/5f0b0eb6-3430-437d-9a96-9e9d4446a964/scratchpad/rerun-witness.mjs`，經 static-slot，只寫 scratchpad）：用工作樹的 `materializeMutant` 與**工作樹 receipt 的 consumerManifest** 呼叫 `runConsumerWitness`。

- 三筆都是 `unmapped`、唯一 target、`exclusive-T-revert` mutant `MATERIALIZED`，span 等於 event 的 targetRefs。
- 重跑結果三筆都是 `UNOBSERVABLE_ON_NULL`、`killed: []`、exit 0/0，與工作樹 receipt **語意完全相同**（0 個不同鍵）。原始 `json()` 輸出與工作樹檔 bytes 不同，是因為工作樹檔經過 prettier；我把重跑結果過一次 prettier 後與工作樹檔 `cmp` 三份都相同。
- `verifyWitnessReceipt` 對重跑結果回 `false`（工具不會把它當 KILLED）；`retirementOracle` 等於 manifest 的 oracleHash；receipt 的 `manifestHash`、`sourceManifestHash` 自洽；462 筆 `sourceManifest` 對工作樹 0 筆過期；runtime closure 只有 §1.4 那四檔。

**不經 tool 的獨立差分**（`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r2-20261024/5f0b0eb6-3430-437d-9a96-9e9d4446a964/scratchpad/diff-build.mjs`、`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r2-20261024/5f0b0eb6-3430-437d-9a96-9e9d4446a964/scratchpad/diff-compare.mjs`，與 R1 腳本逐 byte 相同，輸入改取本工作樹與 B0 `1b214cd5`）：

- witness 11 案 × 5 版本（B0／健康／三個 mutant）：0 筆不等於手寫 expected。
- probe：四個 NULL_ZERO 案與 `bad` 三個 slot 都執行 0 次；其他 6 案每個 slot 健康／mutant 各 1 次，值是 `"2026"`／`"10"`／`"08"` 等 capture。照 FIX1 F3，0 次執行只能叫 UNOBSERVABLE，不是 KILLED。
- 敵對輸入 11,152 筆、其中 B0 回非 null 7,691 筆：健康版與三個 mutant 對 B0 **0 筆不同**；`formatAsOfMonthDay` 0 筆不同；三個 slot 共執行 33,360 次，每次 argument 都是 `/^[0-9]{1,4}$/` 字串，0 筆例外。數字與 R1 完全一樣，這次是在本輪 bytes 上實跑出來的。
- 範圍外 D 帳觀察與 R1 相同：`formatFallbackSuffix` B0 對 head 只在陣列 `[3]` 與帶 `valueOf` 的物件不同（head 退回「停在前一交易日」），是收緊，不會印錯天數。

## 6. 簽字模擬、反證與界線示範

在 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r2-20261024/5f0b0eb6-3430-437d-9a96-9e9d4446a964/scratchpad/sim` 用 `git clone --shared` 建隔離副本（detached 在 `89584eded`），把工作樹相對 `89584eded` 的 32 檔逐 byte 複製過去（`cmp` 32/32 相同），由 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r2-20261024/5f0b0eb6-3430-437d-9a96-9e9d4446a964/scratchpad/sign-variant.mjs` 填 `cross_model_review`（`reviewerModel: claude-opus-5-5`、`implementerModel: Codex GPT`、本表 hash、`ACCEPT`、`evidenceRef` 本檔路徑，佔位 review 檔），再跑 `node scripts/check-raw-number-ratchet.mjs --base 89584eded…`。原工作樹沒有被改；跑完副本已 reset。

| 情境                                                                         | 結果                                                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| 照本表簽字，本機（unset CI）                                                 | exit 0；三筆 `UNOBSERVABLE_ON_NULL REVIEW_ACCEPTED`，637 debt／C=358   |
| 照本表簽字，`CI=1`                                                           | exit 0；同上                                                           |
| 反證：implementer 改成同家族 `claude-sonnet-5-5`                             | exit 1；三筆 `REVIEW_REQUIRED` ＋ `UNOBSERVABLE_ON_NULL` 都 BLOCKED    |
| 反證：本輪三筆簽 R1 的 `95f4…`／`8eca…`／`b737…`                             | exit 1；三筆 `REVIEW_REQUIRED` BLOCKED                                 |
| 反證：第一筆 override span 改 `[1763,1790]`                                  | exit 1；只有該筆 BLOCKED，另兩筆 ACCEPTED                              |
| 反證：三份 witness 換成目前 **index** 版 bytes                               | exit 1；三筆 `STALE_EVIDENCE` BLOCKED                                  |
| 反證：`ci-static-without-launcher.mjs` 換回 #1514 版                         | exit 1；三筆 `STALE_EVIDENCE` BLOCKED                                  |
| 界線示範 A：`api/_lib/hybrid-store.js` 換回 #1518 之前的 bytes，其他照本表簽 | **exit 0**；三筆 ACCEPTED（checker 看不到 closure 外的 hash，見 §8.1） |
| 界線示範 B：不重跑，dispositions 與 witness 用 5f97f202 版、R1 三筆照 R1 簽  | **exit 0**；三筆 ACCEPTED（新 base 上 R1 版其實也會過，見 §8.1）       |

## 7. #1518 與本 feature 的可交換性

- **檔案層**：32 檔與 #1518 四檔交集 0；#1518 的 diff 沒有任何一行提到 `AsOfLabel`、`asOfPresentation`、`useMarketData`、`Header`、`priceSync` 或 `raw-number`。
- **引用層**：32 檔裡提到 `hybrid-store` 的只有 `package.json`、`scripts/check-hooks-wired.mjs`、`config/finite-flow-ratchet-baseline.json`、`tests/hooks/useMarketData.feedbackLoop.test.jsx` 與三份 witness；前四者在本 feature 的 diff 裡沒有任何一行增刪碰到 `hybrid` 或 `api/`（`package.json` 那行長字串只是多插一個 `check:header-price-sync`，`check:hybrid-store-read-contract` 原樣保留）；witness 只是把它記成 hash。
- **ratchet 層**：raw-number 只掃 `src/components`、`src/hooks`、`src/pages`、`src/lib`（`raw-number-inventory.mjs:40`），所以 `hybrid-store.js` 不會產生 debt；`resolutionHash` 沒變；`config/raw-number-ratchet-baseline.json`、`config/raw-number-c-census.json`、`config/finite-flow-ratchet-baseline.json` 在 #1518 都沒動。
- **實跑**（經 static-slot，`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r2-20261024/5f0b0eb6-3430-437d-9a96-9e9d4446a964/scratchpad/commute.sh`，在合併後的工作樹上）：`check:finite-flow-ratchet`（`PASS · flows=241/99 files · base=89584eded…`）、`check:hybrid-store-read-contract`、`check:hooks-wired`、`check:header-price-sync`、`check:storage-keyspace-registry` 全部 exit 0；vitest 把 #1518 的三個 API 測試與本 feature 相關的 6 檔（`AsOfLabel`、`WatchlistFocus.fallback`、`nav-sync-status`、`nav-sync-runtime`、`nav`、`Header`）一起跑，9 檔 277 測試全綠。這只證明兩邊在同一棵樹上互不打架，不是 exact-head CI，也不是 UI 審。
- 結論：可交換。#1518 先進或本 feature 先進，兩邊的 bytes 與 checker 結果都不會因為對方而變，唯一的耦合是 receipt 全域 sourceManifest 記了一行 API hash，而那行機器不驗（§8.1）。

## 8. 反駁與界線

1. **「API 在全域 sourceManifest，所以必須真重跑」——重跑是對的，但機器不要求，R1 §8.1 的缺口還在。** checker 只在 `runtimeFresh`（`scripts/check-raw-number-ratchet.mjs:465`）比 runtime closure 四檔，`subjectFresh`（`raw-number-state.mjs:337-353`）只比 manifest 16 檔的 bytes；receipt 462 筆 sourceManifest 裡 closure 外的 458 筆沒有人驗。§6 界線示範 A 把 `hybrid-store.js` 換回舊 bytes 仍 exit 0，示範 B 不重跑、沿用 R1 版也 exit 0。所以這輪若沒重跑，checker 照樣會接受；R1 簽字的三個 hash 在新 base 上機器上仍有效。本輪重跑讓 receipt 不再帶著過期 hash，我認同，但不要把它寫成「機器擋下來所以重跑」。建議的 follow-up 與 R1 相同，仍不在本 PR 改：在 `scripts/lib/raw-number-witness.mjs:230-241` 產 receipt 時把 `sourceManifest` 限縮到 runtime closure，或讓 checker 驗全部條目，二選一並補一個「closure 外條目過期」的 fixture。如果選後者，每次 main 前進任何一個 source 檔都會讓所有 revalidate 失效，要先量成本；我傾向前者。
2. **更正我 R1 §6 的一句話。** R1 寫「`CI=1`（走 witness 重跑分支）」不精確。`check-raw-number-ratchet.mjs:482-491` 要先過 `verifyWitnessReceipt`，而它要求 `receipt.status === 'M3_KILLED'`（`raw-number-witness.mjs:254`）；這三份是 `UNOBSERVABLE_ON_NULL`，所以 CI=1 根本不會進 `runConsumerWitness` 重跑，本機與 CI 的差別只在 `:502` 的 `else killed = true` 走不到。換句話說：對這三筆，**沒有任何 CI 會重新執行 consumer**，UNOBSERVABLE 結論只靠 receipt 的 bytes 綁定加上人工重跑支撐，這也是我本輪仍自己重跑的原因。R1 §2 對 `hash` 的描述也漏了「字串直接 sha256」這條（`raw-number-inventory.mjs:44-47`）；兩處都不影響 R1 的 hash 結果，因為 R1 實際是用工具 `hash` 算的。
3. **瀏覽器收據的「1280」不是 1280 寬下觸發的**（UI 範圍，不影響本審）。`.tmp/fix-1520-r2/browser.mjs:58` 在 1280 那輪先 `setViewportSize({width:375})` 再點手機選單的「同步收盤價」，`:62` 才換回 1280；`browser-receipt.json` 也誠實記了 `triggerWidth: 375`。所以 1280 只驗了 before／確認框／after 在 1280 的畫面，桌面版頁首按鈕的點擊路徑沒有被這份收據覆蓋。確認框標題在 failed 狀態仍寫「收盤價已同步」是 LOCK 第 281 行規則 4 明文要求（「即使最近一次 attempt failed，這個標題與第一段仍描述選中的既有完整包」），不是錯。
4. **review 檔內容沒有機器綁定。** `validReview`（`raw-number-state.mjs:370-385`）只檢查 evidenceRef 檔存在且列在 `reviewRefs`，不檢查檔內有沒有那個 hash 或 ACCEPT。所以簽字者要自己確保 `cross_model_review.subjectManifestHash` 與本檔上表一致；§6 證明填錯 hash 會擋，但填對 hash、指向一份內容不相干的檔，checker 不會發現。

## 9. 讓機器接受的前提（缺一就仍是 BLOCKED）

1. `cross_model_review.implementerModel` 必須是非 Anthropic 家族。如果這輪 revalidation 的 source 或 events 實際是 Claude 寫的，本審不算跨模型，要改由 OpenAI 或 Google 家族重審。
2. commit 前必須把**工作樹版本**的 dispositions、三份 witness JSON 與本檔一起 stage；現在 index 裡 dispositions 只有 6 筆、witness 是舊 bytes，§6 證明只 commit index 會變回 `STALE_EVIDENCE`。commit 後要對 HEAD 再算一次 16 檔 hash，與上表 manifest 相符才有效。
3. 三筆 `cross_model_review` 各填：`reviewerModel: "claude-opus-5-5"`、實作方模型、上表**本輪** subjectManifestHash、`verdict: "ACCEPT"`、`evidenceRef: "docs/reviews/2026-10-24-header-sync-ratchet-revalidation-r2.md"`；`reviewRefs` 已經是這個路徑，不要改。本檔不在任何 subjectManifest 內，commit hook 重排本檔不影響 hash。
4. override 的 findingHash 與 positions 照上表，不得合併或改順序；`REVIEW_REQUIRED` 只能靠有效簽字消掉。R1 那三筆 event 的 `cross_model_review` 維持 `null` 也不影響：active 只看最後一筆。
5. 之後 16 檔任何一檔 bytes 再變（包括再前進到新 main 而工具檔、LOCK 或 `package-lock.json` 變動），本審就不適用，要重審。只有 closure 外的 source 變動時，機器不會要求重審（§8.1），但 receipt 會再帶過期 hash，要不要重跑由實作方決定並在 root-cause 寫明。

## 未驗證／不宣稱

- 沒跑 `verify:local:static` 全鏈、`test:raw-number-ratchet` fixtures、`test:raw-number-ratchet-mutations`、`check:raw-number-ratchet-closure`；工具檔與 main 相同，它們的結果是 main 的事。closure 模式本來就會因 358 筆 pending 而紅。
- 沒驗 GitHub CI、exact-head required checks、瀏覽器（沒重跑，收據是合成 fixture、只連 `127.0.0.1:31521`）、Header UI、契約 10 其他條款、merge 或部署。舊 PR #1534 的綠燈綁 5f97f202 與 base `fd6e235c6`，不能當新整合驗收，本審也不代簽。
- 35 個 UI mutation 本輪沒有重跑，我不背書。
- 沒驗實作者模型身分（§9.1）。
- 簽字模擬用的是佔位 review 檔與隔離副本，證明的是「照 §9 填好後 checker 會接受」，不是工作樹已經通過。
