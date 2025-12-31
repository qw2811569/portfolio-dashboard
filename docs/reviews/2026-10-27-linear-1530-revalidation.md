# #1530 線性整合與三筆 fresh revalidation

日期：2026-10-27(Tue)。本文件記錄歷史聯集與現態收斂，不宣告 merge 或部署。

- main 基準：`eff70589a863319599aafefc88174390d2a34c7c`；原 PR merge head：`de0c408af572e5c25f8a5aa9dcf27556b18800e3`；共同證據基準：`8284044ef41840cf4d41c2005f76819f5680d546`。
- 線性候選以 main 為唯一 parent，套用 #1530 對共同基準的淨變更。DC source、tests、decision 與原 PR 逐 byte 相同；package 只追加新測試入口，保留 main 全部其他指令。inventory 由原工具重產，422→424 reachable files、238 candidates 不變。
- frozen census、live/helper/proposals 與 allowance 不改。main 前 15 events 原物件保留，再追加 PR 三個原 event，最後追加三筆 fresh，共 21。舊 priorEvent 與簽署不改；main/PR 是 sibling 歷史，不偽裝成雙親 prior 鏈。fresh prior 指向 PR 同 census event；下表明列 main sibling 的對照與吸收。沒有新增 override 種類或擴大適用位置。
- 兩方舊 review 原 bytes 保留：`docs/reviews/2026-10-25-header-d8-sync-integration.md` 與 `docs/reviews/2026-10-25-prefix-1530-ratchet-revalidation.md`。兩方 receipts 原 bytes 封存在下表；原歷史 event 仍指原邏輯路徑，archive 提供原 revision 的實體還原，不改寫受審歷史。
- 新 receipts 實跑 `runConsumerWitness`，healthy/mutant exit 均 0、NULL_ZERO 探針均無法觸及 regex 後的數字轉換，維持 `UNOBSERVABLE_ON_NULL`；不冒稱 M3_KILLED。只保留原本逐 finding/hash/positions 的窄 override，須本輪 Claude 逐 subject 新簽。

## 三方對照

- census `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`：main `5472868cc80776b9d24f984b022dbf88825e61f71497834a14edb3c4dc025408`；PR/prior `3c1b76afa8fd9dfdebb8c05e5075a1a8a4a8a41dccdeecb7e3852aac34f4c82a`；fresh `19c89b5379e37478f7eef8813e9194db067f9ed7aa8a528e23602b4ec27d2b9c`；fresh subject `960ba9bca4fa12ae65f6c9544f833fc4828220f0ceb2106b52dbbbe11c3a6e05`。
  main/PR 的 kind、fromEvidenceHash、targetRefs、contractRefs、witnessRefs、machineFindings、override 相同；兩者差異是受審 subject、review 與 receipt universe。fresh 保留 main D8 source 與契約，加入 PR chips import universe，重算 resolution/oracle 與每個 file hash；不是借用任何一方舊 ACCEPT。
- census `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`：main `63084e8a271c4c144fa17c63cf483d84b0d33af80d38e9ad2a276ac86b942012`；PR/prior `fd3833fd223c562feced28295fd39c9f55da3405968b84ab668448fc9470a1c4`；fresh `7a81c57514c61373ee469403812c68b9f7a7e0ef5c8c0b357466a7df10c5ae99`；fresh subject `8c8b207f30e40597214c7cf5198f9b0f9648f73763c6c031ed0fff0ee8540e53`。
  main/PR 的 kind、fromEvidenceHash、targetRefs、contractRefs、witnessRefs、machineFindings、override 相同；兩者差異是受審 subject、review 與 receipt universe。fresh 保留 main D8 source 與契約，加入 PR chips import universe，重算 resolution/oracle 與每個 file hash；不是借用任何一方舊 ACCEPT。
