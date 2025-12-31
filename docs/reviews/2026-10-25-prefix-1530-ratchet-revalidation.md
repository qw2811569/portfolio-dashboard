# #1530 raw-number 三筆 revalidate 窄審 R2（base 8284044ef）

- 審核方：Claude Code（`claude-opus-5-5`，Anthropic 家族）
- 實作方：依 brief 為 Codex（OpenAI 家族）；我從檔案無法鑑別實作者身分
- 審核時間：2026-10-25(Sun) 08:54 +0800
- methodology：`static-diff+light-hash-recompute+r1-original-evidence-read`（工作樹 bytes 實算 hash、JSON 結構比對、`prettier --check`／`--stdin-filepath` 量測；raw checker、universe、整組 static、types、558 suite 依 brief 本輪**沒有**重跑，改讀 R1 原件與 Codex 原件）
- 執行根：`/home/chenkuichen/app/test.worktrees/prefix-1530`，host `jcv-code-dev`；HEAD＝原 remote `f6d0cec85d6e2b82ecad9f96582b821858781bbf`，`MERGE_HEAD`＝base `8284044ef41840cf4d41c2005f76819f5680d546`（merge 進行中，尚未 commit）
- 審查當下 bytes：`config/raw-number-ratchet-dispositions.json` sha256 `2213e1aa94ae5202013820467f2a5640ba08e6dca62ae2105d5f3a371c9a9159`、`package.json` `00513b478606df965ad3492df3c1ff3d7ac05404d9546ca1dbcf17e02f5cfeb4`、`tests/e2e/fixtures/global-tap-target-inventory.json` `15e61f0f1d917c0068fdf7f84fc7898178325c257826b7209139600f6559fbb9`
- 範圍：只審相對 base 的三筆 `action: "revalidate"` event（censusId `9d2aaf63`／`a2586c95`／`b11eb37e`）、三份 as-of receipt、`package.json` 整合、tap inventory `reachableFiles` 422→424。chips runtime／tests 五檔依 brief 與舊 PR 同 bytes，本輪不審；不審 UI、CI、merge、部署，也不宣稱它們通過。R1 原件不改。

## 結論

**REJECT（correctness 10／regression-safety 9／coverage 10）**。三個 digest 逐一 REJECT：

| censusId                                                           | 本輪 revalidate eventId                                            | subjectManifestHash（本輪審的）                                    | 裁決   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------ |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `3c1b76afa8fd9dfdebb8c05e5075a1a8a4a8a41dccdeecb7e3852aac34f4c82a` | `f7a6f0a738754cc5c5502e3cd01d7a678a79fde53b9269333a30d90095cbb63d` | REJECT |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `fd3833fd223c562feced28295fd39c9f55da3405968b84ab668448fc9470a1c4` | `79237cc0a8b2103beec02b9187c3ddcfe6f137ffaac9fda2a829e5709d1a043b` | REJECT |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `588e8f33f4dd685adbebd8dfef5f3101168de89e8363a4a267b49f37d9e41c54` | `8b9e0efa016e13359f123c8e6c872d68d3fc819e616e8808553d956d5fe597cf` | REJECT |

一句話：三個 digest 綁的是**沒過 prettier 的 receipt bytes**，但 repo 的 pre-commit 會對所有 `*.json` 跑 `prettier --write`，base 的 receipt 與上一輪簽字的 receipt 也都是 prettier 穩定版。只要這三份 receipt 經過任何一次有 hook 的 commit，bytes 就被改掉，三筆一起變回 `STALE_EVIDENCE` BLOCKED（R1 已用真 checker 實跑證明）。除此之外，digest、override、append、package、inventory 我都核對過，沒有發現別的問題；修法是一條指令加重算，見 §4，修完後下一輪只需比對三個 hash。

| 維度              | 分數 | 依據                                                                                                                                                                                                              |
| ----------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | §2.1 三個 digest 用工具 `hash` 重算與 `new-subjects.json` 相同；16 檔 × 3 對工作樹全 fresh；§2.3 override findingHash／positions 由 `hash({code, positions})` 重算相符，span 取出 `toNullableNumber(match[1..3])` |
| regression-safety | 9    | §1 F1：三份 receipt `prettier --check` 失敗，hook 改寫後 digest 作廢；base 與上一輪都是 prettier 穩定版，本輪退回同一類事故的暴露面                                                                               |
| coverage          | 10   | §2.4 R1 `CI=1` 真 checker 全量 violations 只剩預期 6 筆、0 筆 STALE／SUBJECT_MANIFEST_INCOMPLETE；§2.5 package delta；§2.6 inventory entries 由 fingerprint 獨立比對                                              |

## 1. 阻擋缺陷 F1：receipt bytes 不是 prettier 穩定版

**事實（本輪量測，`claude-r2-evidence/prettier-stability.log`、`prettier-check-head.log`，prettier 3.8.1）：**

| receipt               | base 8284044ef sha256（prettier 穩定） | 本輪工作樹 sha256（subject 綁的） | prettier 後 sha256                                                 |
| --------------------- | -------------------------------------- | --------------------------------- | ------------------------------------------------------------------ |
| `as-of-9d2aaf63.json` | `f71e5b64…`，穩定                      | `758e05021db3bac4…`，**不穩定**   | `4aed247b8f4d0b62e25fe727d63a9cac54f74455b46cdbdc47eb522507315f21` |
| `as-of-a2586c95.json` | `a79dc319…`，穩定                      | `3ddc880da761c47a…`，**不穩定**   | `51a4c51fd944dbef6e6402ae360d0cc2c9bdd32be82668d4a9774b6058f43c54` |
| `as-of-b11eb37e.json` | `5f3b0682…`，穩定                      | `b88022d613b99f98…`，**不穩定**   | `37d81ecdd842645997224cb334a978853a4b95198e0a068427b998676dd13b57` |

