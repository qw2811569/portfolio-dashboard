# 對帳：完整 sweep (249) vs git worklist (185)

> **2026-07-24 對帳。** `all-findings-249.json` 是全專案 hostile sweep 的**完整** finding 清單（P0×2 P1×19 P2×104 P3×124，跨 api/lib/components/hooks）。git `worklist-full.md` 只收 185（14-batch reverify 子集）。

## ⚠️ 35 條完整清單有、git backlog 沒有（file 從未被 worklist 引用）

P1×7 · P2×14 · P3×14。這些是「不只 b 系列」的部分。注意：file-level 對帳=下限；214 條「covered」是同檔有 finding，未必同 bug，需 finding-level 細對。

### P1（7）
- `api/_lib/portfolio-policy.js:194` — Unsigned JSON auth claims accepted when runtime isn't detected as production — admin-claim forgery
- `api/_lib/signed-url.js:80` — Host-header SSRF + signed blob-read URL leak via resolveSignedBlobOrigin (tracked-stocks & benchmark-zscore)
- `src/lib/accuracyGateUi.js:350` — stale-data accuracy gate fires over a COMPLETE t1-confirmed full report whenever any holding's brain freshness is aging/missing
- `src/lib/x1ZScore.js:47` — X1 benchmark z-score treats a missing-price degraded snapshot day (totalValue=0/undercounted) as a real -100% portfolio daily return, fabricating a false '對比大盤' anomaly/underperformance verdict or masking a real signal
- `api/_lib/portfolio-snapshots.js:426` — 最大回撤(MDD) reads snapshot totalValue that the producer artificially zeroes on missing-quote days → fabricated drawdown
- `src/lib/weeklyPdfBuilder.js` — Weekly PDF 'Top drags' prints a fabricated -cost×qty total-wipeout loss for missing-price holdings
- `src/lib/promptTemplateCatalog.js:34` — Weekly-report clipboard/markdown prints a fabricated 現價0 / 損益 -100% line for missing-price holdings

### P2（14）
- `api/_lib/portfolio-policy.js:125` — Signed-claim system has no issuer — signAuthClaim is dead code, real browsers get no claim
- `api/_lib/signed-url.js:85` — Cron self-fetch leaks BRIDGE_INTERNAL_TOKEN to attacker-controlled Host via resolveInternalApiOrigin fallback (9 cron handlers)
- `src/lib/dashboardHeadlineEngine.js:149` — Headline subcopy attributes "今天主要貢獻" to the largest CUMULATIVE holding when no per-holding today data is present
- `api/cron/compute-valuations.js:104` — compute-valuations writes a GREEN last-success marker even when every valuation computation failed
- `api/cron/confirm-daily-report.js:650` — confirm-daily-report marks cron SUCCESS regardless of per-portfolio failures
- `api/twse.js:44` — 即時報價代理 /api/twse 對上游 fetch 無 timeout,上游掛起會綁死請求
- `api/twse-announcement.js:66` — twse-announcement proxy fetch has no timeout — a hung TWSE/TPEX upstream blocks the API worker indefinitely
- `api/cmoney-notes.js:287` — cmoney-notes fetchHtml has no timeout and is looped per-article — a slow CMoney upstream hangs the analyst-reports request
- `api/_lib/gcs-storage.js` — gcsReadWithVersion pairs a CAS generation token with a body from a different generation (non-atomic metadata+media fetch) → silent lost-update despite generation-CAS
- `api/analyst-reports.js:907` — triggerVmRefresh VM fetch (initial POST and each poll) has no per-request timeout — one hung poll defeats the 45s deadline loop
- `src/components/reports/DailyReportSections.jsx:120` — Holdings-changes row shows fabricated green '+0' today-P&L when todayPnl is null while the % column correctly shows '—'
- `src/lib/datetime.js:217` — getTaipeiClock returns hour 24 / minutes 1440 at Asia/Taipei midnight (no 24→00 guard), defeating the canRunPostClosePriceSync before-close gate
- `src/lib/trackedStocksSync.js:112` — 追蹤清單同步徽章時間戳未指定時區且 h24 午夜顯示 24:0x
- `src/components/news/InformationEventDrawer.jsx` — InformationEventDrawer role=dialog has no accessible name and no focus management (no trap, no focus-in, no focus restore)

### P3（14）
- `src/components/holdings/HoldingsPanel.jsx:240` — 累積模式淨損益未知(—)時,標題仍宣稱『累積順風』
- `src/lib/holdingDetailDossier.js` — computeHistoricalPerBand 24-sample gate (documented 月資料) is defeated when the holding drawer feeds DAILY PER history
- `src/lib/accuracyGateUi.js:96` — formatRetryAt uses hour12:false without the canonical 24:00→00:00 guard (midnight trap on CI/VM TZ)
- `src/lib/eventWindows.js:61-63 (getEventDayDistance returns hardcoded 14) & :83-100 (groupEventCardsByWindow) vs src/lib/eventCountdown.js:52-58 (label '日期未定')` — Undated events (2026/Q2, 持續) forced into '兩週後' bucket while their badge reads '日期未定'
- `src/lib/eventCountdown.js:20` — 事件倒數 normalizeDate 以瀏覽器本機時區計算今天/N天後,非台北市場日
- `src/components/trade/TradeLastUploadCard.jsx:11-18` — 最近一次上傳 timestamp can render '24:0x' at Taipei midnight (h24 formatter trap, no sanitizer)
- `api/cron/warm-finmind-dataset.js:331` — warm-finmind markers bypass the GCS last-success store, writing to Vercel blob and silently no-op'ing
- `src/lib/dataAdapters/multiSourceFallback.js:15` — multiSourceFallback normalizeFreshness silently coerces the 'live' and 'fallback' freshness states to 'fresh' (FRESHNESS_STATES omits them) — latent, no current source emits those states
- `api/_lib/ai-provider.js:307` — callAiRawStream has no server-side timeout/abort while callAiRaw has a 120s AbortController
- `src/lib/stockSignalParse.js` — removeTrailingCommas rewrites JSON string values containing ',}' or ', ]' during repair
- `src/lib/dossierUtils.js:430` — Dossier AI prompt coerces null unrealized P&L to 0, feeding the model a false break-even
- `src/lib/holdingMath.js:68` — calculateHoldingReturnPct 在 costBasis<=0 回 0% 而非未知——零/缺成本持股顯示假 0% 報酬
- `src/lib/staleBadge.js:5` — Stale-badge exact-timestamp formatter uses hour12:false with no midnight guard (latent — reachable only via unwired 'restore' resource)
- `src/components/common/Dialogs.jsx:19` — ConfirmDialog has no focus management, no focus trap, and no Esc-to-close on the portfolio-delete confirm path

