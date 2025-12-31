# #1520 raw-number 三筆 revalidate 窄審 R3（base #1519）

- 審核方：Claude Code（`claude-opus-5-5`，Anthropic 家族）
- 實作方：依 brief 為 Codex（OpenAI 家族）；我從檔案無法鑑別實作者身分，見 §9.1
- 審核時間：2026-10-24(Sat) 23:11 +0800
- methodology：`static-diff+actual-witness-rerun+independent-diff-rerun+isolated-signed-sim`（工作樹 bytes 實算 hash；tool witness 本輪重跑；不經 tool 的隔離差分與 probe 本輪重跑；在 `git clone --shared` 隔離副本模擬簽字後跑真 checker，含 `CI=1`、四個反證、四組界線示範 A–D（B 含兩個變體）；另在同副本跑 package 兩個 gate 的反證）
- 執行根：`/home/chenkuichen/app/test.worktrees/fix-1520-ratchet-r3-20261024`，HEAD＝base `230e41f85132f80bdff2a26242be44badb60b91b`（#1519），前版 PR head `c064f082f92cee2df9c6dac8c07ccbd92bafaa2d`（#1539）
- 審查當下 bytes：`config/raw-number-ratchet-dispositions.json` sha256 `5db638359e67d4a454897a19acdf01b9a0df5b943ea277e2a158380069ee228f`、`package.json` sha256 `939c6baac0f67e9f30b4aa17e611bb5f996f5ba1dfdebe41ad78d2c852ba8d34`；33 檔全部已 stage，index 與工作樹相同
- 範圍：只審 dispositions 第 10–12 筆 `action: "revalidate"` event（censusId `9d2aaf63`／`a2586c95`／`b11eb37e`）與它們的 `UNOBSERVABLE_ON_NULL` override，以及 #1519 新 base 與本 feature（含 `package.json` 合併）是否可交換。不審 UI、Header、契約 10 其他條款、CI、merge 或部署，也不宣稱它們通過。R1、R2 原件不改。

## 結論

**ACCEPT（correctness 10／regression-safety 10／coverage 10）**，只對下表三個 subjectManifestHash 有效；override 只限下表的精確 findingHash／positions。

一句話：#1519 改的 9 個檔，沒有一個在 16 檔 subject 裡，也沒有一個在 receipt 的 462 筆全域 `sourceManifest` 裡，所以本輪三份 manifest 與 R2 **逐 byte 相同**，三個 subjectManifestHash 跟 R2 簽過的完全一樣。產品碼、LOCK、9 個工具檔、parser、`package-lock.json`、三份 witness 都與 `c064f082` 逐 byte 相同；我本輪在新 base 上把 consumer、差分、checker、簽字模擬全部重跑，結果與 R2 一致。

這也代表 brief 初版「package.json 被簽署，所以本輪確實必須重簽」是錯的。我在讀 Pi 原文之前，就從資料看到這點（§2、§6 的 `drop-r3`），之後讀 `.tmp/fix-1520-r3/pi-review-original.md` 確認 Pi 抓到同一件事；實作方已在 `root-cause.md:9`、`:17` 更正。本輪 append 新事件是整合存證的選擇，不是機器要求，見 §8.1。