- census `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`：main `c5ecf8ad57a20aa0dfaeded2eee8811358b44a956cdf8a3e424500fdb821ccdc`；PR/prior `588e8f33f4dd685adbebd8dfef5f3101168de89e8363a4a267b49f37d9e41c54`；fresh `2e8cc7a97507e1626e30197ccfa24138cfbe9eeb89fd4c07440f10faa2ee1660`；fresh subject `52dfd5564e45cf6590930dc44783bfa0ecb29a986aa64dd3443146f69db4a23b`。
  main/PR 的 kind、fromEvidenceHash、targetRefs、contractRefs、witnessRefs、machineFindings、override 相同；兩者差異是受審 subject、review 與 receipt universe。fresh 保留 main D8 source 與契約，加入 PR chips import universe，重算 resolution/oracle 與每個 file hash；不是借用任何一方舊 ACCEPT。

## 可還原的舊 receipts

- pr revision `de0c408af572e5c25f8a5aa9dcf27556b18800e3`：原路徑 `tests/fixtures/header-price-sync/as-of-9d2aaf63.json` → `tests/fixtures/header-price-sync/history-1530/pr/as-of-9d2aaf63.json`；SHA256 `4aed247b8f4d0b62e25fe727d63a9cac54f74455b46cdbdc47eb522507315f21`。
- pr revision `de0c408af572e5c25f8a5aa9dcf27556b18800e3`：原路徑 `tests/fixtures/header-price-sync/as-of-a2586c95.json` → `tests/fixtures/header-price-sync/history-1530/pr/as-of-a2586c95.json`；SHA256 `51a4c51fd944dbef6e6402ae360d0cc2c9bdd32be82668d4a9774b6058f43c54`。
- pr revision `de0c408af572e5c25f8a5aa9dcf27556b18800e3`：原路徑 `tests/fixtures/header-price-sync/as-of-b11eb37e.json` → `tests/fixtures/header-price-sync/history-1530/pr/as-of-b11eb37e.json`；SHA256 `37d81ecdd842645997224cb334a978853a4b95198e0a068427b998676dd13b57`。
- main revision `eff70589a863319599aafefc88174390d2a34c7c`：原路徑 `tests/fixtures/header-price-sync/as-of-9d2aaf63.json` → `tests/fixtures/header-price-sync/history-1530/main/as-of-9d2aaf63.json`；SHA256 `f71e5b6451095e037ea09006a6a842ab504c26940504125fc797d55e45d5fc51`。
- main revision `eff70589a863319599aafefc88174390d2a34c7c`：原路徑 `tests/fixtures/header-price-sync/as-of-a2586c95.json` → `tests/fixtures/header-price-sync/history-1530/main/as-of-a2586c95.json`；SHA256 `a79dc3196c39fac689c7140096a00cbb1c10f9dc85525061fb1e63db05118199`。
- main revision `eff70589a863319599aafefc88174390d2a34c7c`：原路徑 `tests/fixtures/header-price-sync/as-of-b11eb37e.json` → `tests/fixtures/header-price-sync/history-1530/main/as-of-b11eb37e.json`；SHA256 `5f3b0682d069c3a52989bf9c7aeb25ad88f460ad67a644e16b43fbee1ceaf94c`。

## 複核與驗收界線

- Pi threadId `4d9bca0a-bac3-4e44-97ee-6fbc38c03ef5`：有條件支持保留歷史再收斂；採納「保存 main/PR 雙方 receipt、逐筆對照 main/PR/fresh、驗同 census prior」。Pi 是唯讀語意複核，不是跨模型簽字。
- 本機準備與保全收據：`.tmp/linear-1530/prepare.mjs`、`subjects.json`、`conservation.json`、`archive-records.json`；chips contract 6 files / 558 passed。
- 共享依賴照指定 symlink，環境 freeze 在 `.tmp/linear-1530/npm-ls.json`；npm ls exit 1 有既存 missing/extraneous，未安裝或修改共享依賴。這不是依賴健全性 PASS。
- Claude 原文在下方追加；binding 前仍未簽署，完整 static/prepush/exact-head GitHub checks 要由主責實跑讀回。任何已完成驗證另以該輪收據為準。

## Claude 本輪原文

原件 SHA256 `6752dd6c312992fb33115cbabac412fd383ad3af892056d4994b1ab16022c7aa`；以下 text fence 內逐 byte 保留原文。

