# Self-hosted runner（jcv-dev-runner）維護 runbook

最後更新：2026-10-01（二次事故：issue #1137；成長源頭的 gate 這次才真的接上）

適用：`actions.runner.qw2811569-portfolio-dashboard.jcv-dev-runner.service`（VM jcv-dev，`/home/chenkuichen/actions-runner`）。所有動作都是 VM mutation（鐵律 8）：先拿用戶授權，再動；唯讀診斷不用。

## 1. 先讀：runner 在跑哪支 hook

repo 的 `deploy/actions-runner/*.sh` **不一定**是 VM 上在跑的版本。2026-09-05 起 VM 裝的是 content-addressed bundle（`/opt/jcv-runner-hooks/bundles/<sha256>/`，來源 PR #1087 分支，未 merge）。診斷永遠從 VM 讀：

```bash
# job log 裡的錯誤會帶 bundle 路徑；先 cat 它，不要讀 repo 猜
sudo -n cat /opt/jcv-runner-hooks/bundles/<digest>/deploy/actions-runner/job-started-guard.sh
sudo -n cat /opt/jcv-runner-hooks/bundles/<digest>/manifest.json   # bundle_source_head = 它是哪個 commit 打包的
```

state root：`/var/lib/jcv-runner-cleanup/`。`started` phase 只要 `pending|disk-pending|failures|active|runs|locks|seals|refusals` 任一非空就擋所有 job。

## 2. 症狀：每個 job 在 `Set up runner` 就紅

```
[runner-hook-runtime] BLOCKED: unresolved failures state blocks job start: <run_key>-disk.json
```

意思：cleanup hook 清完磁碟後可用空間仍低於 low-water（bundle 內 `LOW_WATER_BYTES=16106127360`，15 GiB），寫下 `disk_maintenance_degraded` 罰單；**bundle 沒有任何路徑會撕這張罰單**，重跑 CI 無效。

唯讀診斷（不需授權）：

```bash
sudo -n find /var/lib/jcv-runner-cleanup/{pending,disk-pending,failures,active,runs,locks,seals,refusals} -mindepth 1
sudo -n cat /var/lib/jcv-runner-cleanup/failures/*-disk.json | python3 -m json.tool | grep -E 'low_water|after_avail|recorded_at|job'
df -B1 --output=avail /
sudo -n du -xsm /home/chenkuichen/actions-runner/_work/*/* | sort -rn | head
git -C /home/chenkuichen/actions-runner/_work/portfolio-dashboard/portfolio-dashboard count-objects -vH
```