| censusId                                                           | 本輪 revalidate eventId                                            | priorEvent（R2 revalidate）                                        | **本輪 subjectManifestHash**（與 R2 相同）                         | UNOBSERVABLE_ON_NULL findingHash                                   | span          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `b7dc8ae622c2bd241e384a764c801bf1fae35540583d7670e3d57f92ff157046` | `d51abf698836c6d76dbfb552b050744f73641a4dc1df0a811673519fecfc32ae` | `74f77512aadd529492b6527be3bfd3c3a25753d6cef063cc83d1b1a0129e280d` | `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | `[1763,1789]` |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `fd86eeb73ffe5f03d9f2ba913331940db2cf1dd730ae1bc8fba3c1698768f966` | `1648299435d1d5fda427933fa88c1469d2b3f92fdd9fa2fcd276eb532dcc0bb9` | `828d0faa66ac4e7d068301d6599e377c90e73815a046a48a11d107521b3b8f47` | `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | `[1806,1832]` |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `3b31b722c5b58bfb721a01053bacd99b55f3f968bc81547fa137133ddcec8bb4` | `393627f79b45eead9de2e97633924823591ad36625aeebb8aee5526e567fc31e` | `132666a45b0a9d935466a688ec0bad3d9a4766cc390f659e5280fc7a78447f21` | `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | `[1847,1873]` |

三筆的 positions 都是 `[{"file":"src/lib/asOfPresentation.js","owner":"parseAsOfMonthDay","span":<上表>,"revision":"H","roles":["UNOBSERVABLE_ON_NULL"]}]`，與 R2 revalidate 的 override 逐鍵相同（含 rationale）。三個 span 在目前 `asOfPresentation.js` 取出來是 `toNullableNumber(match[1])`／`[2]`／`[3]`。

| 維度              | 分數 | 依據                                                                                                                                                                                                                                     |
| ----------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | §2 三個 hash 用工具 `hash` 與我自寫 sha256 各算一次，48/48 檔次對工作樹、`sha256sum -c` 18/18；§3 override 與 checker 在新 base 實際產生的 finding 逐字相同；§4 r／R_H 各 1、active 3；§5 consumer 與差分在本輪 bytes 重跑               |
| regression-safety | 10   | §7 工作樹對 `c064f082` 只差 #1519 九檔、`package.json` 合併與 dispositions 新增 324 行；前 9 筆 event 與 `c064f082` 完全相同；§6 四個反證全紅；§7 `package.json` 兩個 gate 各自拿掉都有測試會紅；`check:finite-flow-ratchet` PASS 241/99 |
| coverage          | 10   | 四個 NULL_ZERO 案都在 witness；tool 重跑三份 receipt 經 prettier 後與工作樹逐 byte 相同；462 筆 sourceManifest 0 筆過期；差分 11,152 筆、probe 33,360 次本輪重跑；9 檔 406 測試本輪重跑全綠；五個界線示範把機器沒驗的地方攤開            |

## 1. root-cause.md 與 brief 逐條回應

1. **新 main 九檔**：concede。`git diff --stat 89584eded..230e41f85` 正好 9 檔（`README.md`、`api/__diag/storage.js`、`api/_lib/append-log-store.js`、`api/_lib/daily-snapshot.js`、`api/_lib/morning-note.js`、`package.json`、`scripts/run-monthly-restore-rehearsal.mjs`、`tests/api/append-log-policy-contract.test.js`、`tests/scripts/verify-chain-wiring.test.js`），沒碰 `src/`、`config/`、9 個 ratchet 工具檔、LOCK、`package-lock.json`。
2. **初版「package.json 被簽署，所以本輪確實必須重簽」**：**反駁**，與 Pi 原文「`root-cause.md:9` 宣稱 package.json 在 subject16檔內；實際三份 manifest **都沒有 package.json，只有 package-lock.json**」一致。我另外的證據：12 筆 event 的 subjectManifest 沒有任何一筆含 `package.json`（0/12）；receipt 462 筆 `sourceManifest` 也沒有 `package.json` 或 #1519 其他 8 檔（`api/_lib/hybrid-store.js` 在，#1519 的三個 `api/` 檔不在，因為 `src` 的 import 圖走不到它們）。更正版 `root-cause.md:9` 的「三個manifest與R2逐byte相同、digest未變……不是raw gate強制」我 concede。
3. **package 從新 main 為底，只線性加回 header script／gate**：concede 集合層面，**補一條位置上的界線**，見 §8.2。逐 script 比對：`230e41f85`→工作樹只有 `check:header-price-sync` 一個新 key（`package.json:199`），`verify:local:static` 只多一項、0 項刪除；main 的 `check:append-log-policy-contract`（`package.json:198`）與它在 static 鏈上的位置都保留。
4. **src/UI/LOCK/tool/parser/package-lock 與 c064f082 逐 byte 相同**：concede。`git diff --stat c064f082` 只有 #1519 九檔、`package.json`（7 行）、dispositions（+324／−0）；三份 witness JSON 也與 `c064f082` 相同。
5. **重跑三 consumer、重建 global snapshot 與 16 檔 manifest**：concede 有重跑，而且重跑結果與 R2 逐 byte 相同（§5），這正是「沒有任何 receipt 依賴的檔案變了」的預期。
6. **append 三 revalidate，priorEvent 指 R2，原九 events／live／override 保留，active 仍 3**：concede，§4。
7. **最後三 `cross_model_review` 是 null**：concede，在 `config/raw-number-ratchet-dispositions.json:5062`、`:5170`、`:5278`；`reviewRefs` 都是本檔路徑。
8. **CI=1 不重跑 UNOBSERVABLE consumer、global closure 外 458 hash 不驗**：concede，本輪在新 base 重驗，§6 界線示範 C。
9. **9 files／406 tests、header／typecheck／js-critical／build／browser 均 0**：concede log 與 exit 檔；9 檔 406 我本輪獨立重跑，見 §7 與 §8.5。

## 2. 三個 subjectManifestHash 核對

- 工具 `hash`（`scripts/lib/raw-number-inventory.mjs:44-47`：字串直接 sha256，物件先 `JSON.stringify(v, null, 2) + "\n"`）與我自寫的 `createHash('sha256')` 對三個 `subjectManifest` 算出相同值，就是上表三個 hash；`.tmp/fix-1520-r3/new-subjects.json` 的 hash 與 manifest 與 dispositions 檔內逐鍵相同。
- 16 個 manifest 檔用工具 `reader(root).read(file, true)` 與我自己的 `readFileSync`＋原始 sha256 各算一次，3 筆 × 16 檔＝48/48 相符；18 個不重複檔丟給 `sha256sum -c`，18/18 OK；48/48 檔次與 `c064f082` 逐 byte 相同。
- 與 R2 revalidate 比：三筆的 `subjectManifest` 整個 JSON 相同（不只 hash 相同）；本輪 event 與 prior 只差 `eventId`、`priorEvent`、`reviewRefs`、`cross_model_review` 四鍵。`eventId` 等於 `hash(['1520-revalidation-230e41f85', censusId])`，12 個 eventId 不重複。
- 未簽負收據：`.tmp/fix-1520-r3/pre-signature-negative.log`（sha256 `8e27bfe8…`，與 `pre-signature-negative-assertion.json` 記錄相同）是 `FAIL 637 debt; C=358`、3 筆 `UNOBSERVABLE_ON_NULL` 與 3 筆 `REVIEW_REQUIRED` BLOCKED、0 筆 `STALE_EVIDENCE`；我在隔離副本重跑同一情境，結果相同（§6 第一列）。

## 3. override 與 finding 的精確比對

在工作樹跑 `node scripts/check-raw-number-ratchet.mjs --report --base 230e41f85132f80bdff2a26242be44badb60b91b`（經 static-slot），exit 1，violations 只有 6 筆：3 筆 `UNOBSERVABLE_ON_NULL` 與 3 筆 `REVIEW_REQUIRED`，全部在 `src/lib/asOfPresentation.js`，沒有 `STALE_EVIDENCE` 或其他 code。三筆 `UNOBSERVABLE_ON_NULL` 的 positions 就是上表；`hash({code, positions})` 等於三個 override 的 findingHash，`JSON.stringify(override.positions) === JSON.stringify(finding.positions)` 成立，position 檔案在 manifest 內，rationale 非空。

沒有新增 allowlist 或改政策：`helperEntries` 仍是 `[]`；`proposals`、`live` 與 `c064f082` 相同；`config/raw-number-ratchet-baseline.json`、`config/finite-flow-ratchet-baseline.json`、`config/raw-number-c-census.json` 與 `c064f082` 相同。

## 4. revalidate／priorEvent 與 r 帳

- 三個 `priorEvent` 都指向同 censusId、在本筆之前最後一筆（當下 active）的 R2 revalidate（第 7–9 筆），而那三筆的 `cross_model_review` 是 R2 的 `ACCEPT`、evidenceRef 指 R2 原件；`targetRefs`、`contractRefs`、`witnessRefs`、`kind`、`fromEvidenceHash`、`machineFindings` 與 prior 相同。
- 前 9 筆 event 與 `c064f082` 完全相同；dispositions 其他鍵也相同。
- report 的 `dispositionSummary` 為 `live 358／retired 3／pending 358／stale []`；`KLedger.events` 只有 3 筆，三筆 conservation 都是 `strict:true r:1 R_H:1 B:1 H:0 B0:1 originHead:0 findings:0`，oracleHash 分別是 `60884523…`／`18b948f9…`／`46523528…`，與 manifest 相同。12 筆歷史 event 不是 12 次扣：`activeEvents`（`scripts/lib/raw-number-state.mjs:325`）以 censusId 為 key 後者覆蓋前者，r 用 censusId 的 Set 計數（`scripts/lib/raw-number-retirement.mjs:676`）。這點與 Pi 原文「12 historical events ≠ 12 retirements」一致。
- **界線（與 R1／R2 相同，在新 base 重驗）**：`230e41f85` 的 dispositions 仍是 0 筆 event、`helperEntries` 0 筆，所以 r=1 是本 PR 的**第一次**扣，不是「main 已退場過、revalidate 不重扣」。

## 5. witness：tool 重跑與獨立差分（本輪都在 R3 bytes 上重跑）

**tool 重跑**（`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r3-20261024/94bcbf59-316c-4a7d-8326-1815ca8041d2/scratchpad/rerun-witness.mjs`，經 static-slot，只寫 scratchpad）：用工作樹的 `materializeMutant` 與工作樹 receipt 的 consumerManifest 呼叫 `runConsumerWitness`。

- 三筆都是 `unmapped`、唯一 target、`exclusive-T-revert` mutant `MATERIALIZED`，span 等於 event 的 targetRefs。
- 重跑結果三筆都是 `UNOBSERVABLE_ON_NULL`、`killed: []`、exit 0/0，與工作樹 receipt JSON 語意完全相同（0 個不同鍵）；過一次 prettier 後與工作樹檔 `cmp` 三份都相同。
- `verifyWitnessReceipt` 對重跑結果回 `false`（工具不會當 KILLED）；`retirementOracle` 等於 manifest 的 oracleHash；receipt 的 `manifestHash`、`sourceManifestHash` 自洽；462 筆 `sourceManifest` 對工作樹 0 筆過期；runtime closure 只有 `AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、`as-of-consumer.mjs` 四檔。