````text
# #1530 線性整合 exact-tree 複審（Claude）

- 審核方：Claude Code，實際模型 `claude-opus-5-5`（Opus 5.5，1M context；Anthropic 家族）
- 實作方：依 brief 為主責（Codex）；我從檔案無法鑑別實作者身分
- 審核時間：2026-10-27(Tue) 01:08 +0800
- 執行根：`/home/chenkuichen/app/test.worktrees/linear-1530`，host `jcv-code-dev`；HEAD＝main `eff70589a863319599aafefc88174390d2a34c7c`，候選變更全在工作樹（staged＋unstaged＋untracked），沒有 commit
- methodology：`local-exec`——`CI=1` 實跑 raw checker（report 模式，不寫檔）、在 scratch clone 模擬簽署後狀態並做兩個反向對照、照 checker 的 target 探索邏輯獨立重跑三筆 consumer witness、實跑 chips 契約／D8 相關測試／chips lock anchor／header-price-sync／tap inventory。**沒有**跑完整 static、prepush、exact-head GitHub CI（brief 指定由主責跑）。
- 審查當下 bytes：全部 21 個候選檔的 SHA256 釘在 `.tmp/linear-1530/claude-evidence/candidate-sha256-at-review.txt`；其中 `config/raw-number-ratchet-dispositions.json` `bbcad11dc868905ee0d08ee9e5cf774e6f29d479a8e87c2189630a465e53580d`、三份 receipt `bc92a3cb…`／`ad997da1…`／`e75bc0ed…`。我的所有動作前後 `git status --short` 不變、上述四檔 sha256 不變（`pre-run-hashes.txt` 回驗 OK）。
- 範圍：整合語意（main 前 15＋PR 原 3＋fresh 3）、三筆 fresh revalidate 的 subject／witness／override、6 份舊 receipt 封存、runtime／tests／package／inventory 與原 PR 及 main 的關係、main D8 功能保留。chips DC runtime 的語意本輪不重審，理由見 §3.4。

## 結論

**ACCEPT（correctness 10／regression-safety 10／coverage 10）**，可供主責 binding。三筆逐一 ACCEPT：

| censusId | fresh eventId | priorEvent（PR 同 census） | **subjectManifestHash** | UNOBSERVABLE_ON_NULL findingHash | span（`src/lib/asOfPresentation.js`） | 裁決 |
| --- | --- | --- | --- | --- | --- | --- |
| `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `19c89b5379e37478f7eef8813e9194db067f9ed7aa8a528e23602b4ec27d2b9c` | `3c1b76afa8fd9dfdebb8c05e5075a1a8a4a8a41dccdeecb7e3852aac34f4c82a` | `960ba9bca4fa12ae65f6c9544f833fc4828220f0ceb2106b52dbbbe11c3a6e05` | `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | `[1763,1789]` | ACCEPT |
| `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `7a81c57514c61373ee469403812c68b9f7a7e0ef5c8c0b357466a7df10c5ae99` | `fd3833fd223c562feced28295fd39c9f55da3405968b84ab668448fc9470a1c4` | `8c8b207f30e40597214c7cf5198f9b0f9648f73763c6c031ed0fff0ee8540e53` | `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | `[1806,1832]` | ACCEPT |
| `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `2e8cc7a97507e1626e30197ccfa24138cfbe9eeb89fd4c07440f10faa2ee1660` | `588e8f33f4dd685adbebd8dfef5f3101168de89e8363a4a267b49f37d9e41c54` | `52dfd5564e45cf6590930dc44783bfa0ecb29a986aa64dd3443146f69db4a23b` | `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | `[1847,1873]` | ACCEPT |

白話：三個 subject 我逐檔重算 hash，跟磁碟上的 bytes 一致；witness 我照 checker 的方法自己重跑兩次，結果跟存檔的 receipt 一字不差；在複製出來的乾淨 repo 上把這三個 hash 簽上 ACCEPT 後，`CI=1` checker 回 exit 0、只剩三筆指定 override 被接受。故意簽錯 hash、故意把 override 位置挪 1 個字元，checker 都會變紅——表示這個 gate 有在擋，不是空轉。

