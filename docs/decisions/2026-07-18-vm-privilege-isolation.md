# VM 權限隔離（Phase 3）— 決議（排 maintenance window 原子完成，不 big-bang）

- **日期**：2026-07-18
- **狀態**：三方（Codex + Claude；Qwen 本尊被 Alibaba content filter 擋，由 Codex 戴 red-team 帽替補，deep-consensus）一致定案
- **背景**：2026-07-11 htpasswd 事故根因＝跑 deploy 的身分擁有 `NOPASSWD:ALL`，一個 deploy brief 就能改 dashboard auth（見 memory `project_jcv_dashboard_auth_login_incident`）。

## 問題

VM `jcv-dev` 上 **deploy webhook / API / Agent Bridge / repo-backed workers 全部跑成 `chenkuichen`，而 `chenkuichen` 是 root-equivalent**：

- `/etc/sudoers.d/google_sudoers` = `%google-sudoers ALL=(ALL:ALL) NOPASSWD:ALL`，`chenkuichen` 是 group 成員（GCP metadata SSH + guest agent 管理，**未啟用 OS Login**，`enable-oslogin` 404）。
- `chenkuichen` **同時在 `lxd` group**（GCP image account provisioning 清單）→ 可寫 LXD Unix socket = host root。**⇒ 移掉 google-sudoers 也還是 root-equivalent。**
- 三個 PM2 process（`jcv-api`/`agent-bridge`/`jcv-deploy-webhook`）+ 多個 `jcv-*.service` 都是 uid 1001 chenkuichen。

## 為何不 big-bang（現在直接動 live）

- sudoers 寫錯（syntax）會**鎖死全部 sudo**；改錯 group/service 可能斷 deploy 或 SSH。運作中單機上半套改（只換 group 或只補 whitelist）**不是安全邊界**：
  - per-user 正向 whitelist **蓋不掉** group `NOPASSWD:ALL`（未列指令仍 match group ALL）；subtractive `!ALL` 是不可靠 policy（sudoers(5) 明確警告）。
  - 只換 webhook user，但它部署的 repo code 之後仍由 chenkuichen 的 PM2/systemd 執行 → 間接跳回 root。
- 手動 `gpasswd -d chenkuichen google-sudoers` 不是耐久 control-plane contract（guest agent 在特定 reprovision/upgrade 情境可能漂回；非「每次 reconcile 固定加回」，但也不可依賴手改）。

## 目標設計（做的時候一次原子完成）

1. **Human vs workload 分離**：`chenkuichen` 保留作人工維運 / break-glass，**不再**跑 webhook/app/worker。
2. **No-login system identities**（`--system --shell /usr/sbin/nologin`，**皆不得在 `google-sudoers`/`sudo`/`lxd`/`docker`/`www-data`**）：
   - `jcv-deploy`：deploy checkout / build / release symlink。
   - `jcv-app`：API / Agent Bridge / repo-backed workers。
   - **code-writing planes 另計**（red-team 必修）：跑 PR code 的 self-hosted runner、以 `--dangerously-bypass-approvals-and-sandbox` 改 workspace 的 Agent Bridge——不是 read-only app，需各自 identity，且**不得寫回會被 privileged 身分執行的 repo**。
3. **檔案/owner**：`/var/www/app`=`jcv-deploy:www-data`（release 不需 sudo）；env 檔改 `/etc/jcv/*.env`（`root:jcv-* 0640`），不再共用 home `.env.local`；`/etc/nginx/auth` 維持 `root:www-data 0750`、htpasswd `0640` 且 `chattr +i`（defense-in-depth，已 live）。
4. **privileged actions 走 socket-activated root service，不在 unit 內 sudo**（red-team 必修）：R1 的 `RestrictSUIDSGID`/`ProtectKernel*` 對非 CAP_SYS_ADMIN 的 `User=jcv-deploy` 隱含 `NoNewPrivileges=yes` → setuid `sudo` 不升權，與 sudoers contract 矛盾。
5. **nginx config promotion**：root-owned、repo 不可覆寫的 helper，只讀 pin 死的 canonical source、只寫固定 target、backup/atomic replace、`nginx -t`、失敗 rollback。**config-as-code injection 也要擋**（red-team 必修）：`nginx -t` 只驗語法不驗安全意圖，故 source 要 allowlist/schema 驗證或 root-pin 不可由 repo 覆寫；防 symlink swap/TOCTOU/include 逃逸。
6. **scoped sudoers**（只在無法 socket-activate 時）：`/etc/sudoers.d/jcv-deploy` 只含 exact Cmnd_Alias（`systemctl reload nginx.service` 等），`visudo -c` 驗證。

## 驗收（要證明「真隔離」，非表面）

- service identity `id` 不含 `google-sudoers`/`sudo`/`lxd`/`docker`/`www-data`；`sudo -n -l -U jcv-deploy` 只列允許的 exact commands。
- service identity 不能寫任何 root daemon socket（LXD/docker）、不能改 `/etc/nginx/auth/*`、不能 ptrace/讀 human admin process。
- deploy webhook 仍能 reload nginx / restart jcv-api（走 socket 或 scoped sudoers）。
- break-glass：另建並**實測**一個獨立 admin principal（若切 OS Login 則 `osAdminLogin`）+ 保留 GCP serial console 逃生口，**再**動 chenkuichen 的 grant。
- rollback：每步 `visudo -c`；sudoers/service 改動前 backup + 分步驗證；失敗即還原。

## 觸發 / 何時做

- **不是無限 backlog**：root-equivalent workloads 已在跑 = 已知 active path。應**排一次 maintenance window**（低流量時段）原子完成上述全部（identity + 檔案 owner + socket service/scoped sudoers + break-glass + rollback）。
- real risk 現況 **LOW**（單一真人、無 hostile 第二 principal、htpasswd 事故已 rotate+chattr+immutable）→ 非緊急，但 decision 已把「做什麼、怎麼安全做、驗收」定清楚，避免下次事故才被動反應。

## 保留意見
- 實作前先解決 red-team 補的 4 必修（lxd、code-writing planes、config-as-code injection、systemd NoNewPrivileges vs sudo），否則只是「風險下降」不是「root boundary」。
- 一律在 origin/main worktree 做；勿以落後的 feature branch auth helper 當 baseline（SWEEP-39）。