- 差在哪：`.tmp/prefix-1530/prepare-revalidation.mjs` 用 `writeFileSync(witness, json(receipt))` 直接寫 `JSON.stringify(…, null, 2)`，所以 `mutantDiff.range` 被展開成四行；base 版是 prettier 的 `"range": [1763, 1789]` 一行。內容相同：prettier 前後 `JSON.parse` 完全相等（3/3）。
- 會在哪裡被改：`package.json:201-208` 的 `lint-staged` 對 `*.{json,md}` 跑 `prettier --write`，由 `.husky/pre-commit:33` `npx lint-staged` 呼叫。`.prettierignore` 沒有列 `tests/fixtures/header-price-sync/`。
- 改了會怎樣：subject 檔案 hash 由 `scripts/lib/raw-number-state.mjs:343-348` 逐檔比對，receipt 一變就進 `fresh`；`scripts/check-raw-number-ratchet.mjs:566-577` 的 override 需要 `!fresh.length`，所以 `UNOBSERVABLE_ON_NULL` 失去接受資格。R1 `claude-evidence/signed-sim.log` 的 `signed-prettier` 變體就是這個情境，用真 checker（`CI=1`）實跑：exit 1，三筆 `STALE_EVIDENCE` BLOCKED（deps 正是三份 receipt）＋三筆 `UNOBSERVABLE_ON_NULL` BLOCKED。是 fail-closed，不會偷偷放行；但簽好的字當場作廢。
- 為何算缺陷而非只是操作注意：base 的三份 receipt 與 base dispositions 都 prettier 穩定（本輪 `--stdin-filepath` 實測），上一輪 #1520 R3 簽字原文也寫明「tool 重跑三份 receipt 經 prettier 後與工作樹逐 byte 相同」——慣例就是 consumer 輸出再過 prettier 才算 hash。本輪的 bytes 只在「commit 時 hook 沒跑」才保得住；這棵 worktree 目前沒有 `.husky/_`（`core.hooksPath=.husky/_` 指向不存在目錄），等於靠一個已知的 hook 失效狀態保住簽字 bytes，任何人照記憶規則補跑 `npx husky` 後再 commit，或在主 checkout 解衝突再 commit，都會觸發。
- 次要（同一修法順手處理，不影響 digest）：`config/raw-number-ratchet-dispositions.json` 也被 `json(d)` 重新序列化，`git diff 8284044ef` 因此出現約 60 行舊 12 筆 event 的排版刪除（span、witnessRefs、reviewRefs、roles 從單行變多行）。語意值完全相同（§2.2），但 diff 看起來像改了歷史，審 append-only 的人會被誤導；有 hook 的下一次 commit 也會再翻回去。prettier 後 `json(parsed)` 不變、三個 digest 不變（`predict-prettier-digests.jsonl` 的 `dispositionsPrettierSemanticEqual: true`、`digestUnchangedByDispositionsPrettier: true` ×3）。

## 2. 已核實的部分（下一輪可沿用，除非 bytes 變）

### 2.1 三個 subjectManifestHash

