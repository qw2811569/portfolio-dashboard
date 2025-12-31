# #1520 raw-number 三筆 revalidate 窄審（base #1513）

- 審核方：Claude Code（`claude-opus-5-5`，Anthropic 家族）
- 實作方：依 brief 為 Codex（OpenAI 家族）；我從檔案無法鑑別實作者身分，見 §9.1
- 審核時間：2026-10-24(Sat) 15:50 +0800
- methodology：`static-diff+actual-witness-rerun+isolated-signed-sim`（工作樹 bytes 實算 hash；tool witness 重跑；不經 tool 的隔離差分與 probe；在 `git clone --shared` 隔離副本模擬簽字後跑真 checker，含 CI=1 與五個反證）
- 執行根：`/home/chenkuichen/app/test.worktrees/fix-1520-ratchet-20261024`，HEAD＝base `fd6e235c649d7d3c4d2a9a85b6638be279ed0dfc`（#1513），舊 PR head `cd8dcae7fba904fa48d3a5765fa7deca250f0244`
- 範圍：只審 `config/raw-number-ratchet-dispositions.json` 第 4–6 筆 `action: "revalidate"` event（censusId `9d2aaf63`／`a2586c95`／`b11eb37e`）與它們的 `UNOBSERVABLE_ON_NULL` override。不審 UI、Header、契約 10 其他條款、CI、merge 或部署，也不宣稱它們通過。不改 2026-10-23 舊審原件。

## 結論

**ACCEPT（correctness 10／regression-safety 10／coverage 10）**，只對下表三個 subjectManifestHash 有效；override 只限下表的精確 findingHash／positions。

原因一句話：三筆被退場的 `Number(match[i])` 在 `src/lib/asOfPresentation.js:54-56` 換成 `toNullableNumber(match[i])`，那一行只會收到 regex 篩過的 ASCII 數字字串，換前換後值一樣；null／空字串／空白／false 在 `:46-47` 就 `return null`，到不了那一行。所以 mutant 跟健康版等價、殺不死，`UNOBSERVABLE_ON_NULL` 是真等價不是 witness 太弱。這輪產品碼跟舊審時逐 byte 相同，失效的原因只是 #1513 改了一個被 manifest 綁住的工具檔；重綁後的 manifest 我逐檔對過實際 bytes，簽字模擬下真 checker 本機與 CI=1 都 exit 0，五個反證都擋得住。

