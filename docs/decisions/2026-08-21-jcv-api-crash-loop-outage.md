# jcv-api 崩潰迴圈事故：release pin 指向已刪除目錄，服務死一個月無人察覺

**日期**：2026-08-21
**參與**：Claude（診斷 + 執行）／Qwen（攻擊診斷 + 解出根因 + charter）／Codex（同期產品層稽核）
**嚴重度**：P0 — 唯一 primary dogfood 環境對外 502，持續 32 天

---

## 時間軸

| 時間             | 事件                                                                                                        |
| ---------------- | ----------------------------------------------------------------------------------------------------------- |
| 2026-07-21 02:15 | `~/.pm2/dump.pm2` 最後一次寫入（B-2 commissioning 期間 `pm2 save`）。之後 v2 deploy 管線**從不** `pm2 save` |
| 2026-07-20 17:50 | `jcv-api` 首次 `refusing to boot`，進入崩潰迴圈                                                             |
| 2026-08-20 10:07 | VM 重開機，PM2 從 7/21 那份 dump resurrect，把死 pin 帶回來                                                 |
| 2026-08-20 11:33 | PR #978 merge 觸發 deploy，倒在 `Command failed (127)` — webhook 拿死路徑執行 `vm-atomic-deploy.sh`         |
| 2026-08-21       | 發現、診斷、修復                                                                                            |

發現時 `restart_time = 115010`，每秒約 3.4 次，`status` 一路顯示 `online`。

---

## 根因（兩層）

### 1. pin 指向已刪除的 release

`jcv-api` 的 `DEPLOY_REPO_DIR` / `EXPECTED_REPO_DIR` / `VERCEL_API_ROOT` 全部指向
`/var/www/app/releases/baseline-b2-1784599925880-…`，該目錄已被 `cleanup_releases`
刪除（`scripts/vm-atomic-deploy.sh:96-117` 只保護 current + previous，**不保護
運行中 control-plane entry 所 pin 的 release**）。

`assertExpectedRepoDir`（`scripts/vercel-api-server-runtime.mjs:37-42`）比對失敗即
`process.exit(78)`。語意正確 —— 錯的是那個值。

`jcv-deploy-webhook` 的三個變數同源同壞，所以 deploy 鏈也一起死，**連要推的修復都推不上去**。

### 2. PM2 的保護窗只在 entry 出生後 150 秒內有效（Qwen 解出）

PM2 6.0.14 `God.js:455`：

```js
if ((Date.now() - proc.pm2_env.created_at) < (min_uptime * max_restarts))
```

unstable-restart 只在 `created_at` 起算的 `30s × 5 = 150 秒` 窗口內累積，而
`created_at` 只在缺席時賦值（`:189-190`），restart／respawn **不重置**。

所以一個「已經健康活過 150 秒」的 entry，日後任何時候崩潰都**永遠不會**累積
`unstable_restarts`，`max_restarts` 形同不存在 —— 無限重啟，`status` 恆為 `online`。

這解釋了診斷過程中最大的矛盾：**同一台 VM、同一支 binary、同一組參數**，
新建 entry 的 replay 4 次就 `errored`，live entry 卻燒了 97000+ 次。

---

## 為什麼一個月沒人發現

`.tmp/server-health/latest.md` 每天產出，事故期間一直是 `Status: FAIL`（6/23 passed）。
沒有人看，而且報告本身有兩條假訊號：

1. **`[PASS] pm2 jcv-api is online`** — PM2 說 online 是因為它每秒都在重啟，process 確實存在。
   量的是 process 存在與否，不是服務可用與否。
2. **`webhook-deploy-freshness` 記 `ok: true`** — 這條檢查**專為偵測 deploy 停擺而生**
   （落後 main >12h 即 P1）。probe 因為 API 連不上而拋異常時，catch 分支硬記 `ok: true`。
   **唯一該叫的那條線，整整一個月都是綠的。**

---

## 修法

### 已執行（live，用戶授權，三方 charter）

1. **三個 app 一併 `pm2 delete` + fresh `pm2 start`**，env 重指 `readlink -f /var/www/app/current`。
   用 delete+start 而非 restart／reload，是為了**重置 `created_at`**，讓 150 秒保護窗重新生效
   —— 這是 Qwen 對 Claude 原始止血方案的關鍵修正，只 reload 會讓 entry 帶著失效的保護窗繼續跑。