**不經 tool 的獨立差分**（`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r3-20261024/94bcbf59-316c-4a7d-8326-1815ca8041d2/scratchpad/diff-build.mjs`、`/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r3-20261024/94bcbf59-316c-4a7d-8326-1815ca8041d2/scratchpad/diff-compare.mjs`，與 R2 腳本 sha256 相同；輸入從本工作樹的 `asOfPresentation.js`、`numericUtils.js` 與 B0 `1b214cd5` 的 `AsOfLabel.jsx` 重新取出）：

- witness 11 案 × 5 版本（B0／健康／三個 mutant）：0 筆不等於手寫 expected。
- probe：四個 NULL_ZERO 案與 `bad` 三個 slot 都執行 0 次；其他 6 案每個 slot 健康／mutant 各 1 次，值是 `"2026"`／`"10"`／`"08"` 等 capture。照 FIX1 F3，0 次執行只能叫 UNOBSERVABLE，**不是 KILLED**。
- 敵對輸入 11,152 筆、其中 B0 回非 null 7,691 筆：健康版與三個 mutant 對 B0 0 筆不同；`formatAsOfMonthDay` 0 筆不同；三個 slot 共執行 33,360 次，argument 全是 `/^[0-9]{1,4}$/` 字串。本輪輸出 log 與 R2 的 log 逐 byte 相同。