| censusId                                                           | 本輪 revalidate eventId                                            | priorEvent（舊 retire）                                            | **本輪 subjectManifestHash**                                       | UNOBSERVABLE_ON_NULL findingHash                                   | span          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `cda74c9ae0a63010b51718011a3c57c284e9d4aa3304a36177c1a688b2d26461` | `06c98eae3c71ebd6dd947881dbac75027b29112d9486e599eb773ee76acb898c` | `95f4488a7b37b0bcbd31e895fde220beb1059ec566cb72985d5ddd98a4766738` | `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | `[1763,1789]` |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `10adfcc8a4bee2d4d5667d1f4b7331f968cf0bfa98faae6121334f883466d19c` | `2fb5daf57e670f1a9a9582d6d055a9432dd35be9d123d4ab2b614d0eef120bac` | `8eca21c3cc0c8985eb73baf55130a6377f5b5ca7a80b2f298cdaed71bfd78f7c` | `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | `[1806,1832]` |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `6dfa67499c9e82cfd7a59cc782b91b271fb6e4ce6316411516b18a5071323d45` | `600cd8812295a8243b11b61f3eafc0d05d41ab8b7a0dab923316b9cd607c50e5` | `b7378aeadc1bbc12ff63d5c3af8d9da40784230d16bcf18660b9de64f2235c33` | `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | `[1847,1873]` |

三筆的 positions 都是 `[{"file":"src/lib/asOfPresentation.js","owner":"parseAsOfMonthDay","span":<上表>,"revision":"H","roles":["UNOBSERVABLE_ON_NULL"]}]`，與舊 retire event 的 override 逐鍵相同。舊審的 `56db74cd…`／`cca76cc0…`／`ee5b9bdb…` 已失效，本審不延用、也不重新背書它們。

| 維度              | 分數 | 依據                                                                                                                                                                                                      |
| ----------------- | ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | §2 三個 hash 用工具 `hash` 與我自寫 sha256 各算一次、16/16 檔對工作樹 bytes；§3 override 與 checker 實際產生的 finding 逐字相同；§4 r／R_H 各 1、retired=3 不是 6；§5 等價證明＋差分 0 筆                 |
| regression-safety | 10   | 9 個工具檔、`numericUtils.js`、`package-lock.json` 與 main `fd6e235c6` 逐 byte 相同；產品 src、UI 測試、LOCK、consumer 與舊 head 逐 byte 相同；舊三筆 event 原樣保留；§6 五個反證全紅；§7 六檔 112 測試綠 |
| coverage          | 10   | 四個 NULL_ZERO 案都在 witness；tool 重跑三份 receipt 與已提交版 JSON 完全相同；receipt 462 筆 sourceManifest 全部對當前 bytes 新鮮；我另插 probe 33,360 次執行、隔離差分 11,152 筆輸入                    |

## 1. root-cause.md 逐條回應

1. **641/C361 → 637/C358**：concede。我拿 main 的 `config/raw-number-ratchet-baseline.json` 對本輪 report 逐 debtKey 比，只有 4 筆下降、0 筆增加：`AsOfLabel.jsx parseAsOfMonthDay C direct` ×3（1→0）、`AsOfLabel.jsx formatFallbackSuffix D direct` ×1（1→0）。D 從 234 到 233。工作樹 baseline 的 entries 與 report 的 inventory 完全相同。
2. **三筆 STALE 只依賴 `scripts/ci-static-without-launcher.mjs`**：concede 事實，**反駁它的完整性**，見 §8.1。`reproduce-report.json` 三筆 `STALE_EVIDENCE.dependencies` 確實都只有這一檔；#1513 對它的改動只有 `:11-12` 的註解與 `LAUNCHER_SHA256`（`62ad…`→`fef3…`），我用目前 `package.json` 的 `test:launcher-smoke` 重算 digest 得 `fef3f7c3…`，與新 pin 相符；`splitStaticChain` 邏輯沒動。
3. **TOOL_FILES 綁定機制**：concede。`scripts/lib/raw-number-source.mjs:16-23` 把它列進 `TOOL_FILES`；`scripts/check-raw-number-ratchet.mjs:508-515` 要求 manifest 涵蓋；`scripts/lib/raw-number-state.mjs:337-353` 逐檔比 hash；`check-raw-number-ratchet.mjs:542` 記 STALE；`:566-568` 的 `accepted` 要求 `reviewed && !fresh.length`。所以舊 manifest 一失效，三筆 override 就全部不能用，這不是新的數值缺陷。
4. **四筆 debt 減少的位置**：concede 內容，**更正行號**。main `AsOfLabel.jsx` 的三個 `Number(match[i])` 在 `:55-57`，不是 root-cause 寫的 `:54-56`（`:54` 是空行）；`formatFallbackSuffix` 的 `Number(fallbackLag)` 在 main `:18` 正確。新檔 `asOfPresentation.js:54-56` 與 `:17` 正確。
5. **revalidate 不重扣 r**：concede 機制，**補一條界線**，見 §4。
6. **重跑 witness、保留 UNOBSERVABLE、manifest 用格式化後 bytes**：concede。§5 我重跑出來與已提交 receipt 完全相同；`cross_model_review` 目前三筆都是 `null`。

五欄（INVARIANT／DISCOVERY／SURFACES／BOUNDARY_MATRIX／MUTATION_EVIDENCE）我只核對了與本審相關的部分：INVARIANT「不把 null 變 0、日期語意不變」由 §5 證明；MUTATION_EVIDENCE 本輪只有三個 consumer witness 重跑，root-cause 已明講 35 個 UI mutation 沒有本輪重跑，我也不替它背書。

## 2. 三個 subjectManifestHash 核對

- 工具 `scripts/lib/raw-number-inventory.mjs` 的 `hash`（`sha256(JSON.stringify(v, null, 2) + "\n")`）與我自寫的 `createHash('sha256')` 版本，對三個 `subjectManifest` 算出相同值，就是上表三個 hash；`.tmp/fix-1520/new-subjects.json` 的值與 dispositions 檔內 manifest 也逐鍵相同。
- 16 個 manifest 檔用工具 `reader(root).read(file, true)`（UTF-8 fatal 解碼）讀**工作樹**，48/48 次 hash 相符。
- 與舊 retire event 的 manifest 比：檔案清單與順序相同；`resolutionHash`（`d2c7d0a4…`）與三個 `oracleHash`（`60884523…`／`18b948f9…`／`46523528…`）完全相同；每筆只有兩檔 hash 不同：`scripts/ci-static-without-launcher.mjs`（`9b6b763b…`）與各自的 witness JSON。
- 格式化穩定：`npx prettier --check` 對三份 witness、consumer、`asOfPresentation.js`、`AsOfLabel.jsx`、dispositions、LOCK 全過；`npx eslint` 對 `asOfPresentation.js`／`AsOfLabel.jsx`／`numericUtils.js` 無輸出。commit 時 lint-staged 的 prettier／`eslint --fix` 不會再改這些檔的 bytes。
- **index 不等於工作樹**：三份 witness JSON 在 index 裡仍是 cd8dcae7 的舊 bytes（git status `AM`），dispositions 是 `MM`，raw baseline 是 ` M`（未 stage）。我的簽字只對工作樹 bytes 有效，見 §9.2。

## 3. override 與 finding 的精確比對

我在工作樹跑 `node scripts/check-raw-number-ratchet.mjs --report --base fd6e235c6…`，三筆 `UNOBSERVABLE_ON_NULL` finding 的 positions 就是上表，`hash({code, positions})` 正好等於三個 override 的 findingHash；`JSON.stringify(o.positions) === JSON.stringify(finding.positions)` 成立，position 檔案 `src/lib/asOfPresentation.js` 在 manifest 內。override 與 priorEvent 的 override 逐鍵相同（含 rationale），沒有新增 code、沒有合併成一筆、沒有改順序。

沒有新增 allowlist：`helperEntries` 仍是 `[]`（與 main 相同），`proposals` 與 main 相同，`live` 只比 main 少了這三筆 pending，沒有新的 `intentional-exact`；9 個工具檔與 main 相同，所以沒有改 policy；`config/finite-flow-ratchet-baseline.json` 只減少 `AsOfLabel.jsx` 的 `Number(fallbackLag)` 一筆（242→241）。

## 4. revalidate／priorEvent 與 r 帳

- 三個 `priorEvent` 分別指向同 censusId 的舊 `retire` event；`targetRefs`、`contractRefs`、`witnessRefs`、`kind`、`fromEvidenceHash` 與舊 event 相同；`fromEvidenceHash` 等於 census 的 `evidenceHash`。
- 前三筆舊 event 與 cd8dcae7 的 `events` 完全相同（`git diff cd8dcae7` 對 dispositions 只有 324 行新增、0 行刪除）。
- `activeEvents`（`raw-number-state.mjs:325-336`）以 censusId 為 key、後者覆蓋前者，所以 checker 只看新的 revalidate；report 的 `dispositionSummary` 為 `live 358／retired 3`，不是 6。三筆 conservation 都是 `strict:true r:1 R_H:1 B:1 H:0 B0:1 originHead:0 findings:0`，兩條不等式 `0 <= 1-1` 都成立。
- **界線**：main 的 dispositions 有 0 筆 event，所以 `oldActive` 是空的，這三筆在本 PR 全部是 `claims`，r=1 是**第一次**扣，不是「歷史退場不重扣」。決策 `docs/decisions/2026-10-16-raw-number-ast-ratchet.md:31` 的「revalidation 不重扣 r」在這裡沒有被考驗到；這裡真正成立的是「同一 PR 內兩筆 event 只算一次」，因為 `conservation`（`raw-number-retirement.mjs:676`）用 censusId 的 Set 計數，而且 claims 只從 active map 取。結果正確，但不能把它讀成「這三筆已在 main 退場過」。
- 工具缺口（不影響本審）：schema 只檢查 `priorEvent` 存在於前面的 eventId（`raw-number-state.mjs:281`），沒檢查它屬於同一 censusId 或是當下 active 的那筆。本輪三筆我逐筆對過都正確。

## 5. witness：tool 重跑與獨立差分

**tool 重跑**（腳本 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-20261024/6de3b058-1377-445d-8337-15a0c77684b9/scratchpad/rerun-witness.mjs`，只寫 scratchpad）：對每筆用工作樹的 `materializeMutant` 與**已提交 receipt 的 consumerManifest** 呼叫 `runConsumerWitness`。

