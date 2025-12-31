# 2026-07-16 · Cron Job Registry + 全系統修復 Wave 計畫（三方簽字 LOCK）

> **狀態**：deep-consensus 三方簽字定案。Codex(gpt-5.6-sol) + Qwen(qwen3.7-max) + Claude。
> **原始討論**：`.tmp/fix-06/consensus.md`（gitignore，會消失）。本檔是 canonical。
> **前置**：`docs/decisions/2026-07-16-vm-full-audit-fix-plan.md`（audit 全表）。
> **授權**：user 明確授權「系統性工程決策三方決定到完美，不問 user」；只有產品/商業/不可逆操作（如 live nginx TLS）才停。

## 簽字狀態

- Codex Round 1：交叉詰問 Claude + Qwen，5 點反駁 Qwen，簽自己定案。
- Qwen Round 2：對 Codex 5 反駁**全部認輸**，簽 SYNTHESIZED-PLAN，補 4 個建設性 gap（已納入下方）。
- Claude：synthesizer + on-record 仲裁（分歧點 Codex 技術壓過，Claude 已 file:line 驗證）。

> 🜕 **本檔前段是 2026-07-16 的快照，整份不再是 executable queue。** 落在任何一行之前先看
> `## 2026-08-07 現況註記`。已知已過時的類別：(a) 三份 job 清單的數字（15／20／12）；
> (b) 所有「兩台 VM」「bigstock 實查／ownership」指令——bigstock 於 2026-05-21 擱置、
> 2026-07-26 用戶再確認棄用；(c) 「下一步 Wave N」的排程。
> Wave 順序的**設計**與 registry **設計**本身仍有參考價值，但不要照著排工。

## 已驗證的關鍵事實（Claude grep/VM 實證）

- ~~三份 job 清單數字不同且互不同步：`install-cron-systemd.sh`(15) / VM 實際(20) / `server-health-report.mjs` REQUIRED_TIMERS(12)。~~ 🜕 數字已過時，現況見 `## 2026-08-07 現況註記`；split-brain 的**存在**是當時事實，數字別引用。
- 第二層 split-brain：`src/lib/cronLastSuccess.js:5` Store 2 只有 8 job，漏 5 個（generate-daily-analysis / confirm-daily-report / snapshot-portfolios / collect-chips / chips-correctness-gate）→ fallback 'private' 讀不存在的 Blob marker。
- `cron-lock.js` 明寫 **per-VM only、不跨 host** → 雙 VM 同跑 shared singleton = last-writer-wins 損毀（correctness boundary）。
- warmer 5 instance 真值 = **price / institutional / shareholding / valuation / margin**（從 timer 檔驗，非手抄）。
- `singleton-store.js` 已有 primary-first + shadow-write primitive（可作 transition，但 shadow error 只 warn → parity gate 不能省）。

## 決策定案

**A｜registry = 新 JS module `api/_lib/job-registry.js`**（deep-frozen + import-time validator，無 I/O）。storage allowlist / installer / server-health 全 **derive**，禁手抄。每筆 contract：`id / trigger / marker(scope·access·freshnessSLA·successPolicy|null) / execution(singleton|per-host|sharded·catchUp·deadline) / health`。installer 用 Node query consumer 讀（不 source JS、不生成 cached list）。**不放** consumers list（直接 import）、完整 OnCalendar（systemd 仍是排程實作）、任意 JS callback（successPolicy 用有限 enum，predicate 留 producer + test）。

**B｜anti-drift = 三層**：(1) repo CI **exact-set 雙向** gate + fail-on-revert mutation；(2) deploy-time profile-aware VM smoke（**沿用既有 deploy verifier，不新增 cron**）；(3) 既有 server-health 持續 smoke。warmer 逐 instance 展開（marker 也逐 instance，不可 aggregate green 蓋 partial）。**exact name 比對、不 lowercase**；host-profile aware。

