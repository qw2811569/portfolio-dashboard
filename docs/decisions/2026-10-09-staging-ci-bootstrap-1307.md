# #1307：staging CI bootstrap 的授權與驗收界線

使用者本輪明確沿用授權：「授權 Codex 在測試機 jcv-staging 安裝並註冊新的 CI runner」。本輪 brief 要求先修 cleanup lease race、凍結 exact artifact、完整 root／workload replay、Claude 10/10/10；三層 GO 後才安裝、註冊與限定 witness job。

`config/ci-runner-migration.json` 的 `targetLabel: jcv-staging-ci` 記錄本任務選定的遷移目標；`phase: bootstrap-only`、`status: bootstrap-candidate-not-activated` 與現行 workflow baseline 繼續限制一般路由。共用環境頁的開發 VM／CI 用途概述不能撤銷這份較新的、特定 runner 遷移授權。尚未通過三層 GO 或註冊時，不代表 staging runner 已可用。

bootstrap witness 使用新專用 label `jcv-staging-ci-1307-20261009`，隔離 UID 997；其他現有 workflow 不得引用此 label。正式機操作、舊 runner 21 的移除、一般路由啟用、main commit／push、PR merge 都不在本輪授權內。路由 PR 僅開 draft 交 P1 主責。共用環境 facts 僅能在完成 native 驗收後，由 receipt refresh 更新，不手改 AI_CONTEXT.md。

來源：本輪使用者 brief；本機 `.tmp/p1-1307/brief-move.md`、`discussion.md` 與 Round 4 證據目錄。這些本機證據不是 PR 上可公開存取的附件；PR 需記錄其 hash 與實際驗證範圍。

## 2026-10-10(Sat) activation 準備：resource admission

本輪使用者已完全授權一般 CI 切 staging 與新路由成功後處理舊 runner21，範圍及順序以 activation brief 為準；若 #1324 未合併、其 exact revision 的 required CI 不是 completed/success（CANCELLED 不算），或 resource gate 未閉合，只準備 gate PR 與 runner 方案。這段授權不等於已通過新 artifact 的 native replay。

`ci_resources.py` 驗證同 bundle 的 raw FULL replay receipt，固定 SHA 後由 `prepare-ci-task.py` 的 CI admission `resourceProof: {path, sha256}` 在配置前執行。gate 跟著 sealed artifact manifest；舊 caller 未提供 proof 或用了舊 bundle receipt，必須拒絕，不能用 `passed: true` 補替。agent-proof 仍可產生新 bundle 的 replay，不會被循環前置擋住。

驗收预算與硬限分開：task memory peak ≤7GiB、取樣 tasks peak ≤448、取樣 disk used ≤14GiB 且距實際容量至少2GiB。task memory events high/max/oom/oom_kill/oom_group_kill 與 pids max 必須全零。observer 的 high/max 另記，OOM 或 pids limit 同樣拒絕。無 raw events、無 disk sample、未知／負數／boolean measurements、cleanup／rollback 失敗均拒絕。這是 exact replay capacity admission；disk/tasks 採樣不證明間隔內全程合規，不是即時 live monitoring、inode／低 UID 可用磁碟或整台VM預算的完整驗收。

測試接在 `test:ci-runner-offline`，由既有 `verify:local:static` 執行。新 artifact／caller 尚需實際 replay、proof SHA 繫結與複審；本修補本身不切 runs-on、不註冊 runner、不停舊 runner。

新 template 明確設 `MemoryHigh=7G`，避免沒有 high boundary 卻把 `high==0` 當防護。7GiB 是保守准入政策，含可回收 page cache，並非 anonymous memory 或必然 OOM 距離；gate 回報 margin 與 sampledLowerBound 範圍。因 template／prepare／gate 進入 bundle，舊 a0dc native receipt 不能批准新 artifact；新 ROOT/FULL 与 runtime terminal telemetry 是切路由前另須閉合的 gate，不能用 source/static 綠替代。離線 CLI `python3 -B deploy/actions-runner/ci_resources.py --receipt FILE --receipt-sha256 SHA --bundle-sha256 SHA` 不要求本機保存副本為 root；CI admission 必要求 root protected proof。

### 凍結候選的輸入契約與停點