已知成長來源（#1137）：self-hosted 持久 `_work` 的 checkout `.git` 被 shallow／unshallow 來回疊 pack（每次 ~680MB，從不回收）。每一步 `actions/checkout` 都必須 `fetch-depth: 0`（不從 `runs-on` 判斷 hosted——自訂標籤能長得像任何東西；例外逐條寫在 gate 的 `SHALLOW_EXEMPT`），gate `check:self-hosted-checkout-depth`（在 `verify:local:static`）。涵蓋範圍：workflow 與本地 composite action 裡的 `actions/checkout`（不分大小寫）、`run:` 直接寫的 `git fetch／clone／pull --depth` 這類參數。`run:` 照 bash 自己的斷詞規則讀：引號拿掉但內容留在同一個詞、跳脫、續行、註解；沒加引號的 `{a,b}`、`{x..y}` 照 bash 展開；`$(…)`、反引號、`<(…)`、here-doc 內文另外再斷一次；`$((…))`、`((…))` 是算術，裡面只有 `$(…)`、反引號、`${…}` 會執行。所以 `git fetch '--depth=1'`、`git fe{t..t}ch --depth=1` 會擋，`echo "git fetch --depth=1"`、`$((git fetch --depth=1))` 不會擋。沒加引號的 `*`、`?`、`[…]`（含 `[[:alpha:]]` 這類字元類）與 extglob 的 `@(…)` 這類會依執行時目錄裡有哪些檔展開（同一段 `run:` 可以先建一個叫 `--depth=1` 的檔），所以只要「可能展開成」git、fetch 這類子指令、或 `--depth` 這類參數就擋（`--dep?h=1`、`g?t`、`g[!A-Z]t`、`--dep*`、`--dep[[:alpha:]]h=1`、`--dep@(t)h=1`）；一個 glob 詞可能展開成好幾個詞，所以 `git *` 也擋。開頭不是 `-` 的 refspec（`refs/heads/*:refs/remotes/origin/*`）、`./*`、case 的 `*)` 不會。擋的是「寫了這種指令」，不判斷執行時會不會走到；這種讀法偏保守、不等於 bash 真正交給 git 的參數——陣列（`args=(git fetch --depth=1)`）、`for` 清單、沒加引號的 `echo git fetch --depth=1`、引號包住的 `git log -- '*'` 也會擋（改寫成 `git log -- .`）；extglob 整組當成任何字串，所以 `git fetch @(origin|upstream)` 也會擋。`shell:` 只認 bash（沒寫就是 bash）：sh 在 runner 上可能是 dash 也可能是 bash，同一段字兩種讀法結果不同，跟 pwsh 一樣一律擋——改寫成 `shell: bash`。bash 的參數也只認白名單（`{0}`、`--noprofile`、`--norc`、`-e`／`-u`／`-x`／`-v`、`-o pipefail` 這類）：`bash -c '…' {0}` 跑的是 `-c` 後面那串、根本不跑 `run:`，`-O …`、`--posix` 會改 bash 怎麼讀，都算讀不懂；`-l`（login shell，會先讀 runner 上的 profile）也不支援，改成 `shell: bash`。here-doc 內文一律當指令讀（可能被餵給 shell，例如 `cat <<'EOF' | bash`），所以純資料的 here-doc 裡寫 `git fetch --depth=1` 也會擋——要寫這種文字請放進檔案。**不涵蓋** `run:` 呼叫的腳本檔、用變數／別名／函式／命令替換（`$(…)`、反引號）的輸出／`${{ }}` 組出來的 git 指令（glob 只能展開成跟樣式相符的檔名，判斷得了；變數與命令輸出可以是任何字，判斷不了）、指令名稱本身是 glob 又一起展開出子指令與參數（單獨一個 `*` 的指令太常見）、整段當成字串交給別的程式執行的指令（`bash -c "…"`、`eval "…"`、`ssh host "…"`、`bash <<< "…"`、`echo "…" | bash`）、外部 action 與外部 reusable workflow 內部；斷詞仍是近似（case 樣式裡沒配對的 `)` 會讓 `$(…)` 提早結束）。這些要靠 runner 端每個 job 結束時檢查共用 `.git` 是不是 shallow（#1137 的 B3，尚未做），所以這條 gate 不等於事故已防住。**這條 gate 2026-10-01 才接上**：原本的 PR #1138 開了但沒合併，這份 runbook 卻寫成已生效；9/11 清完到 10/1 之間 `.git` 又疊了 12 個 pack（5.3 GiB，`is-shallow-repository = true`），10/1 由 `canonical-visual`（當時沒寫 `fetch-depth`）再開一張罰單。

## 3. 動手：maintenance lease（順序不可反）

「罰單擋住所有 job」**不等於** `_work` 沒人會碰：Worker 在 pre-job hook 之前就清建 `_work/_temp`、準備 workflow dir、下載 actions；self-update 刪建 `_work/_update` 也不經 hook。所以：

1. **停 service，確認 Worker 消失**（這步就是 lease；沒有它後面都是運氣）：
   ```bash
   sudo -n systemctl stop actions.runner.qw2811569-portfolio-dashboard.jcv-dev-runner.service
   pgrep -af 'Runner.(Listener|Worker)' && echo "STOP: 還有行程" || echo "lease ok"
   ```
2. 鎖內**重驗** target 與 state（罰單還在、其他 state 目錄空、checkout 路徑與 owner 對）。
3. 刪可再生的 checkout（不要只刪 `.git/objects/*.pack`，會毀 repo）：
   ```bash
   rm -rf /home/chenkuichen/actions-runner/_work/portfolio-dashboard
   ```
4. `df -B1 --output=avail /` 必 ≥ low-water，**才**撕罰單：
   ```bash
   rm /var/lib/jcv-runner-cleanup/failures/<run_key>-disk.json
   ```
   `outcomes/disk-<run_key>.json` 是 terminal evidence，保留。
5. 啟動 service，派一支 fresh job 當 witness（`Set up runner` 綠才算解）：
   ```bash
   sudo -n systemctl start actions.runner.qw2811569-portfolio-dashboard.jcv-dev-runner.service
   ```
6. 收據：`df` 前後 bytes、刪了什麼、罰單檔名、witness run id，貼到對應 issue。

不動：`/var/www/app/releases/*`（rollback material）、`data/`、`/var/lib/jcv-runner-cleanup/outcomes`、PM2 logs、nginx、`/opt/jcv-runner-*`（B0 forensic），以及來歷不明的 `/tmp/*`——刪除清單先過另一個模型審（鐵律 17）。

## 4. 已知的 guard 設計缺口（#1087 owner；#1137）

- low-water 絕對值 15 GiB 貼著 49 GiB 磁碟日常水位；DEGRADED 沒有 resolver 也沒有自癒。
- cleanup 的 `find "$WORK_DIR" -maxdepth 2 -name node_modules` 找不到 depth-3 的 `node_modules`（`node_modules=0` 是 rc 不是刪到）。
- BLOCKED 訊息沒印門檻／實測／差額／解除方式。