**簽字只綁上表三個 subjectManifestHash，以及每筆 event 目前唯一一條 override（code `UNOBSERVABLE_ON_NULL`、上表 findingHash、上表 span、owner `parseAsOfMonthDay`、revision `H`）。** override 不在 subjectManifest 的 hash 範圍內（checker 既有設計），所以 binding 時 override 若有任何改動，這份 ACCEPT 不適用。另：前一輪 R2 指出 binder 只做子字串比對；請以本表為簽字依據，不是本檔任何地方出現「ACCEPT」字樣。

binding 時 `cross_model_review` 請照我模擬時用的這組（已實跑通過）：

```json
{ "reviewerModel": "claude-opus-5-5", "implementerModel": "Codex GPT",
  "subjectManifestHash": "<上表該列>", "verdict": "ACCEPT",
  "evidenceRef": "docs/reviews/2026-10-27-linear-1530-revalidation.md" }
```

`evidenceRef` 必須在該 event 的 `reviewRefs` 裡（現在三筆都是這一個路徑），且本檔原文要追加進該 review 檔。review 檔與 dispositions 都不在 subject 內，追加原文、填 `cross_model_review`、prettier 改 dispositions 排版都不會讓 digest 失效。

## 1. 逐筆驗證

### 1.1 整合語意：main 前 15＋PR 原 3＋fresh 3＝21

- 以 `JSON.stringify` 值逐筆比對（`claude-evidence/disp-*.json` 是我從 git 物件另取的原件）：
  - 候選第 0–14 筆 ＝ main `eff70589a` 第 0–14 筆，全等；`live`（358）、`helperEntries`、`proposals` 與 main 全等。
  - 候選第 15–17 筆 ＝ PR `de0c408af` 第 12–14 筆，全等；也等於主責的 `.tmp/linear-1530/old-pr-events.json`。
  - main 與 PR 的第 0–11 筆都等於共同基準 `8284044ef` 的 0–11 筆。