- 三筆都是 `unmapped`、唯一 target、`exclusive-T-revert` mutant `MATERIALIZED`，span 等於 event 的 targetRefs。
- 重跑結果三筆都是 `UNOBSERVABLE_ON_NULL`、`killed: []`、exit 0/0，與已提交 receipt 的 JSON **完全相同**（0 個不同鍵）。
- `verifyWitnessReceipt` 對重跑結果回 `false`，也就是工具不會把它當 KILLED；`retirementOracle` 等於 manifest 的 oracleHash。
- receipt 的 `manifestHash`、`sourceManifestHash` 自洽；462 筆 `sourceManifest` 對工作樹 0 筆過期。runtime closure 只有 `AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、`as-of-consumer.mjs` 四檔。
- Z1k：`as-of-consumer.mjs` 只 import `parseAsOfMonthDay`，11 個 case 的 expected 是手寫常數（與 `.tmp/fix-1520/prepare-revalidation.mjs` 的 cases 相同，也與 cd8dcae7 的 consumerManifest 相同），判決由工具做，不經產品 helper。

**不經 tool 的獨立差分**（`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-20261024/6de3b058-1377-445d-8337-15a0c77684b9/scratchpad/diff-build.mjs`、`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-20261024/6de3b058-1377-445d-8337-15a0c77684b9/scratchpad/diff-compare.mjs`）：在 scratchpad 放 main 的 B0 parser、工作樹健康版、三個只把單一 span 換回 `Number(match[i])` 的 mutant，另做三組在 target argument 插 probe 的健康版與 mutant 版。

- witness 11 案 × 5 版本：全部等於手寫 expected。
- probe：四個 NULL_ZERO 案與 `bad` 三個 slot 都執行 0 次；其他 6 案每個 slot 健康／mutant 各 1 次，值分別是 `"2026"`／`"10"`／`"08"` 等 capture，與三份 receipt 的 `healthyProbes` 逐案相同。按 FIX1 F3，0 次執行只能是 UNOBSERVABLE，不是 KILLED。
- 敵對輸入 11,152 筆（null／undefined／布林／0／NaN／Infinity／數字 `20261008`／陣列／帶 `toString` 或 `valueOf` 的物件／`Date`／`new String`／全形與阿拉伯數字／NBSP 與全形空白／換行／混合分隔符／`1e1`／`0x`／`+`／1899／1900-02-29／2000-02-29／2100-02-29／月 0–13 × 日 0–32 × 8 個年份 × 三種格式），其中 B0 回非 null 的有 7,691 筆：健康版與三個 mutant 對 B0 **0 筆不同**；`formatAsOfMonthDay` B0 對 head 0 筆不同。
- 對全部敵對輸入插 probe，三個 slot 共執行 33,360 次，每次的 argument 都是 `/^[0-9]{1,4}$/` 的字串，0 筆例外。

範圍外的 D 帳觀察（與舊審 §5 相同，重測一次）：`formatFallbackSuffix` B0 對 head 只在陣列 `[3]` 與帶 `valueOf` 的物件不同，B0 印「資料停在 3 個交易日前」、head 退回「停在前一交易日」。這是收緊，不會印錯天數；字串 `'3'`、`' 3 '` 兩版相同。

## 6. 簽字模擬與反證

在 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-20261024/6de3b058-1377-445d-8337-15a0c77684b9/scratchpad/sim` 用 `git clone --shared` 建隔離副本（detached 在 `fd6e235c6`），把工作樹相對 main 的 31 個檔逐 byte 複製過去（`cmp` 31/31 相同），再用 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-20261024/6de3b058-1377-445d-8337-15a0c77684b9/scratchpad/sign-sim.mjs` 填入 `cross_model_review`（`reviewerModel: claude-opus-5-5`、`implementerModel: Codex GPT`、本表 hash、`ACCEPT`、evidenceRef 本檔路徑）。原工作樹沒有被改。

- 本機（unset CI）：三筆 `UNOBSERVABLE_ON_NULL REVIEW_ACCEPTED`，`REVIEW_ACCEPTED 637 debt; C=358`，exit 0。
- `CI=1`（走 witness 重跑分支）：同上，exit 0。

反證（`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-20261024/6de3b058-1377-445d-8337-15a0c77684b9/scratchpad/sign-variant.mjs`，全部 `CI=1`）：

| 變動                                                   | 結果                                                  |
| ------------------------------------------------------ | ----------------------------------------------------- |
| implementer 改成同家族 `claude-sonnet-5-5`             | exit 1；三筆 `REVIEW_REQUIRED` ＋ `UNOBSERVABLE` 都擋 |
| 第一筆 override span 改成 `[1763,1790]`                | exit 1；只有該筆 `UNOBSERVABLE_ON_NULL BLOCKED`       |
| 簽字填舊審的 `56db…`／`cca7…`／`ee5b…`                 | exit 1；三筆 `REVIEW_REQUIRED` 擋                     |
| `ci-static-without-launcher.mjs` 換回 #1514 時的 bytes | exit 1；三筆 `STALE_EVIDENCE BLOCKED`                 |
| 刪掉三筆 revalidate、只留舊 retire                     | exit 1；三筆 `STALE_EVIDENCE BLOCKED`                 |

## 7. 契約 10 與舊 UI 審的界線

- LOCK `NAV-HEADER-DESIGN-LOCK.md:255` 契約 10 規則 1 原文：「**資料日只來自完整價格 envelope**」，同條另有「共用日期格式（`<AsOfLabel>` 的 `formatAsOfMonthDay`；`src/lib` 需要時把純函式搬到 `src/lib`、`AsOfLabel` 改 import，不得複製第二份）只做正規化與顯示，不增加來源證據」。這條相對 main 0 行改動；LOCK 的 bytes 與舊 head 相同（manifest hash `31cda3f2…` 沒變）。本輪 parser 對 B0 差分 0 筆，所以 formatter 沒有把原本不算日期的值變成可顯示的日期，符合「不增加來源證據」。搬到 `src/lib` 並由 `AsOfLabel.jsx:4-10` re-export，是該條明文允許的做法。
- 產品 src、`tests/components`、`tests/design-fidelity`、`tests/hooks`、`tests/e2e`、`scripts/check-header-price-sync.mjs`、`scripts/check-hooks-wired.mjs`、LOCK、consumer 與 cd8dcae7 逐 byte 相同（`git diff --quiet cd8dcae7` 成立）。
- 我另外重跑 `AsOfLabel.test.jsx`、`WatchlistFocus.fallback.test.jsx`、`nav-sync-status.test.jsx`、`nav-sync-runtime.test.jsx`、`nav.test.jsx`、`Header.test.jsx`：6 檔 112 測試綠。這只證明這些單元與 fidelity 測試在本輪 bytes 上綠，不是 UI 審。
- **本審不延伸舊 UI 審**。舊 UI 的 Claude 審（#1515 內文、舊工作樹 `.tmp/fix-1499/claude-final-review.md`、#1520 內文的 R2 delta）綁 cd8dcae7；產品 bytes 雖然相同，新 head 的整合環境（#1513 的 launcher／static 鏈）不同，UI 是否在新 head 成立要看 exact-head CI，不能用本審或舊 UI 審代簽。`.tmp/fix-1520/design.log` 的 5 檔 109 綠與 `browser-receipt.json`、375／1280 截圖是本機合成 fixture，不是正式資料，我沒有重跑瀏覽器。

## 8. 反駁 Codex 的點與界線

1. **「STALE 依賴只有 ci-static 這檔」只描述了 checker 量得到的部分。** witness JSON 這輪的 bytes 變化跟 #1513 無關：diff cd8dcae7 只有兩處，`src/lib/backtestRuntime.js` 的 sourceHash 從 `34db9b28…` 變 `0d8f37a0…`，以及跟著變的 `sourceManifestHash`。我逐 revision 算過：`34db9b28…` 是 `65229a7f2` 的 bytes，`0d8f37a0…` 從 #1514（`092d16d31`）起就是現值。也就是說，舊 PR head cd8dcae7 自己的 receipt 早在 #1514 restack 後就記著一個過期的檔案 hash，而 checker 沒看到：`subjectFresh` 只比 receipt 檔本身的 bytes，`runtimeFresh`（`check-raw-number-ratchet.mjs:465-480`）只比 runtime closure 那四檔，462 筆 sourceManifest 裡 closure 外的條目沒人驗。本輪重產後 462 筆全新鮮，所以不影響本審的三個 subject；但 root-cause §2 與 §6 沒交代 witness 改動的真正原因。建議另開工具 follow-up（不在本 PR 改）：在 `scripts/lib/raw-number-witness.mjs` 產 receipt 時把 `sourceManifest` 限縮到 runtime closure，或在 checker 驗證全部條目，二選一並補一個「closure 外條目過期」的 fixture。
2. **行號更正**：見 §1.4，main 的三個 C 在 `AsOfLabel.jsx:55-57`。
3. **r 帳的敘述**：見 §4 界線，本 PR 的 r=1 是第一次扣，不是歷史 revalidation 不重扣的案例。
4. **brief 的判斷「只要重綁工具、fresh witness、append revalidate、重新簽字」**：方向我同意，沒有發現過度接受或新的邏輯缺陷；但還差兩個前提才算完整，見 §9.2、§9.3。

## 9. 讓機器接受的前提（缺一就仍是 BLOCKED）

1. `cross_model_review.implementerModel` 必須是非 Anthropic 家族。如果這輪 revalidation 的 source 或 events 實際是 Claude 寫的，本審不算跨模型，要改由 OpenAI 或 Google 家族重審。
2. commit 前必須把**工作樹版本**的三份 witness JSON、dispositions、raw baseline 與本檔一起 stage；現在 index 裡的 witness 還是舊 bytes，如果只 commit index，三筆會立刻變回 `STALE_EVIDENCE`。commit 後要對 HEAD 再算一次 16 檔 hash，與上表的 manifest 相符才有效。
3. 三筆 `cross_model_review` 各填：`reviewerModel: "claude-opus-5-5"`、實作方模型、上表**本輪** subjectManifestHash、`verdict: "ACCEPT"`、`evidenceRef: "docs/reviews/2026-10-24-header-sync-ratchet-revalidation.md"`；`reviewRefs` 已經是這個路徑，不要改。本檔不在任何 subjectManifest 內，commit hook 重排本檔不影響 hash。
4. override 的 findingHash 與 positions 照上表，不得合併或改順序；`REVIEW_REQUIRED` 只能靠有效簽字消掉，不能 override。
5. 之後 16 檔任何一檔 bytes 再變（包括再 rebase 到新 main 而工具檔變動），本審就不適用，要重審。

## 未驗證／不宣稱

- 沒跑 `verify:local:static` 全鏈、`test:raw-number-ratchet` fixtures、`test:raw-number-ratchet-mutations`、`check:raw-number-ratchet-closure`；工具檔與 main 相同，它們的結果是 main 的事，我沒有在本輪重跑。closure 模式本來就會因 358 筆 pending 而紅，與本審無關。
- 沒驗 GitHub CI、exact-head required checks、瀏覽器、Header UI、契約 10 其他條款、merge 或部署。
- 沒驗實作者模型身分（見 §9.1）。
- 簽字模擬用的是佔位 review 檔與隔離副本，證明的是「照 §9 填好後 checker 會接受」，不是工作樹已經通過。