**C｜切換 = P3 → parity gate → P2**（否決 Claude P2→P3、否決 Qwen 同 PR 原子）：P3a writer→adapter → P3b 暫 GCS-primary + Blob shadow-write（reader 仍 Blob）→ P3c missing-only **CAS create-only** seed + canary → **parity gate 全綠** → P2 reader 切 GCS（Blob 只 divergence compare，不做 healthy fallback）→ burn-in 後關 shadow-write + 刪 direct blob。仲裁：git-tree merge ≠ storage-state 原子。

**D｜Wave 順序**（見下）。**E｜VM ownership**（🜕 後半已死：bigstock 於 2026-05-21 擱置、2026-07-26 用戶再確認棄用，不再是 Agent Bridge／長任務／standby；jcv-dev 是唯一 VM）：jcv-dev = 唯一 shared-singleton writer；~~bigstock = Agent Bridge / 長任務 / standby~~。E1 雙 VM boundary（已驗）· E2 bigstock GCS IAM（Blob exception 2026-05-15 過期）補完才當 standby · E3 Persistent → per-job `catchUp: required|forbidden|bounded` · E4 兩層 deadline(app+systemd) · E5 process-online≠functional-online(4 訊號) · E6 success contract 三層對齊 · E7 dependency 只從 producer→consumer trace（**不用 OnUnitActiveSec**；已 trace 三條真依賴：snapshot→generate、generate→confirm、collect-chips→chips-gate；用 consumer 入口 `requiresFresh` marker+artifact gate）· E8 clock/env presence smoke。

## Wave 順序（LOCK）

- 🜕 **本條的「兩台 VM」與「實查 bigstock」都不用做了**（Gap 3 已由同檔 `## Wave 0 發現 #1` 回答；bigstock 2026-07-26 確認棄用）。~~**Wave 0** 唯讀 freeze：**兩台 VM** 存完整 state matrix（見下 Qwen Gap 1）；**實查 bigstock 有無 enabled shared-singleton timer**~~（Gap 3：有=Wave 1 P0 active bug；無=Wave 5 design risk）；未知 unit **block P1 signoff**；平行開 worktree 不 merge。
- **Wave 1** 恢復部署：#765（detached-hang 已補 + watchdog）→ merge → 真部署驗證 → #766 merge（驗 GCS totalValue 會變 + pricing.asOf + guard 不吃髒資料）→ **⑤ agent-bridge startup fix 緊接**。
- **Wave 2** ⑥-P1 registry+derive+gate ∥ ⑦ ∥ ⑧→⑨（序列，共享 hero module 禁平行）∥ ⑩；**① TLS 從此起走獨立授權 lane**（動 live nginx 前停 user 授權 gate）。
- **Wave 3** ⑥-P3 writer→adapter+shadow-write ∥ ⑪ + missing-only seed + canary。
- **Wave 4** parity gate 全綠 → ⑥-P2 reader 切 GCS。**「無假訊號」里程碑**。
- **Wave 5** ⑥-P4：snapshot-portfolios monitor + daily-snapshot lane predicate + selfReload durable ledger + agent-bridge functional health。
- **Wave 6** 完整 trading-day burn-in → 關 Blob shadow-write + 刪 direct blob。
- **Wave 7** audit-P2 群（ROOT-A 216 最後、不混 commit）。

## Qwen Gap（納入計畫）

- 🜕 **只剩單 VM，這條的「兩台」前提已死**（bigstock 2026-07-26 確認棄用）。**Gap 1 · Wave 0 state matrix**：systemd(UnitFileState/ActiveState/SubState/LastTriggerUSec/NextElapseUSec/Result/NRestarts)、PM2(pid/uptime/restart/RSS/event-loop lag)、TCP(9527 listener+pid)、GCS markers(全 scope + date/status/generation/byte size)、**Blob markers 全量列舉（parity baseline）**、env(NTP/timezone/required key 存在不輸出值)、repo SHA per VM、clock(`date -u`+`timedatectl`)。
- **Gap 2 · parity gate 5 判準**：(1) scope completeness 零 missing (2) status match（不含 degraded/failed 除非 successPolicy 明列）(3) timestamp freshness 在 SLA 內（holiday-aware）(4) shadow divergence：GCS vs Blob date 差 ≤ cron interval，timestamp 差 ≤5min=same-write／>5min=需人工 (5) artifact fetchable 且 byte>0。
> 🜕 **下面這條實查已經不用做了，兩個理由。** (1) **同一份文件 `## Wave 0 發現 #1` 的標題就寫「Gap 3 已答」**——
> 落在這一行的人會去做一件同檔後段已經回答過的事；(2) bigstock 於 2026-07-26 由用戶再確認棄用（本檔寫於 07-16），
> 該機器不再是 Agent Bridge / 長任務 / standby，`E｜VM ownership` 的雙 VM 分工與後續「補 bigstock GCS IAM
> 切回 GCS primary」整條路徑一併作廢。Wave 順序與 registry 設計本身不受影響。

