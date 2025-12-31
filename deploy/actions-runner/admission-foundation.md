# 開發 CI runner 准入候選

本目錄是 `jcv-code-dev` 的施工候選。未安裝的新 unit template、root 預備工具與
bootstrap workflow 不代表新 runner 已上線；正式 runner 的退役另受 migration
manifest 的驗收條件約束。

## 准入來源與位置

版本與 download／lock digests 單一來源為 `runner-version.json`，當前固定
`actions/runner` v2.338.0／commit `197ca027b90de199464dee3bb9ff198a1db60967`。
`patch-runner-admission.py` 驗原件
`JobRunner.cs` 的 SHA-256 與唯一插入位置，在 `jobContext.Start()` 後、
`JobExtension.InitializeJob` 前插入准入；既有 pre-job hook 不能作此安全邊界，
因為 debugger 與 always/pre 路徑另有執行時序。

Worker 讀 root 綁定唯讀的 `/policy/admission.json`；使用 broker 認證通道收到的
原始 typed message，比對 github 九欄、server 三欄與 job 的 check run ID。
缺欄、wrong tuple、secret identity variable、過期／過大／錯 schema 拒絕；
第一版不接 matrix、container、service、debugger 或 debugger tunnel。
broker 認證不表示逐則 message 有獨立簽章。

2026-10-07 A2 真普通 job 未提供 `system.workflowFileFullPath/Sha`，且
nonmatrix 的原始 `matrix` 是 JSON null，原 topology 判斷因而誤拒。
matrix 欠缺、真正 null 與空 dictionary 代表沒有 matrix；非空 matrix 與
其他 scalar/array 繼續拒絕。bootstrap 改用同 commit 的明確 reusable callee；
R8 真 bootstrap run37527553821／job112488315859 已提供兩個 server 欄位：
FullPath 是不含 ref 的 repo/.github/workflows/ci-runner-bootstrap.yml，
Sha 是批准的 exact commit；九個 github 欄位與 check ID 同樣由真 message 驗證。
這是一次受監督 bootstrap 的證據；synthetic fixture 不能代替，缺欄仍拒絕。
head、caller workflow SHA、callee workflow 與 check run ID 的
語義分別保留，批准檔不得由 workflow 或 Pi shell 自行產生。

## 可重跑驗證

`admission-tests/` 只測 helper。`test-job-admission.py` 從驗過 SHA-256 的固定
source tar 解出全新樹，編譯 upstream JobRunner 並使用真正 SDK message，
對 mock IJobExtension／StepsRunner 驗證拒絕時兩者皆未呼叫。
它為非 root 測試替換 policy 路徑，receipt 明列 `deployable: false`；
其 DLL 不得部署。

```bash
python3 scripts/with-heavy-slot.py --source agent --timeout 900 -- \
  python3 deploy/actions-runner/test-job-admission.py \
  --archive /path/to/verified/runner-source.tar.gz \
  --dotnet /path/to/pinned/sdk/dotnet --output /path/to/new/evidence-directory
```

獨立複核須在副本移除准入條件，讓相應原始 message 案例真的轉紅，
保存 TRX、raw log、exit code 與修改前後 hash；不以 source assertion 代替。
ordinary heavy mode 是受信開發工作的協作鎖，不是 OS 沙箱。

## 執行邊界與未完成項

`prepare-ci-task.py`／`run-ci-task.py`／unit templates 採獨立 16GiB filesystem、
低 UID、空 RootDirectory、PrivateNetwork、
root 唯讀 runner／Node／policy；host CONNECT proxy 經 UNIX socket 接入，
只解析允許的 HTTPS 域名並連到同一次 DNS 查得的 public sockaddr。
此代理不防止對允許的 HTTPS 服務外洩。

正式 Worker 產物須採官方 runner package，只替換已驗收的 Worker DLL，
核 assembly／dependency compatibility 並實際由 Listener 載入。
`runnerLifecyclePassed` 只描述本機生命週期，GitHub 成功須由可信 API
讀回 exact head／run／attempt／job，兩者不可互換。

