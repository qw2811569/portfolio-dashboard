# GCP 跨帳號 / 跨 Project VM Migration SOP

最後更新：2026-08-23（戳記校正 · 內容最後一次實質改寫 2026-07-29；首次封裝 2026-06-06 · 基於 jcv-dev `jcv-dev-2026` → `jcv-dev-joyce-20260605` 實戰）

---

## 適用情境

把 VM 從一個 GCP project 搬到另一個（通常因為換帳號 ownership、換 billing、組織重整）。範例：

- 你（個人帳號）建的 VM 要交給 Joyce（公司帳號）管
- 公司結帳換到不同 billing account 要把資源搬過去
- 開分支版測試環境，舊 project 要 archive

## 不適用情境

- 同 project 換 VM machine type → 直接 `gcloud compute instances set-machine-type`
- 換 IP 但 project 不動 → 只要 release + reserve external IP

---

## 核心痛點（決定 SOP 結構）

1. **VM disk 可以 clone，但 GCS bucket / VPC / static IP 跨 project 不能原樣搬**。所以 boot disk image 過去後，新 VM 還是要面對舊 project 的外部資源（bucket / DB / queue）
2. **GitHub webhook URL 綁在舊 IP**，merge main 後新 VM 不會自動 deploy
3. **systemd timer state** 從 image clone 來，但 unit file 裡 hardcode 的 URL / endpoint 是舊的
4. **compute service account 是新 project 的**，跟舊 project 的 IAM 完全脫鉤
5. **`.env.local` 裡的 GCS bucket name + project ID 是舊的**

如果這 5 個沒處理 · VM 表面看 nginx 200 但內部 cron + storage 全卡。

---

## 派工 brief 模板（給 LLM/Codex 用）

### 標頭

```
# GCP project migration · OLD_PROJECT → NEW_PROJECT · DATE

## 事實
| 項目 | 舊 | 新 |
|------|----|----|
| Project ID | (填) | (填) |
| 帳號 owner | (填 user email) | (填 user email) |
| External IP | (填) | (填 + 是否 static) |
| Zone | (填) | (填) |
| Machine type | (填) | (填) |
| VM name | (填) | (填) |
| Boot disk | (clone? 還是 fresh?) | (填) |
| GCS buckets 還在哪個 project | 舊 | 舊 (預設不搬) |
| GitHub webhook 指 | 舊 IP | (要切到新 IP) |
```

### Phase 0 · Discovery（dispatch 一次 Codex）

派工內容（給 Codex）：

1. SSH 進新 VM (`ssh -o IdentitiesOnly=yes -i <key> <user@new_ip>`)
2. 從 `.env.local` 讀但不 echo value · 只列以下 var name 是否存在 + 對應 bucket/project name（這些不是 secret）：
   - `GCS_PROJECT`
   - `GCS_BUCKET_PRIVATE`
   - `GCS_BUCKET_PUBLIC`
   - `GCS_BUCKET_ARCHIVE`
   - `GITHUB_WEBHOOK_SECRET` (只列是否 set · 不 echo)
3. 從 metadata 抓 VM zone：`curl -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/zone`
4. 抓新 VM 的 compute SA email：`gcloud auth list --format="value(account)" --filter=status:ACTIVE`（從 metadata 自動繼承的那個）
5. 列 systemd timers 狀態：`systemctl list-timers --all | head -20`
6. 列 pm2 processes：`pm2 list`
7. 跑 storage diag (打 `/api/__diag/storage` with token) · 看 primary / shadow / 各 bucket 是否 configured
8. SHA 對：`git rev-parse HEAD` (跟 GitHub main 比 · 看新 VM 是 image clone 帶舊 SHA 還是已 sync)

輸出到 `.tmp/<migration-name>/discovery.md` · 大約 30 行。**這是後面所有 decision 的基礎**。

### Phase 1 · 3-LLM consensus on plan

派 Codex + Qwen + Claude 平行討論，shared doc append 模式。brief 必含：

- Discovery 結果
- 3 個方案：
  - **Plan A**：cross-project IAM grant（舊 bucket 保留，授新 SA 跨 project 讀寫）
  - **Plan B**：搬 bucket 到新 project (`gsutil rsync` + 改 `.env.local`)
  - **Plan C**：兩個 project 並存一段時間 · 慢慢過渡
- 10 個必答議題：image clone 帶舊 SHA、webhook secret、GCP firewall、systemd timer state、舊 VM 何時 delete、archive docs 留不留、test sentinel branching、systemd file 要 daemon-reload、ROI、PR 結構

