# #1591 replacement — Stage1 exact-subject 重簽審查（Claude）

- reviewer：Claude，model `claude-opus-5-5`（anthropic family）
- implementer：Codex（`Codex GPT`，openai family）→ 跨模型獨立，符合 `independentModels`
- 審查時間：2026-10-29(Thu)
- method tag：`static-diff + replay`（在 worktree 以 repo 自帶 `scripts/lib/raw-number-source.mjs`／`raw-number-inventory.mjs` 對 base `3da9aa4974275320ad9882ed7465f38755be3240` 與 worktree 工作樹各自獨立重算；未讀 `.env*`／token／P2 data；未改 source、未 commit/push、未碰 runner/queue-head/VM）
- 審查對象：worktree `/home/chenkuichen/app/test.worktrees/shepherd2-pr-1591-20261029` 中 `config/raw-number-ratchet-dispositions.json` 尚未 commit 的 3 筆新增 revalidate event（events[63..65]），以及 Stage1 材料 `pr-1591/revalidation-subjects.json`、`pr-1591/raw-before-projection.json`

## 結論

**三筆全部 ACCEPT；correctness 10 / regression-safety 10 / coverage 10。**

接受依據是我這輪自己重算的 closure 範圍 resolution 差異＋override 語意重推導，**不是**沿用 main 上 `docs/audits/2026-10-28-884-raw-number-review.md` 的舊簽字。

| #   | censusId                                                           | eventId                                                            | priorEvent（main 最新）                                            | subjectManifestHash                                                | verdict | model           | C / R / Cov  |
| --- | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------------------------------------------------------------------ | ------- | --------------- | ------------ |
| 1   | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `c034b2c480ea07ab18983ae9af6726ceb75d6ffd3e73ed6699db21e52aeee15c` | `0ae5b1fe17ad6680530336d528370b96a0a43475126f8f8699563ff7dfd007ca` | `ea693d43df3fcdbaf1400ce4d778e8ea62e657195bbb5ebab7271262062adb38` | ACCEPT  | claude-opus-5-5 | 10 / 10 / 10 |
| 2   | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `150775169df0fec2f6ae2276e47b047bff22e61c112dd6585ead279e2efa71bf` | `39ece68ec9c0024c5bf0a29051214f1d200f035f2a560090f47431d59adb7e43` | `929b9c680c3c18d1d9a9a13f2b7ff6d7cfcb93839119b511237d547c582f817c` | ACCEPT  | claude-opus-5-5 | 10 / 10 / 10 |
| 3   | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `03b5c92b6c6eddf0453ef56df58c4f1c370eae35f8726b4d67ac7fc7eb2456dc` | `2299092a781141dd53ece4cebc634f87d817bcae8b0cdbf988aac1839700e69d` | `3af246e39bb481ee5fa9ce3c942d2851ddc48bcc859ede1ad585be657e3bb7a7` | ACCEPT  | claude-opus-5-5 | 10 / 10 / 10 |

三筆的 override 都保留 `UNOBSERVABLE_ON_NULL`，**不改稱 KILLED**：

- #1 findingHash `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247`，`src/lib/asOfPresentation.js` `parseAsOfMonthDay` span [1763,1789] = `toNullableNumber(match[1])`
- #2 findingHash `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2`，span [1806,1832] = `toNullableNumber(match[2])`
- #3 findingHash `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4`，span [1847,1873] = `toNullableNumber(match[3])`

主責 updater 填 `cross_model_review` 時每筆應為：
`{"reviewerModel":"claude-opus-5-5","implementerModel":"Codex GPT","subjectManifestHash":<上表該列>,"verdict":"ACCEPT","evidenceRef":"docs/audits/raw-number-shepherd2-1591-20261029-review.md"}`
（`validReview` 只認 `hash(event.subjectManifest)`；我已對這三筆 manifest 實算，結果與上表一字不差。）

## 我獨立做了什麼（逐項，可重跑）

