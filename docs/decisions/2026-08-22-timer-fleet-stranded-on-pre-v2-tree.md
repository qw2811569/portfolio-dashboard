# 六支 systemd timer 仍從 v2 之前的 runtime repo 執行程式碼

- 日期：2026-08-22
- 狀態：**已修並 live 驗證**（2026-08-23）。原狀態「已確認、未修」在修完後 24 小時內沒有跟著改，
  由 2026-08-23 的 lifecycle drift 掃描抓出來——本檔自己就是它記錄的那個 class 的實例。
  修法：PR #999 / #1002 / #1003 把六支 unit 的 `ExecStart` 改指 `/var/www/app/current`，
  狀態根改讀 `WORKSPACE_ROOT`。**證據等級（2026-08-23 Codex 複審後下修）**：修法本身有 repo 佐證——
  `deploy/systemd/jcv-*.service` 的 `ExecStart` 現指 `/var/www/app/current`，可 `git show` 驗。
  但原本寫的「live witness：六支全部從 release 執行、無 failed unit、健康報告 PASS、`healthz=200`」，
  **檔內沒有 argv、target、base SHA、exit code 或原始輸出**。對照同檔「## 1. 發現」的修前證據
  （有 `$ git rev-list --count`、有輸出、有 ExecStart 分佈表），那段可驗、這段不可驗——
  差別在我修完當下沒把 receipt 落檔。**所以這裡只宣稱到 repo 可驗的部分。**
  live 狀態要重新確認必須重跑並落存 receipt；本次補不了（這台機器沒有該 VM 的 SSH key，
  實測 `Permission denied (publickey)`）。
- 相關：[2026-07-20-b3b-deploy-state-machine](2026-07-20-b3b-deploy-state-machine.md)（v2 設計）、[2026-08-21-jcv-api-crash-loop-outage](2026-08-21-jcv-api-crash-loop-outage.md)（同一次遷移的另一個遺留）

---

## 1. 發現

`jcv-dev` 上唯一的 git clone `/home/chenkuichen/app/portfolio-dashboard`，工作樹 checkout 停在
`3d8fa932`（2026-07-21 11:16 +0800，PR #815 的 merge commit），落後 `origin/main` **374 個 commit**。

而六支 systemd unit 的 `ExecStart` 直接執行那棵樹裡的程式碼：

| unit | 執行的東西 | 它餵給誰 |
| --- | --- | --- |
| `jcv-server-health` | `scripts/server-health-report.mjs` | 偵測層本身 |
| `jcv-deep-scan` | `scripts/deep-scan.mjs` | webhook 的 deploy gate 讀它的 `latest.json` |
| `jcv-daily-snapshot` | `agent-bridge…` | 每日快照 |
| `jcv-morning-note` | `agent-bridge…` | 晨報 |
| `jcv-podcast-snapshot` | `scripts/podcast-…` | podcast 素材 |
| `jcv-chips-correctness-gate` | `scripts/chips-correctness-…` | 籌碼對帳 gate |

其餘十支的 `ExecStart` 是 `/usr/bin/curl` 打 API。API 由 PM2 從 `/var/www/app/current` 起，
跑的是最新 release，**那十支不受影響**。

十六支的 `WorkingDirectory` 都是舊樹，這一點看來是刻意的：v2 decision §52-54 把
`STORAGE_LOCAL_DATA_DIR` / `AGENT_BRIDGE_DATA_ROOT` / `WORKSPACE_ROOT` / `VM_PROJECT_PATH`
都指向 source repo，資料本來就住在那裡。**cwd 取舊樹合理，ExecStart 取舊樹才是缺口。**

## 2. 證據

```text
# 舊樹 checkout 位置與落後量
$ cd /home/chenkuichen/app/portfolio-dashboard
$ git log -1 --format='%h %ad %s' --date=iso
3d8fa932 2026-07-21 11:16:52 +0800 Merge pull request #815 …
$ git rev-list --count HEAD..origin/main
374

# 三個已 merge 的 health 修法在舊樹裡的命中數
authChallenge(#986)        0
@instance(#987)            0
output=with-unit(#988)     0
# 同樣三個在 current release 裡
output=with-unit(#988)     2
```

```text
# ExecStart 分佈（16 units）
6   /home/chenkuichen/app/portfolio-dashboard   （直接跑 node 腳本）
10  /usr/bin/curl                                （打 API）
# WorkingDirectory
16  /home/chenkuichen/app/portfolio-dashboard
# 有沒有任何一支已遷到 /var/www/app/current
（無）
```

VM 上只有這一個 git clone，release 目錄不含 `.git`。

## 3. 時間線：五分半

```text
2026-07-21 02:10:04 UTC   /home/chenkuichen/app/portfolio-dashboard/.git/HEAD 最後一次被寫
2026-07-21 02:15:34 UTC   /var/lib/jcv-deploy/v2-active 建立
```

deploy v2 上線後改用 `/var/lib/jcv-deploy/checkouts/<uuid>/` 這種一次性 checkout 來 build，
rsync 進 `/var/www/app/releases/<uuid>-<sha>` 後翻 `current` symlink（webhook log 可見該路徑）。
舊樹自此不再被 checkout，最後一次 fetch 停在 2026-08-20 17:56 UTC。

v2 decision §31 明寫「根治＝v2 isolated checkout（**runtime repo 不參與 build**，dirty 無所謂）」——
這句話成立且是刻意的。但**該文件沒有任何一段處理「有 unit 從 runtime repo 執行程式碼」**，
遷移因此只做了 app 那一半。`docs/runbooks/vm-full-stack-sync.md:18` 到現在仍把 `jcv-dev`
的 app root 記成舊樹，也是 pre-v2 的地形。

## 4. 後果

2026-07-21 之後任何動到 `scripts/` 或 `agent-bridge/` 的修法，都沒有到達這六支。已知受影響：

- **#979–#988 整條事故修法鏈**。`jcv-server-health` 排程跑的仍是 7/21 的 report，
  所以 `nginx-root`、template instance、`--output=with-unit` 三個修法對排程輸出都還沒生效。
- **webhook 的 deploy gate**：log 顯示它讀 `/home/chenkuichen/app/portfolio-dashboard/.tmp/deep-scan/latest.json`，
  而該檔由跑 7/21 程式碼的 `jcv-deep-scan` 產生。

### 4.1 更正一筆先前的宣稱

前一輪報告寫「#988 部署後 live health report 23/23 PASS」。那個數字是**手動執行
`/var/www/app/current` 裡的 release 副本**量到的，不是排程實際執行的東西。排程跑的是舊樹副本，
結論不適用。同一輪還寫過「16 個 timer 跑舊碼」，也過度宣稱——實際是六支。

## 5. 未決

修法方向明顯（六支的 `ExecStart` 改指 `/var/www/app/current`，`WorkingDirectory` 維持舊樹以保住
資料路徑身分），但要動 live systemd unit，屬 infra mutation：

- 需鐵律 8 三層 GO（static → replay → mutate），且 replay 證據要涵蓋「cwd 與 code root 分離」後
  各腳本的相對路徑假設是否仍成立——這正是最可能爆的地方。
- `current` 是 symlink，unit 在 respawn 時解析的時機需要驗（同 #812 對 PM2 做過的那件事）。
- 遷移完 `docs/runbooks/vm-full-stack-sync.md` 的地形表要同批更正。

本文件只記錄事實與邊界，不預先授權執行。
