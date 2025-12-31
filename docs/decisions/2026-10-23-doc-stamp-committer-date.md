# 文件戳記 gate 的 committer 日期 authority

日期：2026-10-23(Fri)。狀態：可 review 實作；merge 前待本人核可，本輪不 merge。

## 原因與選擇

`check-doc-freshness-stamp.mjs` 的目的仍是「文件修改時戳記跟著走」，不是驗內容是否過期。#1503 的 PR 保留 author 2026-10-16(Fri)、committer 2026-10-22(Thu)，戳記 2026-10-13(Tue)：原 `%ad` 差三天放行；相同 tree squash 後 author 變為 2026-10-22(Thu)，差九天才紅。原事故與 exact hashes 見交接 `.tmp/codex-handoffs/2026-10-23-common-fail.md`。

改用文件最後一筆 commit 的 `%cd`，一律轉 Asia/Taipei 日曆。這是可被指定及重寫的 commit metadata，不宣稱伺服器收件時間。rebase 建立新 commit 時便會提早驗提交日期，避免舊 author date 掩蓋漏更新。7 天門檻、未來日期拒絕、shallow fail-closed、archive 排除與必帶戳記檔案不變。

## 治理與界線

這是日期 authority 的規則修訂，修訂對象是上述 gate；不是放寬 freshness。依 [Code Rules Governance §4](./2026-05-03-code-rules-governance.md)，保守標示 merge 前待本人核可。本人本次 brief 已明確授權實作、測試與開兩支 PR，因此可先提交可審成品，本修訂保守採 §4 適用：14 天 review window 自 2026-10-23(Fri) 至 2026-11-06(Fri)；除非本人另行明示豁免，不能提前合併。本次施工授權不視為豁免 window 或核准 merge。

不承諾任意延遲 squash 永遠綠：整合若晚超過七天仍須更新 stamp；no-op rebase 不建立新 commit，或 CI 等待跨午夜落在七／八天邊界時，仍可能 PR 綠、main squash 後才紅。這個剩餘縫隙由 main-health queue 前檢查攔住後續 PR，依 PR #1507 的 main-health runbook 之 MAIN_RED 救援段（未合入前沿既有 exact-head merge-pr 處理）；此處不宣稱兩支已生效。原過期 stamp 在修後 PR 與 squash 都紅；更新 stamp 後兩者都綠。不能為讓舊 fixture 綠而取較早日期或加寬容許值。

## 驗證與回退

真 Git fixture 模擬不同 author/committer 與同 tree squash：legacy PR 綠／squash 紅；新 gate 對原 stamp 提早紅；修正 stamp 後 PR／squash 綠；延遲九天仍紅。既有七／八天、UTC／台北跨日、未來戳記與 shallow 測試保留。將 `%cd` 回退 `%ad` 會使新增 fixture 在 PR 提早拒絕斷言失敗。回退以 revert 本 PR，會恢復原漏檢風險。