1. **subjectManifestHash**：用 `raw-number-inventory.mjs` 的 `hash()` 對 worktree 中 events[63..65] 的 `subjectManifest` 實算 → `ea693d43…`、`929b9c68…`、`3af246e3…`，與材料一致。
2. **manifest 檔案 hash**：在 worktree 實讀 16 檔中與 subject 相關者（`AsOfLabel.jsx` `6b011039…`、`asOfPresentation.js` `0ad75888…`、`numericUtils.js` `07eff948…`、`as-of-consumer.mjs` `25a1717e…`、三支 fixture `ea521b11…`／`833147dc…`／`8229b813…`、`package-lock.json` `9f55787e…`、`check-raw-number-ratchet.mjs` `ad509935…`、NAV-HEADER LOCK `69c3e314…`）全部等於 manifest 宣告值；`git diff --name-only 3da9aa49 -- <closure 檔> scripts/ package-lock.json src/constants.js` 為空。
3. **與 main 上 prior event 逐欄比對**：三筆 `files[]` 16 項全同、`oracleHash` 全同、`targetRefs` 全同、`fromEvidenceHash` 全同、override 全同；**唯一差異是 `resolutionHash`：`abe88ec452a858511c93751640310168df15c3ae022e3175b712222eaf55912a` → `1c63f77dc53b5b027fec650320cf61c33f40ee2dac64e5cf1b839c216fadcde8`**。我用 `universe(reader(root, base))` 與 `universe(reader(root))` 各自重算，兩個 hash 都對得上。
4. **resolution map 實際差異**（base 1924 條 → head 1926 條）：
   - `+ {"file":"src/hooks/useTrackedStocksSyncStatus.js","specifier":"../constants.js","target":"src/constants.js"}`
   - `+ {"file":"src/lib/trackedStocksSync.js","specifier":"../constants.js","target":"src/constants.js"}`
   - 刪除 0 條；`file` 或 `target` 落在 subject closure 的條目 0 條。
5. **closure 不變**：`sourceClosure(read, ['tests/fixtures/header-price-sync/as-of-consumer.mjs','src/components/common/AsOfLabel.jsx'], true)` 在 base 與 head 都是同樣 4 檔：`AsOfLabel.jsx`、`asOfPresentation.js`、`numericUtils.js`、`as-of-consumer.mjs`。closure 內沒有任何檔 import `src/constants.js`（grep 零筆）。
6. **override 語意重推導**（不看舊理由，從 source 重推）：`parseAsOfMonthDay` 只有在 `/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/` 或 `/^(\d{4})(\d{2})(\d{2})$/` 命中後才讀 `match[1..3]`；JS 的 `\d` 只吃 ASCII `0-9`，所以三個 capture 一定是非空純數字字串。`toNullableNumber` 對字串的路徑是 trim → 排除 `''`/`'-'`/`'N/A'` → `Number()` → finite 檢查；對非空純數字字串，它與 mutant `Number(match[i])` 回傳值完全相同，而且後面的 `=== null` 防線在這三處是死碼。NULL_ZERO 類輸入（`null`、`''` 等）在 `if (!raw) return null` 或 regex 不命中時就先 return，根本到不了 span。→ healthy 與 mutant 在**所有可達輸入**上輸出相同，這是 equivalent mutant；`UNOBSERVABLE_ON_NULL` 這個分類正確，宣稱 KILLED 才是錯的。
7. **main ledger 保留**：worktree dispositions 的 `version`／`policyVersion`／`live`／`helperEntries`／`proposals` 與 base 逐鍵 `JSON.stringify` 相等；`events[0..62]` 與 base 63 筆完全相等，只追加 3 筆。三筆的 `priorEvent` 各自是該 census 在 main 上 revalidate 鏈的最後一筆（鏈長各 13：1 retire＋12 revalidate）。
8. **不重播原 PR-side 三筆的理由我自己查過**：原 H `da9f12829b3746f851f234e1d3236e66dec7dfaa` 的三筆（`cc72e97721b2…`／`3ded150d5164…`／`e22be5ead66b…`）`priorEvent` 指向 `766ad04bcb9a…`／`aa8e61b5190a…`／`53321c333151…`，而 main 現在已經在同一個節點後面接了 `0ae5b1fe…`／`39ece68e…`／`2299092a…`。照搬會讓鏈分叉、而且舊 manifest 的 `resolutionHash` 是舊 base 的 `45f849918f1f…`，在新 base 本來就 stale。

## 引用初判：採納／反駁