## 6. 簽字模擬、反證與界線示範

在 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r3-20261024/94bcbf59-316c-4a7d-8326-1815ca8041d2/scratchpad/sim` 用 `git clone --shared` 建隔離副本（detached 在 `230e41f85`），把工作樹相對 base 的 33 檔逐 byte 複製過去（`cmp` 33/33），由 `/tmp/claude-1001/-home-chenkuichen-app-test-worktrees-fix-1520-ratchet-r3-20261024/94bcbf59-316c-4a7d-8326-1815ca8041d2/scratchpad/sign-variant.mjs` 填 `cross_model_review`（`reviewerModel: claude-opus-5-5`、`implementerModel: Codex GPT`、本表 hash、`ACCEPT`、`evidenceRef` 本檔路徑，佔位 review 檔），再跑 `node scripts/check-raw-number-ratchet.mjs --base 230e41f85…`。原工作樹沒被改；每個情境前後副本都 reset。

| 情境                                                                                                                     | 結果                                                                 |
| ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| 不簽（現況），本機                                                                                                       | exit 1；3 筆 `UNOBSERVABLE_ON_NULL`＋3 筆 `REVIEW_REQUIRED` BLOCKED  |
| 照本表簽字，本機（unset CI）                                                                                             | exit 0；三筆 `UNOBSERVABLE_ON_NULL REVIEW_ACCEPTED`，637 debt／C=358 |
| 照本表簽字，`CI=1`                                                                                                       | exit 0；同上                                                         |
| 反證：implementer 改成同家族 `claude-sonnet-5-5`                                                                         | exit 1；三筆 `REVIEW_REQUIRED`＋`UNOBSERVABLE_ON_NULL` 都 BLOCKED    |
| 反證：本輪三筆簽 R1 的 `95f4…`／`8eca…`／`b737…`                                                                         | exit 1；三筆 BLOCKED                                                 |
| 反證：第一筆 override span 改 `[1763,1790]`                                                                              | exit 1；只有該筆 BLOCKED，另兩筆 ACCEPTED                            |
| 反證：`ci-static-without-launcher.mjs` 換回 #1514 版                                                                     | exit 1；三筆 `STALE_EVIDENCE` BLOCKED                                |
| 界線示範 A：刪掉本輪三筆，只留 R2 已簽的第 7–9 筆，`CI=1` 與本機各跑一次                                                 | **exit 0／exit 0**；三筆 ACCEPTED（R2 簽字在新 base 機器上仍有效）   |
| 界線示範 B：`package.json` 換成 `230e41f85` 版（沒有 header gate）或 `c064f082` 版（沒有 append-log gate），其他照本表簽 | **兩者都 exit 0**（ratchet 不綁 `package.json`，見 §7）              |
| 界線示範 C：`api/_lib/hybrid-store.js` 換回 #1518 之前 bytes，其他照本表簽                                               | **exit 0**（closure 外的 sourceManifest 條目沒人驗）                 |
| 界線示範 D：`api/_lib/append-log-store.js` 換回 #1519 之前 bytes，其他照本表簽                                           | **exit 0**（這檔根本不在 sourceManifest）                            |

## 7. #1519 與本 feature 的可交換性

- **檔案層**：工作樹相對 `230e41f85` 的 33 檔與 #1519 九檔只交集 `package.json`；#1519 其他 8 檔在工作樹與 `230e41f85` 逐 byte 相同。
- **package 層**：逐 script 比對，#1519 對 `89584eded` 只加 `check:append-log-policy-contract` 一個 key 與 static 鏈一項；本 feature 對 `89584eded`（R2）與對 `230e41f85`（R3）都只加 `check:header-price-sync` 一個 key 與 static 鏈一項；R3 的 script key 集合正好是兩邊的聯集，其餘 script 值都等於「有改的那一邊」。`splitStaticChain`（`scripts/ci-static-without-launcher.mjs`）對工作樹 `package.json` 回 116 項、兩個 gate 都在、launcher 已移除。
- **package gate 的真正守門**（隔離副本實跑）：

  | `package.json` 變體                           | `check-hooks-wired`                                             | `verify-chain-wiring` 的 append-log 案（`tests/scripts/verify-chain-wiring.test.js:343`） |
  | --------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
  | 工作樹 R3                                     | exit 0                                                          | 綠                                                                                        |
  | `c064f082` 版（沒有 append-log script／gate） | exit 0                                                          | **紅**（`expected undefined to be 'vitest run tests/api/append-log-polic…'`）             |
  | `230e41f85` 版（沒有 header script／gate）    | **紅**（RUNNER_MANIFEST 指的 `check:header-price-sync` 不存在） | 綠                                                                                        |
  | R3 只拿掉 static 鏈上的 header gate           | **紅**（「不在 verify:local 的可達 graph……寫了永遠不跑」）      | 綠                                                                                        |
  | R3 只拿掉 static 鏈上的 append-log gate       | **紅**                                                          | **紅**                                                                                    |

  所以兩個 gate 少任何一個都會被 static 裡的既有檢查擋下；擋的是 `check:hooks-wired` 與 chain-wiring 測試，**不是** raw-number ratchet（§6 界線示範 B）。

- **ratchet 層**：raw-number 只掃 `src/components`、`src/hooks`、`src/pages`、`src/lib`，#1519 沒改這些；`resolutionHash`（`d2c7d0a4…`）不變；`check:finite-flow-ratchet` 在工作樹 `PASS · flows=241/99 files · base=230e41f85…`。
- **實跑**（經 static-slot）：`npx vitest run` 9 檔——`tests/design-fidelity/nav-sync-status.test.jsx`、`nav-sync-runtime.test.jsx`、`nav.test.jsx`、`tests/components/Header.test.jsx`、`AsOfLabel.test.jsx`、`tests/api/append-log-policy-contract.test.js`、`append-log-store.test.js`、`storage-diag.test.js`、`tests/scripts/verify-chain-wiring.test.js`——9 檔 406 測試全綠，數字與實作方 `design-api.log` 相同。這只證明兩邊在同一棵樹上互不打架，不是 exact-head CI，也不是 UI 審。
- 結論：可交換。#1519 先進或本 feature 先進，ratchet bytes 與結果都不受對方影響；唯一的文字交會是 `package.json`，而它兩邊各自的 gate 都有既有檢查守著。

## 8. 反駁與界線

1. **「本輪確實必須重簽」不成立；重簽是選擇，不是機器要求。** 與 Pi 原文「重新生成／重新審查可以是本輪整合政策，但不是目前 machine dependency 所強制」同一結論，我補機器證據：§6 界線示範 A 把本輪三筆刪掉、只留 R2 已簽的三筆，新 base 上本機與 `CI=1` 都 exit 0。也就是說，就 raw-number ratchet 而言，R2 的簽字在 #1519 之後原樣有效；本輪 append 只是把 eventId 綁到新 base、把 reviewRefs 指到本檔。我接受這個選擇，但它有代價：每次 main 前進就多三筆 subject 完全相同的 event，而且一旦 append 就**必須**簽（§6 第一列不簽就是 exit 1）。更正版 `root-cause.md:9`、`:17` 與 `create-pr-body.py:12` 已寫對；若 PR body 或 commit message 仍沿用初版「package.json 被簽署」，請照更正版改掉。
2. **header gate 的位置換了，不是原位線性加回。** `c064f082`（R2 簽的版本）把 `npm run check:header-price-sync` 放在 `check:fidelity-skips` 後面（static 鏈第 28 項）；本輪放在 `check:hooks-wired` 後面（`package.json:105` 第 17 項）。集合相同、ci-static 只 pin launcher、我沒找到順序依賴，綠燈時結果一樣；差別只在出錯時哪個 gate 先停。這不影響本審分數（`package.json` 不在 subject），但 `package-integration.json` 的 `onlyAdditionalHeaderScriptAndGate: true` 沒說到位置。修法二選一：把它移回 `npm run check:fidelity-skips &&` 之後，讓 `package.json` 對 `c064f082` 的差異只剩 #1519 那兩處；或在 root-cause／PR body 明寫「位置改到 hooks-wired 之後」與理由。
3. **`root-cause.md:18` 的「不取消任何CI」已經過期**（範圍外，不代簽）。`superseded-r2-cancel-receipt.json`（22:58:46）與 readback（23:00:21）記錄取消了 #1539 自己兩個 queued run（`40089099124`、`40089099156`）；`create-pr-body.py:24` 已寫成「只取消自己已確定過期、仍queued的R2兩個CI run」。請把 `root-cause.md:18` 改成同一句，免得兩份敘述互相矛盾。
4. **簽字腳本與 review 內容的綁定是字串包含。** `.tmp/fix-1520-r3/bind-review.mjs:5`、`:8` 只檢查本檔「包含」三維 10 的 ACCEPT 句與三個 digest；只要有人在本檔引用那句話（例如引述別人的結論），即使結論是別的，腳本也會過。checker 的 `validReview`（`scripts/lib/raw-number-state.mjs:370`）根本不讀內容，這是 R2 §8.4 的同一個缺口。本檔那句話只出現在「結論」一處；簽字前請人工確認，或把腳本改成只認結論段落那一行。不在本 PR 改工具。
5. **`design-api.log` 沒記錄跑了哪 9 檔。** 我照描述挑的 9 檔得到 9／406，與 log 相同，但我無法從 log 證明是同一組檔。建議之後把完整指令寫進 log 開頭。
6. **R2 的兩條機器界線在新 base 仍在。** `CI=1` 對這三筆不會重跑 consumer（`check-raw-number-ratchet.mjs:483-485` 要先過 `verifyWitnessReceipt`，而它要求 `M3_KILLED`，`scripts/lib/raw-number-witness.mjs:254`），所以 UNOBSERVABLE 結論只靠 receipt bytes 綁定加人工重跑；closure 外的 458 筆 sourceManifest 沒人驗（§6 界線示範 C）。follow-up 與 R2 §8.1 相同，不在本 PR 改。
7. **瀏覽器收據（UI 範圍，不影響本審）**：`browser-receipt.json` 兩輪都是 `triggerWidth: 375`，1280 那輪在 `browser.mjs` 先縮到 375 點手機選單再放大，所以 1280 只驗畫面，桌面頁首按鈕的點擊路徑沒被覆蓋；只連 `http://127.0.0.1:31522`，API 與 clock 是合成 fixture。我看過 `browser-375-after.png` 與 `browser-1280-dialog.png`，畫面與收據文字相符。LOCK 第 255 行規則 1 原文是「**資料日只來自完整價格 envelope**」，與 brief 引述相同；LOCK 與 `c064f082` 逐 byte 相同。

