# #1170 PR3b raw-number ratchet revalidation · 獨立 Claude 審查

- 審查者：Claude Code，模型 `claude-opus-5-5`（Anthropic），claude:test-a5。實作方：Codex GPT（OpenAI）。兩家模型不同，符合鐵律 17 對非執行模型複審的要求。
- 審查時間：2026-11-11(Wed) 08:00–08:30 CST；主機 jcv-code-dev（開發機）。
- 審查對象：exact head `b3292dfe0adb40cb1a8c199441045b86993d5737`；base `9824a6d605526212841b44fd7e984961ba16e006`。
- 草稿 sha256 `66c7335d951198dae25d90be5af93ac2a3613a3bdf3465ac0dda6e6e38ef312d`，狀態 `DRAFT_NOT_APPROVED_NOT_APPLIED`。
- 批准 artifact sha256 `be3888f1bee8d8d2c502247f22a8f639dfae7f790c55fc8d3ad22f711e477bea`。和草稿相比的差異只有兩處：
  - 每筆 event 的 `cross_model_review` 填入 `reviewerModel`（`claude-opus-5-5`）與 `verdict`（`ACCEPT`），`implementerModel` 改成前例寫法 `Codex GPT`；
  - 頂層加 `status` 與 `approval`。
- 前例：
  - [#1278 r2](./2026-11-08-1278-ratchet-revalidation-r2.md)
  - [#1278](./2026-11-07-1278-ratchet-revalidation.md)
  - [#1631](./2026-11-03-1631-ratchet-revalidation.md)

## 結論

三筆 subject 全部 **ACCEPT**。

證據失效只有一個原因：本 PR 新增兩條 import 邊，整份 resolution map 從 `057cd818…`（1994 條）變成 `80bee4a9…`（1996 條）。

- `src/lib/tradeParseUtils.js` → `src/lib/targetEligibility.js`
- `src/hooks/useTradeCaptureRuntime.js` → `src/lib/targetReportMerge.js`

工具把整份 map 當證據，所以三筆 AsOf override 一起過期。但它們各自的 16 個受審檔案一個 byte 都沒變，oracle 也沒變。

`UNOBSERVABLE_ON_NULL` 的判定仍然成立。理由跟前例相同，而且這段程式本 PR 沒改：

- `parseAsOfMonthDay`（`src/lib/asOfPresentation.js:45`）先做 `String(value || '').trim()`，空字串直接回 null；
- 剩下的字串必須整串吻合 `^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$` 或 `^(\d{4})(\d{2})(\d{2})$`，三個群組都必填，而且只收數字；
- 所以 `toNullableNumber` 在這三個位置只會拿到純 ASCII 數字字串，結果跟 `Number` 完全一樣。

## 涵蓋範圍

| censusId            | priorEvent          | 新 eventId                                                         | 新 subjectManifestHash                                             |
| ------------------- | ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `9d2aaf6339edc837…` | `63c227ff33c7bda4…` | `0cc2ca5f4cbf2c23eef2a9e22ec75fbd846801059e1ef2a89807fe2e970157d6` | `a082d00c68a1f4073ea91eed0658aacff8a7a2b8bfbb9ccce2a6136003d04aa3` |
| `a2586c95e2c19d54…` | `fe74d38e1f10170b…` | `78895b8084e49676ba6fb2794553cfbae17f58f2beb40eff4c7c721c675771c9` | `0c2ce988805a51b1be9aa336dd4dd395a6eb4350e107bf89f526ed5880036dc2` |
| `b11eb37e8410fa6b…` | `00c55aeb9de1a458…` | `2208232f28b2ee59568cbb996d0515bc9155d03a1ff171bc6e85e29cee69d137` | `927c5376d2e6a1c0527f9e6a126f419f4334919f78da2a17ad23f07370a8abff` |

七筆 STALE_EVIDENCE warning（DashboardPanel 6 筆、useAppRuntime 1 筆）在 base 就已經存在，是 warning 不是 blocker，不在本次範圍。HEAD 讓它們的 stale dependency 多出 `tradeParseUtils.js`，本次不替它們背書。

## Methodology

方法標記：`native-replay`、`independent-hash-recompute`、`native-apply-simulation`、`negative-control`、`static-diff`。全部在隔離 detached checkout（`test.worktrees/review-1170-ratchet-claude`，exact head）執行，CI=1，經 `scripts/with-static-slot.sh`。

1. **原生 report（未套用）**：`node scripts/check-raw-number-ratchet.mjs --report --base 9824a6d60…`，exit 1、status FAIL，耗時 75 秒。
   - stdout sha256 `6e55ced81c7f2d30f858e3aed13647bfcdefbbd433928bb0cfbcd5613b7a6e0a`，跟 Codex 的 head report 逐 byte 相同。
   - `inputs.resolutionHash` 為 `80bee4a9…`。
2. **獨立重算**：`verify-draft.py`，sha256 `604dff3df3756ea89c8528137023077b983fbc0fc8123bfdc895a9e43b2cb193`，結果 0 個問題。
   - 不 import checker 的任何模組，自己用 `JSON.stringify(v,null,2)+"\n"` 加 sha256 實作 hash；檔案 bytes 一律用 `git show <head>:<path>` 讀。
   - 先用同一公式重算帳本裡三筆前一個 event 的 eventId，三筆都對得上，證明公式正確。
   - 核對項目：
     - ledger bytes 等於草稿的 `originalLedgerHash`，而且 base 與 head 的帳本相同；
     - 每筆 `priorEvent` 都是該 censusId 帳本中的最後一筆；
     - `kind`、`fromEvidenceHash`、`targetRefs`、`contractRefs`、`witnessRefs`、`machineFindings`、`override` 跟前一筆完全相同；
     - `reviewRefs` 等於前一筆加上本文件；
     - manifest 的鍵與順序、policy、oracle、檔案清單與順序都沒變；
     - 每個檔的 hash 等於 head bytes，也等於前一筆的 hash；
     - `resolutionHash` 等於我自己跑的原生 report；
     - eventId 與 subjectManifestHash 重算一致；
     - 草稿沒有預先簽字。
3. **語意**：`git diff 9824a6d60 HEAD -- src/lib/asOfPresentation.js src/lib/numericUtils.js src/components/common/AsOfLabel.jsx` 為空，我讀過 `parseAsOfMonthDay` 原文（見「結論」）。
4. **套用模擬（只在隔離 checkout）**：
   - 把批准候選的三筆 event 接到帳本尾端，evidenceRef 路徑放 stub；
   - 原生 `--update`、`check`、`--report` 三次都 exit 0，耗時分別 67、61、70 秒；
   - report 的狀態是 4 筆 REVIEW_ACCEPTED，加上 7 筆既有 STALE_EVIDENCE warning；
   - baseline sha256 `0af530803aa44d9732861095e2cb0db2f9cbb4e34b8b06ecf532d298a0b54f68`，跟 Codex 模擬的結果逐 byte 相同；
   - baseline 只改 `useTradeCaptureRuntime.js` 與 `tradeParseUtils.js` 兩筆 `sourceHash`。
5. **反證**：保留套用後的 baseline，只換帳本，所以失敗原因不會是 baseline 沒更新。

| 變體                                                   | 原生 check | 結果                                                        |
| ------------------------------------------------------ | ---------- | ----------------------------------------------------------- |
| 第一筆 `reviewerModel` 改成同家族 `Codex GPT reviewer` | exit 1     | 只有該筆 BLOCKED（REVIEW_REQUIRED），另兩筆 REVIEW_ACCEPTED |
| 第二筆 manifest 第一個檔的 hash 改一個字元             | exit 1     | 只有該筆 STALE_EVIDENCE＋BLOCKED，另兩筆 REVIEW_ACCEPTED    |

跑完 `git checkout -- config/` 並刪除 stub，隔離 checkout 的 `git status` 為空。

## 可達性（Codex 的反駁）

Codex 用原生圖做雙向 BFS：

- 新邊經由 `targetReportMerge.js`／`targetEligibility.js` 可以到 `numericUtils.js`，而 `numericUtils.js` 是三筆共用的受審 helper；
- 從三筆受審 reader 出發，base 和 head 都走不到新邊。

我接受它的修正：這不是「完全不可達」，是「新增了同一個 helper 的其他 consumer，受審 reader 自己的依賴子圖沒變」。`subjectFresh` 用整份 map 當證據是保守設計，每加一條 src import 就要重審這三筆。要不要縮小成 subject 的 outgoing 子圖，另開 L3 票評估，本 PR 不改 checker。

## 本次沒做的事

- 沒有 GitHub exact-head CI、瀏覽器或正式部署的證據，本報告不能代證那些項目。
- 帳本與 baseline 的套用，以及完整 `verify:local:static`，由主責在 PR3b 工作樹執行；收據另見 PR body。