root replay 必須先驗 HOME／metadata／socket／host service、runtime／policy
寫入拒絕、磁碟與資源限制、CI／agent 共用 kernel lock、取消／timeout／failed
與 detached writer 清空，含外部 controller SIGKILL 後復原，再註冊一次性 JIT。
`build-ci-bundle.py` 用 reviewed source 與
Worker digests、固定 runner／Node archive 封成 root-owned artifact，逐 entry
驗 owner／mode／symlink，manifest 記 runtimeDigests。`install-ci-services.py`
只安裝原本不存在的 unit，不啟動／enable；rollback 只移除自己建立且 inode／hash
未變的定義。`cleanup-ci-task.py` 與 controller 共用原 inode，在 drain、unmount、
loop detach 和 task 回收完成前保留 cleanup fence；未知狀態會阻擋新工作。

`root-proof-driver.py` 是不含 GitHub 憑證的 root 驗收入口：partial install rollback、
loop attach 後故障復原、受阻 cleanup 拒絕 contender、九種 task／反例，以及 factory
回收。它執行 root 封存產物並保存外部 UID／cgroup／writer／runtime 證據。
`root-proof-*.test.py` 驗收 driver 的失敗判定；測試通過不等於環境重播通過。
同版作者與 Claude 的 protected receipt 均成立後，才可註冊一次性 JIT。
root replay 也不能替代 Listener 真正載入 Worker 與 GitHub job 的 exact API readback。

bootstrap 候選沿用 default 已存在的 `ci-queue-slo.yml` workflow_dispatch，
`limit=bootstrap-1a` 呼叫 `ci-runner-bootstrap.yml` 的專用 label job；
local `uses` 取 caller 同一 commit，permissions 僅 contents:read，無 secrets
傳遞。此語義見 [GitHub reusable workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows)。
固定 checkout action commit 並執行 `npm ci`、controller／queue tests 和 build。
A2 真 Worker 已載入但在任何步驟前拒絕；R8 修正後的 A3 八步與可信 API
readback 全成功。該 supervised bootstrap 不能替代八條既有遷移路由與
自然排程觀測，也不能授權停舊 runner。

## 終態與清理持同一名額的修正候選

原 `run-ci-task.py` 子程序 controller 清空 cgroup 後即釋鎖，再由外部
cleanup 取 LOCK_NB，ordinary waiter 曾在這段空隙取得名額，導致清理拒絕。
新版入口驗過封存 manifest 後，在同 process 執行 controller；終態觀察、
root 收據與 `cleanup_task(held_lock_fd=fd)` 全在同一 fd 持鎖期間完成。
CI task 不繼承這個 fd。收據另存 root 擁有的
`/var/lib/jcv-ci/task-receipts/<task>/terminal.json`，不隨 task image 被回收；
workload outcome、`cleanup.cleanupPassed` 與 GitHub API 驗收分別記錄。

整合入口的持久 intent 帶固定 schema 的 `cleanupTask`。SIGKILL 或未知終態
留下 intent／cleanup fence，普通入口與沒有 recovery 的 fixture 不得執行。
可信整合入口只以 reviewed cleaner 回收相符 allocation，完成後才准新 task。
回收不覆寫舊 workload 收據。這份修改須有同 artifact 的作者與 Claude
實際 root replay，以及 ordinary consumer 起工當下的完整回收見證；
機械測試與文件變更不能當成自主 CI 已驗收。

## #1307 staging 資源候選（Round 4）

目標 jcv-staging / jcv-code-dev-20261005，4 vCPU / 16GiB / 150GiB；
以 P1 `.tmp/p1-1307/evidence/round4-capacity-before.json` 的 native readback 為來源。
CPUQuota200%、AllowedCPUs2-3，讓 CI 只使用後兩核；MemoryMax8G、
MemorySwapMax0、TasksMax512；16GiB獨立 image、配置前48GiB／後32GiB磁碟門檻。

