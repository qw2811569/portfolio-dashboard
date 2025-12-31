# Stage 1 · #1541 replacement（on actual main 008bfed7）exact-subject 窄審

- Reviewer：Anthropic **claude-opus-5-5**（Claude Code，model ID `claude-opus-5-5[1m]`）；implementer：Codex GPT（OpenAI 家族）。跨家族成立。
- 時間：2026-10-28(Wed)；methodology：static-diff ＋ 本機以 repo 函式唯讀重算（`reader`／`universe`／`sourceClosure`／`subjectFresh`／`validateDispositions`／`activeEvents`／`hash`），未跑完整 static／browser／closure／VM gate，未寫任何 repo 檔。
- 審查對象：worktree `/home/chenkuichen/app/test.worktrees/shepherd-preview-1541-on-1538-20261028`，HEAD＝`008bfed78a5674cd56213841986b9e1da2a512c7`（`git ls-remote origin refs/heads/main` 同值），staged 兩份 LOCK ＋ unstaged `config/raw-number-ratchet-dispositions.json` ＋ untracked `docs/audits/raw-number-shepherd-1541-20261028-review.md`（目前只有 pending 佔位）。尚未 commit，Stage 2 另核 exact committed H。

## 判決

**ACCEPT** 三筆 subject。correctness **10** / regression-safety **10** / coverage **10**（範圍限：原 patch 等價、整合點、3 筆 exact-subject 綁定）。

## A. 原 patch 等價與整合點（產品 2 LOCK）

來源未漂移：`gh pr view` 讀回 #1541 head `cd3f789ba952f3d126a5a4f16231bdba049a8c3e`／base `89584ededadc300446eaaec849abc59ed0084430`、#1571 head `2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33`／base `cfda883796180882856e52a95ec34d113840e01d`，皆 OPEN、未 merge，與 source.json 一致。`d95ac9c4^{tree}` ＝ `008bfed7^{tree}` ＝ `94bf6bc1…`。

1. **HOLDINGS**：candidate blob `f61807ed…` ＝ #1571 blob；main 的 HOLDINGS（`1e2ed4e9…`）＝ #1571 base cfda 的 HOLDINGS，所以 #1571 的 diff 在 main 上是原樣落地，main 沒有新改動被覆蓋。對 main 只有 L8 `Last reconciled` 行內純插入 `2026-10-24(Sat) by Codex（#881：新增契約 13…）；` 與 L356–402 新增契約 13；main 原有字元全保留（含 #1128 契約 10 紀錄）。
2. **NAV**：candidate sha256 `35e01658…`（blob `56f473b7…`）。獨立核對：剔除 integration-proof 列的兩段 #884 chunk 後逐 byte ＝ #1571 NAV（兩段各恰出現 1 次）；main NAV 剔除同兩段後逐 byte ＝ cfda NAV。也就是 main 自 cfda 以來對 NAV 只有這兩段 #884 新增，candidate ＝ #1571 ＋ 這兩段。機械 `git merge-file(1571, cfda, main)` 在 L4 產生相鄰衝突（#1571 改 L4、#884 在 L4 後插新行）；candidate 的解法是「L4 取 #1571、#884 行保留在其後」，正確。對 main 只有 L4 行內純插入 #881 紀錄片段與 L355–370 契約 11；#1543 契約 10、#1544 契約 4／4b 及 #884 兩段原文全保留。不稱整個 NAV blob ＝ #1571。
3. **原 #881 意圖**：以 89584→cd3f789 的逐行插入對照 main→candidate：HOLDINGS 48 行、NAV 17 行插入中，除各自 `Last reconciled` 頁頭行外全部逐字出現；頁頭行差異只來自與 main 新紀錄（#1128／#1543／#1544）合併，#881 片段原文相同。契約編號唯一（NAV 1–11 含 4b；HOLDINGS 1–13），交叉引用 NAV 11 ↔ HOLDINGS 13、HOLDINGS 8／9／12 均存在；契約 11 寫「不得導向 `research`／籌碼」，與 #884「頁名籌碼、key 仍是 `research`」一致。舊 row 三槽／單一詳情操作（契約 3–5）未動。owner 界線：只 LOCK 第一包，不改 UI／producer／測試，不關 #881。

