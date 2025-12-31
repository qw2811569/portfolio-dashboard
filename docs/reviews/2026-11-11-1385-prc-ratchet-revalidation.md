# #1385 PR-C' raw-number ratchet revalidation · 獨立 Claude 審查

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic），claude:test-3e。實作方：Codex GPT（OpenAI）。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。
- 審查時間：2026-11-11(Wed) 23:40 至 2026-11-12(Thu) 00:20 CST；主機 jcv-code-dev（開發機）。檔名沿用草稿 `reviewRefs` 已寫入的日期，所以仍是 11-11。
- 審查對象：exact head `d5b9951754d1dc07218f3376556e1f6c268e7dc1`；base `e4fc61f972867eefac0411587a21be0908cf42ea`。
- 草稿 sha256 `0d8e70750b0e7c7f3aea1da7440cbacdf8221b3daa16452dee21c2faf209253f`，狀態 `DRAFT_NOT_APPROVED_NOT_APPLIED`。
- 批准 artifact sha256 `fedab6e647f890e08d479a8a03361a5d64c6dad13a21aa29e2e96cbec15f5eb3`。和草稿相比只差兩處：
  - 每筆 event 的 `cross_model_review` 從 `null` 填成前例格式：`reviewerModel` 為 `claude-opus-5-5`、`implementerModel` 為 `Codex GPT`、`subjectManifestHash` 為該筆 manifest 的 hash、`verdict` 為 `ACCEPT`、`evidenceRef` 為本文件；
  - 頂層加 `status` 與 `approval`。