`build-ci-bundle.py` 與 preparer 都必須封入／pin `ci_resources.py`；tracked tests 比對 producer 的真 FILES 與 consumer 的真 FILES，不能用 consumer 清單自行造一個永遠相符的 producer。配置前驗 proof 不代表新 bundle 已 native GO。

raw FULL receipt 還須有 staging identity、有效 `memory.high`／`memory.max`／`pids.max` 原文，分別等於 7516192768／8589934592／512；沒有實際 high 讀數就拒收，template 宣告不能替代它。gate 從 `samples` 的 memoryBytes／memoryPeakBytes／tasks／disk 重算 peaks，與自報 peaks 必須相同；elapsedSeconds 必須單調且有限，最後 cgroup sample 之後必須有 observation，兩者缺口 ≤2 秒，cleanup 後續採樣時間另計，輸出 lastCgroupSampleElapsed／terminalGapSeconds。這仍是有界採樣證據，不證明 gap 裡沒有壓力；observation 尚未繫結可信 workload completion／terminal marker。identity 目前只驗 name 與欄位形狀，未比對 trusted exact project／instance id，不宣稱 staging provenance 已驗；兩項均須由 step 2 的真 producer／consumer 閉合才可切路由。NaN／Infinity、過深 JSON、重複 JSON keys、不正確物件形狀、FIFO／symlink／非 protected proof 均拒收。

舊 a0dc receipt 沒有 effective-limit 原文，依此契約應拒收；先前 budget-only 離線 PASS 保留為其當時的結果，不沿用為新契約 PASS。FULL replay schema producer、resourceProof admission producer、terminal telemetry 與新 bundle replay 尚需在 step 2 完成；目前 preparer 保留的 resourceProof 只是配置時的暫存記錄，會隨 cleanup 消失，尚無逐 job 的長期 proof 紀錄，必須由 runtime telemetry PR 接到 terminal receipt。這些都是路由 PR 前的實際缺口，不靠 source GO 解除。

MemoryHigh=7G 包含 cache，下一次 replay 可能因快取增加而拒收；若需調整，必須重審預算與 artifact、重跑 native，不自動放寬或拿舊 PASS 覆蓋新 FAIL。

## 2026-11-14(Sat) PD-22：只準備由 repo variable 啟用的 hosted 路由

本人 2026-11-14 01:15（Asia/Taipei）原話，依 PD-22 brief 的 app space Assistant 轉述：「我不覺得我那三個的repo現階段的價值有需要每個月三百美金的ci專用機去維護，等到這三個設計好，不需要大量維護就改成私有就好，現階段應該是趕快做好，然後再私有化」。

因此，本文件以 workflow baseline 限制一般路由的規則，及 `config/ci-runner-migration.json`／`check-ci-development-routing.mjs` 具體化的 heavy hosted 禁令，僅在 `CI_HOSTED_AVAILABLE == 'true'` 時放寬，允許一般 job 選 `ubuntu-latest`。未設／false 保留全部原 guard、runner 與觸發條件。workflow hash pin 由作者逐項核對後手動更新，不能由檢查自動重算 expected。額外授權來源：PD-22 主責 t63 的當次答覆，允許同步修改既有 routing guard、設定與受影響測試，並要求移除變數條件的 mutation 必須失敗。

這次不授權設定 variable、改 repo 可見度、runner 註冊、VM／正式操作或 hosted run；不解除 staging activation、root watcher canary 的獨立 native 門。hosted 模式停用 PR workflow_run 的 VM 自動復原；native reusable 僅收 dispatch caller，避免 PR 間接進 VM。

公開前仍須另案把所有 PR 來源事件固定 hosted，並在 runner 存取／派工層拒絕不可信程式。只靠可刪除的 variable 不能當公開安全界線；PD-22 的離線路由與 mutation PASS 不代表 hosted 安裝、容量、runtime 或 GitHub scheduler 已驗收。逐 job 總表與檢查入口見 `.github/README-workflows.md` 的 PD-22 runner 段落。

PD-22 後續優先指示另要求 hosted verify-local 的寬裕時間預算及預估完成時間，並要求檢查通過後盡快 push／ready。為使這項要求可交付，必要 CI 接線同步包含新 gate 的 RUNNER_MANIFEST 登錄、detect-guard 過時回退文字及其手動內容 pin，以及預算檢查／readback 的兩分支支援；不改產品程式、不停用既有 guard。時間預算決策見 `2026-10-04-ci-step-budgets.md` 的 PD-22 更新。