2. **`pm2 save`** — dump 停在 7/21，不 save 的話下次 daemon 重啟又 resurrect 出死 pin。
3. 驗收（皆從被測程序外觀察）：三 app `restart=0` / `age_h=0.01` / pin 全 OK；
   `api_3000=200`、`webhook_3010=200`、`bridge_9527=200`；對外 `https://…/healthz` 由 **502 → 200**。

### 本 PR（code）

`checkWebhookDeployFreshness` 的 catch 分支改成**三段分流**，而不是一律 warn 或一律 fail：

- 本地 `/healthz` 連不上或非 2xx → **FAIL**（本次事故的形狀）
- 本地答得出來但缺 `gitCommit` 欄位 → warn（服務可用，只是降級）
- GitHub API 不可達 → warn（外部依賴，不代表 deploy 停擺）

中間那兩條原本就有測試明文斷言要 warn。第一版改成「一律 FAIL」時被它們擋下來，
那是正確的攔截 —— 對外部依賴誤報會訓練讀者忽略這條線。

---

## replay 證據（鐵律 8 三層 GO）

live mutation 前完成 static + replay 兩層，全部使用隔離 `PM2_HOME`，跑完 `pm2 delete all` +
`pm2 kill` + `rm -rf` 並驗證清除：

| #      | 內容                                             | 結果                                                              |
| ------ | ------------------------------------------------ | ----------------------------------------------------------------- |
| R1     | 本機極簡 exit-78 腳本                            | 4 次後 `errored`                                                  |
| R2     | VM 上同一腳本                                    | 4 次後 `errored`（排除版本／環境差異）                            |
| R3     | VM 上**真正的** `vercel-api-server.mjs` + 假 pin | 4 次後 `errored`（排除 binary 行為與 `via signal [SIGINT]` 字樣） |
| R4     | VM 上真 binary + **正確** pin，PORT 3998         | `online`、`restart=0`、`curl /healthz → 200`                      |
| Qwen E | entry 健康活過 170 秒後才 crash                  | **無限迴圈重現**，`delete+start` 收束                             |

R1–R4 證明修法有效但無法解釋 live 的無限重啟；Qwen 的 E 補上了缺的那塊（aged entry）。

---

## 未做（各自獨立 PR，需三方 + replay 矩陣）

1. `cleanup_releases` 保護 control-plane entry 所 pin 的 release；webhook 開機時 pin 指向
   不存在目錄應 fail loud 並寫 durable state，而不是拿死路徑一直 127
2. `checkPm2` 的語意 — process 存在 ≠ 服務可用，應降為資訊性或改量 loopback `/healthz`
3. dump drift 根治 — v2 deploy 成功後 `pm2 save`，或明確不依賴 resurrect
4. `docs/runbooks/vm-full-stack-sync.md:99-103` 的修復配方是 v2 前的舊模型，照它修會被
   `assertPm2RuntimeIndirection`（`scripts/vm-deploy-release.mjs:121-147`）擋掉之後每一次 deploy
5. 驗證告警通路 — `notifyAlert` 在缺 `GITHUB_TOKEN` 時只 `console.warn` 後靜默 skip，
   報告 FAIL 一個月零推播，這條沒驗過就等於監控修了也是擺設

**為什麼不全塞進這次**：1-4 動 deploy contract 與狀態機，鐵律 8 要求各自的 replay 矩陣與三方
10/10；事故窗口內每多一行 live mutation 就擴大 blast radius。「一次到位」的正確讀法是
**服務可持續恢復 + 同一失敗模式不會再靜默燒**，而不是把高風險合約改動塞進 hotfix。

---

## 誠實邊界

- `baseline-b2-…` 是**何時**、被**哪一次** cleanup 刪除的，沒有查證。已知 `cleanup_releases`
  的保留策略會產生這個結果，但沒有取到那次刪除的紀錄。
- 事故起點 2026-07-20 17:50 取自 `~/.pm2/logs/jcv-api-error.log` 的第一筆 `refusing to boot`，
  log 未 rotate（最早紀錄可回溯至 2026-05-09），所以這個時間可信；但**更早是否有其他失敗形態**未查。
- Qwen 無 VM 存取權，其 PM2 原始碼分析與實驗皆為本機 `local-replay`；VM 側的 aged-entry
  replay（Qwen charter 的 R-aged）**未執行** —— live 已直接修復，該路徑在 VM 上沒有被獨立驗過。
- 告警通路（`notifyAlert` 實發）未驗證，列在未做清單第 5 項。