要求每個 LLM 反駁前一個 · 不假 LGTM。

### Phase 2 · Auth handover for cross-account work

如果 migration 需要在**舊 project** 做事（grant IAM、rsync）· 但 LLM/Codex 跑在新 VM 上（用新 compute SA · 沒舊 project 權）· 必須有舊 project admin 的 user 帳號 OAuth 進來。

派工內容：

1. SSH 進新 VM
2. 起 detached tmux session 跑 `gcloud auth login --no-launch-browser --update-adc`
3. 從 tmux capture URL，寫到 `.tmp/<migration>/codex-oauth-url.txt`
4. 寫 report：tmux session 名 / URL captured? / 預期 user action

→ 把 URL 給 user。User 點 URL · 用「有舊 project admin 的帳號」登入 · grant · 拿 verification code。

→ user 把 code 貼回 chat（不 echo 進 LLM log）

→ Claude 寫 code 到本地 mode 600 short-lived file

→ 派 Codex 用 `scp` 把 file 送到 VM · 用 `tmux send-keys` 送進 gcloud session · `shred -u` 清檔。

→ 完成後 cleanup：`gcloud auth revoke <user@>` · 確認 `gcloud auth list` 只剩 compute SA

**user 只要 1 click URL + paste 1 個 code。其他全 Codex 接手**。

### Phase 3 · 執行 plan (per Plan A / B / C)

#### 如果 Plan A (cross-project IAM)

```bash
# 在 tmux 已 auth 的 user 身份下跑：
for b in <list_of_buckets>; do
  gcloud storage buckets add-iam-policy-binding "gs://${b}" \
    --member="serviceAccount:<NEW_COMPUTE_SA>" \
    --role="roles/storage.objectAdmin"
done
```

驗：用新 VM 的 metadata SA 跑 GCS read probe（透過 application code · 不是 gcloud · 因為 metadata SA 認證走 application-default 流程）。

#### 如果 Plan B (rsync)

舊 project create bucket → 新 project create bucket（要 admin 權）→ rsync → 改 `.env.local` 4 個 var → `pm2 startOrReload --update-env` → verify storage diag。

容易踩雷：

- 新 project bucket create 需要新 project Storage Admin · 通常不是 user 預設權
- bucket name globally unique · 新名建議 `<old>-<new-project-suffix>-<env>`
- rsync 期間 cron 不要寫 index · 否則 size diff（可接受 ±幾 KB）

#### 如果 Plan C (並存)

舊 VM 加 cross-project 鏡像 cron · 兩邊 GCS 同時寫 · 慢慢淘汰舊。風險高 · 維護成本高 · 通常不採。

### Phase 4 · 切 GitHub webhook URL

```bash
# 舊 webhook 列表
gh api repos/<owner>/<repo>/hooks --jq '.[] | {id, config_url: .config.url, active}'

# 改 URL（注意 path 對應 nginx 設定 · 通常 /github/webhook 不是 /deploy/github-webhook）
gh api -X PATCH repos/<owner>/<repo>/hooks/<id> \
  -f config[url]=http://<NEW_IP>/github/webhook \
  -f config[content_type]=json

# Ping 驗
gh api -X POST repos/<owner>/<repo>/hooks/<id>/pings
# 在 VM 上看 pm2 logs jcv-deploy-webhook · 有沒有 200 OK 進來
```

### Phase 5 · 改 repo hot-path defaults

PR-1 改：

- `CLAUDE.md` / `docs/NOW.md` — session-loaded entry rules
- `package.json` — `audit:visual` 之類 default
- `tests/e2e/*` `tests/scripts/*` `tests/deploy/*` — IP fixture defaults
- `tests/agent-bridge/ops-snapshot.test.mjs` — sentinel IP（同步加 TODO comment：「IP-as-identity 該換 vmProfile」）
- `scripts/*` — sync / verify / backup / health-report default URL
- `agent-bridge-standalone/server/config.mjs` `ops-snapshot.mjs` — runtime config
- `deploy/systemd/*.service` — `JCV_PUBLIC_ORIGIN` env
- `deploy/nginx-*.conf` — server_name / proxy_pass
- 3-5 個 `docs/runbooks/*` — operational reference

**不動的**：

- `docs/archive/**`
- `docs/audits/<時間戳>*`（封存證據）
- `docs/specs/<時間戳>*`（spec 是當時事實）
- 對應的 memory file 也只改 active reference，archived state 留

### Phase 6 · 更新 memory

