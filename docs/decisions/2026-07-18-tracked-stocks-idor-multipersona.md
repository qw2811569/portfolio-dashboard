# tracked-stocks IDOR 與多-persona identity — 決議（backlog 完整修 + ship 安全觀測）

- **日期**：2026-07-18
- **狀態**：三方（Codex + Qwen + Claude 真 CLI，deep-consensus）一致定案
- **稽核來源**：VM 全面稽核 ⑩（原始 audit plan 在 gitignored `.tmp/vm-full-audit/`，不進 git；關鍵結論見 memory `project_idor_portfolio_identity_gap` 與本決議）

## 問題

`api/tracked-stocks.js` 的 handler-private `isLocalDevRequest()`（`:68-70` = `!VERCEL && VERCEL_ENV!=='production'`）**不呼叫** canonical `isProductionServerRuntime()`。VM（`NODE_ENV=production`、VERCEL 未設）上它回 `true`，於是當 `requirePortfolio` 對未知 pid 丟 `portfolio_not_found` 時，handler 落入 `buildLocalDevPortfolio(rawPid)`（`:72-85`）**捏造 `{owner: rawPid}` 零 ownership 驗證**並寫 `tracked-stocks/<rawPid>/latest.json`。（行號為本 PR 加入 DF-C 觀測後的位置。）

- **分類**：authenticated dynamic-namespace IDOR（需先持有效 dashboard principal；nginx Basic + `withApiAuth` + signed claim 擋掉純未認證呼叫）。escalation 被擋（bootstrap 簽 `role:'user'` → `requirePortfolio` owner check 403）。
- **真實影響**：security **LOW**（單一真實 principal，無 hostile 第二 principal）；correctness = `readPidScopedTrackedStocksBlobs`（`api/_lib/tracked-stocks.js:310-353`）merge 全部 `tracked-stocks/` prefix blobs（VM 實測 111 個動態 p-namespace）。

## 決定性發現（DG1，三方各自 VM live probe 驗證）

**沒有 chairwoman 登入路徑。** `api/session/bootstrap.js:137-149` 把 nginx Basic proxyUser → owner 簽 `{userId:owner, role:'user'}`；VM `JCV_ALLOWED_USERS` 只有一筆 `podcast → xiaokui`。示範乙 policy owner 是 `demoinsider-chairwoman`（`api/_lib/portfolio-policy.js:10-14`）。→ 即使前端改送 `policyId:'demoinsider'`，`requirePortfolio`（`api/_lib/require-portfolio.js:35-51`）仍因 `owner('demoinsider-chairwoman') !== userId('xiaokui')` 回 **403**。

**⇒ 現在的 IDOR 洞是 load-bearing**：示範乙 tracked-stocks 寫入正是靠這個洞（捏造 owner 繞 ownership）才成立。關洞（任何形式的止血、甚至前端 policyId 完整 fix）在沒有多-persona auth 前**都會斷掉示範乙 tracked-stocks sync**。

server 也**無法**從動態 `p-${Date.now().toString(36)}` 還原 owner：一般 user 與示範乙同用此格式，portfolio 是 client-side state，snapshot-portfolio-state / brain / holdings 皆無 authoritative `{p-* → owner}` mapping（Codex + Qwen 各自 grep 確認）。

## 決議

1. **DF-A（一致）**：**不 ship 任何會斷示範乙 tracked-stocks 的止血**（含只 gate `isLocalDevRequest()` 的單獨階段一）。對單一 principal 現況，那是「用真實 user 功能換理論安全」= 負收益。

2. **DF-B（一致）— backlog 完整修**：⑩ 的正確形狀 = 一個**原子的多-persona identity PR**：多-persona auth 決策（新增 chairwoman `JCV_ALLOWED_USERS` 映射，或 co-ownership / 單一真人 admin）＋ 前端送 canonical `policyId` ＋ 共用 `resolvePortfolioIdentity` ＋ tracked write/read 走 canonical key ＋ reader 忽略未知 p ＋ regression tests，一次 ship 無 regression 窗。real impact LOW → 現在不做。**觸發條件**：新增第二真實 principal／正式 multi-user／示範乙 persona 必須獨立登入。

3. **DF-C（一致）— 現在 ship 安全觀測**：在 `api/tracked-stocks.js` 的 `portfolio_not_found` fallback 加**低基數 aggregate counter + rate-limited warn**，**僅含 count / reason / runtime**，不記 raw pid / stocks / cookie / session，**不改** reject/read/write 或 reader 行為。目的：量測「依賴此洞」的真實頻率，作為 DF-B 觸發的資料，且不破 user。

## 保留意見

- DF-C 觀測**不是** IDOR fix；不得因此把 ⑩ 標成已修。完整修復仍受多-persona identity 決策 gate。
- 實作 DF-C / 未來 DF-B 一律在 **origin/main worktree**（feature branch `fix/podcast-signal-momentum-rerating` 的 auth helper 已落後 main 的 SWEEP-39 fail-closed baseline；勿以 branch 當安全 baseline）。

