# Staging CI queue consumer（#1307 source candidate）

本包是全 disabled 的 source；不改 `.github/workflows/ci.yml`、runner21、一般路由或任何服務的實際設定。policy 的 `mode` 是 `disabled`、workflow inventory 空，development unit 沒有 `[Install]` 且 ExecStart 的 policy digest 是不能啟動的 placeholder；Python 以 `-I -B` 啟動，SDK／SSH mutable cache 限 private service state。沙盒的真 authentication／SSH 可用性仍須後續 native 見證。source／fixture／static PASS 都不是 staging native GO。

## 實際入口與信任邊界

開發端 `scripts/staging-ci-queue-consumer.py` 只讀 root 保護且 SHA 相符的 controller policy；disabled 在建立 ledger／呼叫 GitHub 或 SSH 前退出。活化前必須把 reviewed controller、policy、unit 放進操作者保護的部署位置；不可從可寫 PR checkout 啟動。`deploy/systemd/jcv-staging-ci-queue.service` 是 development 專用候選，production installer 的既有 inventory 不包括它。`check-systemd-inventory.mjs` 只有驗完該精確 disabled template 才分開計數；production 的 23 timers／20 services／43 unit files 斷言照舊。

GitHub writes 使用本端自己的 `gh`，account／credentials 不搬端。development remote 使用已安裝、root 保護的 `/snap/google-cloud-cli/current/bin/gcloud`，固定 `gcloud compute ssh jcv-staging --project=jcv-code-dev-20261005 --account=… --zone=asia-east1-b`，只向 content-addressed reviewed `queue-root-request.py` 送 bounded private stdin packet。SDK config、explicit SSH key／known-host path 在 private state。SDK 自己的 `~/.ssh` known-host 寫入則由 development unit 的 exact private `BindPaths` 映射處理；未來 native start 前需 provision private `state/ssh` 目錄；另須明確選定與批准此 controller 的 SSH key／登入方式（OS Login 或 instance scope），確認 `state/ssh-key` 已存在且可用。公鑰必須已在選定 scope 授權；SDK 每次 `compute ssh` 都會檢查授權，缺少時可能寫 project／instance metadata，不能只防第一次呼叫。native gate 須核對每次呼叫前後 metadata／OS Login profile 不變，且不可隱式產生 key；本包沒有執行該 native 流程，不複製其他端 credentials。已在 development 本機驗 direct SDK launcher `--version` 可於 `NoNewPrivileges` 執行，snap wrapper 同條件 exit1；尚未證明完整 unit／authentication／SSH。

packet 的 operation、opId、SHA 可出現在固定命令；JIT bytes 不上 argv、stdout 或 PR。

transport 把 request／admission／JIT 寫入 root 保護的 `/var/lib/jcv-ci/heavy/private/inbox/<opId>/`，然後固定 argv 呼叫 sealed `staging-ci-reconcile.py --operation … --request … --request-sha256 …`。它不核准 task，root gateway 自己驗 exact schema、metadata／bundle／ROOT／FULL／resource proof pins、boot、epoch、generation、seq、watchdog、inventory 與 claim phase。已確認的 transport 結果可移除 own inbox；失去 observer 的副本由 `status.lookupOpId` exact result／request SHA 回收。pending／internal／conflict 保留；interrupted 還須較新的 reconciled epoch、無 claim／quarantine、inventory clean 且 slot 不忙才回收。額外或 symlink 檔案會保留待查，gateway intent/result 收據不刪。

## Controller 狀態與未知結果

private SQLite ledger 用 WAL／FULL，controller flock、唯一 job key 與 active cap=1；每次 process restart 有持久遞增 generation。每個 root mutation 的 opId、序號、packet 在呼叫前保存；失去 acknowledgment 先查 root `status.lookupOpId`，未取得 correlated definitive result 前不發另一 mutation、不換 opId。root journal 以 exact opId／request SHA 對帳，程序死亡本身不能證明 GitHub POST 失敗。root status／journal、GitHub exact job 與 owned registration 是不同證據。

JIT POST 前保存 REGISTERING intent 與 deterministic runner name。HTTP timeout、成功但 malformed response、寫入結果不明都停止新 claim。list runners 的 negative readback 只作診斷，即使連續兩次查不到也不能重 POST／新 generation。晚出現的 registration 只能在 exact ownership、labels、idle、root CLEAN 下刪除；unknown/busy 不能盲刪。