- 這就是 checker 的 append-only 規則要的形狀：CI 的 base 是 main，`validateDispositions` 要求 base 的每筆 event 在 head 同位置原樣存在（`scripts/lib/raw-number-state.mjs:217-219`），候選滿足。
- 三筆 fresh 與 PR 原 event、main 原 event 比：`action`（`revalidate`）、`kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 三方全等。只有 `eventId`、`priorEvent`、`subjectManifest`、`reviewRefs`、`cross_model_review`（null 待簽）不同。
- `eventId` 我用 `hash(['linear-1530', PR.eventId, fresh.subjectManifest])` 重算，三筆相符，21 個 eventId 不重複。

### 1.2 subject digest、freshness、必要 closure

- 三個 subjectManifestHash 我用工具本身的 `hash`（`scripts/lib/raw-number-inventory.mjs:43-47`）重算，等於 brief、`subjects.json`、revalidation 文件三處的值。
- 每個 subject 16 個檔，逐檔 `sha256sum` 磁碟 bytes 跟 manifest 比，48/48 相符（`claude-evidence/manifest-diff.json`）。
- main／PR／fresh 三份 manifest 對照：檔案集合相同；只有兩類檔不同——
  - `NAV-HEADER-DESIGN-LOCK.md`：main `0b9de3cb…`、PR `31cda3f2…`（舊版）、fresh `0b9de3cb…`。fresh 帶的是 main D8 後的契約，正確。
  - 各自的 receipt：main／PR／fresh 三個 hash 都不同，符合預期。
  - `resolutionHash`：main `f30bc11b…`（沒有 chips 新模組）、PR `7cdf7e6a…`（沒有 D8）、fresh `b04df5f6…`；`b04df5f6…` 等於 checker 對目前 head 算出的值。
  - `oracleHash` 三方相同，checker 對 head 重算也相同（沒有 `M1-M4-oracle` stale）。
- `CI=1` checker 未簽狀態下（`claude-evidence/report-ci-unsigned.json`，exit 1）：每個 unit 只有 `UNOBSERVABLE_ON_NULL` 和 `REVIEW_REQUIRED` 兩個 finding；**沒有** `STALE_EVIDENCE`、`SUBJECT_MANIFEST_INCOMPLETE`、`STALE_BASELINE`、`M2_TARGET_REQUIRED`、`EVIDENCE_ORIGIN_MISMATCH`、守恆類 finding；`delta.newSites` 空；C＝358、live 358、retired 3。所以 checker 自己算的必要 closure 都在 manifest 內，freshness 也成立。

### 1.3 witness 重跑（healthy／mutant、NULL_ZERO、不冒稱 KILLED）

- 我沒有沿用主責的 `prepare.mjs` 找 target，而是照 checker 的 unmapped 路徑（helper kind＋operand＋targetRefs＋排除 B0 既有 helper，`scripts/check-raw-number-ratchet.mjs` M2 段）自己找，三筆各找到唯一 target，就是上表 span（`toNullableNumber(match[1|2|3])`）。mutant 是 `exclusive-T-revert`，改回 `Number(match[n])`，可 materialize、可歸因。
- 每筆跑 `runConsumerWitness` 兩次：status 都是 `UNOBSERVABLE_ON_NULL`、`healthyExit`／`mutantExit` 都是 0、`killed` 空、stderr 空；11 個 case 全部 healthy 與 mutant 輸出相同；四個 NULL_ZERO case（`null`、`''`、`' '`、`false`）的探針次數都是 0。**兩次重跑的完整 receipt 與磁碟上的 receipt 用 `json()` 比對完全相等**（`claude-evidence/rerun-witness.json`）。
- 為什麼不可觀察：`parseAsOfMonthDay` 先 `String(value || '').trim()`，四種 NULL_ZERO 輸入都變空字串，在 `src/lib/asOfPresentation.js:47` 直接 `return null`，根本走不到 regex 後的數字轉換；而 regex 的 capture 是 dashed 版 `\d{4}`／`\d{1,2}`／`\d{1,2}`、compact 版 `\d{4}`／`\d{2}`／`\d{2}`（`:49-50`），只要走得到就一定是非空數字字串，此時 `Number(x)` 與 `toNullableNumber(x)` 結果相同。所以 UNOBSERVABLE 是真的，不是 witness 沒寫好；這次退場在語意上也沒有新增 null→0 的路。
- 收據沒有宣稱 M3_KILLED：三份 `status` 都是 `UNOBSERVABLE_ON_NULL`、`killed: []`。另外注意：`verifyWitnessReceipt` 只接受 M3_KILLED（`scripts/lib/raw-number-witness.mjs:248-271`），所以 UNOBSERVABLE 收據在 CI 裡**不會**被機器重跑比對；它的誠實性只能靠人重跑，這正是我上面做的。
- Z1k（FIX4 已知限制）：consumer `tests/fixtures/header-price-sync/as-of-consumer.mjs` 只 import `parseAsOfMonthDay` 這個 unit 入口，沒有 `dependencies`、沒有 bundle；expected 全是手寫字面值（`2024-02-29` 合法、`2026-02-29` 為 null、月／日為 0 為 null），沒有借產品 helper 判決。符合 FIX4「witness 只經 unit 入口碰到產品」。

### 1.4 override 不放寬

- 每筆 fresh 只有一條 override，與 PR、main 原 event 完全相同；code 是 `UNOBSERVABLE_ON_NULL`，在 checker 的可 override 清單內。
- 我用 checker 實際產生的 finding（`{code, positions}`）重算 findingHash，三筆都等於 override 的 `findingHash`；`positions` 的 `json()` 完全相等；position 的檔案在 subject manifest 內（`claude-evidence/override-hash.json`）。
- 沒有新增 override 種類、沒有新增位置、沒有任何 `LINEAGE_OVERRIDE`／`C_RETIREMENT_TRANSFERRED`。

### 1.5 簽署後模擬與反向對照

在 scratchpad 用 `git clone --shared` 開一份乾淨 clone、checkout `eff70589a`、逐檔複製全部候選檔（逐檔 `cmp` 無差）、`node_modules` 連到同一份共用依賴，然後只改 clone 裡的 dispositions（`claude-evidence/sim-sign.mjs`）：

| 情境 | 指令 | 結果 |
| --- | --- | --- |
| 三筆照上表簽 ACCEPT | `CI=1 … --report --base eff70589a…` | **exit 0、status `REVIEW_ACCEPTED`**，violations 只有三筆 `UNOBSERVABLE_ON_NULL`／`REVIEW_ACCEPTED` |
| subjectManifestHash 故意簽錯 | 同上 | exit 1、三筆都 `REVIEW_REQUIRED`＋`UNOBSERVABLE_ON_NULL` BLOCKED |
| 9d2aaf63 override span 改成 `[1763,1790]` | 同上 | exit 1、只有該筆 BLOCKED，其餘兩筆仍 accepted |

`dispositionSummary.stale` 為空，所以手動開啟的 closure 模式不會因這三筆多出 `CLOSURE_STALE`。

### 1.6 舊 receipts 封存

六份 archive 逐一 `sha256sum` 對 `git show <revision>:<原路徑>`，全部 EXACT，與 revalidation 文件、`archive-records.json`、`conservation.json` 列的 SHA256 相同；六份 `prettier --check` 通過。

| lane | 原 revision | 封存路徑 | SHA256 |
| --- | --- | --- | --- |
| pr | `de0c408af…` | `history-1530/pr/as-of-9d2aaf63.json` | `4aed247b…315f21` |
| pr | `de0c408af…` | `history-1530/pr/as-of-a2586c95.json` | `51a4c51f…f43c54` |
| pr | `de0c408af…` | `history-1530/pr/as-of-b11eb37e.json` | `37d81ecd…13b57` |
| main | `eff70589a…` | `history-1530/main/as-of-9d2aaf63.json` | `f71e5b64…5fc51` |
| main | `eff70589a…` | `history-1530/main/as-of-a2586c95.json` | `a79dc319…118199` |
| main | `eff70589a…` | `history-1530/main/as-of-b11eb37e.json` | `5f3b0682…ceaf94c` |

沒有任何 gate 會掃 `tests/fixtures/header-price-sync/` 下的 JSON（`check-reference-surface` 排除 tests/fixtures；ratchet 只看 event 明列的 witnessRefs；universe 只掃 JS source），所以新增這 6 檔不會觸發孤兒檢查。

### 1.7 formatter 不會改簽署 bytes

- `lint-staged`：`*.{js,jsx}` → eslint＋prettier；`*.{json,md}` → prettier；`.mjs` 不在範圍。
- 會被 stage 的 subject 檔只有三份 receipt，`prettier --check` 通過（主責 `prepare.mjs` 寫入前已用 repo 的 prettier config 格式化）。其餘 subject 檔（NAV LOCK、`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、`package-lock.json`、tools、consumer）這個候選沒有改，不會被 stage，hook 碰不到。
- 候選其他 json／md／js 檔也全部 `prettier --check` 通過；baseline 本來就在 `.prettierignore`。
- 旁註：`.tmp/linear-1530/format.log`（00:48:15）列的是 `history-1530/as-of-*.json` 沒有 lane 子目錄的舊路徑，那是 00:48:36 拆成 `pr/`、`main/` 之前跑的；現行 6 檔以我這輪的 `prettier --check` 為準。不影響結論。

