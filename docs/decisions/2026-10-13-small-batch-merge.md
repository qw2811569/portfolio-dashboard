# 小批次合併：兩支成員、一支 integration PR

**日期**：2026-10-13(Tue)
**狀態**：本人授權施工；首版限定 2 支，4 支須另 PR 取得實測證據後放寬。
**本人原話**：2026-10-12(Mon)「同意改成小批次合併（推薦）」；2026-10-13(Tue) 看過 v3 摘要後於 AskUserQuestion 回「照這樣改（推薦）」。
**出處**：本機 `.tmp/ci-parallel-design/decision-draft-batch-merge.md` v3；同目錄 `discussion.md` Round 5 §6、Round 7 §5-4。此文件為 canonical，草稿不再是規則權威。
**入口**：`npm run pr:batch -- --manifest <config.json> --state <batch.json> --execute`；每次做一輪，exit 3 表示等待／待組合複審，exit 1 STOP，exit 0 已交付。

## 目的與適用範圍

已各自審完的 PR，依序疊成一支 integration PR，在組合上完整驗一次後交付。省的是「合併前逐支跟上 main 再全驗」的接力；每支成員原本的 CI、失敗重跑、組合複審仍要做。不把公開 repo、搬 CI 或付費方案當前提。

這是工具與協作紀律，不是平台強制。協調者只管這條流程，擋不住 GitHub 網頁／其他 API 的 main writer。部署哪個版本須另外驗，tree 相等不等於正式部署成功。

## 1. 協調者、排隊與可接續紀錄

單一合併協調者（目前 Claude P1 主對話）依成員進隊順序 FIFO 提供 manifest，不重排後來急件到同批前面；急件可改走單支原流程。CLI 保留輸入順序，不發明全域 queue。

state 記錄 repo、批次編號、起點 main M0、成員 PR／head／順序、review 路徑與 SHA256、integration PR／H／tree、政策指紋、CI 原始投影、開始時間與各 mutation 的意圖／確認結果。狀態原子替換並 fsync；同 state 的排他 lock 不自動逾時搶鎖。中斷留下 lock 時先確認無程序持有再人工移除，不能憑年齡解鎖。不同 state 的協調者仍須遵守單一 owner。

## 2. 成員資格

每支成員的設計、實作、測試審查照原規則達 10/10/10；審查／mutation 收據綁 exact head。CLI 要求 caller 提供 `reviewEvidence`，記錄位置及內容指紋；它不會把檔案存在冒稱審查及格。head 有變，變動部分重審。

reviewEvidence 與 integrationReview.path 必須是絕對路徑。成員 exact head 的 required checks 必須 completed/success。政策讀取、分頁完整性、最新 attempt、同名 status 與 App binding 沿用 `merge-pr.mjs` 的共用判定；不另寫第二套。成員無須各自先包含最新 main：這是本決策對逐支 ancestor 規則的批次例外，integration H 必須包含 M0。

## 3. 組批次與對帳清單

從最新 origin/main M0 起依序 `git merge --no-ff <member head>`；保留原 head 為祖先。rebase 改寫 SHA，會使原審查與 CI 收據失去綁定，因此首版不預先 rebase。衝突立即 STOP，保留工作樹交人處理，不自動解衝突。

integration PR body 內附 `jcv-batch-ledger`：repo／batch／M0／H／tree、每支 PR／原 head／patchDigest／reviewEvidence／reviewDigest／scope、conflictResolution、policyDigest、actualScope。patchDigest 是 M0...member 的 binary diff 指紋。不把它等同語意不變證明。

`## Authorized scope` 必須是各成員原 scope 與 M0..H 實際改動的聯集。scope gate 驗 ledger 的 H／M0／tree 與現行 git 身分相符、actualScope 和真 diff 完全相同、scope 恰好等於聯集。組合抵消的原 scope 仍保留在 ledger 中，不能靠任意 ledger 略過未宣告改動。

## 4. 組合複審

聚焦跨 PR 互動、衝突及受影響的原內容；未受影響的原審查才沿用。從 actual M0..H 重新判 scope／required checks，與原 scopes 保守取聯集，寧可多驗。建 PR 後提供 `integrationReview`（head、policyDigest、path）才能送 merge；runner 記錄 hash，但審查品質由協調者負責。

## 5. integration 的完整檢查

只接受 exact H 的 required checks completed/success；skipped、missing、cancelled、timed_out、錯 SHA、同名異源 App 都不算。尚未登錄／未完成可等待；終態失敗 STOP。mergeState 沿用單支的 bounded UNKNOWN 重讀，仍 UNKNOWN 回 pending，不重送 mutation。CI 收據另外綁定本次 verdict 實際採用的 policyDigest。pr-scope 驗的是這份 body 與這版 actual scope。main／成員／政策／body 或 review 證據漂移就 STOP，以新 batch/state 從最新 main 重組重驗；保留舊批次證據，不自動關任何成員。

