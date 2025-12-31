# 開發 CI／agent 共用名額：第一批基礎

本批是未啟用的工程候選。`config/ci-runner-migration.json` 列出 8 個開發 CI 路由、2 個舊正式 runner canary 的退役候選及啟用條件。新 runner 註冊、精確版本准入與實際 GitHub job 尚未驗收前，不合併這批路由。正式 runner 的在途工作與觀測排程另須排空／驗證。

`scripts/with-heavy-slot.py` 提供同一固定 inode 的 kernel lock。受管模式由 root controller 啟動指定的 `jcv-heavy-task-*.service`，controller 在 task cgroup 外，清空 task 與後代程序才釋放名額。持久 intent 讓下一個 controller 在前一個被 SIGKILL 後，先回收前一 task 再開工；未知清理狀態會阻擋新工作。這需要 root 擁有且不可由 task 修改的鎖目錄、unit 與已審程式副本。

普通模式（`npm run heavy:run -- <command>`）僅供受信開發工作協作排隊；沒有 OS、UID、網路或磁碟隔離，也不保證回收自行 `setsid` 的子程序。CI 或 Pi 自主任務不能使用它。一般開發身分具 sudo，因此這個協作鎖也不抵擋有 root 權限的 agent。

`jcv-heavy-proof@.service` 與 `heavy-proof-probe.py` 是無認證的本機 fixture，沒有 GitHub runner 或 Pi shell。fixture 以 DynamicUser、獨立 cgroup、網路／HOME／socket 限制及 CPU/RAM/tasks/tmpfs 預算驗證共用名額與回收。修改後先審精確 SHA-256，再由外部 driver 實跑；不能因為模板存在就稱隔離已通過。

本機機械驗證：

```sh
python3 scripts/with-heavy-slot.test.py -v
npm run check:ci-development-routing
npm run check:ci-step-budgets
npm run check:self-hosted-checkout-depth
npm run check:workflow-readme
```

環境驗收另查下一 task 開工當下的前一 cgroup、writer PID 與 PID 1 的本次 InvocationID journal；不能只讀 controller 自報事件或案例結尾。故意移除本輪 fixture intent 時必須觀察重疊並轉紅，取消／timeout 僅證明 controller 結束前已回收 task，尚未動態見證 drain 期間的鎖競爭。developer HOME、`.env`、sudo、root controller signal 四項在本機對照中沒有獨立鑑別力，不算 hardening 強度證據。

後續 owner 為 Codex：GitHub JIT、root 精確 revision 准入、action pin、網路出口與磁碟上限、真實 install/build/test 與觀測排程，及正式入口 readback。Claude 在 Pi 取得 shell 前須獨立複驗；Pi 的檔案交付不等於完整工程循環已開通。

R8 已有受監督一次性 GitHub bootstrap 使用此名額；一般自主 CI 尚未啟用。
controller 釋鎖到外部 cleanup 接手的競爭空隙，正在由真正的
`run-ci-task.py` 入口修正，終態收據與完整 allocation 清理都持同一把鎖。
動態驗收須包含 ordinary waiter、真 mount busy 拒絕、SIGKILL 與可信回收，
不能只證明下一 cgroup 晚於前一 cgroup 結束；詳見 admission-foundation.md。