## 2. 對主責判斷的反駁與結論

brief 原話：「fresh prior取PR同census事件；這是歷史聯集+現態收斂，不是雙親鏈。請反駁是否漏掉main的有效證據。」

1. **有沒有漏掉 main 的有效證據：沒有。** main 在這三個 unit 上的證據有四塊，全部保留：(a) main 的 3 筆 event（第 12–14 筆，含 Claude 對 main subject 的 ACCEPT）原物件留在第 12–14 位；(b) main 的 review `docs/reviews/2026-10-25-header-d8-sync-integration.md` 不在候選 diff 內，bytes 不變；(c) main 的三份 receipt 原 bytes 封存在 `history-1530/main/`；(d) main D8 的 source 與 NAV LOCK——fresh subject 帶的就是 main 的 LOCK hash，fresh receipt 的 sourceManifest 也是 main 的 D8 hash 再加上 chips 三檔（我對 main receipt 做 diff：只有 Header／composer.header／portfolioHeadlineEnvelope／priceEnvelope 四個 D8 hash 和 sourceManifestHash 不同於 PR 版，對 main 版則多了 `chipsCoreDomain.js`、`chipsDayCompleteness.js`、`chipsCoreWinner.js` 換 hash）。
2. **原 PR merge commit 有沒有其他「只存在於 merge」的內容被線性化丟掉：沒有。** merge `de0c408af` 與兩個 parent 都不同的檔共 8 個：prefix review、`package.json` 的 chips 指令、tap inventory 三者在候選裡 byte 相同或同一行改動；三份 receipt 原件已封存並重產；baseline 由工具重產（checker 無 `STALE_BASELINE`）；dispositions 依序保留。
3. **prior 指向 PR 而不是 main：我接受。** 前幾輪（R2、R3 review §4）的慣例是「priorEvent＝同 census、本筆之前最後一筆，也就是當下 active 的那筆」。PR 三筆排在 main 三筆之後，所以對 fresh 而言「之前最後一筆」就是 PR 那筆，符合慣例。代價在 PR 三筆身上：它們的 priorEvent 指 R3（第 9–11 筆），而不是排在它們前面的 main 第 12–14 筆，違反同一慣例——但那是已簽名的原物件，改它等於偽造歷史；append-only 又要求 main 15 筆在前，PR 三筆只能排後面。checker 只驗 priorEvent 存在（`raw-number-state.mjs:281`），不驗線性，所以機器上兩種寫法都過；revalidation 文件已明寫「main/PR 是 sibling 歷史，不偽裝成雙親 prior 鏈」。另一個選項是把 PR 三筆丟掉、讓 fresh 直接接 main，鏈會更直，但 PR 那三筆 ACCEPT 就只剩 git 歷史裡找得到；保留比較保守，我不要求改。
4. **runtime／tests 與原 PR 逐 byte 相同：屬實，而且就是 Claude R2 ACCEPT 過的那一版。** `chipsCoreDomain.js`、`chipsCoreWinner.js`、`chipsDayCompleteness.js` 與兩個測試檔，候選＝PR `de0c408af`＝PR-W R2 審過的 exact head `3ee30951f`（`.tmp/issue-1385/claude-r2-review.md` 結論 ACCEPT 10/10/10）。`3ee30951f`→`f6d0cec85` 只改 DC decision 的表格排版。DC decision 檔也與 PR 同 bytes，main 這段期間沒碰它。
5. **package 只加 DC 測試：屬實。** 候選對 main 的 `package.json` diff 只有 `check:chips-core-winner-contract` 前面多 `tests/api/chips-day-completeness.test.js` 這一處，與 PR 對共同基準的改動是同一行；main 期間加的其他指令全在。
6. **main D8 原功能保留：屬實。** D8 的 source（`Header.jsx`、`priceEnvelope.js`、`portfolioHeadlineEnvelope.js`、`useAppRuntimeComposer.header.js`、`index.css`）與兩份 LOCK 都不在候選 diff 裡，bytes＝main。我另外量了 import closure：chips 五檔的 closure（94 檔）與 main 自共同基準以來改過的檔交集為空；D8 四檔的 closure（63 檔）與 PR 改過的檔交集也是空——兩邊在 import 圖上互不相連，所以整合本身不會造成 runtime 互相影響。