## B. 3 筆 exact subject（逐筆）

共同前提（repo 函式讀回）：
- `validateDispositions(head, census, base=main)` 通過：main 54 events 前綴逐 byte 保留（append-only），`live`（352）／`helperEntries`（0）／`proposals`（6）／`version`／`policyVersion` 與 main 完全相同，只追加 3 筆。
- head 與 main 的 `universe` resolution hash 同為 `b842472617e8c7e58673173d41881bebebe137ff21e38d262f4f5bd3ac35e9a9`、scan manifest 相同（產品 source 零漂移）。
- 目前 active events 中 manifest 含 NAV LOCK 的恰為這 3 個 censusId；含 HOLDINGS LOCK 的為 0。raw-before（base d95，tree ＝ actual main）BLOCKED 也只這 3 筆（UNOBSERVABLE_ON_NULL＋STALE_EVIDENCE 依賴僅 NAV，無 `M1-M4-oracle`）；6 筆 DashboardPanel／`portfolioUtils.js` 為 historical warning，本輪不追加 event，正確。
- 為何 BLOCKED 而非 warning：`historical` 要求 local 全是 STALE_EVIDENCE，這 3 筆另有 UNOBSERVABLE_ON_NULL，而 override 只有在 `fresh` 為空且有效 review 時才可 REVIEW_ACCEPTED，所以必須新 subject＋新跨模型簽字。

每筆都以 repo 函式核得：priorEvent 即 main 中該 census 的 active event（prior 為 claude-opus-5-5／Codex GPT ACCEPT）；除 `eventId`／`priorEvent`／`subjectManifest`／`reviewRefs`／`cross_model_review` 外，`censusId`／`action`／`kind`／`fromEvidenceHash`／`targetRefs`／`contractRefs`／`witnessRefs`／`machineFindings`／`override` 與 prior 逐 byte 相同；manifest 檔案清單、`policyVersion`、`resolutionHash`、`oracleHash` 與 prior 相同，唯一變動檔是 NAV（`0df09061…` → `35e01658…`）；prior manifest 在 main 新鮮、在 head 只差 NAV；新 manifest 在 head `subjectFresh` ＝ `[]`；`sourceClosure` 推得的必要集合 16 檔（含 witness receipt 推導的 `tests/fixtures/header-price-sync/as-of-consumer.mjs` closure）全在 manifest 內，無缺、無作者額外列檔；`hash({code, positions})` 重算等於 override `findingHash`，override 與 prior 相同；witness receipt 未變、status `UNOBSERVABLE_ON_NULL`、無 kill 宣稱。

UNOBSERVABLE 的實質：`parseAsOfMonthDay` 先以 `^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$` 或 `^(\d{4})(\d{2})(\d{2})$` 比對，捕捉組只可能是非空數字字串，null／''／' '／false 到不了 `toNullableNumber(match[n])`，mutant `Number(match[n])` 與健康版輸出相同；不是 kill，維持 UNOBSERVABLE_ON_NULL＋逐 unit 人工 override。NAV 本輪變更只在 L4 紀錄與契約 10 之後追加契約 11，契約 10（同步狀態／收盤日）原文未動、契約 11 無 AsOf 相關敘述，所以此 contractRef 只需重新綁 hash，不改語意。

