# B5-b · Typed walk-back result contract（snapshot-walkback freshness）

- **Date**: 2026-07-19
- **Status**: LOCKED（deep-consensus: Codex R1 + Qwen R1 cross-exam + Claude ground-truth 仲裁）
- **Governs**: `api/_lib/snapshot-walkback.js` `readLatestAvailableSnapshot` + 直接 caller
- **依賴契約**: 盤後資料新鮮度契約 `docs/decisions/2026-06-14-post-close-data-freshness-contract.md`（R4：只有真零歷史才顯示空狀態）

## 問題（root）
`readLatestAvailableSnapshot` 回 `{snapshot, resolvedDate, isFallback, scannedDates}`，失敗模式無法被 consumer 區分：
- invalid endDate、bounded window miss、readFn throw（storage 失敗）、readFn 回 corrupt 值 —— 全部塌成 `snapshot==null` 或 exception。
- consumer 無法分辨「真零歷史（顯示空狀態）」vs「storage 失敗（顯示錯誤/保留上次）」→ storage blip 會讓頁面錯顯「尚無資料」= 違反 R4。

## 決議：discriminated typed return

值域（6 值）：
```
status: 'resolved' | 'walkback-resolved' | 'window-exhausted'
      | 'invalid-request' | 'read-error' | 'invalid-snapshot'
```
| status | 意義 | snapshot/resolvedDate |
|---|---|---|
| `resolved` | requestedDate 當天命中 | 非 null |
| `walkback-resolved` | walk back 到更早日期命中（= 舊 isFallback，storage resolution mode，**非 UI freshness/stale**） | 非 null |
| `window-exhausted` | 視窗內逐日皆無（**≠ 全歷史零**；UI 不可據此顯示空狀態） | null |
| `invalid-request` | endDate 壞（caller bug，非 empty；log 不顯示空） | null |
| `read-error` | readFn throw（storage/transient）；**stop-at-first-error 不再往更舊掃**；帶 failedDate/scannedDates/cause/stable errorCode（wire 只輸出 allowlisted code+safe message，raw Error 給 server log） | null |
| `invalid-snapshot` | readFn 回值 schema/內容壞 | null |

**Invariant**：只有 2 個 success status 允許 `snapshot!==null`/`resolvedDate!==null`；其餘一律 null + `isFallback:false`。保留 `isFallback` 供相容（deprecate，status 為新 source of truth）。加 exhaustiveness（`assertNever`）test 禁止新 status 被 default 吞掉。

## 關鍵設計裁決（Claude 仲裁）
1. **`window-exhausted ≠ no-history`**（Codex + Qwen 同意）：bounded window 只能證明「視窗內無」，不能證明全歷史零（30 天前有史 + 近 17 天 producer 停 → 若映 no-history 會假空狀態違反 R4）。`no-history` 留給有**全歷史證據**的 store/UI availability model（如 chips 的 `hasAnyLocalChipsSnapshot()`），不由 bounded primitive 宣告。
2. **programmer error 仍 throw**：`readFn` 非 function、invalid `maxBack` 是 config/programmer contract error，維持 throw，不混進 storage `read-error`。
3. **`invalid-snapshot` 用 `SnapshotValidationError` 協定**（Qwen 改進）：readFn 只能回 `null`（key authoritative missing）/合法 `T`/throw typed `SnapthotValidationError` —— 保持 helper generic `<T>` 不塞 domain validator。validation failure 獨立 status，不回 null。
4. **read-error 不 propagate raw exception**：改 typed return，但 caller 可基於自身契約主動 rethrow（API 503/failed payload、cron mark failure）——「consumer 決定」非 implicit throw。**PR-1 保各 caller observable parity**。

## Ground-truth（修正紀錄 · Claude 一度誤判，Codex 正確）
> ⚠️ **process 錯誤紀錄**：Claude 初次「ground-truth 驗證」的 grep 跑在主 checkout `/Users/chenkuichen/app/test`，該處 checkout 在 `fix/podcast-signal-momentum-rerating`，**落後 origin/main 595 commits**。Qwen design cross-exam 也從同一 cwd 啟動 → 被同一 stale tree 誤導，兩者一致「確認」了錯誤事實。**違反 memory `feedback_verify_against_merged_main_not_feature_worktree`**。正解：一律 `git show origin/main:<path>` 或在 off-origin/main 的 worktree 內 grep。Codex 在 `test-b5b1`（off origin/main）視角正確。