## 3. 實跑收據（全部在 `.tmp/linear-1530/claude-evidence/`）

| 項目 | 結果 | 收據 |
| --- | --- | --- |
| chips 契約 `npm run check:chips-core-winner-contract` | 6 files／558 passed，exit 0（與主責數字相同，我獨立重跑） | `chips-contract.log` |
| D8 相關 7 檔（nav、Header、nav-sync-status、nav-sync-runtime、portfolioHeadlineNaturalPaths、portfolioHeadlineEnvelope、useAppRuntimeComposer） | 7 files／137 passed，exit 0 | `d8-tests.log` |
| `node scripts/check-chips-lock-anchor.mjs`（main #1516 改了 CHIPS LOCK 與此 gate） | exit 0（只印既有 KNOWN GAP D1／L1） | `chips-lock-anchor.log` |
| `node scripts/check-header-price-sync.mjs` | exit 0 | `header-price-sync.log` |
| `npm run check:global-tap-target-inventory` | PASS 238 candidates／424 reachable，exit 0 | `tap-inventory.log` |
| raw checker 未簽 `CI=1 --report --base eff70589a…` | exit 1，只有預期的 REVIEW_REQUIRED＋UNOBSERVABLE | `report-ci-unsigned.*` |
| raw checker 簽署後模擬＋兩個反向對照 | 0／1／1 | `sim-*.{json,exit}`、`sim-sign.mjs` |
| witness 獨立重跑 ×2 | 三筆 receipt 完全相等 | `rerun-witness.*` |
| subject／override 重算 | 全部相符 | `manifest-diff.*`、`override-hash.*` |
| import closure 交集 | 兩個方向都空 | `closure-intersect.*` |

