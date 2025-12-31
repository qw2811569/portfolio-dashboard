# 2026-06-05 · podcast-cron dashboard 誠實化（反「粉飾太平」）

狀態：✅ 決議（同 PR 實作）
參與：Claude + Codex + Qwen 三方 audit + 設計共識（Gemini 因環境缺 `GEMINI_API_KEY` 未參與）
觸發：用戶問 `http://104.199.144.170/podcast-cron/` 是否正常作動，還是粉飾太平。

## 結論

**Pipeline 活著，但 dashboard 粉飾太平。** Live 驗證（2026-06-05 06:21 台北）：頁面顯示 L0 綠燈 / 可錄音 / 零警告，底層卻是 40h 前、且早已過 `stale_after` 16h+ 的舊資料。

## 根因（單一）

dashboard 是**靜態 HTML**，新鮮度／健康燈號在 cron render 那一刻（Mon 16:40 / Wed 13:35 / Fri 13:35 Asia/Taipei）烤死，到下次 cron 才換；中間**沒有任何 view-time 重算或獨立 liveness 訊號**。

衍生確認問題（皆有 file:line，三方驗證）：

1. **過期紅燈結構上永不亮** — `render-podcast-dashboard.mjs:156-160`，`isStale` 在 render 時算，那刻 `stale_after` 必在未來 → badge 烤成空字串。
2. **跨日歷史看不到** — `renderView2` 只讀 `findLatestDay()` 那天的 `run.log.jsonl`（`:282-303`）；schema 有 `last_5_runs`（`schemas/podcast-cron-health.schema.json:51-65`）但 renderer 沒讀、health 也沒填。
3. **crash 靜默卡綠燈（比 1 更糟）** — top-level `.catch`（`podcast-cron.mjs:624-627`）throw 時只 `process.exit(1)` 不 render → 靜態頁卡上次綠燈。
4. **publish-fail 靜默＋假成功** — `renderDashboard` 內部把 publish 錯誤 catch 成 non-fatal（`render-podcast-dashboard.mjs:347-359` / cron `:547-559`）→ 頁面卡舊綠燈、cron 還 exit 0。
   - 注：乾淨 BLOCK 不在此列 — 走 Step 10c 重 render 紅燈再 exit 1（codex 對、qwen 高估，已讀 code 裁決）。

## 鎖定修法（保留靜態架構，把 bake → view-time + 加 liveness）

- **D1 view-time 新鮮度**：HTML 內嵌 health snapshot JSON blob + 防禦式 inline `<script>`（無外部依賴）：on load + 每 30s 重算 `isStale = now > stale_after`，即時亮「資料過期」、過期時視覺降級「可錄音」；顯示頁面年齡。**最佳化**（dissent tiebreaker）：以內嵌 snapshot 為 baseline，再 best-effort `fetch('/podcast-cron/health.json')`（帶 timeout）取較新者，避免「HTML 舊但 health 已重發」誤報；fetch 失敗 fallback snapshot。`<noscript>` + JS error boundary（blob 壞 → 顯示「狀態檢查不可用」+ 產生時間）。
- **D2 missed-run / liveness**：cron 用既有 `resolveMode` dow 邏輯導出 pure `computeNextExpectedRun(now)`，寫 `next_expected_run` 進 health（single source，不在 dashboard hardcode 排程）。JS：`now > next_expected_run + 45min grace` 且 `as_of` 仍停在上輪 → 警告「cron 可能未執行」。`next_expected_run` 缺失時 fallback `now - as_of > max_age_sec * 1.5`。**grace = 45min**（涵蓋 run 時長 + API/LLM 延遲 + publish + 開機安裝）。
- **D3 跨日歷史**：在 `podcast-cron-history.mjs` 既有 `readRecentRunLogs`（已跨日掃）上加 `collectRecentRuns(podcastDir, 5)`；cron 填 `last_5_runs` 進 health；`renderView2` present 時讀 `health.last_5_runs`，fallback 當天 run log。**先掃 day dir**（log 是 source of truth），暫不引入 rolling 檔（避免多一個 mutable state；race 影響可忽略，malformed 行 skip）。
- **D4 crash/publish-fail**：top-level `.catch` best-effort 寫**最小 atomic CRASHED health marker**（不 render 完整 HTML，包自己的 try 不遮蔽原 crash）；cron 在 `dashboard.publishError`/`error` 時 **exit 非零**讓 systemd 標記 failed。D2 client 偵測為不依賴 server 的 defense-in-depth backstop。
- **D5 cache**：`nginx-podcast-cron.conf` 的 HTML location 改 `Cache-Control: no-cache, must-revalidate`，確保 JS 跑在最新 HTML。

## 測試

view-status pure fn（stale / missed-run / fallback / malformed）、`computeNextExpectedRun`（Mon/Wed/Fri/週末）、`collectRecentRuns` 跨日、`renderView2` 讀 `last_5_runs`、`<noscript>` + blob 存在、crash marker、publishError → 非零 exit。三方 mutual QA 跑到 10/10 才 merge。

## VM 驗證

Codex 主辦（per memory `feedback_vm_upload_is_codex_job`）：deploy jcv-dev，模擬 crash（kill cron mid-run）/ publish fail，確認 dashboard 在 grace 內轉非綠。

## Update — R2/R3 mutual QA (2026-06-05)

3-way hostile QA（Claude + Codex + Qwen，多輪到 10/10）後加固：

- **R2**：guarded `runCliMain()`（runtime crash 全進 crash-marker）· `resolveCrashPublishPath`（explicit→env→vm-default，isTest 守門，manual VM run crash 也 publish marker）· inline script 改 **as_of-gated adoption**（live `health.json` 只在 `as_of >=` baked 才採用 → 殺掉「stale crashed 蓋掉新成功頁」假 CRASHED + abort race）· 絕對 `fetch('/podcast-cron/health.json')` · 無 anchor → `ok:false`「狀態檢查不可用」。
- **R3**：新增 **`scripts/podcast-cron-bootstrap.mjs`** —— systemd 新 entry，dynamic-import cron 模組，**模組 LOAD 失敗（壞 deploy：syntax error / 缺 dep）也寫最小 crash marker**（只依賴 node builtins）。`.service` `ExecStart` 改指 bootstrap（deploy 需 `daemon-reload` + 重裝 unit）· `renderFreshnessBar` 無 health 時 baked 也誠實（不假裝 gate fail）· `isTestEnv` 加 `CI` 守 vm-default · `collectRecentRuns` 失敗寫 stderr 不靜默。
- **Rejected（附理由）**：`run-demoinsider-analysis.mjs` 的 `claude-opus-4-8`（不在本 diff + 是現行 model id）· systemd「retry storm」（unit 是 `Type=oneshot` 無 `Restart=`）· View2 不即時反映 crash `last_5_runs`（View2 by design 是 server-render，非 live）· null-baked 採 live 的「即時」label（指 source 非 freshness，過期由 badge 顯示）。