- 前例：
  - [#1170 PR3b](./2026-11-11-1170-ratchet-revalidation.md)
  - [#1278 r2](./2026-11-08-1278-ratchet-revalidation-r2.md)
  - [#1631](./2026-11-03-1631-ratchet-revalidation.md)

## 結論

三筆 subject 全部 **ACCEPT**。

證據失效只有一個原因：本 PR 改了 src 的 import 邊，整份 resolution map 從 `80bee4a9…` 變成 `59a39288…`。

- 新增：`ChipHoldingRow.jsx` → `AsOfLabel.jsx`、`ChipsPanel.jsx` → `chipsClientLkg.js`、`ChipsPanel.jsx` → `chipsBigAsOf.js`、`chipsClientLkg.js` → `chipsDayCompleteness.js`；
- 移除：`ChipsPanel.jsx` → `market.js`；
- `chipsProvenance.js` → `market.js` 的 import 名稱變多，但邊不變。

工具把整份 map 當證據，所以三筆 AsOf override 一起過期。但它們各自的 16 個受審檔案一個 byte 都沒變（`git diff e4fc61f97 d5b995175 -- src/lib/asOfPresentation.js src/lib/numericUtils.js src/components/common/AsOfLabel.jsx` 為空），oracle 也沒變。

這次有一點跟 #1170 不同：`ChipHoldingRow.jsx` 成為 `formatAsOfMonthDay`（經 `AsOfLabel.jsx` 轉出）的新 consumer。這條路徑會呼叫受審的 `parseAsOfMonthDay`。我判定 `UNOBSERVABLE_ON_NULL` 仍然成立，因為判定不靠呼叫端傳什麼值：

- `parseAsOfMonthDay`（`src/lib/asOfPresentation.js:45`）先做 `String(value || '').trim()`，空字串直接回 null；
- 剩下的字串必須整串吻合 `^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$` 或 `^(\d{4})(\d{2})(\d{2})$`，三個群組都必填、只收數字；
- 所以不管新 consumer 傳入什麼，`toNullableNumber` 在這三個位置只會拿到純 ASCII 數字字串，結果跟 `Number` 完全一樣。

新 consumer 讓受審 helper 多了一個呼叫者，受審 reader 自己的依賴子圖沒變。這跟 #1170 審查記下的情況屬於同一類，也就是 #1554 的全域 map 耦合；本 PR 不改 checker。

## 涵蓋範圍

| censusId            | priorEvent          | 新 eventId                                                         | 新 subjectManifestHash                                             |
| ------------------- | ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `9d2aaf6339edc837…` | `0cc2ca5f4cbf2c23…` | `ce402e2d6a1fb1d4903596ac6bfbaf401fb3fe894abb5551dc8f15230640a56c` | `76b432857449b7d98e1021e8214eb68a8fc570d6e675b717521729b76500b3c3` |
| `a2586c95e2c19d54…` | `78895b8084e49676…` | `b1049156e9d7eb910b2de9aaf09c36fd86ebbf2f5438480dbf613ab25269babf` | `94bf0ff9f44e40deafa3e04f055c49e68bdf3d96ca29be021f2d76ebb9ca43ad` |
| `b11eb37e8410fa6b…` | `2208232f28b2ee59…` | `07ca5eef891dc49ffc9184ecf614f0dddd291a3edf00996b079e8d43e44e0f00` | `943ab43ab1fc937ae20ce927d3d3946dbfed1e1ed951cc4ab9cf6e930e5d8f47` |

eventId 照草稿宣告的 recipe `hash(['#1385-prc-revalidate', censusId, priorEvent, hash(subjectManifest)])` 產生。帳本的 eventId 是自由格式的唯一識別碼：現有 114 筆裡只有 9 筆符合 `hash({action, priorEvent, subjectManifest})`，checker 也只檢查唯一性與 priorEvent 鏈。我照草稿的 recipe 重算三筆都相同，也都不跟帳本既有 eventId 重複。

七筆 STALE_EVIDENCE warning 在 base 就已經存在，是 warning 不是 blocker，不在本次範圍，本次不替它們背書。

## Methodology

方法標記：`native-replay`、`independent-hash-recompute`、`native-apply-simulation`、`negative-control`、`static-diff`。全部在隔離 detached checkout（`test.worktrees/review-1385-ratchet-claude`，exact head）執行，CI=1，經 `scripts/with-static-slot.sh`。

1. **原生 report（未套用）**：`node scripts/check-raw-number-ratchet.mjs --report --base e4fc61f97…`，exit 1、status FAIL，耗時 97 秒。
   - stdout sha256 `d0d03b371e8ee7c7b9023bf79ecfc5a426de6fb94e335d1e99f9dfbc9a0942cd`；
   - `inputs.resolutionHash` 為 `59a392884184a6ed2d1e9ea23af3b6461e8f8066f39c55e58bc234d8c922d940`，等於草稿的 `newResolutionHash`；
   - violations：三筆 subject 各一個 STALE_EVIDENCE 與 UNOBSERVABLE_ON_NULL、一個 STALE_BASELINE、七個既有 STALE_EVIDENCE warning。跟 #1170 套用前的組成相同，沒有任何 debt growth。
2. **獨立重算**：`verify-draft.py`，sha256 `3b7e7b2964c529bb4bc0d106afce1d203bb20317a2554594628e72a248056bdb`，結果 0 個問題。
   - 由 #1170 的同名腳本（`604dff3d…`）改參數而來，不 import checker 的任何模組；hash 自己用 `JSON.stringify(v,null,2)+"\n"` 加 sha256 實作，檔案 bytes 一律用 `git show <head>:<path>` 讀。
   - 核對項目：
     - ledger bytes 等於草稿的 `originalLedgerHash`，而且 base 與 head 的帳本相同；
     - 每筆 `priorEvent` 都是該 censusId 帳本中的最後一筆；
     - `kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 跟前一筆完全相同；
     - `reviewRefs` 等於前一筆加上本文件；
     - manifest 的鍵與順序、policy、oracle、檔案清單與順序都沒變；
     - 每個檔的 hash 等於 head bytes，也等於前一筆的 hash；
     - `resolutionHash` 等於我自己跑的原生 report；
     - eventId 符合草稿 recipe，且不跟帳本重複；
     - 草稿沒有預先簽字（`cross_model_review` 為 null）。
3. **語意**：見「結論」。我讀過 `parseAsOfMonthDay` 原文與 `ChipHoldingRow.jsx` 的三個新呼叫點。
4. **套用模擬（只在隔離 checkout）**：
   - 把批准 artifact 的三筆 event 接到帳本尾端，evidenceRef 路徑放 stub；
   - 原生 `--update`、`check`、`--report` 三次都 exit 0，耗時分別 70、70、75 秒；
   - report 狀態 REVIEW_ACCEPTED：三筆 UNOBSERVABLE_ON_NULL 為 REVIEW_ACCEPTED，加上七筆既有 STALE_EVIDENCE warning；
   - 套用後 baseline sha256 `6bcf5298c8008bb5737265b3a26ce7b5027e62ea52fc5ecd3f7de27b2a673487`，diff 為 5 行增、5 行刪。
5. **反證**：保留套用後的 baseline，只換帳本，所以失敗原因不會是 baseline 沒更新。

| 變體                                                   | 原生 check | 結果                                                        |
| ------------------------------------------------------ | ---------- | ----------------------------------------------------------- |
| 第一筆 `reviewerModel` 改成同家族 `Codex GPT reviewer` | exit 1     | 只有一筆 BLOCKED（REVIEW_REQUIRED），另兩筆 REVIEW_ACCEPTED |
| 第二筆 manifest 第一個檔的 hash 改一個字元             | exit 1     | 只有一筆 STALE_EVIDENCE＋BLOCKED，另兩筆 REVIEW_ACCEPTED    |

跑完 `git checkout -- config/` 並刪除 stub，隔離 checkout 的 `git status` 為空。

## 套用要求（交實作方）

- 只 append 批准 artifact 的三筆 event，不改帳本既有 114 筆；用原生 `--update` 產生 baseline，sha256 必須等於 `6bcf5298…`，不同就停。
- 把本文件原樣放到 `docs/reviews/2026-11-11-1385-prc-ratchet-revalidation.md`，跟帳本、baseline 放同一個 commit。
- 套用後完整 `verify:local:static` 要 rc=0；head 一變，本簽核只對新 head 的這三筆 subject 有效，前提是它們的 16 個檔與 oracle 都沒變、resolutionHash 也沒再變。若 resolution map 又變了，就要重簽。

## 本次沒做的事

- 沒有 GitHub exact-head CI、瀏覽器或正式部署的證據，本報告不能代證那些項目。
- 本文件只審 raw-number ratchet 這三筆 subject，不是整支 PR-C' 的 L3 審查；那份另做。