### 3.4 chips DC runtime 為什麼本輪不重審

它與 Claude PR-W R2 已 10/10/10 ACCEPT 的 `3ee30951f` 逐 byte 相同，三個依賴（`chipsCoreObservation.js`、`chipsSourceResult.js`、`market.js`）在 `3ee30951f` 與 main 之間沒有變動，main 的改動也碰不到它的 import closure。本輪只確認「整合沒有改到它、也沒有讓它的環境變」，不重做 DC 語意與 mutation 審查。

## 4. 界線與殘餘（不是本候選的缺陷，不扣分）

- **未跑**：完整 static、prepush、exact-head GitHub CI、瀏覽器。本 ACCEPT 不能當作這些通過；需由主責 binding 後實跑讀回。
- **override 不在簽名 hash 內**：checker 既有設計，`cross_model_review` 只綁 subjectManifest，不綁 `override`。binding 後若有人改 override，validReview 仍會過、只要 findingHash／positions 對得上。本檔已把三條 override 的 findingHash 與 span 寫死在結論表，作為人工對照；要機器擋需要另案改 checker（brief 禁止本輪改）。
- **base 移動**：若 main 在本候選合併前又有 PR 改 dispositions 或這三個 subject 的任何依賴（含 resolution map），append-only 或 freshness 會紅，需重做整合與新簽；本 ACCEPT 只對上表三個 hash 有效。
- **UNOBSERVABLE 收據不被 CI 重跑**：見 §1.3，這是 checker 既有行為；本輪靠我人工重跑兩次補上。
- `npm ls` exit 1 的既存 missing／extraneous 是共用依賴的狀態，我沒有安裝或修改依賴；這不是依賴健全性 PASS（與 revalidation 文件說法一致）。
- scratch clone 在 session scratchpad，只用來模擬，沒有寫回任何 repo；模擬改的 dispositions 只在 clone 裡，已還原為未簽版。

## 5. 分數

- correctness **10**：21 筆 events 次序與內容、三個 digest、eventId、override hash／位置、archive SHA、runtime／package／inventory 關係全部獨立重算相符；witness 重跑等於 receipt；簽署後 checker 實跑 exit 0。
- regression-safety **10**：runtime／tests＝已審版本；main D8 bytes 不變且測試綠；兩邊 import closure 不相交；formatter 對 stage 範圍內的簽署檔是穩定的；反向對照證明 gate 仍會擋錯簽與錯位置；沒有放寬 gate 或擴大 override。
- coverage **10**：brief 列的每一項（main／PR／fresh manifests、target、contract、override、receipts、歷史物件、archive、同 census prior、witness 重跑、NULL_ZERO、M3 不冒稱、digest／freshness／closure、formatter、D8、runtime、package）都有對應收據；另外補了 merge-only 內容盤點、closure 交集、chips lock anchor、tap inventory 與兩個反向對照。
````