- 「main ledger完整保留，不重播原PR-side三筆revalidate」→ **採納**，證據見第 7、8 點。
- 「既有helper只對原gate真正BLOCKED的三個AsOfLabel subjects產新revalidate」→ **採納**，附一條觀察（見下方「非阻擋觀察」），不影響本輪三筆。
- 「三subject source closure全檔零變、oracleHash相同，只global resolutionHash因原產品2新imports改」→ **採納，但補強**：光有「全檔零變＋oracle 相同」我認為不夠（理由見反駁段）；我補做了 closure 範圍的 resolution 差異與 closure 集合比對，兩條新增邊確認都在 closure 外，這句話才成立。
- 「保留UNOBSERVABLE_ON_NULL override，未稱KILLED」→ **採納**，第 6 點我獨立推到同一結論，而且更強：是全可達輸入等價。

## 反駁 prompt：「全檔零變與 oracle 相同」夠不夠在 resolution 改變下保留原人工裁決？

**單靠這兩條不夠。** 具體挑戰三點：

1. `files[]` 只鎖住「被列進 manifest 的檔案內容」，鎖不住「closure 裡的 import 會解到哪個檔」。如果這次 PR 新增了例如 `src/lib/numericUtils/index.js`、或刪掉某個檔讓 `resolveImport` 改走 fallback，`asOfPresentation.js` 的 `./numericUtils.js` 就可能解到別處——檔案 bytes 一個都沒變，但執行的程式碼換了。這正是工具把整張 resolution map 當證據的原因（`raw-number-state.mjs` `subjectFresh` 註解：「Whole resolution map is evidence」）。
2. `oracleHash` 是 `retirementOracle(unit, mapping, ledgers.H)`，從 H 的 ledger 算出，描述的是「這個 slot 被怎麼改」，不是「consumer 實際載入了哪些模組」。它相同不代表 witness 跑的是同一份 closure。
3. 舊簽字審的是舊 `subjectManifestHash`（`c1da4d50…`／`f2bb3902…`／`46f7ee12…`），驗證式 `r.subjectManifestHash === hash(event.subjectManifest)` 在新 manifest 上必然不成立，所以舊簽字在機制上也不能沿用。

**所以這次 ACCEPT 的充分條件是四條合起來**：(a) closure 內每個檔 hash 不變；(b) resolution map 中 `file` 在 closure 內的條目不變、closure 集合不變（第 4、5 點）；(c) oracle 不變；(d) override 語意由 reviewer 從 source 重推（第 6 點）。這四條我都獨立驗過，所以接受；如果 (b) 有任何一條 closure 內的邊變了，我會拒絕並要求重跑 witness。

## 非阻擋觀察（不屬本輪 subject，不代簽）

- `raw-before-projection.json` 另有 6 筆 `src/components/overview/DashboardPanel.jsx` 的 `STALE_EVIDENCE`（severity warning）。它們的 dependencies 除了本 PR 碰到的 `portfolioUtils.js`／`trackedStocksSync.js`／`useTrackedStocksSyncStatus.js`，還有本 PR **沒動**的 `src/lib/dataAdapters/finmindClient.js`、`twseMarginAdapter.js`，所以在 base `3da9aa49` 上本來就已經 stale（歷史 warning），不是本 PR 新造成的阻擋。不重簽符合「historical warnings retained」；但要講清楚：這 6 筆**不在本審查範圍**，不得在 PR body 或 ledger 被寫成「已審」。
- 三筆 event 的 `reviewRefs` 指向 `docs/audits/raw-number-shepherd2-1591-20261029-review.md`，該檔現在內容只有「Pending exact-subject independent Claude review.」。`validReview` 只檢查檔案存在，不檢查內容；但為了證據誠實，commit 前請把本檔的結論（三筆 eventId／subjectManifestHash／ACCEPT／model）寫進去或明確引用本檔。Stage2 我會檢查這一點。

## 交付界線

- 只寫本檔；未改 source、未 commit/push、未碰 runner／queue-head／VM、未讀 `.env*`／token／P2 data。
- 不代表 CI 會綠；不代表 DashboardPanel 6 筆 warning 已處理；不代表 #1591 產品行為已審（那是 Stage2）。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 3da9aa4974275320ad9882ed7465f38755be3240. Original 63 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.