- 工具 `hash`（`scripts/lib/raw-number-inventory.mjs:43-47`：字串直接 sha256，物件先 `JSON.stringify(v, null, 2) + "\n"`）對 dispositions 第 13–15 筆 `subjectManifest` 重算，三個值與 `new-subjects.json` 相同；manifest 物件、eventId、priorEvent、override 也與 `new-subjects.json` 逐鍵相同（`claude-r2-evidence/r2-digest.jsonl`）。
- 16 檔 × 3 對工作樹 bytes 重算全部相符（`r2-check.json` 的 `allFilesFresh: true` ×3），與 `final-subject-freshness.txt` 一致。
- 與 prior（base 最後一筆 revalidate）比：`resolutionHash` 由 `d2c7d0a4…` 變 `7cdf7e6a5afc9ac7f955bec5824f18e77f2bb0684333d1d3834bd79a3ac5fb5c`；`oracleHash` 三筆都不變；檔案集合不變，只有各自那份 receipt 的 hash 變了（`fileDiffVsPrior` 各 1 筆、`filesRemovedVsPrior` 0）。event 與 prior 只差 `eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`、`cross_model_review` 五鍵；`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 相同。三筆 `cross_model_review` 目前為 `null`，`reviewRefs` 是本檔路徑。

### 2.2 append-only

`base-dispositions.json`（`git show 8284044ef:`）對工作樹：頂層鍵順序相同；`version`、`policyVersion`、`live`（358）、`helperEntries`（`[]`）、`proposals` 全等；前 12 筆 event 以 `json()` 比對逐筆相同；只多 3 筆，`priorEvent` 都指向同 censusId 在 base 的最後一筆。對應 checker 的 `validateDispositions` append 檢查（`scripts/lib/raw-number-state.mjs:217-222`）。原 PR 分支相對 merge-base `092d16d3` 沒有改 dispositions，所以「main 版＋3 筆」就是正確合併，沒有遺失 PR 端 delta。與 `history-override-check.txt` 一致；注意它說的「byte-value」是 `json()` 值相等，不是文字相等（見 F1 次要）。

### 2.3 override 精確比對

- 三筆 override 與 prior override 整個 JSON 相同（含 rationale），沒有擴充 code、沒有新 allowlist、沒有新 debt。
- `hash({code: 'UNOBSERVABLE_ON_NULL', positions})` 重算等於三個 findingHash（`b0a5be72…`、`d3495cca…`、`2478f2f0…`）；positions 鍵順序是 `file,owner,span,revision,roles`，與 checker 產生 finding 的順序相同（`scripts/check-raw-number-ratchet.mjs:557-565`）；position 檔案在 subject 內。
- R1 `override-match.log`（讀 R1 `CI=1` 報告的完整 `violations`，未過濾）逐筆 `hashMatch: true`、`positionsMatch: true`。
- 三個 span 在目前 `src/lib/asOfPresentation.js` 取出 `toNullableNumber(match[1])`／`[2]`／`[3]`。`UNOBSERVABLE` 的判讀成立：`asOfPresentation.js:46-56` 先擋空字串與 regex 不符，capture 只會是非空數字字串，`toNullableNumber` 與 `Number` 對可達輸入等值；R1 `independent-consumer.json` 四個 NULL_ZERO 案 healthy／mutant probe 都是 0、`anyDifference: false`。不能改報 `M3_KILLED`（`scripts/lib/raw-number-witness.mjs:116`、`:254`）。

### 2.4 freshness 與 resolution（讀 R1 原件，本輪未重跑 checker）

- R1 `ratchet-report-unsigned-base-main-ci.json`（`CI=1`，08:19:45 起跑）的完整 violations 只有 6 筆：三筆 `UNOBSERVABLE_ON_NULL` 與三筆 `REVIEW_REQUIRED`，全在 `src/lib/asOfPresentation.js`；`STALE_EVIDENCE`、`SUBJECT_MANIFEST_INCOMPLETE` 都是 0；`FAIL 637 debt; C=358`、`newSites 0`、`stale []`，與原 queue log 的 debt 數相同（沒有成長）。
- 這份報告對應的就是目前 bytes：subject 相關檔與 dispositions、receipt 的 mtime 都早於 08:19:45（最晚是 tap inventory 08:14:13，且不在 universe 內）；`find src scripts config tests/fixtures/header-price-sync docs/design-handoff package*.json -newermt '2026-10-25 08:19:45'` 結果為空。
- 因此 `resolutionHash 7cdf7e6a…`、三個 `oracleHash` 與 subject 完整性，都由真 checker 在目前 bytes 上驗過；R1 `independent-consumer.json` 另外獨立算出 `resolutionHash` 相同、`recomputedSubjectEqualEvent: true`。

### 2.5 package 整合

`git diff 8284044ef -- package.json` 只有一行：`check:chips-core-winner-contract` 前面加 `tests/api/chips-day-completeness.test.js`，與原 PR 相對 merge-base 的 delta 相同。R1 `dupkeys.log`：package.json、dispositions、三份 receipt per-object duplicate key 0；`wt.scripts == main.scripts + PR value: true`；`verify:local:static` 鏈 main 117 項、工作樹 117 項相同；`dup-negative.json` 是會被抓到的反例。Codex `chips-contract.log` 6 files／558 passed、exit 0；`types.exit` 0（critical checkJS 14 roots／19 closure）；`prepush-after-inventory.exit` 0。R1 `package-gates.log` 等 slot 超過 600 秒後被終止，**沒有結果，不算證據**。

### 2.6 tap inventory 422→424

- merge-base `092d16d3` 是 420。main 新增 `src/lib/asOfPresentation.js`、`src/lib/priceSyncPresentation.js`（+2＝422），本 PR 新增 `src/lib/chipsCoreDomain.js`、`src/lib/chipsDayCompleteness.js`（+2＝422）；兩邊文字都改成 422，所以 git 合併不衝突但值錯，真值是 424。兩個 chips 新檔經 `src/lib/chipsCoreWinner.js:4`、`:14`、`:17` 接進圖。
- `git diff 8284044ef` 對 inventory 只有 `reachableFiles` 一行；`entries` 238 筆與 base 相同。
- 424 掩蓋不了漏件：check 模式另外用 fingerprint 雙向比對 live candidates 與 `entries`（`scripts/check-global-tap-target-inventory.mjs:797-811`，缺件或多件都紅），`baseline` 四欄必須等於 derived（`:738-749`）。R1 `tap-inventory.log` 是 check 模式（`PASS 238 candidates (68 JSX, 170 createElement) across 424 reachable files`，exit 0），不是 `--write`。

## 3. 對 Codex 原文逐條

1. **「global resolution stale 是真正原因」**（`root-cause.md`「真正原因是新main #1543 與本PR的 import universe 相互影響」）：**concede**，並補一個不必重跑 checker 的演繹證明。base 最後三筆 event 的 16 檔對「合併後、revalidate 前」的 index blob 逐一重算，0 筆不符（`claude-r2-evidence/old-subject-vs-index.jsonl`）；policy 相同；oracle 不變（新 event 沿用同值，且 R1 `CI=1` 報告沒有 `M1-M4-oracle`）。`subjectFresh`（`scripts/lib/raw-number-state.mjs:337-353`）剩下唯一能進 `mismatches` 的就是 `resolution-map`。universe 收的是全 repo supported 檔的 import 解析（`scripts/lib/raw-number-source.mjs:242-288`），PR 新增的邊在 `chipsCoreWinner.js:4/14/17`、`chipsDayCompleteness.js:3-10`、`chipsCoreDomain.js:3`。queue log 只出現 `UNOBSERVABLE_ON_NULL` 與 `STALE_EVIDENCE` 兩種 BLOCKED、沒有 `REVIEW_REQUIRED`，也對得上：舊 review 對舊 subject 仍有效，override 卻需要 `!fresh.length`（checker `:566-577`），historical 降級又要求 local 全部是 STALE（`:580-587`）。小註：`root-cause.md` 寫 `raw-number-state.mjs:337-352`，函式實際到 353，不影響結論。
2. **「重跑 consumer 是否機械必須」**：同意 Pi 原文「重跑 receipts 是合理的證據刷新，不是本次 stale 的直接機械必要條件」，也同意 Codex 已採納的說法。理由：新 eventId 使 `priorApproved` 為 false（checker `:433-435`），receipt 改從 head 讀；`runtimeFresh` 只看 AsOfLabel、asOfPresentation、consumer 與 target 的 closure（`:465-480`），這些檔都沒變；而且 UNOBSERVABLE receipt 永遠不會讓 `killed` 成立（`:499-501` 要 `M3_KILLED`），所以 `:505` 的 `UNOBSERVABLE_ON_NULL` 與 receipt 有沒有刷新無關。**我補一點**：正是這次可省的重跑，把 base 原本 prettier 穩定的 receipt 換成不穩定 bytes，引入 F1。重跑本身的內容是對的：prettier 後與 base 只差 `sourceManifest` 的三個 chips 項與 `sourceManifestHash`（`base-vs-prettier-head-9d2aaf63.diff`），R1 獨立重跑 bytes 與磁碟相同、`receiptEqualMainExceptSourceManifest: true`。
3. **「424 是否掩蓋 entries 漏件」**：**反駁這個疑慮**，見 §2.6：entries 由 fingerprint 獨立比對，baseline 必須等於 derived，不靠數字。
4. **執行紀律偏差**（`root-cause.md` 末段，`reproduce-report.json` 0 bytes 未當證據）：認可其揭露；本輪沒有引用該檔。

## 4. 修法與下一輪最小驗收

建議 A（保留刷新後的證據、回到 base 慣例）：

1. 對三份 receipt 與 dispositions 跑 `npx prettier --write tests/fixtures/header-price-sync/as-of-9d2aaf63.json tests/fixtures/header-price-sync/as-of-a2586c95.json tests/fixtures/header-price-sync/as-of-b11eb37e.json config/raw-number-ratchet-dispositions.json`。
2. 三筆新 event 的 subjectManifest 只把各自 receipt 那一項換成 prettier 後的 hash，其餘（含 `resolutionHash`、`oracleHash`）不動；同步更新 `new-subjects.json`。
3. 確認 `prettier --check` 對這四檔通過；commit 後用 `git show HEAD:<path> | sha256sum` 對三份 receipt 再量一次，必須等於下表。

我先算好的對照值（**這不是簽字**，只是讓下一輪變成相等比對；檔案真的改完、下一輪讀過才簽）：

| censusId   | receipt prettier 後 sha256                                         | 預期新 subjectManifestHash                                         |
| ---------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `9d2aaf63` | `4aed247b8f4d0b62e25fe727d63a9cac54f74455b46cdbdc47eb522507315f21` | `2313601c390eb947900efa5ae73d0e4f53d02d48b5fb528d2fdc295e1c1ac512` |
| `a2586c95` | `51a4c51fd944dbef6e6402ae360d0cc2c9bdd32be82668d4a9774b6058f43c54` | `50cca2bc113e17f8af696dfd06f4f59ee09d4fc6123f1f46b0a8f67005e06de1` |
| `b11eb37e` | `37d81ecdd842645997224cb334a978853a4b95198e0a068427b998676dd13b57` | `34dbe54e0a5fa958b7499d074bf6759091af4f330d0c925468891b57bf2094a7` |

（`claude-r2-evidence/predict-prettier-digests.jsonl`。這三個 prettier hash 也與 R1 `prettier-*.formatted.json` 相同。）

替代 B：還原 base 的三份 receipt（不重跑），subject 對 prior 只差 `resolutionHash`。依 §3 第 2 點也合法，但 receipt 內的全域 `sourceManifest` 會留著舊 chips hash；我傾向 A。

下一輪若三個 digest 與上表相同、且 §2 列的其他檔 bytes 未變，只需核：三份 receipt prettier 穩定、四檔 `prettier --check` 通過、digest 重算相等、override 未動、R1 `CI=1` 報告的 6 筆結構在新 bytes 上不變（這一項會需要主責或下一輪實跑一次真 checker，因為 receipt bytes 變了）。

## 5. 界線（本輪沒驗、不宣稱）

- 本輪沒有重跑 raw checker、universe、整組 static、types、558 suite；這些結論來自 R1 與 Codex 原件，原件路徑見 §6。
- R1 `signed-sim` 是 in-memory overlay 模擬，不是原生簽字後成功；原生成功要等主責 binding 後實跑真 checker／CI。
- 全域 resolution map 是 subject 的一部分（`raw-number-state.mjs:351-352`）：本 PR 合併前，main 若再有任何 import 變動，三筆會再度 stale，需要再 revalidate。這是 checker 設計，不是本 PR 缺陷，但會影響合併順序。
- prettier 量測用的是 repo 安裝的 3.8.1。

## 6. 證據

本輪（`.tmp/prefix-1530/claude-r2-evidence/`，sha256）：

- `r2-check.mjs` `c12a8914f52b44ad0b0101aa9a766656be661e5cd91a2ed8b0398cbf54d215ce` → `r2-check.json` `14584ff0bd6ce2c239a959a08842e3094cf87bd45d1a0369b498b3fef8f1fe7a`（append、prior 差異、freshness、override）
- `r2-digest.mjs` `b5b1e9a44a672ef43eef12ab1f5b40ba3337e1fa56678ddb397cac10397cab5a` → `r2-digest.jsonl` `92d4b1e852b9d100f4a165b827f77bdbb118cdcd0e61c01f0db0073503585045`（三個 digest 重算）
- `old-subject-vs-index.mjs` `47433b4200492c0861b90307acea851618f029142eddbbdcfd79072a18f6f481` → `old-subject-vs-index.jsonl` `624d4d9d62ff2ce769b955b8fb9dd35176d8221b7cb1e119642ff33b7a1392b8`（根因演繹）
- `predict-prettier-digests.mjs` `bb3521ace1a21366cf79dad846f8201fb10ac752793c52737455837d97129dbd` → `predict-prettier-digests.jsonl` `ae82848d10672534812b934a7541fc1033606817bb07014cd27aa0a339776bfd`（修法對照值）
- `prettier-check-head.log` `44d864489e8390549b56f9fb5240e862109791bd1fe1069f7e77b479d2744083`、`prettier-stability.log` `92392f976e24dcddf29de718c51b4f5efe7ec1791fd94e9f01f729dea091e199`、`base-vs-prettier-head-9d2aaf63.diff` `dd170c5326119b288e8094a7051d563183c781b975d0824b1739411472dcfad0`
- `base-dispositions.json`、`base-as-of-*.json`：`git show 8284044ef:` 的原樣副本

引用的 R1 原件（`.tmp/prefix-1530/claude-evidence/`）：`ratchet-report-unsigned-base-main-ci.json`（只讀結構，未整份載入）、`override-match.log`、`independent-consumer.json`、`signed-sim.log`、`dupkeys.log`、`dup-negative.json`、`tap-inventory.log`、`prettier-*.formatted.json`、`package-gates.log`（無結果）。Codex 原件：`root-cause.md`、`pi-review.md`、`chips-contract.log`、`types.log`、`prepush-after-inventory.log` 與各 `.exit`。

# #1530 raw-number 三筆 revalidate 窄審 R3：F1 格式修復（base 8284044ef）

- 審核方：Claude Code（`claude-opus-5-5`，Anthropic 家族）
- 實作方：依 brief 為 Codex（OpenAI 家族）；我從檔案無法鑑別實作者身分
- 審核時間：2026-10-25(Sun) 09:18 +0800
- methodology：`static-diff+light-hash-recompute+prettier-eslint-stability+checker-source-read`（工作樹 bytes 實算 hash、JSON 值與路徑級 diff、`prettier --check`／`--stdin-filepath` 兩次冪等、`eslint --fix-dry-run`、讀 checker 原始碼確認 receipt 的讀法；raw checker、universe、整組 static、types、558 suite 依 brief 本輪**沒有**重跑）
- 執行根：`/home/chenkuichen/app/test.worktrees/prefix-1530`，host `jcv-code-dev`；HEAD `f6d0cec85d6e2b82ecad9f96582b821858781bbf`，`MERGE_HEAD` `8284044ef41840cf4d41c2005f76819f5680d546`（merge 仍未 commit）
- 審查當下 bytes：`config/raw-number-ratchet-dispositions.json` sha256 `5abf8c806aacb6d6b296381114b7d87bff549617fd695cb1718fc90033f89d8b`；`package.json` `00513b478606df965ad3492df3c1ff3d7ac05404d9546ca1dbcf17e02f5cfeb4`、`tests/e2e/fixtures/global-tap-target-inventory.json` `15e61f0f1d917c0068fdf7f84fc7898178325c257826b7209139600f6559fbb9`（兩檔與 R2 記錄相同）
- 範圍：只審 R2 F1 的修復，也就是三份 receipt 與 dispositions 的 prettier 化，以及三筆 event 的 subject digest 是否精確等於 R2 §4 預測值。R2 §2 已核實、bytes 沒變的部分沿用 R2，不重審。R2 原文逐字保留在本檔上方。

## 結論

**ACCEPT（correctness 10／regression-safety 10／coverage 10）**，可供主責 binding。三個 digest 逐一 ACCEPT：

| censusId                                                           | revalidate eventId                                                 | subjectManifestHash（本輪審的）                                    | 裁決   |
| ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------ |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `3c1b76afa8fd9dfdebb8c05e5075a1a8a4a8a41dccdeecb7e3852aac34f4c82a` | `2313601c390eb947900efa5ae73d0e4f53d02d48b5fb528d2fdc295e1c1ac512` | ACCEPT |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `fd3833fd223c562feced28295fd39c9f55da3405968b84ab668448fc9470a1c4` | `50cca2bc113e17f8af696dfd06f4f59ee09d4fc6123f1f46b0a8f67005e06de1` | ACCEPT |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `588e8f33f4dd685adbebd8dfef5f3101168de89e8363a4a267b49f37d9e41c54` | `34dbe54e0a5fa958b7499d074bf6759091af4f330d0c925468891b57bf2094a7` | ACCEPT |

R2 的 REJECT 原因是 receipt 沒過 prettier，commit hook 一跑就會改掉 bytes，簽好的 digest 當場作廢。這輪三份 receipt 已經是 prettier 穩定版，hook 再跑也不會改；三個 digest 跟 R2 預測值逐字相同；除了各自那份 receipt 的 hash，manifest、override 和其他檔案都沒動。

這個 ACCEPT 只代表「這三個 subject 我看過、內容對」。它**不是**機器簽字通過：真 signed checker、prepush、native exact-head CI 都還沒跑，要等主責 binding 之後實跑。

| 維度              | 分數 | 依據                                                                                                                                                                                |
| ----------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| correctness       | 10   | §1.2 三個 digest 用工具 `hash` 重算，等於 R2 預測值、等於 `new-subjects.json`；對 R2 審過的 manifest 逐路徑比，只有 `$.files.14.hash` 不同；16 檔 × 3 全 fresh                      |
| regression-safety | 10   | §1.1 三份 receipt 與 dispositions prettier 穩定且兩次冪等；§1.3 18 個 subject 檔在 hook 下都不會被改寫；dispositions 對 base 變成純追加（+324／−0），R2 次要問題一併解決            |
| coverage          | 10   | §1.4 checker 只用 JSON 值讀 receipt，格式化前後 JSON 值完全相同，唯一吃 bytes 的地方就是 subject hash；Codex 09:13 跑完的 unsigned 原件只剩預期 6 筆 BLOCKED、0 筆 `STALE_EVIDENCE` |

## 1. 這輪核對了什麼

### 1.1 F1 修好了：receipt 與 dispositions 都是 prettier 穩定版

（`claude-r3-evidence/r3-check.json`，prettier 3.8.1）

| receipt               | 目前 sha256                                                        | 等於 R2 預測 | 等於 R1 `prettier-*.formatted.json` | prettier 穩定／冪等 | JSON 值等於修復前 |
| --------------------- | ------------------------------------------------------------------ | ------------ | ----------------------------------- | ------------------- | ----------------- |
| `as-of-9d2aaf63.json` | `4aed247b8f4d0b62e25fe727d63a9cac54f74455b46cdbdc47eb522507315f21` | 是           | 是（逐 byte）                       | 是／是              | 是                |
| `as-of-a2586c95.json` | `51a4c51fd944dbef6e6402ae360d0cc2c9bdd32be82668d4a9774b6058f43c54` | 是           | 是（逐 byte）                       | 是／是              | 是                |
| `as-of-b11eb37e.json` | `37d81ecdd842645997224cb334a978853a4b95198e0a068427b998676dd13b57` | 是           | 是（逐 byte）                       | 是／是              | 是                |

- 「修復前」用的是 R1 留下的原樣副本 `claude-evidence/prettier-*.json`；它們的 sha256 等於 R2 審的那三個舊 hash（`758e0502…`、`3ddc880d…`、`b88022d6…`），所以比對對象就是 R2 當時的 bytes。
- 跟 base 比，三份 receipt 的 JSON 值只差 `sourceManifest` 的三個 chips 項（新增 `chipsCoreDomain.js`、`chipsDayCompleteness.js`，更新一個 `sourceHash`）與 `sourceManifestHash`；`git diff 8284044ef` 各 +10／−2。R2 抓到的 `mutantDiff.range` 四行展開已經消失，回到 base 的單行寫法。
- dispositions：`prettier --stdin-filepath` 輸出與磁碟逐 byte 相同，再跑一次也不變。`git diff --numstat 8284044ef` 是 **+324／−0**，舊 12 筆 event 沒有任何一行被刪或改排版，R2 §1「次要」提到的「看起來像改了歷史」的 diff 已經沒有了。`format-repair.log` 的 `All matched files use Prettier code style!` 與我的量測一致。

### 1.2 三個 digest 與 manifest 的差異

- 工具 `hash`（`scripts/lib/raw-number-inventory.mjs:43-47`）對 dispositions 第 13–15 筆的 `subjectManifest` 重算，三個值都等於 R2 §4 預測值，也等於 `new-subjects.json` 的 `subjectManifestHash`；`new-subjects.json` 的 eventId、priorEvent、manifest、override 與 dispositions 逐鍵相同。
- 跟 R2 審過的版本比：Codex 留了 `new-subjects-r2-rejected.json`，我先確認它三筆 manifest 的 hash 正好是 R2 表上的 `f7a6f0a7…`、`79237cc0…`、`8b9e0efa…`，所以它就是 R2 當時審的內容。對它做路徑級 diff，三筆都**只有** `$.files.14.hash` 一個路徑不同，也就是各自那份 receipt。檔案集合相同，`resolutionHash`、`oracleHash`、`eventId`、`priorEvent`、`override` 全部相同。
- 對 base 的 prior event 比，不同的鍵仍是 R2 列的那五個：`eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`、`cross_model_review`；`reviewRefs` 仍只有本檔路徑，`cross_model_review` 仍是 `null`。
- 16 檔 × 3 對目前工作樹重算 hash，`staleFiles` 全空，與 `final-subject-freshness-formatted.txt` 一致。
- dispositions 頂層鍵順序、`version`、`policyVersion`、`live`、`helperEntries`、`proposals` 都等於 base，前 12 筆 event 以 `json()` 比對逐筆相同。

### 1.3 formatter 還會不會改到 subject bytes：不會

（`claude-r3-evidence/r3-formatter-stability.log`、`r3-formatter-stability-note.txt`）

- 三筆 subject 合起來共 18 個檔。`lint-staged`（`package.json` 的 `lint-staged` 區）只處理 `*.{js,jsx}`（`eslint --fix` 加 `prettier --write`）和 `*.{json,md}`（`prettier --write`）；`.mjs` 不在範圍內。
- 落在範圍內的 8 個檔（3 份 receipt、`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、NAV-HEADER LOCK、`package-lock.json`）`prettier --check` 全過；3 個 js／jsx 跑 `eslint --fix-dry-run`，都沒有 `output`，也就是 eslint 不會改寫任何一個字。
- 這點對 merge commit 特別重要：merge commit 時 staged 清單包含 main 那邊帶進來的檔，`AsOfLabel.jsx`、`asOfPresentation.js`、LOCK 都是 staged，hook 一定會碰到它們。量測結果是碰到也不會變。
- dispositions 不在任何 subject 裡（checker 遇到會直接報 `self-referential manifest`，`scripts/lib/raw-number-state.mjs:346-347`），本檔路徑也不在 subject 裡，所以 binding 寫入 `cross_model_review`、之後再 prettier dispositions、往本檔追加內容，都不會讓三個 digest 失效。