source tuple 的 PR sha／workflow_sha／server.workflowFileSha 從唯一批准 callee `referenced_workflows` 那一筆取得；`github.workflow_ref` 是 caller path，server workflowFileFullPath 是 callee path。`system.github.job` 仍是 approved mapper 假說，必須由 G1b 真 Worker message 實測。禁止用動態 `merge_commit_sha`、`run.pull_requests`、ls-remote 或 PR stdout 作 approval。non-PR dispatch／schedule／main push 須 exact approved ref 且 referenced sha=head_sha。

完成時分開核對 exact GitHub job conclusion、root terminal workload／資源與 cgroup marker、root cleanup、owned runner404，再交 root release。缺 receipt 是 evidence-incomplete，不能報 success。`never-listener` 是 root 的正向證據；`no-worker-observed` 是 0.2 秒取樣與低 UID 診斷檔的觀察，不能獨立宣稱「從未有 Worker」。queued release 還必須先確認 exact owned runner 404，再讀 exact job 仍 queued，且 root CLEAN、task cgroup 無 writer、sealed approval 只准該 check run。這條競態與 Worker 欄位仍需後續 native 反證。

Worker 已啟動的誤派，root 會拒 queued release，claim 進 QUARANTINED；capacity=1 會停止所有新 claim，必須 root 與 local 兩份人審歸檔。C9「Worker 拒收後自動有限重試、不停止整條 queue」的 availability 尚未成立，仍缺 root 端 typed 拒收證據 producer 與 native 見證；不能用低 UID diag 自述換 availability。未觀察到 Worker 的 queued 路徑，及 root 在 Listener 前自行收掉的 heartbeat-lost／prepare-lost／boot／deadline，只有 root release 接受後才允許同 key 首次＋最多2次。p2-guard 或代數耗盡不重試並記每 key 一次 queued-job-not-retried incident。未知 root／API／owner／cleanup 繼續 fence。

## Drain-only 與人工審計解除

`claims` 需要完整、protected 且同 bundle 的 native gate inventory，另有新 claim 的 release freshness。已持有 claim 時 release watch 過期只停止新 admission，不中斷 cleanup／release；`drain-only` 用 exact protected remote identity 繼續對帳既有 claim，不開始新的 claim intent。若先前 claims 程序留下 pending claim、root lookup 確認尚未收到，仍以同 opId 重送該 intent，再 cancel／release；這會消耗一次重試代數，不發 GitHub JIT POST。沒有 pending root write 的 pre-root claim 才直接 abandon。`disabled`／`discovery` 發現 active claim 只記 incident，要求明確的 `drain-only` policy。

QUARANTINED 不會被一般 tick 自動清掉。`--quarantine-audit <protected-file> --quarantine-audit-sha256 <digest>` 只接受綁定 exact claim key、reason、runner name、quarantine event id、目前 ledger payload SHA、reviewer 與 approvedUtc 的審計收據；尚有 unknown root write 時不能解除。root 自身的 quarantine 另須已接受的 root reconcile opId 收據，並重新確認 root clean 與 owned registration 狀態。這個入口不是 timeout 之後自動恢復的捷徑。

root 的人審檔只認 `/var/lib/jcv-ci/heavy/private/audits/<name>.json`，不認 transport 可寫入的 inbox。先從 `status.result.audit` 取得 exact binding／bindingSha256，root operator 以 purpose `staging-ci-root-audited-release`、reviewer、approvedUtc 與 pin 準備審計。root 重新檢查 state bytes SHA、boot／epoch／revision／claim、free kernel slot、cleanup、inventory、task／observer cgroups 與未決 writer；`audit-invalid`／`audit-reused`／`audit-binding`／`audit-blocked` 都拒絕。歸檔保留原 outcome，記 `github:null`、`success:false`、`retryable:false`，同 key 不再重試。

本地有 `rootClaimed` 或 `rootQuarantined` 時，local audit 必須帶 root reconcile opId，並驗其 journaled `result.auditedRelease` 歸檔的是 exact key／generation／task／runner，不能只看 root 已無 claim。Root 必須先歸檔，local 才以非成功、不可重試的 DONE 收尾；不再回到同一個被拒的 release。