首輪完整隔離 workload 在 static 停下：host 的 awk 正常，但 `/usr/bin/awk`
經 `/etc/alternatives/awk` 尋址，僅掛 `/usr` 不足；which 也有相同路徑。
現在唯讀掛 alternatives 目錄，預建可遍歷的父目錄；其中指向 `/usr` 的
捷徑在 task 內仍解析到唯讀 `/usr`，其他 host 路徑不因此被掛入。
native probe 檢查這類捷徑並真執行 awk／which git。原 TasksMax256
曾觸頂（pids.events max349），因此候選改成512；MemoryMax8G維持。
這些是失敗後的候選修正，不是完整峰值或新 GO。舊 disk peak 混入卸載後的
host filesystem，無效；observer 現以 device／16GiB capacity 篩選並保存每筆磁碟取樣。
此 RAM 上限先留約一半給 OS、P2 與餘裕；不是量測到的 CI 峰值。
P2 當次 active/running、MainPID9354、MemoryCurrent44314624bytes。
不得改 P2 affinity／unit／資料；完整 workload 及 P2 共存未通過以前不能安裝 runner。
重播使用開發機 disposable root 的相同 UID/path/cgroup 限制；目標共存另以
staging 隔離 replay 及 native P2 baseline/readback證明。

## #1307 Round6 process introspection candidate (A3)

The task keeps ProtectProc=invisible, its low UID, RootDirectory, read-only
runtime/policy, private network/devices, empty capabilities and original task
budgets. Only ProcSubset changes from pid to all: procps lstart requires
/proc/stat btime; unchanged supervisor and PM2 owner checks both consume it.
A direct read-only /proc/stat bind under subset=pid fails in systemd 255 with
226/NAMESPACE because procfs cannot create the missing destination.

This exposes non-PID procfs host information: stat (boot time and host-wide
process/CPU counters), meminfo, cpuinfo, uptime, loadavg (including last PID),
interrupts, softirqs, pressure (host-wide PSI, a side channel on co-located P2),
diskstats, vmstat, modules, cmdline, read-only sys (including boot_id), and locks,
which lists host PIDs, devices and inodes of every lock holder, including other
UIDs. It is NOT a stat-only allowance. ProtectProc=invisible still hides other
UIDs' /proc/<pid> entries, so their contents stay unreadable; their PIDs are not
fully hidden. kallsyms, kcore, kmsg and other root-only entries stay EACCES.
ProtectKernelTunables read-only mounts (sys, irq, fs, acpi, bus, sysrq-trigger)
now take effect; the native full probe verifies read-only/write-access guards.
The task still cannot read the developer home or root credentials. This is
staging-scoped; any production host adoption requires a separate review.

The original tests/three assertions are unchanged, without skips or a parser
change. Exact new artifact/payload must complete root16 and full8 with P2
coexistence and separate task/observer measurements. Egress remains subset=pid.
Observer memory budget is controlled separately from the task's 8GiB limit.

## #1307 Round6 full-suite environment compatibility

The task additionally binds the public `/etc/ssl/openssl.cnf` read-only so
OpenSSL's `/usr/lib/ssl/openssl.cnf` symlink resolves. No private key directory
or broader `/etc` tree is exposed. TLS tests still exercise real TLS endpoints.
The clean task environment sets TZ=Asia/Taipei, matching P1 calendar consumers.
TMPDIR is `/work/tmp`, created mode 0700 on the bounded work image: release
compatibility tests can hardlink their dependency fixture on the same filesystem.
The 16GiB disk budget includes this temporary work, with no limit increase.

The systemd grammar test copies its five owned unit fixtures and substitutes only
the already-asserted `/usr/bin/node` ExecStart prefix with the actual CI Node
executable. Production templates retain their exact path assertions, parser exit
and warning assertions remain mandatory; this is syntax proof, not deployed path
verification. The durable JSON writer applies its declared mode via the opened
file descriptor before write/fsync/rename, preserving private 0600 and explicit
public 0644 under UMask=0077. The child-process regression checks both modes
without changing the Vitest worker's umask. Sandbox guards and budgets remain.