- **Gap 3 · bigstock 實查**：`systemctl list-unit-files 'jcv-*.timer' --state=enabled` 對照 registry singleton owner。
- **Gap 4 · 每 wave rollback**：P1=revert PR；P3=env flag 關 adapter writer（reader 仍 Blob）；P2=env flag 切 reader 回 Blob（shadow-write 續、不回滾 writer）。每個 rollback 有 test 證明回滾後==回滾前。

## 不做（out of scope）
新 queue/orchestrator · active-active shared writer · 全域 distributed lock · live TLS 變更本身 · 32 份歷史快照 backfill（等 #766 新 writer 真資料 burn-in 後另做）。

## 不妥協驗收（每 wave）
unit test + fail-on-revert mutation + 真 VM/真 marker/真 artifact 驗收 + 可回滾點。**單看 CI 綠不算完成。**

## Wave 0 發現 #1（2026-07-16 · Gap 3 已答）

> 🜕 **這整節的前提（bigstock 之後會補 IAM 切回 GCS）已死**，bigstock 2026-07-26 由用戶確認棄用。
> 埋雷不會被引爆，但也代表下面「必須先鎖 ownership 才能升 IAM」的排序約束、
> 以及「bigstock-side 實查改由 Codex 經 bridge 做」的待辦都不用做了。
> 「jcv-dev = 唯一 shared-singleton writer」這個結論本身仍然正確——現在是因為只剩一台。

**bigstock 雙寫損毀：目前不是 active bug，但是逾期兩個月的埋雷。**

- runbook `docs/runbooks/vm-full-stack-sync.md:18-21` + `docs/NOW.md:37`：bigstock **Vercel Blob primary**，因 compute service account **缺 GCS bucket IAM**（`EXPECT_GCS_PRIMARY_COUNT=0 / EXPECT_VERCEL_PRIMARY_COUNT=22`）。
- → jcv-dev 寫 GCS singleton、bigstock 寫 Blob，**目前不撞**（bigstock 被 IAM 意外擋在共享 bucket 外）。
- 🜕 ~~**陷阱**：該 exception「due 2026-05-15」= 計畫「補 bigstock IAM + 切回 GCS primary」，已逾期 2 個月。**一旦補 IAM、切 GCS，兩台同寫同 bucket → last-writer-wins 損毀當場啟動**（`cron-lock.js` per-VM only 擋不住）。~~（bigstock 已棄用，這顆雷不會被引爆）
- 🜕 **對計畫的約束（已驗證 E1/E2 正確）**：registry「jcv-dev = 唯一 shared-singleton writer」ownership **必須先鎖進去（Wave 5 之前甚至 Wave 2 registry 就要宣告）**，才能執行 bigstock GCS IAM 升級。**順序反 = 製造 active 損毀。**
  （🜕 排序約束已無意義：只剩 jcv-dev 一台，沒有「升 bigstock IAM」這一步了。）
- 🜕 ~~bigstock raw SSH(port 22) 從本機逾時（走 sslip.io HTTP proxy）→ bigstock-side 實查（enabled timers / storage env）改由 Codex 經 bridge 或 HTTP `/api/__diag/storage` 做，列入 Wave 0 剩餘項。~~（該機器已棄用，這條實查待辦作廢）

## Wave 1 完成（2026-07-16 → 07-17 · VM 真驗證）

三個 PR 全 merged + 真驗證（非「測試綠」）：