### 1.4 為什麼不重跑 checker 也能確定結果不變

- checker 讀 receipt 只有兩種方式：`readJson`（`scripts/check-raw-number-ratchet.mjs:439`）與 `JSON.parse(headRead.read(ref))`（`:520`），兩者都只看 JSON 值。格式化前後 JSON 值完全相同（§1.1），所以 `verifyWitnessReceipt`、`runtimeFresh`、`SUBJECT_MANIFEST_INCOMPLETE` 這些判斷結果不可能改變。
- 唯一吃 receipt bytes 的地方是 `subjectFresh` 的逐檔 hash（`scripts/lib/raw-number-state.mjs:348`），新的 manifest 已經換成格式化後的 hash（§1.2）。
- `resolutionHash` 也不受影響：resolution map 只收 `supported` 檔案（`.js`、`.jsx`、`.mjs`、`.cjs`，`raw-number-inventory.mjs:41`、`:52`）的 import 路徑對應（`raw-number-source.mjs:242-288`），`.json` 不會被解析；`sourceClosure` 遇到非 supported 檔也直接跳過（`raw-number-source.mjs:300`）。
- 我另外用 `grep` 搜了 `scripts`、`tests`、`src`、`api`、`.github`，除了 dispositions 的 `witnessRefs` 之外，沒有任何程式按 bytes 讀這三份 receipt。
- 佐證（不是我跑的、也不是原生 PASS）：Codex 的 `formatted-unsigned.log` 在 brief 送出後於 09:13 跑完，等 slot 870 秒後執行，時間晚於四檔最後修改的 08:58:28。輸出只有三組 `UNOBSERVABLE_ON_NULL`／`REVIEW_REQUIRED` BLOCKED，沒有任何 `STALE_EVIDENCE`，`FAIL 637 debt; C=358`，exit 1。這跟 R1 `CI=1` 報告的 6 筆結構與 debt 數相同；exit 1 是預期的，因為還沒簽字，`REVIEW_REQUIRED` 本來就會擋。限制：這份 log 只有摘要行，沒有 JSON 報告，執行指令也沒寫在 log 裡，所以我只把它當佐證，不當作 `CI=1` 的完整重驗。