以 `git show origin/main` 為準的真實事實：
- **真實直接 caller = 6**（Codex 正確，Claude 初判 5 錯）：`api/close-price.js`、`api/chips-overview.js`（holdings + focus 2 callsite）、`api/morning-note.js`、`api/cron/generate-daily-analysis.js`、`api/cron/snapshot-portfolios.js`、**`api/cron/compute-valuations.js`**（import line 6，用 :67/70/116/136）。（`src/lib/finmindPromptRuntime.js:398` 只是註解，不動。）
- `generate-daily-analysis.js` **有** `snapshot_unavailable` reason code（:2875/3025）——保留該 path。
- **`parseIsoDateUtc` round-trip guard 已存在**（B5 #175，clean base `snapshot-walkback.js`）：`2026-02-31`→null 已守。PR-1 保留並**擴充測試**（非新增修復）。
- morning-note 對外 wire 欄位是 `staleReasons:[reason]`（builder 轉換 `api/_lib/morning-note.js:192`），非裸 `reason:`。
- `generate-daily-analysis` local-primary 分支是 `return loadLatest...`（非 `return await`）→ Promise rejection 跳過該層 catch 進 handler exception catch；PR-1 補整合測試鎖真實 error path（`generate-daily-analysis.test.js:3092`）。

## 額外守則
- **CDN cache**：error/degraded response 必設 `no-store`（close-price 現 `s-maxage=300` 在 try/catch 前，會把 transient failure 快取延長）。
- **maxBack 語意**：loop `back <= limit` → `maxBack:16` = 17 candidates（requested + 16 back）。文件更新為「17 candidates / 16 days back」，不偷改掃描天數。
- **caller closure 已在 primitive 外吞錯/corruption**（chips focus catch-null、多個 `hasUsable? snapshot:null` adapter）→ helper-only 改救不到，須在 vertical slice 於 caller 處理。

## PR 切法（atomic core + vertical slices）
- **PR-1（atomic）**：helper discriminated contract + `SnapshotValidationError` + parseIsoDateUtc round-trip + **6 caller 全改 exhaustive status switch 但保 observable parity** + regression matrix（6 status shape、read-error first/middle 且不多讀、invalid-snapshot 不變 window-exhausted、programmer error 仍 reject、每 caller parity、exhaustiveness）。~8-12 檔、~15-20 test。**不出現 caller-ignore 的中間態**（否則 main 上違反 R4）。
- **PR-2 close-price vertical**：window-exhausted/read-error/invalid-snapshot 分流；officialCloseOverlay/useRouteMarketAsOf/useMarketData 定義 last-known-good + error visibility + asOf；~9 AsOf adopter 盡量不各自學 status，由 route availability model 吸收。
- **PR-3 morning-note vertical**：api/morning-note + useMorningNoteRuntime + MorningNoteSection/Dashboard shell + server-health/deep-scan；read-error 顯示「暫時無法載入」/last-known-good，只有證明 zero-history 才空。
- **PR-4 chips vertical**：holdings + focus 兩 walkback（拿掉 focus catch-null）；API meta 表達 partial/degraded；hook 不只靠 non-2xx；ChipsPanel 不退成 mock/無資料。
- **cron diagnostics**：PR-1 保 parity（不掉 alert），另小 PR 精緻化 `READ_ERROR`/`WINDOW_EXHAUSTED`/`INVALID_SNAPSHOT` code/cause。

## Sign-off
- Codex R1：提出 typed return + 7 風險點 + PR 切法；**其 file:line 全部正確**（Claude/Qwen 一度誤指為 hallucination，實為 Claude/Qwen grep 在 stale branch 所致，見上 Ground-truth 警告）。
- Qwen R1：補 `SnapshotValidationError`/CDN no-store/exhaustiveness test（有效改進）；其「抓 Codex 幻覺」的三點因 stale-tree 誤導而作廢。
- Claude：一度 grep 錯 tree 導致誤判（誠實紀錄於 Ground-truth 段），改以 `git show origin/main` 為準後鎖定 6-caller 契約。
- **最終有效契約 = Codex R1 的 typed return + Qwen 的 SnapshotValidationError/no-store/exhaustiveness 改進。** 值域、invariant、programmer-throw、read-error-stop-first、window-exhausted≠no-history 均維持不變（這些與 stale tree 無關）。