| # | censusId | eventId | subjectManifestHash | target | 判決 |
| - | -------- | ------- | ------------------- | ------ | ---- |
| 1 | `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828` | `db9cf1cb588e1439bfdf0666fd1e36ac3a47e8c580c522f05092b4a8b60d8b33` | `2115badd7e275ace061db0de911d2e7808c7b0051da9e2ccf2c46f6d23236b6d` | `src/lib/asOfPresentation.js` [1763,1789] `toNullableNumber(match[1])`；prior `68a5a9702fbba026c7e077bf4c8221d92517b71660ada5af4dca7bc1d828daef`；findingHash `b0a5be726e426a6125bce622d5880fb05bbb3346cb2641bd5e9efde90d366247` | **ACCEPT** |
| 2 | `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd` | `66e80aae8a0371ce0c940eb70b7a1a27456eaff69c79efed45740a0759f38186` | `09b82f0a1493199c6bdcc51f671c5b632eb088c12a44bc348ee5ffb9ba544627` | [1806,1832] `toNullableNumber(match[2])`；prior `8d8f000c6dd8063324b836961952e7804e93435b05b261bfa2aefa634a805fd5`；findingHash `d3495cca3e1d8b2c7f1c3470e8b58a0969760546f131b8f333dcb490c1963da2` | **ACCEPT** |
| 3 | `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6` | `a2f2b5ac73657a12883f37034f59de48d5e6b3688bf3e76e0b0c679b8e4050a8` | `4e9bcf99bd7c14738432486a897e49467dfd883aa3bcae983f966cbaca6d7276` | [1847,1873] `toNullableNumber(match[3])`；prior `bb27d0bdfa123ce82c92d3b63fc32f3afe025ea12351a506a536ab1c6fa2d9ca`；findingHash `2478f2f001e2f69cecdb327e2956c068d3b9ef3986f05b4e2f2c715d16e9dac4` | **ACCEPT** |

三筆共同 manifest：`resolutionHash` `b842472617e8c7e58673173d41881bebebe137ff21e38d262f4f5bd3ac35e9a9`；`oracleHash` 依序 `60884523a24f4aea5f47eee673c46b699d4323bdd542527347e7535429e72649`／`18b948f9309479375c14acd5a2d498d8d8fddbb4bfcbf4cbed13d8535c43c5be`／`46523528a1d6121eeb52b764c4e8fe10b8498f8ce65b1c94d4e7e70ff442ba07`；NAV hash `35e01658ca2c09db7e0f7ccefb3744378c5e0810987f9542669c02f9db67d08f`。

## 簽字綁定要求（交主責）

- `cross_model_review` 只能填：`reviewerModel` 含 `claude-opus-5-5`、`implementerModel` 屬 OpenAI 家族、`verdict: ACCEPT`、`subjectManifestHash` 為上表各自值、`evidenceRef` ＝ `docs/audits/raw-number-shepherd-1541-20261028-review.md`（已在 `reviewRefs`）。該 audit 檔須收本報告原文，不改寫分數或判決。
- 綁簽字時 `eventId`、`subjectManifest`、`override`、其餘欄位與 main 54 前綴不得再動；任一 manifest 檔（尤其 NAV）commit 後 bytes 必須等於上列 hash，否則本簽字作廢需重審。

## 界線

- 不宣稱 kill／closure／#941 進度；UNOBSERVABLE_ON_NULL 仍存在，靠本輪逐 unit 精確 override。
- 不是 CI、hook、完整 static／browser／VM 驗收；worktree 無 `.husky/_`，不可稱 hook 通過。舊 #1571 review／CI 不轉移。原 ordinary CLI（actual main）與新 required CI 由主責另跑，結果未出前不算過也不算敗。
- Pi `pi-preview-scope.json` 為同模型邏輯複核，非跨模型簽字；本報告不引用它當證據。
- 本輪未修改任何產品、ledger 或簽字欄；只寫本檔與 scratchpad。

## Codex execution boundary

Read the full Claude original above and accept only these exact subjects on main 008bfed78a5674cd56213841986b9e1da2a512c7. Original 54 main events, findings, overrides, witnesses and assertions are preserved. No old signature is inherited; the original checker and exact-head required CI remain separate acceptance.