## 2026-10-24 本人裁決與第一包界線（#1477）

[本人原文](https://github.com/qw2811569/portfolio-dashboard/issues/1477#issuecomment-6385119615)：

> 自建 p-\* 組合只留在本機，不同步到伺服器；伺服器不得替它們捏造 owner；既有示範乙同步維持現狀。

第一包只交付**新建組合的 tracked-stocks 自動同步 opt-out**：`createPortfolio` 寫入
`trackedStocksLocalOnly: true`，registry 正規化、重新命名及備份重建保留該標記；tracked-stocks
hook 不發請求、不寫同步收據，讀側不顯示它的歷史同步 badge，也不將歷史同步失敗算入上游健康警告。
保留舊收據原件。標記是 client 意圖，**不是 server owner 或授權依據**。

缺標記的既有 registry 保留舊同步相容性，包括動態 ID 的示範乙。不能憑名稱、`isOwner`、持倉或曾經
同步成功，就把舊 `p-*` 認定為自建或內建；已改名且無身分資料的舊示範乙尤其無法可靠辨識。
第一包不建立伺服器註冊、不改 policy、API fallback 或 storage reader，不宣稱所有自建資料都已停止上傳。

後續包必須一起驗證：既有 `p-*` 身分與可回退遷移、示範乙 owner 綁定與真 consumer 同步、production
未知 ID 拒絕且零 store I/O、canonical owner/wrong-owner 與真正 dev 對照、其他 writer 及歷史 reader
隔離。DF-A 的示範乙相容性約束仍適用。**第一包不是 server IDOR 修復，#1477 維持未完成；部署另案。**

第一包另防止多分頁 lost-update 把新建組合整筆覆蓋後恢復上傳：registry 是有效陣列但找不到目前 ID 時，
停止 tracked-stocks 自動同步；registry 不存在或無法解析時維持舊相容路徑。這不把 registry 變成 server
授權來源，也不解決多分頁的 lost-update 本身。effect 已取消的舊請求（包括既有組合）不再寫入 fresh／failed
收據，避免過期持倉 signature 的結果冒充目前同步結果。

**Rollback 限制**：舊版 bundle 的 `normalizePortfolios` 只保留四欄，開機可永久洗掉
`trackedStocksLocalOnly`，使該組合退回舊同步；重新部署新版也無法還原已遺失的標記。正式部署另案時，
必須把這點列為 rollback 後果，保留含標記的 registry 備份；第一包未宣稱跨舊版保護。

## 2026-11-24 第二包之一：關閉「沒登入」的寫入（#1477 · PD-44）

第二包原本要一次拒絕「未註冊 `p-*`」和「缺登入 claim」。重現確認前者還不能關：舊示範乙與舊自建組合送出的
請求格式相同，伺服器分不出來，直接改成 `isLocalRequest(req)` 會讓示範乙從 200 變 404，違反 DF-A。所以先交不碰
示範乙的那一半：

- `isLocalDevRequest()`（只看 `VERCEL`／`VERCEL_ENV`）移除，開發用 fallback 只認 canonical `isLocalRequest(req)`，
  正式機一律 fail-closed。
- 非本機只剩一條相容路：`portfolio_not_found`、非 Vercel、且請求帶有效登入 claim。這是示範乙瀏覽器現在走的路。
- 行為有變的請求只有一種：持機器 bearer（`BRIDGE_*_TOKEN`／`CRON_SECRET`）、沒有有效 claim、又不是本機。
  原本會捏造 owner 並寫 `tracked-stocks/<任意 pid>/`，也能寫 `me`、`demoinsider`（含別名 `9990`）的正式鍵；現在照
  `PortfolioAccessError` 回 401 `missing_auth_claim` 或 404 `portfolio_not_found`，零 store I/O。瀏覽器不帶 claim 的
  請求本來就被 `withApiAuth` 擋下，不受影響。repo 內沒有持機器 bearer 呼叫這支 API 的程式。正式機上 repo 外的
  呼叫者（crontab、手動腳本）沒有查。

**仍未關**：有效登入 claim 加**任何未註冊 pid（不限 `p-*`，例如 `ajoe734`）**照舊會被接住並寫
`tracked-stocks/<那個 pid>/`（DF-C 計數保留；測試釘住現況）。這包含伺服器自己用的鍵：`scripts/sync-tracking-universe.mjs` 寫的
`podcast-h2-tracking` 若被這樣寫到，`universe_version` 會消失，下次同步的版本檢查就不會擋。（既有問題，前端不會送這個
pid；做綁定時要一起關，不能只處理舊瀏覽器 ID。）關閉它要先把核准的單筆舊 ID 綁到登入、建立示範乙
專用登入（[#900](https://github.com/qw2811569/portfolio-dashboard/issues/900)、
[#1477](https://github.com/qw2811569/portfolio-dashboard/issues/1477)）。前端也不能把 `portfolio_not_found` 一律當成只留本機，那會把示範乙的同步
中斷藏起來。**#1477 維持未完成。** 回退是還原這個 commit，沒有資料操作。