JIT bytes 只在 private state 保留到 prepare acknowledgment；移除時同時清 SQLite payload／event history 的 secret、checkpoint WAL 與 private JIT 檔。incident 只記結構性值；journal 存在不代表告警已送達。

## 自然恢復與 API 預算

root 持久 state／intent／cleanup fence 在 `/var/lib/jcv-ci/heavy/`；`/run/jcv-heavy/slot.lock` 是每 boot 的固定 inode。在已安裝 `/etc/tmpfiles.d/jcv-ci-heavy.conf` marker 或已有 persistent state 的 host，新 boot／state 缺失／inode 更換都拒新的 prepare、run、claim 與 ordinary heavy。未安裝 fence 且沒有 state 的 development host，ordinary command 保留原 `/run` lock 行為與 legacy intent／cleanup 檢查；managed root consumer 與明確 fixture 路徑始終要求 persistent gate。marker／state 讀不到視為存在，不降級。只有 reviewed reconciler 列舉 task、units、image、mount、loop、持久 intent/fence，再封存 boot 收據與 epoch 才能恢復 admission；有舊歷史不能重建空 state 冒充 clean。

root watchdog 是常駐5秒 loop＋systemd Watchdog／Restart，沒有 watchdog timer；另有 reconcile timer。lease 用 root CLOCK_BOOTTIME：60秒失去可信 heartbeat，未 RUNNING 的停止並 cleanup；已有／不明 Worker 的 RUNNING 進 FENCED_RUNNING，不讓 renew 復活，在 root deadline／P2 guard 下收尾。守護 P2/P4 只讀，本包不對它們下寫指令。

GitHub 本地預算每分鐘≤20、每小時≤1200，304也計一次；discovery最多用每分鐘15次，保留5次給已有 claim 監控。Remaining<1000 或 secondary limit 停新 discovery／registration。ETag 是節省 payload，不是免計數。time window 遇到 REST1000 cap 分割；window／page／batch cursor 持久保存，部分分頁不能發布完整掃描。飽和一秒窗 fail closed。

## 本包驗證與後續 native gate

本機測試都走 disposable fixtures／fake transport，不能拿來填 G1b、G2–G10。新 changed Python 推前跑 `vermin -t=3.10-`；staged source 跑 `npm run verify:local:static`、CI-only prepush；diff mutations 和實際 Claude Code 敵意 source review 原文另封存。

hosted canary PR1333 已關閉且未合併，canary branch 已刪；run38058985239 是 G1a 單一 PR 樣本。自然 main 前進後同 run 的 referenced identity穩定，但動態 merge_commit_sha也沒變，沒有 G1b 禁止來源鑑別力。G1b 必須實際讀到 patched Worker approved，且 base 前進後禁止來源與 approved referenced sha不同、改讀禁止來源 mutation變紅。

此交付沒有能產出新 schema FULL8 收據的 tracked producer，也沒有新 bundle 的 native 收據；現有交付資料無法啟用 claims。舊 round6 FULL8 producer 在非 tracked `.tmp`，沒有記錄 `memory.high`／`memory.max`／`pids.max`；舊收據不能批准新 bundle。後續 native 驗收需先更新 producer，再產生 exact artifact 的 raw receipt，本包未施工或執行該 native producer。

routing PR 的 C1 aggregator／C4 string input guards／C6既有 guards、runner label native形狀、fresh release watch ≤2h、ROOT／FULL新bundle replay、P2共存、cancel/recovery與route revert等各自 gate 尚未填。只在同 artifact native與Claude複審成立後，才另交 routing PR；runner21保留，不以本包部署或停止它。staging reboot會影響 P2/P4，仍需該動作的精確 scope 授權，本次未做。

QUARANTINED 由 Codex 接案、Claude 覆核；設計要求10分鐘接案、30分鐘恢復已驗舊路由或明報阻塞。poller 的 `queue-api-budget-paused`／refused journal、ledger intent 與 root incident receipt 是診斷來源；一般 queue-slo workflow／告警路由在後續 routing PR 驗，不能把本包 journal存在當成告警已送達。release latest不等於pin時停止新 claim；Codex port／pin／bundle與ROOT／FULL，Claude複審，24小時目標，30分鐘未恢復先走已驗 revert，最後退役21前還須升級／回退演練。