### 1.5 R2 之後有沒有別的檔被改

`find` 2026-10-25 08:54 之後修改、`.tmp`／`node_modules`／`.git` 以外的檔：只有 dispositions、三份 receipt、本檔（08:56 複製的 R2 原文）、`docs/status/ai-activity*.json` 兩檔。後兩檔被 `.gitignore:66-67` 忽略，是活動紀錄，不在候選內。`package.json` 與 tap inventory 的 sha256 等於 R2 記錄值。

## 2. 對 Codex 原文逐條

1. **「本輪唯一變動：3 receipts 先 prettier；3 unsigned events 只更新自身 receipt hash；dispositions prettier。其餘 source／package／inventory／override 不改」**：**concede**。§1.2 路徑級 diff 只有 `$.files.14.hash`；§1.5 package 與 inventory bytes 不變；override 對 R2 版與 base prior 都相同。我沒有找到多改任何 manifest 或 override 的地方。
2. **「新 3 digest 與 R2 §4 predicted 完全相等」**：**concede**，三個值逐字相同（§1.2）。
3. **brief 問「formatter 仍會改 subject bytes 嗎」**：**反駁這個疑慮**。理由見 §1.3：18 個 subject 檔在 hook 範圍內的都是 prettier／eslint 穩定版，`.mjs` 不在 hook 範圍內。
4. **`root-cause.md` 末段：「不存在『靠目前 worktree 缺 hooks 保住過期 bytes』的驗收豁免」**：**concede**。這次 bytes 本身就是穩定版，不再依賴 hook 沒跑。
5. **brief 寫「formatted-unsigned 尚在等 2 席 slot」**：審查中途它已經跑完（09:13）。我沒有拿它當機器通過，只當 §1.4 的佐證，界線寫在 §1.4。