## 9. 讓機器接受的前提（缺一就仍是 BLOCKED）

1. `cross_model_review.implementerModel` 必須是非 Anthropic 家族。如果這輪 revalidation 的 source 或 events 實際是 Claude 寫的，本審不算跨模型，要改由 OpenAI 或 Google 家族重審。
2. 三筆 `cross_model_review` 各填：`reviewerModel: "claude-opus-5-5"`、實作方模型、上表 subjectManifestHash、`verdict: "ACCEPT"`、`evidenceRef: "docs/reviews/2026-10-24-header-sync-ratchet-revalidation-r3.md"`；`reviewRefs` 已經是這個路徑，不要改。本檔不在任何 subjectManifest 內，commit hook 重排本檔不影響 hash。
3. 填完後 commit，再對 HEAD 重算 16 檔 hash，與上表 manifest 相符才有效；這次 index 與工作樹一致，不像 R2 有 index 落後的問題。
4. override 的 findingHash 與 positions 照上表，不得合併或改順序；`REVIEW_REQUIRED` 只能靠有效簽字消掉。
5. 之後 16 檔任何一檔 bytes 再變（包括 main 再前進而工具檔、LOCK 或 `package-lock.json` 變動），本審就不適用。只有 closure 外或 sourceManifest 外的檔變動時，機器不會要求重審（§6 界線示範 A、C、D），要不要再 append 由實作方決定並在 root-cause 寫明理由。

## 未驗證／不宣稱

- 沒跑 `verify:local:static` 全鏈、`test:raw-number-ratchet` fixtures、`test:raw-number-ratchet-mutations`、`check:raw-number-ratchet-closure`；工具檔與 main 相同，它們的結果是 main 的事。
- 沒驗 GitHub CI、exact-head required checks、merge 或部署；R1 #1534 與 R2 #1539 的 CI 狀態綁舊 head／舊 base，不能當本輪驗收，本審也不代簽。`header.log`、`typecheck.log`、`js-critical.log`、`build.log`、瀏覽器收據我只核對了 log 與 exit 檔，沒有重跑；瀏覽器是合成資料，不是正式行情或桌面點擊驗收。
- 35 個 UI mutation 本輪沒重跑，我不背書；Header UI 與契約 10 其他條款不在本審範圍。
- 沒驗實作者模型身分（§9.1）；Pi 原文是同模型家族的唯讀判讀，我讀它是為了逐條對照，不把它算成第二個跨模型簽字。
- 簽字模擬用的是佔位 review 檔與隔離副本，證明的是「照 §9 填好後 checker 會接受」，不是工作樹已經通過。