`--require` 的 manifest 對應欄位為 `require: ["context"]`；只能補 required set，不能刪減已知政策或 pr-scope 本地下限。空／不完整政策拒絕。記錄的 App binding、run id、attempt 時戳等只是 oracle 實際可見投影，不能冒稱另有 workflow/run 身分驗證。

## 6. 一次合併、合完讀回

送出一次 squash merge，綁 `--match-head-commit H`。merge intent 先保存，再呼叫；意圖保存後崩潰，即使可能零次送出也不自動重送。未知結果續跑只讀，不把 OPEN 當作安全重試信號。

從 integration PR 讀回 MERGED 與 merge commit M，再讀 origin/main。必須 current main=M、tree(M)=tested tree(H)=tree(main)、M 的 parent=M0；SHA 可以不同，tree 必須相同。讀取失敗或任何不符 STOP，不關閉成員。最後檢查與平台 merge 間仍存在 TOCTOU：本工具無 main 的 server CAS，parent/tree 讀回只能事後偵測，不能保證 race 沒合入。

main 在合併後已前進或讀回未知時：先只讀取得 PR 的 M、其 parent/tree 與 main 的 ancestry，封存成 historical-delivery receipt；不得重送 merge、改 state 冒稱原 oracle PASS 或自動關閉成員。協調者另行確認實際交付與成員 exact heads，取得該情境的關閉授權才處理；本 CLI 保持 STOP。這保留本人要求的 current main tree 核對，沒有用歷史 ancestry 取代它。

## 7. 成員關閉與留言

合併及 tree 讀回確認後才逐支關閉、留言「已由 batch #N 交付」，N 為 integration PR 號；各自記錄結果。成員保留原 CI／審查，狀態是 CLOSED 而非 MERGED，不替它們冒填任何 check。close 前再查 head／狀態；未知 close/comment 結果只讀，不重送。部分成功保留收據，不把整批冒稱 done。

查 head 與 close 間沒有平台條件式寫入，成員 writer 須在交付期停止推送；工具無法消除此外部 TOCTOU。等待湊批、組合再審與同批失敗互相拖延是明確代價。

## 8. 失敗、拆批與首版門檻

失敗可以拆成較小批次或單走，每次都是新 head／新 CI，不能沿用批次綠燈。失敗可能是互動或偶發不穩，不保證定位某一支。第一版常數與測試固定 BATCH_SIZE=2；4 支須另 PR，先取得失敗、main 前進、取消、錯 head、同名異源檢查的實測。

## 9. 等待上限與觀測

從 durable startedAt 起算預設兩小時；超時只提示改單走，不自動拆批、不自動單走。單走要疊最新 main、按原 oracle 全驗；急件可以直接單走。上限可用 manifest `waitMinutes` 調整，重啟不重置。

`npm run pr:batch -- --report <state.json> [更多 state...]` 唯讀彙整 supplied receipts 的交付 PR／batch 數、observed verify-local checks（成員與 integration 分列）、耗時、已捕捉失敗／取消與待人工 action。未進 state 的排隊時間、未捕捉重跑與不穩定率仍標 unknown，由協調者補 native 證據，不能冒稱完整 GitHub 統計。每天記原 PR 交付數（由 ledger 對帳）、batch 數、完整檢查套數、總耗時、等待、取消／重跑及失敗／不穩定率。原比較日期為 2026-10-09(Fri)、2026-10-10(Sat) 與 2026-10-11(Sun)、2026-10-12(Mon)；歷史量不當成本輪已驗數據。batch 合併次數變少，所以看原 PR 的交付數。

## CLI manifest 與恢復

```json
{
  "repo": "qw2811569/portfolio-dashboard",
  "batch": "20261013-a",
  "members": [
    { "pr": 101, "head": "<40-hex head>", "reviewEvidence": "/path/review-101.md" },
    { "pr": 102, "head": "<40-hex head>", "reviewEvidence": "/path/review-102.md" }
  ],
  "waitMinutes": 120
}
```

建 PR 後在同 manifest 加 `integrationReview: {"head":"<H>","policyDigest":"<state 的值>","path":"/path/integration-review.md"}`，同指令續跑。manifest members 不得改寫舊 state；漂移／衝突使用新 batch/state。完成後保留 assembly worktree／branch 與收據供對帳，本 CLI 不自動刪除。create intent 保存後，即使還未送出也不自動回退重試。未完成 assembly worktree、未知 push/create/merge/close/comment 一律保留證據人工對帳，禁止猜測重送。執行 checkout 的工具應先隨本 PR 安裝到 main；尤其 pr-scope 使用可信 base 版本，新 ledger 格式需先交付本 PR 才能用於下一批。