## 3. binding 前提醒（不是候選缺陷，不影響分數，但漏了會讓簽字白做）

1. **index 裡還是舊 bytes**：`git show :<path>` 量到的三份 receipt 是 base 版（`f71e5b64…`、`a79dc319…`、`5f3b0682…`），dispositions 是 base 版（`37a94e79…`），tap inventory 是 422 版（`1dd42524…`）；本檔還是 untracked。checker 的 `headRead` 讀的是工作樹（`scripts/check-raw-number-ratchet.mjs:113`、`raw-number-source.mjs:60`），**所以工作樹跑出 PASS 不代表 commit 進去的 bytes 是對的**。commit 前要把三份 receipt、dispositions、inventory、本檔 `git add` 進去；commit 後用 `git show HEAD:<path> | sha256sum` 確認三份 receipt 等於 §1.1 的值。另外 `validReview` 要求 `evidenceRef` 讀得到（`raw-number-state.mjs:383`），本檔沒 commit 的話 CI 會判 `REVIEW_REQUIRED`。
2. **`.tmp/prefix-1530/bind-actual-review.mjs` 會在本檔追加後失敗**：它要求本檔與 `.tmp/prefix-1530/claude-review-original.md`（只有 R2）逐 byte 相同，追加 R3 之後一定會丟 `Review copy not exact`。主責要改成比對「R2 原文＋R3 原文」。
3. **同一支 binder 的驗收太寬**：`review.includes(digest)` 跟 `review.includes('ACCEPT')` 只是找子字串。R2 §4 已經寫了這三個新 digest，所以光靠 R2 的 REJECT 原文就能通過 digest 檢查；任何段落出現 `ACCEPT` 字樣也能通過 verdict 檢查。checker 的 `validReview` 只看結構化欄位，不讀本檔內容。簽字依據請以本節之前的「結論」表為準，不要只靠 binder 的字串比對。
4. binder 用 `json(d)` 寫回 dispositions，會再次產生非 prettier 版；brief 已寫主責 binding 後會 prettier。§1.3 已說明這不影響 digest。
5. R2 §5 仍然成立：resolution map 是全域的，本 PR 合併前 main 只要再有任何 import 變動，三筆會再度 stale，需要再 revalidate。