- **#765 webhook 自殺**（b56d366c）：VM 實測 `deployment #1 succeeded`（史上第一次，基線 870 starts / 0 successes）+ stash drop + nginx sync 生效。self-heal 鏈成立：#765 落地 → webhook 重啟載新 code → 下一次乾淨部署完成。
- **#766 32天假平線**（60880df5）：consumer guard `isFullyPricedSnapshot` 擋掉 partial→捏造 -38.8% + 32份無 pricing 髒快照。Codex R1+R2 共 6 blocker 全清。
- **⑤ agent-bridge startup**（#767 b1046944）：根因 = PM2 fork 用 ProcessContainerFork wrapper，argv[1]=wrapper（非 undefined，Claude 讀 /proc title 誤判過），真入口在 `process.env.pm_exec_path`。修法 `resolveLaunchEntry` 偵測 wrapper basename → 用 pm_exec_path。**VM 實測：9527 從一個月的 HTTP 000 → HTTP 200 + log「Agent Bridge standalone server running on 127.0.0.1:9527」**。

**教訓**：Codex 兩次在部署前攔下 Claude 的廢修法（RC1b 誤判、⑤ 讀 /proc title 而非 process.argv）。⑤ 磨 4 版（廢診斷→修對核心→補假陽性邊界→補 Bun 死覆蓋），每版 mutation 驗牙齒。**「測試綠 ≠ 完成」+ 撞 VM 現實**是這輪能真修好的關鍵。

~~**下一步：Wave 2**（⑥-P1 registry+gate ∥ ⑦ ∥ ⑧→⑨ ∥ ⑩；① TLS 獨立授權 lane）。~~

🜕 這行寫於 2026-07-16。見本檔 `## 2026-08-07 現況註記`：本檔不再是 executable queue，別照它排下一步。

## 2026-08-07 現況註記

> 本段只記錄後續狀態；上方 2026-07-16 原文未改寫。依本次 recovery 起點
> `origin/main@59805692` 的 repo 證據整理，未重新探測 live VM。

### 文件定位

本檔仍屬 `docs/decisions/`，不改放 `docs/runbooks/`。它保存三方簽字的取捨、
依賴順序與 rollback 邏輯；可執行的 timer 清單與操作步驟則以
`deploy/install-cron-systemd.sh` 及 `docs/runbooks/vm-full-stack-sync.md`
為現行來源。兩者若不一致，代表本決議只部分落地，不代表歷史決議應改寫成 runbook。

### 後續落地與現行差異

- Wave 1 的 #765（webhook self-kill）、#766（snapshot 假平線）與 #767
  （Agent Bridge startup）已落地；上方「Wave 1 完成」保留為當時驗證紀錄。
- audit ⑥的立即止血已由 PR #776（`aaaafed1`）落地：
  `server-health-report.mjs` 改由 `deploy/systemd/*.timer` 自動列舉，
  last-success marker 改走 storage adapter。
- LOCK A 所定的 `api/_lib/job-registry.js` **仍不存在**；
  installer 仍手動維護 `TIMERS` 與 `WARMER_DATASETS`，也沒有由 registry
  衍生的 host-profile ownership gate。因此 PR #776 是 audit ⑥的窄修，
  不是本檔完整 registry 設計的完成證明。
- 現行 installer 是 **15 個 core + 5 個 warmer = 20 個 timer units**。
  所以上方「installer 15 / VM 20」已不是現行 repo inventory 的準確描述；
  15 現在只代表 core 數量。未發現本檔具名 timer 被刪除或改名，五個 warmer
  仍是 `price`、`institutional`、`shareholding`、`valuation`、`margin`。
- 本檔 E 所定「jcv-dev 是唯一 shared-singleton writer」尚未反映在 installer；
  現行 runbook 仍記兩台 VM 對稱安裝 20 個 timer。故 Wave 3–6 的
  ownership / parity / reader cutover 不得視為已按本檔完成。

結論：本檔是「已簽字、部分執行」的歷史決議，不再是可逐條照跑的現行 wave queue。
現況以後續 decision、現行 source 與 live evidence 為準；若要重啟或推翻未落地部分，
應另寫新 decision。