```
- `feedback_vm_url_is_dogfood_surface.md`
- `project_vm_auto_deploy_webhook.md`
- `project_dual_vm_dev_env.md`
- 新增：`project_<vm-migration>_<date>.md` 記錄這次 migration 事實
- `MEMORY.md` 加 pointer
```

### Phase 7 · 開 PR · 跑 CI · merge · 驗

1. `git push -u origin chore/<migration-name>`
2. `gh pr create --base main --title ... --body-file ...`
3. 等 verify-local 綠
4. `npm run pr:merge -- --pr <n>`（不要直接 `gh pr merge`：它不驗 stale green）
5. 確認新 VM webhook auto-deploy 觸發 + pm2 reload 成功
6. 跑 manual regenerate 任何一個歷史 cron 任務 · 驗 finmindDataCount > 0 之類 invariant

### Phase 8 · Defer 24-72h

- HTTPS / sslip.io + Let's Encrypt
- rotate `GITHUB_WEBHOOK_SECRET` + `CRON_SECRET` 之類 shared secret
- 刪舊 VM instance · keep disk 7d
- 刪舊 project（如果完全 deprecated）

---

## 派工原則總結

1. **discovery 先做** · 不要假設 boot disk image 完整。GCS / IAM / VPC 是 project-scoped，不會跟 disk 一起搬
2. **auth handover 一定要 tmux 持久化** · `--no-launch-browser` 加 PKCE 需要同一 process 拿 code · 不能 `timeout` 殺
3. **secret never in chat / log**：verification code / token / API key 都用 mode 600 file scp / shred 流程
4. **不要 sed -i archive 文件**：歷史證據改了就毀
5. **memory rule** 跟 `MEMORY.md` index 一起改 · 不然其他 session 載不到
6. **不假 LGTM**：3-LLM round 沒 STRICT 10/10/10 不算共識
7. **bigstock（or other 並存 VM）非明確要求就不動**
8. **每 phase output 一個 `.tmp/<migration>/<phase>-report.md`**：之後寫 PR body / memory / SOP 不用重 grep
9. **VM ops（SSH / pm2 / gcloud）是 Codex job · 不是 user job**：user 只負責 click URL + paste code + final 視覺驗證

---

## 一個 migration 該分幾個 PR

- **PR-1 hot-path migration**：active surface 全改一次（IP / bucket name / endpoint）· 必須一起 land · 跟其他 active feature PR 衝突最大 · 越快 merge 越好
- **PR-2 docs / runbook cleanup**：研究 doc / non-archive 歷史 doc 加 superseded note · 可以 PR-1 後 24h 內跟著做
- **PR-3 hardening**（HTTPS / secret rotation）：72h 後做 · 跟 ongoing work 不衝突

不要把 3 個塞同 1 個 PR · 太大難 review · 容易產 merge conflict。

---

## 失敗模式 / 何時 STOP

- Codex 派工失敗 > 2 次同樣錯 → STOP report 給 user · 別繼續 retry
- Verification code paste 錯 → 整套 OAuth flow 重來 · 不要拿舊 URL retry（PKCE 失效）
- bucket size rsync 差 > 5% → 中斷 · 看是不是 cron 寫 index · 等 cron window 過再跑
- pm2 reload 後 healthz 不是 200 → rollback `.env.local`（已 backup 過 `.env.local.bak-<ts>`）· 不要繼續 deploy

---

## 範例：本次 jcv-dev migration (2026-06-06) 走了什麼路

最終 verdict：**Plan A (cross-project IAM)**，data 不動 · 因為新 owner Joyce 在新 project 沒給舊 project owner edna admin role · 建新 bucket 受阻。Plan C 的 rsync 變不可行。

實際時間軸：

- Round 1 baseline plan：Claude 提案 A/B/C
- Round 2：Codex + Qwen 反駁 · 共識 Plan B（bootstrap-first）
- Round 3：user 要 6/5 regen · IAM 連續 3 次 fail · 用 OAuth tmux flow 拿 edna auth
- Phase B：建新 bucket 在 Step 3 失敗（edna 沒新 project 權）
- Pivot 到 Plan A：edna 在舊 project grant 跨 project IAM 給新 SA → 1 分鐘解決
- 驗證：finmindDataCount 0 → 68 · convictionTier 全空 → medium/low · regen 成功

教訓：**先 Discovery，不要先選 Plan**。選 Plan B 是因為當時不知道 edna 沒新 project 權。如果 Discovery 階段就驗 edna 可在新 project create bucket，會直接定 Plan A。