## 4. 界線（本輪沒驗、不宣稱）

- 沒有重跑 raw checker、universe、整組 static、types、558 suite；§1.4 是讀原始碼加 JSON 值比對的演繹，再加上 Codex 未簽字 run 的摘要當佐證。
- 沒有實跑 signed checker、prepush、native exact-head CI，這三項都要等主責 binding 之後做；本 ACCEPT 不能當作它們通過。
- prettier 量測用的是 repo 安裝的 3.8.1。

## 5. 證據

本輪（`.tmp/prefix-1530/claude-r3-evidence/`，sha256）：

- `r3-check.mjs` `fe82ea5fad8655acf2c3407c2e4d455340e81e70fb18b0d39583a85a6e2c98f8` → `r3-check.json` `b797e64f24e8942445fec9835c35892da34381928215ced86f0581161ff154e8`（receipt 與 dispositions 格式穩定、JSON 值、digest 重算、對 R2 版與 base 的路徑級 diff、override、freshness）
- `r3-git-state.log` `0274efc08140e232eeb99471bc1137214d37bc96eb09c60c10542666bd9549a0`（對 base 的 numstat 與刪除行、package／inventory sha、R2 後修改的檔、index 與工作樹比對）
- `r3-formatter-stability.log` `eaaca8e2b861dc720ec225fcd45c69e76c34929f89aab9f87fe9e9ca31ffc2cd`、`r3-formatter-stability-note.txt` `7b2df43064a82c461cab7ea1c5d6f8e6a8fdccee72209969cec887c31169bc09`（18 個 subject 檔的 prettier／eslint 穩定度；note 更正 log 裡中文路徑 staged 欄的誤判，結論不變）
- `subject-files.txt` `9a7c5f7bff4dfb68d194ff0ee8dc1c410b83ca9c1340c7651bf901ed8c2b82bc`、`staged-files.txt` `84c98f960154d7e798e63d445f097b487430d64bf08f39ed6eaeeedb08beeff3`、`unstaged-files.txt` `d0f513c4865f013d65dad18b0c46d93078a6eefc87c633d80861bd7eca5c5c57`

讀過的 Codex 原件：`new-subjects.json` `9cdefb2a008a1dd6bff6c9f7768a239435e5440ea6ee8cf4788d695647fb9c9d`、`new-subjects-r2-rejected.json` `9b559f6922c2c2311f2808b50d81b8666387610456e1ae8d71c6443d11b7118f`、`final-subject-freshness-formatted.txt` `4930768701b7fde53631bc3d6c616e946758e2b205736471f1b607eda77df59d`、`format-repair.log` `157c8efd80558d43247989e82f523b4fe0571037d7409503a07f06c44a12edf3`、`formatted-unsigned.log` `d49a4b1594005ae6df31b7edc0bb0a54df46dd536a10ca74e1f68862b4450690`、`formatted-unsigned.exit`（內容 `1`）、`root-cause.md`。引用的 R1／R2 原件：`claude-evidence/prettier-*.json`、`prettier-*.formatted.json`，`claude-r2-evidence/base-dispositions.json`（與 `git show 8284044ef:` 逐 byte 相同）、`predict-prettier-digests.jsonl`、`r2-digest.jsonl`、`r2-check.json`。
