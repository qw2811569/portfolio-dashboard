# DAILY · no-promise 逐句盤點（DAILY LOCK 契約 10 附表）

**地位**：本檔是 `DAILY-PAGE-DESIGN-LOCK.md` 契約 10 的附表，與契約 10 同等效力。契約 10 的替換表只印「改」的句子；本檔印全部句子，每一句都有標記與處置。
**基準**：main `1bbd96eb0`（2026-11-24(Tue)）。行號只在這個 commit 有效，後續以「檔案＋原句」為準。
**合計**：866 句。承諾 85、現況 578、使用者動作 100、不適用 103（不會顯示）。其中要改 152 句，其餘留。

---

## 1. 怎麼掃

1. 從 `src/components/reports/index.js`（`AppPanels.jsx` 的 `daily` 面板入口）沿靜態 import 走完整個 module graph，共 188 個 `.js`／`.jsx`。
2. 用 espree 解析每一檔，列出所有含中文的字串節點：JSX 文字、字串常值、template、`+` 拼接。註解不算。`inv.mjs` 原始碼在第 7 節。
3. 兩個不在 import graph、但經 props 送文字進本頁的檔另外掃：`src/hooks/useDailyAnalysisWorkflow.js`（`analyzeStep`、階段名）、`src/lib/appMessages.js` 的 `daily*` 六句。
4. 逐檔判斷會不會印在本頁；不會的列第 4 節並寫理由。
5. 獨立對照：另用 Python 逐行找中文、去掉註解，比對 `src/components/reports/*` 與 `dailyRitualCopy.js`。524 行只差 7 行，全是 `DailyHoldingActions.jsx:6-12` 顏色表的物件 key，不是畫面文字。
6. 第 2 節的 `rg` 是第二道網：詞表命中的每一行都必須在第 3 節有一列。

**掃不到的**：執行期才有的內容（AI 回覆、事件標題、新聞、使用者輸入、資料集名稱、封存日報裡已存的文字）。封存日報裡由程式寫入的舊句另由契約 10.6 處理。

---

## 2. `rg` 輸出

### 2.1 報讀與 live region

```text
$ rg -n --sort path "aria-live|role: 'status'|role=\"status\"|role: 'alert'|role=\"alert\"" <第 3 節檔案>
src/components/reports/DailyAnalysisCtas.jsx:21:      role: 'alert',
src/components/reports/DailyHitRateHistory.jsx:31:        { role: 'status', ...(isEmpty ? { 'data-testid': 'daily-hit-history-empty' } : {}) },
src/components/reports/DailyPartialState.jsx:631:              role: 'status',
src/components/reports/DailyPartialState.jsx:632:              'aria-live': 'polite',
src/components/reports/DailyPartialState.jsx:707:                  role: 'status',
src/components/reports/DailyPartialState.jsx:708:                  'aria-live': 'polite',
src/components/reports/DailyPartialState.jsx:926:              role: 'status',
src/components/reports/DailyPartialState.jsx:927:              'aria-live': 'polite',
src/components/reports/DailyReadyMetaDisclosure.jsx:81:            role: 'status',
src/components/reports/DailyReadyState.jsx:672:              role="status"
src/components/reports/DailyReadyState.jsx:673:              aria-live="polite"
src/components/reports/DailyReadyState.jsx:846:          role="status"
src/components/reports/DailyReportEvidenceSections.jsx:415:          role: 'status',
src/components/reports/DailyReportPanel.jsx:1343:        'aria-live': 'polite',
src/components/reports/DailyReportSummary.jsx:266:                    role: 'status',
src/components/reports/DailyWaitingState.jsx:764:                  role: 'status',
src/components/reports/DailyWaitingState.jsx:765:                  'aria-live': 'polite',
src/components/reports/DatasetTimelineStrip.jsx:176:            role="status"
```

每個 region 印的字：

- `DailyReportPanel.jsx:1343`：`daily-live-region`，字由 `buildDailyLiveRegionMessage` 產生（同檔 81-90 行）加 `analyzeStep`
- `DatasetTimelineStrip.jsx:176`：`aria-label`＝資料集名＋狀態字＋`下一批 …`
- `DailyWaitingState.jsx:764`：「還沒有昨天的報告…」
- `DailyPartialState.jsx:631`：`buildInlineConfirmationStatus`（`dailyConfirmationStatus.js`）
- `DailyPartialState.jsx:707、926`：`statusCopy`：`systemManagedCopy`／`autoConfirmHint`
- `DailyReadyState.jsx:672`：`buildInlineConfirmationStatus`
- `DailyReadyState.jsx:846、DailyReportEvidenceSections.jsx:415`：`resolvePdfExportErrorMessage`
- `DailyReadyMetaDisclosure.jsx:81`：「需要登入後才能用」
- `DailyHitRateHistory.jsx:31`：契約 9 的逐字狀態
- `DailyReportSummary.jsx:266`：「歷史資料未保留條目」
- `DailyAnalysisCtas.jsx:21`：`role=alert`：「AI 分析剛剛沒有完成」＋`getDailyAnalysisErrorCopy`

### 2.2 承諾詞表

```text
$ rg -n --sort path "<下列樣式>" <第 3 節檔案，不含 appMessages.js> | rg -v "整行註解"
['"`>}][^'"`<>{}]*(等明早|等收盤|等資料|等待|等一下|等湊滿|等更多|請稍候|稍後|晚一點|明早|今晚|明天先等|補齊|補上|補資料中|待補|待更新|還在補|還在等|收齊|抓齊|到齊|會自動|會接著|自動補|自動進行中|自動確認|自動拉|自動準備|自動展開|自動驗證中|自動併入|自動處理|處理中|將展開|將自動|陸續|預計|下一批|下次|背景|被記入|再驗|應在|秒)

src/components/reports/AnalysisStageCard.jsx:32: const pendingLabelPrefix = isConfirmed ? '大戶持股待更新' : '待確認標的'  [D014,D015]
src/components/reports/AnalysisStageCard.jsx:81: '系統在偵測到 FinMind 日終資料齊全後，已自動補跑並保留同日快版供比對。'  [D019]
src/components/reports/AnalyzingState.jsx:127: 'AI 正在分析持股、事件與市場變化，請稍候...'  [D023]
src/components/reports/AutoConfirmCard.jsx:22: summary: '正在檢查 FinMind 收盤後資料，若今天資料已齊全，系統會自動補跑資料確認版。',  [D024]
src/components/reports/AutoConfirmCard.jsx:29: ? `剛檢查過，仍有 ${state.confirmation.pendingCodes.length} 檔還在等 FinMind 收盤後資料；稍後回到這頁會再自動重試。`  [D025]
src/components/reports/AutoConfirmCard.jsx:30: : '剛檢查過，但收盤後資料仍未完全到齊；稍後回到這頁會再自動重試。',  [D026]
src/components/reports/AutoConfirmCard.jsx:40: summary: '自動檢查 FinMind 日終資料時發生問題，稍後回到這頁會再重試。',  [D028]
src/components/reports/DailyHero.jsx:22: {hero?.waiting ? '等明早' : streaming ? '即時摘要' : '今日摘要'}  [D063,D064,D065]
src/components/reports/DailyPartialState.jsx:51: 'AI 不藏錯。本週還在累積判斷紀錄，等湊滿一輪會把錯的那幾條原樣保留下來。'  [D085]
src/components/reports/DailyPartialState.jsx:87: ? `${head}，但今天它${result} — 這條會被記入下週的進化提案。`  [D089]
src/components/reports/DailyPartialState.jsx:88: : `${head}，這條會被記入下週的進化提案。`  [D090]
src/components/reports/DailyPartialState.jsx:139: if (normalizedStatus === 'failed') return '✗ 失敗 (背景重試)'  [D094]
src/components/reports/DailyPartialState.jsx:140: if (normalizedStatus === 'running') return '• 處理中'  [D095]
src/components/reports/DailyPartialState.jsx:141: if (normalizedStatus === 'queued') return '• 等待中'  [D096]
src/components/reports/DailyPartialState.jsx:541: const systemManagedCopy = '此功能由系統自動處理'  [D122]
src/components/reports/DailyPartialState.jsx:546: : ctaPolicy?.autoConfirmHint || '自動確認中…'  [D123]
src/components/reports/DailyPartialState.jsx:551: ? `今日資料剛剛抓齊，${systemManagedCopy}。`  [D125]
src/components/reports/DailyPartialState.jsx:553: ? '今日資料已收齊，但準確性閘門尚未通過。先處理下方重試或稍後再看。'  [D126]
src/components/reports/DailyPartialState.jsx:555: ? '今日資料剛剛抓齊，AI 正自動展開分析，約 8 分鐘。'  [D127]
src/components/reports/DailyPartialState.jsx:556: : '今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。'  [D128]
src/components/reports/DailyPartialState.jsx:575: title: '資料已收齊。',  [D129]
src/components/reports/DailyPartialState.jsx:594: isSystemManaged ? systemManagedCopy : !showStartButton ? '自動進行中' : '待你開始',  [D132,D133]
src/components/reports/DailyPartialState.jsx:670: ? 'AI 正在自動拉資料 — 因為這是儀式，不是通知。先看看今天值不值得花 8 分鐘。'  [D141]
src/components/reports/DailyPartialState.jsx:671: : '今天還沒抓到值得看的事，AI 已在背景自動準備一輪。'  [D142]
src/components/reports/DailyPartialState.jsx:674: : '今天還沒抓到值得看的事，AI 稍後再幫你掃一輪。'  [D144]
src/components/reports/DailyPartialState.jsx:683: ? 'AI 已在自動確認最新資料 — 約 8 分鐘'  [D145]
src/components/reports/DailyPartialState.jsx:898: ? '今日儀式 · 系統處理中'  [D158]
src/components/reports/DailyPartialState.jsx:900: ? '今日儀式 · 自動進行中'  [D159]
src/components/reports/DailyPartialState.jsx:909: ? '系統正在自動拉取最新資料並產出分析，等一下就好'  [D161]
src/components/reports/DailyPartialState.jsx:943: '稍後再看'  [D163]
src/components/reports/DailyReadyState.jsx:132: if (normalizedStatus === 'failed') return '✗ 失敗 (背景重試)'  [D176]
src/components/reports/DailyReadyState.jsx:133: if (normalizedStatus === 'running') return '• 處理中'  [D177]
src/components/reports/DailyReadyState.jsx:134: if (normalizedStatus === 'queued') return '• 等待中'  [D178]
src/components/reports/DailyReadyState.jsx:596: ? '等資料確認版才能輸出 PDF'  [D193]
src/components/reports/DailyReadyState.jsx:605: ? '輸出今日 PDF（等資料確認版）'  [D198]
src/components/reports/DailyReadyState.jsx:764: <div className="caps">AI 還沒給結論 · 等資料齊全會自動補上</div>  [D217]
src/components/reports/DailyReadyState.jsx:777: <div className="serif daily-ready-action-copy">帶一份今日報告走，明早 08:30 再見。</div>  [D219]
src/components/reports/DailyReportEvidenceSections.jsx:49: (hasFundamentalEvidence(report) ? '基本面資料已收錄，等待完整 AI 評論補齊。' : '基本面缺')  [D225,D226]
src/components/reports/DailyReportEvidenceSections.jsx:58: value: finmindCount > 0 ? `${finmindCount} 筆資料` : '等待補齊',  [D227,D228]
src/components/reports/DailyReportEvidenceSections.jsx:64: value: eventCount > 0 ? `${eventCount} 件` : '等待補齊',  [D231,D232]
src/components/reports/DailyReportPanel.jsx:88: if (dailyReport) return '今日資料已收齊，AI 分析會接著更新。'  [D249]
src/components/reports/DailyReportPanel.jsx:89: if (panelStaleStatus === 'missing') return '收盤分析尚未開始，明早會自動更新。'  [D250]
src/components/reports/DailyReportPanel.jsx:90: return '收盤分析尚未開始，明早會自動更新。'  [D251]
src/components/reports/DailyReportStateRouter.jsx:39: title: '等資料確認版才能輸出 PDF',  [D275]
src/components/reports/DailyReportStateRouter.jsx:41: '輸出今日 PDF（等資料確認版）'  [D276]
src/components/reports/DailyReportStateRouter.jsx:384: ? '自動確認中…'  [D279]
src/components/reports/DailyReportStateRouter.jsx:387: : '自動確認中…',  [D281]
src/components/reports/DailyReportStateRouter.jsx:508: ? '等明早 08:30。'  [D284]
src/components/reports/DailyReportStateRouter.jsx:510: ? '資料已收齊。'  [D285]
src/components/reports/DailyReportStateRouter.jsx:527: ? '今天還沒收盤，現在做沒意義。明早 08:30 後再回來。'  [D287]
src/components/reports/DailyReportStateRouter.jsx:529: ? '今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。'  [D288]
src/components/reports/DailyRitualStateToggle.jsx:9: { key: 'waiting', label: RITUAL_STATE_LABELS.waiting.action, subtitle: '等收盤' },  [D313]
src/components/reports/DailyRitualStateToggle.jsx:10: { key: 'partial', label: RITUAL_STATE_LABELS.partial.action, subtitle: '補資料中' },  [D314]
src/components/reports/DailyV3RitualSurface.jsx:46: return '資料收齊中'  [D318]
src/components/reports/DailyV3RitualSurface.jsx:53: ['1', '等待收盤', '明早 08:30', 'active'],  [D319,D320]
src/components/reports/DailyV3RitualSurface.jsx:58: ['1', '資料收齊', partialDataSubLabel, 'done'],  [D323]
src/components/reports/DailyV3RitualSurface.jsx:103: ['waiting', `${RITUAL_STATE_LABELS.waiting.action} · 等收盤`],  [D331]
src/components/reports/DailyV3RitualSurface.jsx:104: ['partial', `${RITUAL_STATE_LABELS.partial.action} · 補資料中`],  [D332]
src/components/reports/DailyWaitingState.jsx:33: const NEXT_RITUAL_LABEL = '下次儀式 · 倒數'  [D342]
src/components/reports/DailyWaitingState.jsx:407: title: '等明早 08:30。',  [D349]
src/components/reports/DailyWaitingState.jsx:408: lead: '今天還沒收盤，現在做沒意義。明早 08:30 後再回來。',  [D350]
src/components/reports/DailyWaitingState.jsx:418: ['1', '等收盤資料', '14:30 後抓齊'],  [D351,D352]
src/components/reports/DailyWaitingState.jsx:419: ['2', 'AI 拆解', '明早 08:30'],  [D353,D354]
src/components/reports/DailyWaitingState.jsx:455: '。今天明早再驗。',  [D356]
src/components/reports/DailyWaitingState.jsx:457: : '尚無昨日紀錄。明早再開始累積。'  [D357]
src/components/reports/DailyWaitingState.jsx:463: ? '盤還沒收，分析現在做沒意義。但你可以先看昨天 AI 對不對，再看今天盤中發生了什麼。等明早 08:30 再做判斷。'  [D358]
src/components/reports/DailyWaitingState.jsx:464: : '盤還沒收，分析現在做沒意義。等明早 08:30 後，第一份判斷會從今天開始留下課責紀錄。'  [D359]
src/components/reports/DailyWaitingState.jsx:547: h('div', { className: 'caps daily-waiting-muted' }, '明早確認後寫入課責')  [D363]
src/components/reports/DailyWaitingState.jsx:600: h('div', { className: 'caps' }, '今天盤中 · 3 件值得明早看的事'),  [D366]
src/components/reports/DailyWaitingState.jsx:619: h('div', { className: 'num daily-waiting-teaser-foot' }, '明早 AI 將展開')  [D367]
src/components/reports/DailyWaitingState.jsx:697: '今天還在等。先看之前的完整報告。'  [D375]
src/components/reports/DailyWaitingState.jsx:735: '把今天的成交補登好，明早 AI 一次拆解'  [D377]
src/components/reports/DailyWaitingState.jsx:767: '還沒有昨天的報告，明早跑完就能看到。'  [D379]
src/components/reports/DatasetTimelineStrip.jsx:143: pending: '等待更新',  [D384]
src/components/reports/ReviewGateCard.jsx:46: `事件自動驗證中 · ${pendingReviewItems.length}件`  [D419]
src/components/reports/ReviewGateCard.jsx:88: `事件驗證會自動併入${actionLabel}，這張卡只提供脈絡，不是前置步驟。`  [D423]
src/components/reports/WeeklyExportNarrativeCard.jsx:34: '從上方複製週報素材時，會一併附上「本週敘事」；若組合處於合規壓縮模式，也會自動補上合規備註。'  [D565]
src/components/common/AccuracyGateBlock.jsx:145: '晚一點再看'  [D566]
src/components/common/AccuracyGateBlock.jsx:207: copy.retryDisabled ? '稍後再試' : '重試'  [D569,D570]
src/components/common/StaleBadge.jsx:24: label: '待補',  [D577]
src/lib/accuracyGateUi.js:113: : '，FinMind 收盤後資料還沒完全到齊'  [D603]
src/lib/accuracyGateUi.js:495: if (['missing', '缺失', '缺少', '還在補'].includes(normalized)) return 'missing'  [—]
src/lib/dailyConfirmationStatus.js:4: const WINDOW_1_COPY = '📈 初步盤後分析完成 · 融資融券資料預計今晚 19:00-21:30 陸續補齊'  [D640]
src/lib/dailyConfirmationStatus.js:5: const WINDOW_2_COPY = '📊 估值＋籌碼已就位 · 融資融券資料預計稍晚補上（通常 19:00-21:30）'  [D641]
src/lib/dailyConfirmationStatus.js:7: const WINDOW_3_BLOCKED_COPY = '✅ 確認版已產出 · 準確性仍待補齊'  [D643]
src/lib/dailyReportComposer.js:283: const fundamentalText = firstSentence(fundamentalSource, '基本面等待營收、財報或法說資料補齊。')  [D665]
src/lib/dailyReportComposer.js:366: ? '資料已收齊 · 點下方按鈕開始分析'  [D670]
src/lib/dailyReportComposer.js:367: : '等明早 08:30 收盤後再開',  [D671]
src/lib/dailyReportComposer.js:381: hasInsight ? insight : '等明早 08:30（台北時間）資料補齊。',  [D676]
src/lib/dailyReportDiff.js:89: if (rerunReason === 'finmind-auto-confirmed') return '因 FinMind 日終資料齊全而自動補跑'  [D691]
src/lib/dailyReportHelpers.js:73: if (status === 'missing') return '資料還在補'  [D714]
src/lib/dailyReportHelpers.js:212: ? `仍有 ${pendingCount} 檔還在等 FinMind 收盤後資料`  [D720]
src/lib/dailyReportHelpers.js:213: : 'FinMind 的收盤後資料還沒到齊',  [D721]
src/lib/dailyRitualCopy.js:42: narrative: 'AI 分析已完成，等更多摘要資料補齊後會更新這段敘事。',  [D741]
src/lib/dailyRitualCopy.js:43: conclusionHeadline: 'AI 分析仍在彙整中，請稍候。',  [D742]
src/lib/dailyRitualCopy.js:44: conclusionPullquote: '等資料補齊後，再寫入可引用的總體結論。',  [D743]
src/lib/stockSignalContract.js:13: export const STOCK_SIGNAL_PENDING_LABEL = '個股判定待補'  [D767]
src/lib/stockSignalContract.js:14: export const STOCK_SIGNAL_PENDING_VERDICT = '個股判定待補（待 AI 升級補上）'  [D768]
src/lib/stockSignalContract.js:15: export const STOCK_SIGNAL_PENDING_LINE = '明天先等個股 AI 判定補齊，再做加減碼結論。'  [D769]
src/lib/stockSignalContract.js:35: export const STOCK_SIGNAL_FALLBACK_NOT_RUN = '尚未跑收盤 AI · 點重新分析後補上個股判定'  [D776]
src/lib/analyzeRequest.js:71: fallbackMessage: 'AI 分析暫時沒有完成，請稍後再試。',  [D625]
src/lib/analyzeRequest.js:73: timeoutMessage: 'AI 分析逾時，請稍後再試。',  [D627]
src/lib/analyzeRequest.js:74: quotaMessage: '模型額度暫時卡住，晚一點再試。',  [D628]
src/lib/analyzeRequest.js:211: ? 'AI 分析逾時，請稍後再試（Vercel function timeout）'  [D631]
src/lib/safeErrorMessage.js:21: fallbackMessage: '這個動作暫時沒有完成，請稍後再試。',  [D634]
src/lib/safeErrorMessage.js:23: timeoutMessage: '處理逾時，請稍後再試。',  [D636]
src/lib/safeErrorMessage.js:24: quotaMessage: '服務額度暫時卡住，晚一點再試。',  [D637]
src/hooks/useDatasetStatus.js:218: return locale === 'en' ? 'pending' : '等待更新'  [D804]
src/hooks/useDatasetStatus.js:235: if (!nextDate) return locale === 'en' ? `next batch ${time}` : `下一批 ${time}`  [D805]
src/hooks/useDatasetStatus.js:243: return locale === 'en' ? `next batch ${time}` : `下一批 ${time}`  [D806]
src/hooks/useDatasetStatus.js:251: return locale === 'en' ? `next batch ${dayPrefix} ${time}` : `下一批 ${dayPrefix} ${time}`  [D807]

$ rg -n "^\s+daily[A-Z]\w+: '" src/lib/appMessages.js
src/lib/appMessages.js:241: dailyLoadingMarketCache: '讀取收盤價快取...',  [D861]
src/lib/appMessages.js:242: dailyPreparingPromptData: '整理 FinMind 資料中（最多 12 秒）...',  [D862]
src/lib/appMessages.js:243: dailyBlindPrediction: '盲測預測中（不含今日漲跌）...',  [D863]
src/lib/appMessages.js:244: dailyAiAnalysis: 'AI 策略分析中（約15-30秒）...',  [D864]
src/lib/appMessages.js:245: dailyAiStreaming: 'AI 串流輸出中（應在 5-10 秒內看到首段）...',  [D865]
src/lib/appMessages.js:246: dailyAiPostProcess: '整理事件與策略附錄中...',  [D866]
```

詞表命中但第 3 節沒有列的：`src/lib/accuracyGateUi.js:495`。
（這些行在第 4 節「同檔但不印在本頁的列」。）

---

## 3. 逐句清單

格式：`編號 | 行 | 節點 | 標記 | 處置 | 原句`。處置「改」的新句在契約 10.4。`${…}` 是執行期帶入的值。

### `src/components/reports/AIInsightSection.jsx`（3 句，改 0）

```text
D001 | 97 | call:h | 現況 | 留 | AI 策略分析
D002 | 114 | call:h | 現況 | 留 | 收盤分析報告
D003 | 191 | call:h | 使用者動作 | 留 | 這次分析有幫助嗎？
```

### `src/components/reports/AggregateDailySummary.jsx`（10 句，改 0）

```text
D004 | 40 | default | 現況 | 留 | 組合摘要
D005 | 70 | const | 現況 | 留 | 追蹤 ${…} 檔
D006 | 71 | const | 現況 | 留 | 維持 ${…}
D007 | 72 | const | 現況 | 留 | 轉弱 ${…}
D008 | 73 | const | 現況 | 留 | 失真 ${…}
D009 | 74 | const | 現況 | 留 | 上漲 ${…}
D010 | 75 | const | 現況 | 留 | 下跌 ${…}
D011 | 76 | const | 現況 | 留 | 持平 ${…}
D012 | 145 | call:h | 現況 | 留 | 組合今日損益 ${…}${…}
D013 | 146 | call:h | 現況 | 留 | （${…} 檔今日無報價，未計入）
```

### `src/components/reports/AnalysisStageCard.jsx`（6 句，改 1）

```text
D014 | 32 | const | 承諾 | 改 | 大戶持股待更新
D015 | 32 | const | 現況 | 留 | 待確認標的
D016 | 57 | call:h | 現況 | 留 | 資料確認階段
D017 | 58 | call:h | 現況 | 留 | 既有版本
D018 | 74 | call:h | 現況 | 留（已發生的事） | 這份分析是由同日快版升級而來，已保留先前版本供追蹤。
D019 | 81 | call:h | 現況 | 留（已發生的事） | 系統在偵測到 FinMind 日終資料齊全後，已自動補跑並保留同日快版供比對。
```

### `src/components/reports/AnalyzingState.jsx`（4 句，改 1）

```text
D020 | 14 | const | 現況 | 留（元件只在 analyzing 為真時掛載） | 準備中...
D021 | 17 | const | 現況 | 留 | 步驟 ${…} / ${…}
D022 | 54 | call:h | 現況 | 留（元件只在 analyzing 為真時掛載） | 正在進行收盤分析
D023 | 127 | call:h | 承諾 | 改 | AI 正在分析持股、事件與市場變化，請稍候...
```

### `src/components/reports/AutoConfirmCard.jsx`（6 句，改 5）

```text
D024 | 22 | prop:summary | 承諾 | 改 | 正在檢查 FinMind 收盤後資料，若今天資料已齊全，系統會自動補跑資料確認版。
D025 | 29 | prop:summary | 承諾 | 改 | 剛檢查過，仍有 ${…} 檔還在等 FinMind 收盤後資料；稍後回到這頁會再自動重試。
D026 | 30 | prop:summary | 承諾 | 改 | 剛檢查過，但收盤後資料仍未完全到齊；稍後回到這頁會再自動重試。
D027 | 35 | prop:summary | 承諾 | 改 | 剛檢查過一次，為了避免重複打 API，這一版會先暫停自動重試。
D028 | 40 | prop:summary | 承諾 | 改 | 自動檢查 FinMind 日終資料時發生問題，稍後回到這頁會再重試。
D029 | 72 | call:h | 現況 | 留 | 自動資料確認
```

### `src/components/reports/ComplianceNoteCard.jsx`（1 句，改 0）

```text
D030 | 30 | call:h | 現況 | 留 | 保守模式
```

### `src/components/reports/DailyAnalysisCtas.jsx`（3 句，改 1）

```text
D031 | 43 | call:h | 現況 | 改 | AI 分析剛剛沒有完成
D032 | 80 | call:h | 現況 | 留（綁 analyzing） | 分析中...
D033 | 80 | call:h | 使用者動作 | 留 | 重新開始 AI 分析
```

### `src/components/reports/DailyArchiveTimeline.jsx`（4 句，改 0）

```text
D034 | 6 | const | 使用者動作 | 留 | 顯示 failed 紀錄
D035 | 66 | call:h | 現況 | 留 | 7 天歷史
D036 | 111 | call:h | 使用者動作 | 留 | 搜尋特定日
D037 | 172 | call:h | 使用者動作 | 留 | 已建立 ${…} 天索引，較早日期可用日曆切換。
```

### `src/components/reports/DailyEventReviewSections.jsx`（24 句，改 0）

```text
D038 | 32 | call:h | 現況 | 留 | AI 事件評估 · ${…}件
D039 | 38 | const | 現況 | 留 | 正面
D040 | 40 | const | 現況 | 留 | 負面
D041 | 42 | const | 現況 | 留 | 中性
D042 | 43 | const | 現況 | 留 | 無關
D043 | 100 | call:h | 現況 | 留 | 建議結案
D044 | 113 | call:h | 現況 | 留 | 信心度 ${…}%
D045 | 152 | call:h | 使用者動作 | 留 | 前往結案
D046 | 165 | prop:label | 現況 | 留 | 今天仍成立
D047 | 166 | prop:label | 現況 | 留 | 需要重看 / 證據還不夠
D048 | 167 | prop:label | 現況 | 留 | 今天被證偽
D049 | 178 | call:h | 現況 | 留 | AI 幫你回頭檢查
D050 | 192 | call:h | 現況 | 留 | ${…} · ${…} 條
D051 | 213 | call:h | 現況 | 留 | 未命名規則
D052 | 226 | call:h | 現況 | 留 | 信心度 ${…}%
D053 | 233 | call:h | 現況 | 留 | 上次確認 ${…}
D054 | 240 | call:h | 現況 | 留 | 目前情況 ${…}
D055 | 247 | call:h | 現況 | 留 | 建議轉為 ${…}
D056 | 257 | call:h | 現況 | 留 | 證據來源：${…}${…}
D057 | 281 | call:h | 現況 | 留 | 需要事件驗證 · ${…}件
D058 | 292 | call:h | 現況 | 留 | ${…} — 預測${…}
D059 | 292 | call:h | 現況 | 留 | 看漲
D060 | 292 | call:h | 現況 | 留 | 看跌
D061 | 315 | call:h | 使用者動作 | 留 | 查看情報脈絡
```

### `src/components/reports/DailyHero.jsx`（5 句，改 1）

```text
D062 | 20 | jsx-child | 現況 | 留 | 今日盤後
D063 | 22 | jsx-child | 承諾 | 改 | 等明早
D064 | 22 | jsx-child | 現況 | 留 | 即時摘要
D065 | 22 | jsx-child | 現況 | 留 | 今日摘要
D066 | 25 | jsx-child | 使用者動作 | 留 | 複製今日摘要
```

### `src/components/reports/DailyHitRateChart.jsx`（5 句，改 0）

```text
D067 | 21 | jsx-child | 現況 | 留 | 歷史命中率（最多 30 筆）
D068 | 28 | attr:title | 現況 | 留 | ${…} 無資料
D069 | 42 | jsx-child | 現況 | 留 | 最近
D070 | 43 | jsx-child | 現況 | 留 | 筆 · 平均
D071 | 47 | jsx-child | 現況 | 留 | ${…}%（${…}/${…} 筆可評分）
```

### `src/components/reports/DailyHitRateHistory.jsx`（12 句，改 0）

```text
D072 | 14 | const | 現況 | 留（契約 9 逐字鎖定） | 歷史命中率讀取中
D073 | 17 | const | 現況 | 留 | 歷史命中率讀取失敗，顯示已確認的歷史紀錄
D074 | 18 | const | 現況 | 留 | 歷史命中率讀取失敗，無可確認的歷史紀錄
D075 | 20 | const | 現況 | 留 | 此組合尚無歷史命中率紀錄
D076 | 22 | const | 現況 | 留 | 歷史紀錄存在，但無可確認的完整盤後紀錄
D077 | 27 | call:h | 現況 | 留 | 歷史命中率（最多 30 筆）
D078 | 45 | call:h | 現況 | 留 | 共 ${…} 筆，可評分 ${…} 筆
D079 | 46 | call:h | 現況 | 留 | 平均 ${…}
D080 | 60 | call:h | 現況 | 留 | 無法評分
D081 | 65 | call:h | 現況 | 留 | 命中數 ${…} ÷ 可評分項數 ${…}
D082 | 66 | call:h | 現況 | 留 | 摘要紀錄，無逐項核對
D083 | 74 | call:h | 現況 | 留 | 逐項核對優先；無可判定項時沿用摘要紀錄。平均為可評分紀錄原始百分比的等權平均；無法評分不補 0、不納平均。
```

### `src/components/reports/DailyHoldingActions.jsx`（1 句，改 0）

```text
D084 | 22 | jsx-child | 現況 | 留 | 每檔今日該做
```

### `src/components/reports/DailyPartialState.jsx`（82 句，改 34）

```text
D085 | 51 | const | 承諾 | 改 | AI 不藏錯。本週還在累積判斷紀錄，等湊滿一輪會把錯的那幾條原樣保留下來。
D086 | 74 | compare | — | 不適用（比對用，不顯示） | 尚無判斷文字
D087 | 75 | compare | — | 不適用（比對用，不顯示） | 待驗證
D088 | 85 | const | 現況 | 留 | AI 不藏錯。${…}
D089 | 87 | return | 承諾 | 改 | ${…}，但今天它${…} — 這條會被記入下週的進化提案。
D090 | 88 | return | 承諾 | 改 | ${…}，這條會被記入下週的進化提案。
D091 | 133 | return | 現況 | 留 | 盲測 — manual 略過
D092 | 133 | return | 現況 | 留 | 盲測 AI
D093 | 138 | return | 現況 | 留 | ✓ 已更新
D094 | 139 | return | 承諾 | 改 | ✗ 失敗 (背景重試)
D095 | 140 | return | 現況 | 改 | • 處理中
D096 | 141 | return | 現況 | 改 | • 等待中
D097 | 142 | return | 現況 | 留 | — 主分析已含
D098 | 169 | return | 現況 | 留 | 報價同步
D099 | 170 | return | 現況 | 留 | 大盤指數
D100 | 174 | return | 現況 | 留 | 主分析 AI${…}
D101 | 174 | return | 現況 | 留 | · 首字 ${…}
D102 | 178 | return | 現況 | 留 | · ${…} 批
D103 | 181 | return | 現況 | 留 | 策略大腦 fallback
D104 | 182 | return | 現況 | 留 | 本機保存 · ${…} 筆觀察
D105 | 208 | call:h | 現況 | 留 | 分析計時診斷 · ${…}
D106 | 254 | return | 現況 | 改 | 已產出
D107 | 326 | ArrayExpression | — | 不適用（比對用，不顯示） | 高
D108 | 326 | return | 現況 | 留 | 高
D109 | 327 | ArrayExpression | — | 不適用（比對用，不顯示） | 低
D110 | 327 | return | 現況 | 留 | 低
D111 | 328 | return | 現況 | 留 | 中
D112 | 341 | prop:tag | 現況 | 留 | 事件
D113 | 397 | prop:header | 現況 | 留 | ${…} 中 ${…} 錯
D114 | 401 | prop:header | 現況 | 留 | 命中 ${…}
D115 | 414 | const | 現況 | 留 | 無異常
D116 | 419 | prop:label | 現況 | 留 | 加權指數
D117 | 431 | prop:label | 現況 | 留 | 外資買賣超
D118 | 437 | prop:unit | 現況 | 留 | 億
D119 | 445 | prop:label | 現況 | 留 | 你的今日浮動
D120 | 453 | prop:label | 現況 | 留 | 你的今日異常
D121 | 454 | prop:unit | 現況 | 留 | 檔
D122 | 541 | const | 承諾 | 改 | 此功能由系統自動處理
D123 | 546 | const | 現況 | 改 | 自動確認中…
D124 | 549 | const | 現況 | 改 | 資料確認版完成後可輸出 PDF。
D125 | 551 | const | 現況 | 改 | 今日資料剛剛抓齊，${…}。
D126 | 553 | const | 現況 | 改 | 今日資料已收齊，但準確性閘門尚未通過。先處理下方重試或稍後再看。
D127 | 555 | const | 承諾 | 改 | 今日資料剛剛抓齊，AI 正自動展開分析，約 8 分鐘。
D128 | 556 | const | 現況 | 改 | 今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。
D129 | 575 | prop:title | 現況 | 改 | 資料已收齊。
D130 | 589 | call:h | 現況 | 改 | 日報已產出
D131 | 593 | call:h | 現況 | 留 | AI 分析
D132 | 594 | call:h | 現況 | 改 | 自動進行中
D133 | 594 | call:h | 現況 | 改 | 待你開始
D134 | 649 | call:h | 現況 | 留 | 本週 AI 命中 ${…}。
D135 | 651 | call:h | 現況 | 改 | 今天
D136 | 655 | call:h | 現況 | 留 | 有 ${…} 件事
D137 | 657 | call:h | 使用者動作 | 留 | 等你看。
D138 | 659 | call:h | 現況 | 留 | 本週 AI 命中 ${…}。
D139 | 666 | call:h | 使用者動作 | 留 | ${…}。先看看今天值不值得花 8 分鐘。
D140 | 667 | call:h | 現況 | 改 | ${…}。今天還沒抓到值得看的事。
D141 | 670 | call:h | 現況 | 改 | AI 正在自動拉資料 — 因為這是儀式，不是通知。先看看今天值不值得花 8 分鐘。
D142 | 671 | call:h | 承諾 | 改 | 今天還沒抓到值得看的事，AI 已在背景自動準備一輪。
D143 | 673 | call:h | 現況 | 改 | AI 不會自己跑 — 因為這是儀式，不是通知。先看看今天值不值得花 8 分鐘。
D144 | 674 | call:h | 承諾 | 改 | 今天還沒抓到值得看的事，AI 稍後再幫你掃一輪。
D145 | 683 | call:h | 承諾 | 改 | AI 已在自動確認最新資料 — 約 8 分鐘
D146 | 684 | call:h | 現況 | 改 | AI 不會自己跑 — 因為這是儀式。
D147 | 721 | call:h | 現況 | 留（綁 analyzing） | 分析中...
D148 | 721 | call:h | 使用者動作 | 留 | 開始 AI 分析 →
D149 | 732 | call:h | 使用者動作 | 留 | 看部位再決定
D150 | 742 | call:h | 現況 | 留 | 今日速覽
D151 | 780 | call:h | 現況 | 留 | 本週 AI 課責 · 5 日 · ${…}
D152 | 781 | call:h | 現況 | 留 | 不藏錯才會進化
D153 | 789 | prop:aria-label | 現況 | 留 | 本週 AI 課責
D154 | 823 | call:h | 現況 | 改 | 尚無本週課責紀錄
D155 | 837 | call:h | 現況 | 改 | 今天 AI 預備分析 · 5 件事
D156 | 874 | call:h | 現況 | 改 | 尚未產生預備分析
D157 | 880 | call:h | 現況 | 留 | 總體結論
D158 | 898 | call:h | 承諾 | 改 | 今日儀式 · 系統處理中
D159 | 900 | call:h | 現況 | 改 | 今日儀式 · 自動進行中
D160 | 901 | call:h | 現況 | 改 | 今日儀式 · 待開始
D161 | 909 | call:h | 承諾 | 改 | 系統正在自動拉取最新資料並產出分析，等一下就好
D162 | 910 | call:h | 現況 | 改 | 8 分鐘，由你決定何時開始
D163 | 943 | call:h | 使用者動作 | 留 | 稍後再看
D164 | 953 | prop:aria-label | 使用者動作 | 留 | 開始 AI 分析（行動列）
D165 | 955 | call:h | 現況 | 留（綁 analyzing） | 分析中...
D166 | 955 | call:h | 使用者動作 | 留 | 開始 AI 分析 →
```

### `src/components/reports/DailyReadyMetaDisclosure.jsx`（6 句，改 0）

```text
D167 | 24 | return | 現況 | 留（綁 analyzing） | 分析中...
D168 | 25 | return | 使用者動作 | 留（描述這個按鈕會做的事） | 重新分析並自動驗證事件
D169 | 26 | return | 使用者動作 | 留 | 跑資料確認版
D170 | 27 | return | 使用者動作 | 留 | 重新分析今日收盤
D171 | 73 | call:h | 使用者動作 | 留 | 前往${…}
D172 | 210 | call:h | 使用者動作 | 留 | 查看儀式後設
```

### `src/components/reports/DailyReadyState.jsx`（52 句，改 8）

```text
D173 | 126 | return | 現況 | 留 | 盲測 — manual 略過
D174 | 126 | return | 現況 | 留 | 盲測 AI
D175 | 131 | return | 現況 | 留 | ✓ 已更新
D176 | 132 | return | 承諾 | 改 | ✗ 失敗 (背景重試)
D177 | 133 | return | 現況 | 改 | • 處理中
D178 | 134 | return | 現況 | 改 | • 等待中
D179 | 135 | return | 現況 | 留 | — 主分析已含
D180 | 157 | return | 現況 | 留 | 報價同步
D181 | 158 | return | 現況 | 留 | 大盤指數
D182 | 162 | return | 現況 | 留 | 主分析 AI${…}
D183 | 162 | return | 現況 | 留 | · 首字 ${…}
D184 | 166 | return | 現況 | 留 | · ${…} 批
D185 | 169 | return | 現況 | 留 | 策略大腦 fallback
D186 | 170 | return | 現況 | 留 | 本機保存 · ${…} 筆觀察
D187 | 189 | jsx-child | 現況 | 留 | 分析計時診斷 · ${…}
D188 | 225 | return | 現況 | 留 | 已產出
D189 | 452 | jsx-child | 現況 | 留 | 持倉今日表現
D190 | 454 | jsx-child | 現況 | 改 | 持倉資料尚未更新
D191 | 547 | const | 現況 | 留 | 信心 ${…}%
D192 | 594 | const | 現況 | 留 | 歷史持倉快照尚未同步，暫不輸出 PDF
D193 | 596 | const | 承諾 | 改 | 等資料確認版才能輸出 PDF
D194 | 598 | const | 現況 | 留 | 準確性閘門未通過，暫不輸出 PDF
D195 | 600 | const | 現況 | 留（綁 benchmarkPending，契約 7 的 1200 ms 上限） | 正在載入大盤比較資料…
D196 | 601 | const | 使用者動作 | 留 | 輸出 ${…} 版封面 PDF
D197 | 603 | const | 現況 | 留 | 歷史持倉未同步
D198 | 605 | const | 承諾 | 改 | 輸出今日 PDF（等資料確認版）
D199 | 607 | const | 現況 | 留 | 準確性閘門未通過
D200 | 609 | const | 現況 | 留（綁 benchmarkPending，契約 7 的 1200 ms 上限） | 大盤比較載入中…
D201 | 611 | const | 現況 | 留（綁 pdfExportStatus = writing） | 輸出中…
D202 | 612 | const | 使用者動作 | 留 | 輸出今日 PDF →
D203 | 625 | attr:title | 現況 | 留 | 盤後兩步驟。
D204 | 626 | attr:lead | 使用者動作 | 留（品牌句，主詞是使用者完成儀式） | 不是即時資訊流，是每天一次的儀式。完成它，明天才看得清。
D205 | 636 | jsx-child | 現況 | 留 | 日報已產出
D206 | 638 | jsx-child | 現況 | 留（只在截圖模式 isCanonicalCaptureMode 印） | 分析中…
D207 | 638 | jsx-child | 現況 | 留（只在截圖模式 isCanonicalCaptureMode 印） | AI 拆解 + 異常檢測
D208 | 642 | jsx-child | 現況 | 留（綁 analyzing） | 分析中…
D209 | 642 | jsx-child | 現況 | 留 | AI 拆解完成
D210 | 643 | jsx-child | 現況 | 留 | AI 拆解...
D211 | 643 | jsx-child | 現況 | 留 | AI 拆解完成
D212 | 702 | jsx-child | 現況 | 留 | 未通過
D213 | 709 | jsx-child | 現況 | 留 | 準確性閘門未通過
D214 | 723 | jsx-child | 現況 | 留 | 總體結論
D215 | 723 | jsx-child | 現況 | 留 | 準確性閘門 ${…}
D216 | 723 | jsx-child | 現況 | 留 | 未通過
D217 | 764 | jsx-child | 承諾 | 改 | AI 還沒給結論 · 等資料齊全會自動補上
D218 | 776 | jsx-child | 現況 | 留 | 今日儀式 · 完成
D219 | 777 | jsx-child | 承諾 | 改 | 帶一份今日報告走，明早 08:30 再見。
D220 | 782 | jsx-child | 現況 | 留 | 封面
D221 | 783 | attr:aria-label | 使用者動作 | 留 | PDF 封面樣式
D222 | 794 | attr:title | 使用者動作 | 留 | C 版 · 書脊
D223 | 794 | attr:title | 使用者動作 | 留 | D 版 · 大字
D224 | 815 | jsx-child | 使用者動作 | 留 | 預覽報告
```

### `src/components/reports/DailyReportEvidenceSections.jsx`（19 句，改 3）

```text
D225 | 49 | const | 承諾 | 改 | 基本面資料已收錄，等待完整 AI 評論補齊。
D226 | 49 | const | 現況 | 留 | 基本面缺
D227 | 58 | prop:value | 現況 | 留 | ${…} 筆資料
D228 | 58 | prop:value | 承諾 | 改 | 等待補齊
D229 | 60 | prop:label | 現況 | 留 | 基本面
D230 | 63 | prop:label | 現況 | 留 | 事件 / 新聞
D231 | 64 | prop:value | 現況 | 留 | ${…} 件
D232 | 64 | prop:value | 承諾 | 改 | 等待補齊
D233 | 116 | call:h | 現況 | 留 | 跨組合事件
D234 | 184 | call:h | 現況 | 留 | 資料證據
D235 | 241 | call:h | 現況 | 留 | 歷史紀錄
D236 | 371 | const | 現況 | 留 | 歷史持倉快照尚未同步，暫不輸出 PDF
D237 | 373 | const | 現況 | 留（綁 benchmarkPending，契約 7 的 1200 ms 上限） | 正在載入大盤比較資料…
D238 | 375 | const | — | 不適用（沒有呼叫者傳 isQuickPdf） | 快版 PDF 會標示資料尚未完整確認
D239 | 376 | const | 使用者動作 | 留 | 在新分頁開啟收盤分析報告，可切 C/D 封面後存 PDF
D240 | 378 | const | 現況 | 留 | 歷史持倉未同步
D241 | 380 | const | 現況 | 留（綁 benchmarkPending，契約 7 的 1200 ms 上限） | 大盤比較載入中…
D242 | 382 | const | — | 不適用（沒有呼叫者傳 isQuickPdf） | 輸出快版 PDF →
D243 | 383 | const | 使用者動作 | 留 | 輸出今日 PDF →
```

### `src/components/reports/DailyReportPanel.jsx`（10 句，改 6）

```text
D244 | 82 | return | 現況 | 留（綁 analyzing） | AI 正在整理收盤資料：${…}。
D245 | 82 | return | 現況 | 留（綁 analyzing） | 準備中
D246 | 85 | return | 現況 | 改 | 今日收盤分析已完成：${…}。
D247 | 85 | return | 現況 | 改 | 今日收盤分析已完成。
D248 | 87 | return | 現況 | 改 | 今日預覽事件已更新，共 ${…} 件。
D249 | 88 | return | 承諾 | 改 | 今日資料已收齊，AI 分析會接著更新。
D250 | 89 | return | 承諾 | 改 | 收盤分析尚未開始，明早會自動更新。
D251 | 90 | return | 承諾 | 改 | 收盤分析尚未開始，明早會自動更新。
D252 | 432 | const | 現況 | 留 | 這是合規壓縮版 · 僅保留組合層級觀察 · 不顯示個股細節
D253 | 1215 | call:setResearchAuthWarning | 現況 | 留 | 需要登入後才能用
```

### `src/components/reports/DailyReportSections.jsx`（21 句，改 0）

```text
D254 | 21 | prop:label | 現況 | 留 | 全部
D255 | 22 | prop:label | 現況 | 留 | 今日異常
D256 | 23 | prop:label | 現況 | 留 | 順風
D257 | 24 | prop:label | 現況 | 留 | 逆風
D258 | 37 | return | 現況 | 留 | 不在「順風」分類
D259 | 38 | return | 現況 | 留 | 不在「逆風」分類
D260 | 39 | return | 現況 | 留 | 今天跟你預期一樣，沒有異動。
D261 | 76 | compare | — | 不適用（比對用，不顯示） | 股票
D262 | 193 | prop:title | 現況 | 留 | 持倉今日變化
D263 | 194 | prop:subtitle | 現況 | 留 | 合規壓縮模式下只保留組合層級漲跌摘要。
D264 | 212 | call:h | 現況 | 留 | 持倉今日漲跌
D265 | 217 | prop:aria-label | 使用者動作 | 留 | 持倉今日漲跌篩選
D266 | 294 | call:h | 使用者動作 | 留（契約 6 逐字鎖定） | 這個分類今天沒有異動 — 切換上方標籤看其他。
D267 | 325 | call:h | 使用者動作 | 留 | 收起另外 ${…} 檔
D268 | 326 | call:h | 現況 | 留 | 另外 ${…} 檔 · ${…}
D269 | 350 | prop:title | 現況 | 留 | 異常波動
D270 | 351 | prop:subtitle | 現況 | 留 | 個股異常已壓縮為組合層級統計。
D271 | 367 | call:h | 現況 | 留 | 異常波動 (>3%)
D272 | 403 | prop:title | 現況 | 留 | 事件連動分析
D273 | 404 | prop:subtitle | 現況 | 留 | 事件關聯已壓縮為組合層級摘要。
D274 | 427 | call:h | 現況 | 留 | 事件連動分析
```

### `src/components/reports/DailyReportStateRouter.jsx`（19 句，改 8）

```text
D275 | 39 | prop:title | 承諾 | 改 | 等資料確認版才能輸出 PDF
D276 | 41 | call:h | 承諾 | 改 | 輸出今日 PDF（等資料確認版）
D277 | 134 | call:h | 使用者動作 | 留 | 歷史命中率
D278 | 317 | prop:autoConfirmHint | 現況 | 改 | 準確性閘門待確認
D279 | 384 | prop:autoConfirmHint | 現況 | 留（綁 autoConfirmState.status = checking） | 自動確認中…
D280 | 386 | prop:autoConfirmHint | — | 不適用（triggered 會先被改成 null，這支到不了） | 已自動觸發分析
D281 | 387 | prop:autoConfirmHint | 現況 | 改 | 自動確認中…
D282 | 429 | prop:actionLabel | 現況 | 留 | 收盤分析
D283 | 493 | call:h | 現況 | 留 | 收盤分析 · 事件驗證 · 約 8 分鐘
D284 | 508 | call:h | 承諾 | 改 | 等明早 08:30。
D285 | 510 | call:h | 現況 | 改 | 資料已收齊。
D286 | 511 | call:h | 現況 | 留 | 盤後兩步驟。
D287 | 527 | call:h | 承諾 | 改 | 今天還沒收盤，現在做沒意義。明早 08:30 後再回來。
D288 | 529 | call:h | 現況 | 改 | 今日資料剛剛抓齊，但 AI 還沒分析。點下面按鈕開始，約 8 分鐘。
D289 | 530 | call:h | 使用者動作 | 留（品牌句，主詞是使用者完成儀式） | 不是即時資訊流，是每天一次的儀式。完成它，明天才看得清。
D290 | 537 | prop:generatedAtLabel | 現況 | 留 | ${…} 產出
D291 | 537 | prop:generatedAtLabel | 現況 | 留 | 已完成
D292 | 556 | call:h | 現況 | 留 | 資料狀態
D293 | 590 | prop:actionLabel | 使用者動作 | 留 | 重新分析
```

### `src/components/reports/DailyReportSummary.jsx`（19 句，改 0）

```text
D294 | 34 | call:String | 現況 | 留 | 知識庫
D295 | 34 | prop:sourceTag | 現況 | 留 | 知識庫
D296 | 62 | const | 現況 | 留 | 目標資料含本人登錄來源，家數見個股拆解
D297 | 81 | const | 現況 | 留 | 無法計算（${…} 檔今日無報價，未計入）
D298 | 84 | const | 現況 | 留 | （${…} 檔今日無報價，未計入）
D299 | 126 | call:h | 現況 | 留 | ${…} 收盤分析
D300 | 136 | call:h | 現況 | 留 | 異常 ${…}
D301 | 139 | call:h | 現況 | 留 | 待驗證 ${…}
D302 | 173 | prop:aria-label | 使用者動作 | 留 | 收起逐筆驗證明細
D303 | 173 | prop:aria-label | 使用者動作 | 留 | 展開逐筆驗證明細
D304 | 192 | call:h | 使用者動作 | 留 | 收起逐筆驗證 ↑
D305 | 192 | call:h | 使用者動作 | 留 | 展開逐筆驗證 ↓
D306 | 211 | call:h | 現況 | 留 | 引用 ${…} 個事件
D307 | 225 | call:h | 現況 | 留 | ${…} 條知識庫規則
D308 | 242 | call:h | 使用者動作 | 留 | 收起引用
D309 | 242 | call:h | 使用者動作 | 留 | 展開引用
D310 | 246 | call:h | 現況 | 留 | ${…} 筆 FinMind 數據
D311 | 273 | call:h | 現況 | 留 | 歷史資料未保留條目
D312 | 346 | call:h | 使用者動作 | 留 | 收起
```

### `src/components/reports/DailyRitualStateToggle.jsx`（3 句，改 2）

```text
D313 | 9 | prop:subtitle | 現況 | 改 | 等收盤
D314 | 10 | prop:subtitle | 承諾 | 改 | 補資料中
D315 | 11 | prop:subtitle | 現況 | 留 | 已分析
```

### `src/components/reports/DailyV3RitualSurface.jsx`（19 句，改 8）

```text
D316 | 28 | default | 現況 | 留 | 已完成
D317 | 44 | return | 現況 | 留 | ${…} / ${…} 檔
D318 | 46 | return | 承諾 | 改 | 資料收齊中
D319 | 53 | const | 現況 | 改 | 等待收盤
D320 | 53 | const | 承諾 | 改 | 明早 08:30
D321 | 54 | const | 現況 | 改 | 產生日報
D322 | 54 | const | 承諾 | 改 | 資料穩定後
D323 | 58 | const | 現況 | 改 | 資料收齊
D324 | 61 | const | 現況 | 留（綁 analyzing） | 分析中…
D325 | 61 | const | 使用者動作 | 留 | 開始分析
D326 | 62 | const | 現況 | 留 | AI 拆解 + 異常檢測
D327 | 67 | const | 現況 | 留 | 日報已產出
D328 | 70 | const | 現況 | 留（綁 analyzing） | 分析中…
D329 | 70 | const | 現況 | 留 | 分析完成
D330 | 71 | const | 現況 | 留 | AI 拆解 + 異常檢測
D331 | 103 | call:h | 現況 | 改 | ${…} · 等收盤
D332 | 104 | call:h | 承諾 | 改 | ${…} · 補資料中
D333 | 105 | call:h | 現況 | 留 | ${…} · 已分析
D334 | 191 | call:h | 現況 | 留 | 步驟 ${…}
```

### `src/components/reports/DailyWaitingState.jsx`（47 句，改 23）

```text
D335 | 25 | const | 現況 | 留 | 日
D336 | 25 | const | 現況 | 留 | 一
D337 | 25 | const | 現況 | 留 | 二
D338 | 25 | const | 現況 | 留 | 三
D339 | 25 | const | 現況 | 留 | 四
D340 | 25 | const | 現況 | 留 | 五
D341 | 25 | const | 現況 | 留 | 六
D342 | 33 | const | 承諾 | 改 | 下次儀式 · 倒數
D343 | 204 | return | 現況 | 留 | ${…}/${…} 天
D344 | 227 | prop:label | 現況 | 留 | ${…} / ${…} 中
D345 | 256 | const | 現況 | 留 | 高
D346 | 256 | const | 現況 | 留 | 中
D347 | 256 | const | 現況 | 留 | 低
D348 | 261 | prop:tag | 現況 | 留 | 事件
D349 | 407 | prop:title | 承諾 | 改 | 等明早 08:30。
D350 | 408 | prop:lead | 承諾 | 改 | 今天還沒收盤，現在做沒意義。明早 08:30 後再回來。
D351 | 418 | call:h | 承諾 | 改 | 等收盤資料
D352 | 418 | call:h | 承諾 | 改 | 14:30 後抓齊
D353 | 419 | call:h | 現況 | 留 | AI 拆解
D354 | 419 | call:h | 承諾 | 改 | 明早 08:30
D355 | 449 | call:h | 現況 | 改 | 昨天的判斷，
D356 | 455 | call:h | 承諾 | 改 | 。今天明早再驗。
D357 | 457 | call:h | 承諾 | 改 | 尚無昨日紀錄。明早再開始累積。
D358 | 463 | call:h | 承諾 | 改 | 盤還沒收，分析現在做沒意義。但你可以先看昨天 AI 對不對，再看今天盤中發生了什麼。等明早 08:30 再做判斷。
D359 | 464 | call:h | 承諾 | 改 | 盤還沒收，分析現在做沒意義。等明早 08:30 後，第一份判斷會從今天開始留下課責紀錄。
D360 | 491 | call:h | 現況 | 留 | 持倉浮動
D361 | 515 | call:h | 現況 | 留 | 5 日命中率
D362 | 546 | call:h | 現況 | 改 | 昨天 AI 判斷 · 今日盤中驗證 · ${…}
D363 | 547 | call:h | 承諾 | 改 | 明早確認後寫入課責
D364 | 555 | prop:aria-label | 現況 | 改 | 昨天 AI 判斷今日盤中驗證
D365 | 593 | call:h | 現況 | 改 | 尚無昨日紀錄
D366 | 600 | call:h | 承諾 | 改 | 今天盤中 · 3 件值得明早看的事
D367 | 619 | call:h | 承諾 | 改 | 明早 AI 將展開
D368 | 637 | prop:aria-label | — | 不適用（router 沒有傳這些 handler，這一排不會出現） | 盤中可看的其他角度
D369 | 639 | call:h | — | 不適用（router 沒有傳這些 handler，這一排不會出現） | 另外可看
D370 | 652 | call:h | — | 不適用（router 沒有傳這些 handler，這一排不會出現） | 今日觀察清單焦點 →
D371 | 663 | call:h | — | 不適用（router 沒有傳這些 handler，這一排不會出現） | 昨日回顧重看 →
D372 | 674 | call:h | — | 不適用（router 沒有傳這些 handler，這一排不會出現） | 未驗證的 AI 提及 →
D373 | 691 | prop:aria-label | 現況 | 改 | 之前完整報告
D374 | 693 | call:h | 現況 | 改 | 之前完整報告
D375 | 697 | call:h | 承諾 | 改 | 今天還在等。先看之前的完整報告。
D376 | 731 | call:h | 使用者動作 | 留 | 同時可做
D377 | 735 | call:h | 承諾 | 改 | 把今天的成交補登好，明早 AI 一次拆解
D378 | 757 | call:h | 使用者動作 | 改 | 看完整昨日分析
D379 | 767 | call:h | 承諾 | 改 | 還沒有昨天的報告，明早跑完就能看到。
D380 | 778 | call:h | 使用者動作 | 留 | 歷史命中率
D381 | 787 | call:h | 使用者動作 | 留 | 補登今日成交 →
```

### `src/components/reports/DatasetTimelineStrip.jsx`（7 句，改 1）

```text
D382 | 141 | prop:ready | 現況 | 留 | 已就緒
D383 | 142 | prop:stale | 現況 | 留 | 資料偏舊
D384 | 143 | prop:pending | 承諾 | 改 | 等待更新
D385 | 149 | prop:degraded | 現況 | 留 | 資料源卡住
D386 | 150 | prop:not-applicable | 現況 | 留 | 今日不適用
D387 | 151 | prop:unknown | 現況 | 留 | 狀態暫不可知
D388 | 152 | prop:unavailable | 現況 | 留 | 無資料
```

### `src/components/reports/DiffValue.jsx`（2 句，改 0）

```text
D389 | 22 | prop:text | 現況 | 留 | 無
D390 | 38 | call:h | 現況 | 留 | 無
```

### `src/components/reports/MorningNoteSection.jsx`（27 句，改 0）

```text
D391 | 85 | const | 現況 | 留 | 每日交易備忘
D392 | 98 | call:h | 現況 | 留 | ${…}暫時無法載入
D393 | 134 | return | 現況 | 留 | ${…}(${…}) 進場價 ${…}（${…}）
D394 | 138 | const | 現況 | 留 | 距離 ${…} ·
D395 | 139 | return | 現況 | 留 | ${…}(${…}) 接近進場價 ${…}（${…}${…}）
D396 | 172 | const | 現況 | 留 | 今日無顯著主題
D397 | 177 | const | 使用者動作 | 留 | 今天沒有需要特別留意的事件，先看持倉與觀察清單即可。
D398 | 236 | const | 使用者動作 | 留 | 看完整收盤分析
D399 | 236 | const | 使用者動作 | 留 | 看目前的收盤分析
D400 | 243 | call:dailyHandoffParts.push | 現況 | 留 | ${…} 條事件
D401 | 244 | call:dailyHandoffParts.push | 現況 | 留 | ${…} 檔持倉狀態
D402 | 245 | call:dailyHandoffParts.push | 現況 | 留 | ${…} 條觀察清單動態
D403 | 247 | const | 現況 | 留 | 完整收盤分析
D404 | 247 | const | 現況 | 留 | 目前已有的收盤分析
D405 | 249 | const | 使用者動作 | 留 | 備忘整理了 ${…}，可一鍵帶入${…}。
D406 | 250 | const | 使用者動作 | 留 | 一鍵帶入${…}。
D407 | 259 | return | 使用者動作 | 留 | 查看 ${…} 持倉相關事件${…}
D408 | 261 | return | 使用者動作 | 留 | 前往事件${…}
D409 | 291 | call:h | 現況 | 留 | 今日事件
D410 | 336 | call:h | 現況 | 留 | 投資主軸觀察點
D411 | 394 | call:h | 現況 | 留 | 持倉概況
D412 | 436 | call:h | 現況 | 留 | 距停損 ${…}
D413 | 462 | prop:aria-label | 使用者動作 | 留 | 查看 ${…} 持倉
D414 | 477 | prop:title | 現況 | 留 | 持倉概況
D415 | 481 | prop:subtitle | 現況 | 留 | 這裡只看組合，不拆個股。
D416 | 495 | call:h | 現況 | 留 | 觀察股提示
D417 | 516 | call:h | 現況 | 留 | 重大訊息
```

### `src/components/reports/ReviewGateCard.jsx`（6 句，改 3）

```text
D418 | 25 | default | 現況 | 留 | 收盤分析
D419 | 46 | call:h | 現況 | 改 | 事件自動驗證中 · ${…}件
D420 | 52 | call:h | 承諾 | 改 | 系統會用收盤價與原本預測自動驗證事件；今日收盤分析會帶入已完成驗證的事件結論與仍在觀察中的事件清單。
D421 | 53 | call:h | 現況 | 留 | 例如：${…}
D422 | 76 | call:h | 使用者動作 | 留 | 查看情報脈絡
D423 | 88 | call:h | 承諾 | 改 | 事件驗證會自動併入${…}，這張卡只提供脈絡，不是前置步驟。
```

### `src/components/reports/RitualModeCard.jsx`（5 句，改 0）

```text
D424 | 73 | call:h | 現況 | 留 | 收盤後儀式模式
D425 | 74 | call:h | 現況 | 留 | 明日動作卡
D426 | 80 | call:h | 現況 | 留 | 流程固定為：同步收盤價 -> 回看今日偏差 -> 排定明日動作，避免隔天開盤前又重新猜一次。
D427 | 90 | call:h | 現況 | 留 | 明日立即執行
D428 | 118 | call:h | 現況 | 留 | 觀察清單
```

### `src/components/reports/SameDayDiffCard.jsx`（14 句，改 0）

```text
D429 | 34 | const | 使用者動作 | 留 | 收起差異
D430 | 36 | const | 使用者動作 | 留 | 展開差異（t0 快版 vs t1 確認版）
D431 | 37 | const | 使用者動作 | 留 | 本日無差異 · 查看確認說明
D432 | 66 | call:h | 現況 | 留 | 同日版本差異
D433 | 74 | call:h | 現況 | 留 | ${…} 項更新
D434 | 74 | call:h | 現況 | 留 | 本日無差異
D435 | 79 | call:h | 現況 | 留 | 收盤快版
D436 | 79 | call:h | 現況 | 留 | 資料確認版
D437 | 127 | call:h | 現況 | 留 | 確認說明：${…}
D438 | 155 | call:h | 現況 | 留 | t0/t1 只顯示組合層級差異，不展開個股細節
D439 | 156 | call:h | 現況 | 留 | 本日 t0 與 t1 無實質差異，且只保留組合層級說明
D440 | 238 | call:h | 現況 | 留 | t0 快版
D441 | 269 | call:h | 現況 | 留 | t1 確認版
D442 | 289 | call:h | 現況 | 留 | 本日 t0 與 t1 無實質差異 · 收盤快版結論穩定
```

### `src/components/reports/SourceCompletenessBadge.jsx`（12 句，改 0）

```text
D443 | 7 | prop:partial | 現況 | 留 | 部分
D444 | 9 | prop:missing | 現況 | 留 | 缺
D445 | 12 | const | 現況 | 留 | FinMind 資料量暫滿 · 顯示備用資料
D446 | 15 | prop:DAILY_REPORT_USABLE_TIER.FULL | 現況 | 留 | 完整
D447 | 16 | prop:DAILY_REPORT_USABLE_TIER.SUMMARY | 現況 | 留 | 快版
D448 | 17 | prop:DAILY_REPORT_USABLE_TIER.DATA_ONLY | 現況 | 留 | 資料
D449 | 18 | prop:DAILY_REPORT_USABLE_TIER.UNUSABLE | 現況 | 留 | 缺
D450 | 57 | prop:label | 現況 | 留 | 層級
D451 | 57 | prop:value | 現況 | 留 | 缺
D452 | 59 | prop:label | 現況 | 留 | 基本面
D453 | 60 | prop:label | 現況 | 留 | 新聞
D454 | 61 | prop:label | 現況 | 留 | AI 評論
```

### `src/components/reports/StockBreakdownSection.jsx`（109 句，改 6）

```text
D455 | 37 | prop:label | 現況 | 留 | 全部
D456 | 38 | prop:label | 現況 | 留 | 今日異常
D457 | 39 | prop:label | 現況 | 留 | 順風
D458 | 40 | prop:label | 現況 | 留 | 逆風
D459 | 46 | const | — | 不適用（比對用，不顯示） | 異常
D460 | 47 | const | — | 不適用（比對用，不顯示） | 偏離
D461 | 48 | const | — | 不適用（比對用，不顯示） | 急漲
D462 | 49 | const | — | 不適用（比對用，不顯示） | 急跌
D463 | 50 | const | — | 不適用（比對用，不顯示） | 突破
D464 | 51 | const | — | 不適用（比對用，不顯示） | 跌破
D465 | 52 | const | — | 不適用（比對用，不顯示） | 放量
D466 | 205 | return | 現況 | 留 | 5y ${…} 分位
D467 | 226 | call:strategy.includes | — | 不適用（比對用，不顯示） | 權證
D468 | 229 | call:strategy.includes | — | 不適用（比對用，不顯示） | 指數
D469 | 280 | return | 現況 | 留 | 此股未蒐集
D470 | 280 | return | 現況 | 留 | 本期未涵蓋
D471 | 298 | return | 現況 | 留 | 目標價：過時 · 僅參考
D472 | 299 | return | 現況 | 留 | 目標價：過時 ${…} 天 · 僅參考
D473 | 301 | return | 現況 | 留 | 目標價：報告日期不明，已留作參考
D474 | 303 | return | 現況 | 留 | 目標價：此股未蒐集
D475 | 304 | return | 現況 | 留 | 目標價：本期未涵蓋
D476 | 310 | const | 現況 | 留 | 單一來源
D477 | 312 | const | 現況 | 留 | 低覆蓋均值
D478 | 313 | const | 現況 | 留 | 均目標
D479 | 319 | const | 現況 | 留 | 過時 · 僅參考
D480 | 320 | const | 現況 | 留 | 過時 ${…} 天 · 僅參考
D481 | 321 | return | 現況 | 留 | 目標價：${…} ${…}（${…}）
D482 | 329 | call:parts.push | 現況 | 留 | 現價 ${…}
D483 | 333 | call:parts.push | 現況 | 留 | ${…} 家
D484 | 336 | call:parts.push | 現況 | 留 | 已剔除 ${…} 筆離群
D485 | 338 | call:parts.push | 現況 | 留 | 目標分歧大
D486 | 355 | call:parts.push | 現況 | 留 | PER ${…}（歷史樣本不足）
D487 | 359 | call:parts.push | 現況 | 留 | PER 不適用
D488 | 361 | call:parts.push | 現況 | 留 | PER 缺 5y 資料
D489 | 370 | call:parts.push | 現況 | 留 | 殖利率 ${…}%（${…}）
D490 | 371 | call:parts.push | 現況 | 留 | 殖利率 ${…}%
D491 | 394 | const | 現況 | 留 | 外資
D492 | 395 | const | 現況 | 留 | 投信
D493 | 396 | const | 現況 | 留 | 自營
D494 | 399 | return | 現況 | 留 | ${…}連 ${…} ${…}
D495 | 399 | return | 現況 | 留 | 買
D496 | 399 | return | 現況 | 留 | 賣
D497 | 401 | return | 現況 | 留 | 法人買賣超：無連續買賣
D498 | 586 | return | 現況 | 留 | 未分類
D499 | 645 | prop:label | 現況 | 留 | 外資買超
D500 | 645 | prop:label | 現況 | 留 | 外資賣超
D501 | 646 | prop:value | 現況 | 留 | 連 ${…} ${…}
D502 | 646 | prop:value | 現況 | 留 | 買
D503 | 646 | prop:value | 現況 | 留 | 賣
D504 | 647 | prop:sub | 現況 | 留 | 三大法人
D505 | 653 | prop:label | 現況 | 留 | 外資買賣超
D506 | 654 | prop:value | 現況 | 留 | 無連續
D507 | 655 | prop:sub | 現況 | 留 | 三大法人
D508 | 661 | prop:label | 現況 | 留 | 外資買賣超
D509 | 675 | call:subParts.push | 現況 | 留 | ${…} 家
D510 | 678 | call:subParts.push | 現況 | 留 | 過時 · 僅參考
D511 | 681 | prop:label | 現況 | 留 | 法人目標
D512 | 683 | prop:sub | 現況 | 留 | 券商共識
D513 | 689 | prop:label | 現況 | 留 | 法人目標
D514 | 694 | prop:sub | 現況 | 留 | 過時 · 僅參考
D515 | 696 | prop:sub | 現況 | 留 | 目前無可核對的券商共識
D516 | 710 | prop:label | 現況 | 留 | 殖利率
D517 | 712 | prop:sub | 現況 | 留 | 估值依據
D518 | 723 | prop:sub | 現況 | 留 | 5y 樣本
D519 | 729 | prop:label | 現況 | 留 | 估值
D520 | 906 | call:text.startsWith | — | 不適用（比對用，不顯示） | 順風
D521 | 907 | call:text.startsWith | — | 不適用（比對用，不顯示） | 穩
D522 | 913 | call:text.startsWith | — | 不適用（比對用，不顯示） | 熱
D523 | 914 | call:text.startsWith | — | 不適用（比對用，不顯示） | 逆風
D524 | 915 | call:text.startsWith | — | 不適用（比對用，不顯示） | 危險
D525 | 916 | call:text.startsWith | — | 不適用（比對用，不顯示） | AI 分析失敗
D526 | 932 | return | 現況 | 改 | 順風 +${…}% · AI 還沒給結論
D527 | 933 | return | 現況 | 改 | 逆風 ${…}% · AI 還沒給結論
D528 | 934 | return | 現況 | 改 | 平盤 ${…}% · AI 還沒給結論
D529 | 970 | call:CallExpression.startsWith | — | 不適用（比對用，不顯示） | 順風
D530 | 979 | call:text.startsWith | — | 不適用（比對用，不顯示） | 逆風
D531 | 979 | call:text.startsWith | — | 不適用（比對用，不顯示） | 危險
D532 | 1095 | const | 現況 | 留 | 今日走勢 ${…}
D533 | 1096 | const | 現況 | 留 | 組合權重 ${…}
D534 | 1098 | const | 現況 | 改 | ${…} 持續驗證
D535 | 1099 | const | 現況 | 留 | 本期沒有 AI 拆解
D536 | 1139 | return | 使用者動作 | 留 | ${…} 今天先照原 thesis 檢查。
D537 | 1139 | return | 使用者動作 | 留 | 這檔
D538 | 1153 | return | 現況 | 留 | 本期沒有 AI 判定。
D539 | 1359 | call:CallExpression.startsWith | — | 不適用（比對用，不顯示） | 危險
D540 | 1522 | jsx-child | 現況 | 留 | 個股拆解
D541 | 1523 | jsx-child | 現況 | 留 | 今天真正需要看的股票
D542 | 1529 | jsx-child | 現況 | 改 | AI 還沒給結論
D543 | 1532 | attr:aria-label | 使用者動作 | 留 | 個股拆解篩選
D544 | 1554 | jsx-child | 現況 | 留 | 這份報告沒有可拆解的個股
D545 | 1563 | jsx-child | 使用者動作 | 留（契約 6 逐字鎖定） | 這個分類今天沒有異動 — 切換上方標籤看其他。
D546 | 1576 | const | 現況 | 留 | 資料狀態
D547 | 1576 | const | 現況 | 留 | AI 判斷
D548 | 1628 | jsx-child | 現況 | 留 | 今日
D549 | 1638 | jsx-child | 現況 | 留 | 權重
D550 | 1664 | jsx-child | 現況 | 留 | FinMind 本期未涵蓋（reason: ${…}）
D551 | 1671 | jsx-child | 現況 | 改 | 資料證據 · 無 AI 評論
D552 | 1681 | compare | — | 不適用（比對用，不顯示） | AI 判斷
D553 | 1742 | attr:aria-label | 現況 | 留 | 金融證據
D554 | 1755 | attr:aria-label | 現況 | 留 | 個股標籤
D555 | 1808 | jsx-child | 使用者動作 | 留 | 看其他
D556 | 1809 | jsx-child | 使用者動作 | 留 | 檔 ↓
D557 | 1818 | jsx-child | 使用者動作 | 留 | 只看前
D558 | 1819 | jsx-child | 使用者動作 | 留 | 檔 ↑
D559 | 1834 | jsx-child | 使用者動作 | 留 | 收起 ↑
D560 | 1858 | jsx-child | 現況 | 留 | 另外
D561 | 1859 | jsx-child | 現況 | 留 | 檔
D562 | 1861 | jsx-child | 現況 | 留 | 今天 跟你預期一樣，沒有異動。
D563 | 1877 | jsx-child | 使用者動作 | 留 | 展開全部 →
```

### `src/components/reports/WeeklyExportNarrativeCard.jsx`（2 句，改 1）

```text
D564 | 29 | call:h | 現況 | 留 | 週報匯出內容
D565 | 34 | call:h | 使用者動作 | 改 | 從上方複製週報素材時，會一併附上「本週敘事」；若組合處於合規壓縮模式，也會自動補上合規備註。
```

### `src/components/common/AccuracyGateBlock.jsx`（5 句，改 0）

```text
D566 | 145 | call:h | 使用者動作 | 留 | 晚一點再看
D567 | 175 | call:h | — | 不適用（本頁一律 loginAvailable: false，不會出現登入鈕） | 前往登入
D568 | 190 | call:h | — | 不適用（本頁一律 loginAvailable: false，不會出現登入鈕） | 前往登入
D569 | 207 | call:h | 使用者動作 | 留 | 稍後再試
D570 | 207 | call:h | 使用者動作 | 留 | 重試
```

### `src/components/common/AsOfLabel.jsx`（2 句，改 0）

```text
D571 | 37 | const | 現況 | 留 | ${…}截至 ${…}${…}
D572 | 47 | call:h | 現況 | 留 | ${…}暫時無法更新
```

### `src/components/common/StaleBadge.jsx`（10 句，改 0）

```text
D573 | 8 | prop:label | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 最新
D574 | 13 | prop:title | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 資料狀態良好
D575 | 16 | prop:label | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 偏舊
D576 | 21 | prop:title | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 資料需要更新
D577 | 24 | prop:label | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 待補
D578 | 28 | prop:title | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 資料缺失
D579 | 38 | prop:label | 現況 | 留 | 卡住
D580 | 43 | prop:title | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 資料源暫時卡住
D581 | 46 | prop:label | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 失敗
D582 | 51 | prop:title | — | 不適用（本頁 StaleBadge 一律傳 label 與 title 覆蓋） | 資料同步失敗
```

### `src/lib/accuracyGateUi.js`（42 句，改 4）

```text
D583 | 6 | const | 現況 | 留 | 這段分析暫時不給 · 為避免幻覺
D584 | 8 | const | — | 不適用（本頁一律 loginAvailable: false） | 需要重新登入 · 前往登入
D585 | 9 | const | 使用者動作 | 留 | 這輪分析沒有完成 · 可以重試
D586 | 20 | prop:auth-required | 現況 | 留 | 需要重新登入
D587 | 21 | prop:stale-data | 現況 | 留 | 資料不足以支持完整分析
D588 | 22 | prop:fundamentals-incomplete | 現況 | 留 | 財報 / 營收未齊
D589 | 23 | prop:insider-compliance | 現況 | 留 | 先保守看
D590 | 24 | prop:prompt-injection-detected | 現況 | 留 | 輸入安全檢查
D591 | 25 | prop:quota-exceeded | 現況 | 留 | 模型額度
D592 | 26 | prop:api-timeout | 現況 | 留 | 分析逾時
D593 | 27 | prop:schema-error | 現況 | 留 | 資料格式異常
D594 | 28 | prop:analysis-unavailable | 現況 | 留 | 分析依據不足
D595 | 34 | prop:accuracy-debrief-ignored | 現況 | 留 | AI 未引用過往誤判
D596 | 39 | prop:conviction-gate-failed | 現況 | 留 | 高信心數量超出限制
D597 | 43 | prop:daily | 現況 | 留 | 收盤分析
D598 | 48 | prop:tomorrow | 現況 | 留 | 明日行動
D599 | 49 | prop:weekly | 現況 | 留 | 週報敘事
D600 | 109 | const | 現況 | 改 | ${…} 這輪先停在收盤快版
D601 | 109 | const | 現況 | 改 | 這輪先停在收盤快版
D602 | 112 | const | 承諾 | 改 | ，還有 ${…} 檔在等 FinMind 收盤後資料
D603 | 113 | const | 承諾 | 改 | ，FinMind 收盤後資料還沒完全到齊
D604 | 117 | const | 使用者動作 | 留（只說可以重新檢查，不說資料會齊（約束 4）） | 目前暫停重試，可於 ${…} 之後重新檢查。
D605 | 119 | const | 現況 | 留 | 目前暫停重試，不重複計算這段分析。
D606 | 121 | return | 現況 | 留 | ${…}${…}。現有資料不足以支持完整結論。${…}
D607 | 136 | return | — | 不適用（本頁的閘門不傳 provider: FinMind） | 我先用 ${…} 前那份數字先撐
D608 | 137 | return | — | 不適用（本頁的閘門不傳 provider: FinMind） | 我先用前一版數字先撐
D609 | 141 | return | — | 不適用（本頁的閘門不傳 provider: FinMind） | FinMind 本輪查詢額度已用盡。本輪未取得資料。
D610 | 145 | return | — | 不適用（本頁的閘門不傳 provider: FinMind） | FinMind 本輪查詢逾時。本輪未取得資料。
D611 | 151 | return | — | 不適用（本頁的閘門不傳 provider: FinMind） | 這輪 FinMind 授權沒有跟上，${…}。這不是你需要手動登入的步驟，重試後會重新檢查資料。
D612 | 154 | return | 使用者動作 | 留（只說重試會重新檢查，不說資料會齊（約束 4）） | 這輪分析授權沒有跟上，但這不是你需要手動登入的步驟。重試後會重新檢查資料；我先不把錯誤訊息當成結論顯示。
D613 | 158 | return | — | 不適用（本頁一律 loginAvailable: false） | 這輪登入 session 沒帶到 FinMind 資料，${…}。請重新登入後再試一次。
D614 | 161 | return | — | 不適用（本頁一律 loginAvailable: false） | 這輪登入 session 沒跟上，我先沿用前一版數字。請重新登入後再試一次。
D615 | 247 | const | 現況 | 留 | 這輪資料還沒整理到可以安心下結論的程度，我先停在這裡。
D616 | 264 | const | 現況 | 留 | ${…} 這段內容
D617 | 264 | const | 現況 | 留 | 這段內容
D618 | 271 | AssignmentExpression | 現況 | 留 | ${…}先保守看，我只留狀態與風險，不把語氣往買賣建議延伸。
D619 | 279 | AssignmentExpression | 現況 | 留 | 這輪輸入混進了不該跟著走的指令片段，我先把分析停在這裡，避免把外來要求誤當成事實。
D620 | 281 | AssignmentExpression | 現況 | 留 | 這輪模型額度已達上限，現有回覆不足以支持完整結論。
D621 | 283 | AssignmentExpression | 現況 | 留 | 這輪分析還沒在可用時間內收斂，我先不拿半段內容硬湊結論。
D622 | 291 | AssignmentExpression | — | 不適用（本頁的閘門不傳 provider: FinMind） | 本輪資料查詢未完成，請參閱各筆來源與狀態。
D623 | 301 | prop:reasonLabel | 現況 | 留 | 授權沒跟上
D624 | 303 | prop:reasonLabel | — | 不適用（本頁的閘門不傳 provider: FinMind） | 查詢額度已用盡
```

### `src/lib/analyzeRequest.js`（9 句，改 0）

```text
D625 | 71 | prop:fallbackMessage | 使用者動作 | 留 | AI 分析暫時沒有完成，請稍後再試。
D626 | 72 | prop:authMessage | 使用者動作 | 留 | 需要重新登入後才能開始 AI 分析。
D627 | 73 | prop:timeoutMessage | 使用者動作 | 留 | AI 分析逾時，請稍後再試。
D628 | 74 | prop:quotaMessage | 使用者動作 | 留 | 模型額度暫時卡住，晚一點再試。
D629 | 77 | const | 現況 | 留 | AI 串流分析沒有產出文字內容
D630 | 78 | const | 現況 | 留 | AI 有回應，但沒有產出可顯示的文字內容
D631 | 211 | call:Error | 使用者動作 | 留 | AI 分析逾時，請稍後再試（Vercel function timeout）
D632 | 212 | call:Error | 現況 | 留 | AI 回應格式錯誤：${…}
D633 | 276 | call:Error | 現況 | 留 | AI 串流回應不可用
```

### `src/lib/safeErrorMessage.js`（4 句，改 0）

```text
D634 | 21 | prop:fallbackMessage | 使用者動作 | 留 | 這個動作暫時沒有完成，請稍後再試。
D635 | 22 | prop:authMessage | 使用者動作 | 留 | 需要重新登入後才能繼續。
D636 | 23 | prop:timeoutMessage | 使用者動作 | 留 | 處理逾時，請稍後再試。
D637 | 24 | prop:quotaMessage | 使用者動作 | 留 | 服務額度暫時卡住，晚一點再試。
```

### `src/lib/asOfPresentation.js`（2 句，改 0）

```text
D638 | 6 | const | 現況 | 留 | · 停在前一交易日
D639 | 18 | return | 現況 | 留 | · 資料停在 ${…} 個交易日前
```

### `src/lib/dailyConfirmationStatus.js`（4 句，改 4）

```text
D640 | 4 | const | 承諾 | 改 | 📈 初步盤後分析完成 · 融資融券資料預計今晚 19:00-21:30 陸續補齊
D641 | 5 | const | 承諾 | 改 | 📊 估值＋籌碼已就位 · 融資融券資料預計稍晚補上（通常 19:00-21:30）
D642 | 6 | const | 現況 | 改 | ✅ 今日收盤分析確認完成 · 可輸出 PDF 或存檔備查
D643 | 7 | const | 承諾 | 改 | ✅ 確認版已產出 · 準確性仍待補齊
```

### `src/lib/dailyPartialSurfaceData.js`（6 句，改 0）

```text
D644 | 51 | ArrayExpression | — | 不適用（比對用，不顯示） | 高
D645 | 51 | return | 現況 | 留 | 高
D646 | 52 | ArrayExpression | — | 不適用（比對用，不顯示） | 低
D647 | 52 | return | 現況 | 留 | 低
D648 | 53 | return | 現況 | 留 | 中
D649 | 192 | const | 現況 | 留 | 事件
```

### `src/lib/dailyPrintPayload.js`（7 句，改 0）

```text
D650 | 1225 | return | 現況 | 留 | 今日報告未滿足列印條件（缺 AI 分析或資料未確認），無法輸出 PDF。
D651 | 1228 | return | 使用者動作 | 留 | 瀏覽器禁用本機儲存（無痕模式或設定）。請改用一般視窗後再試。
D652 | 1231 | return | 使用者動作 | 留 | 瀏覽器儲存空間已滿，已嘗試清理舊資料但仍寫不進。請手動清除瀏覽器資料後重試。
D653 | 1238 | return | 使用者動作 | 留 | 今日報告體積超過瀏覽器列印傳遞上限。請改用「預覽報告」直接在頁面內檢視，或先清理瀏覽器中舊的列印分頁再重試。
D654 | 1241 | return | 使用者動作 | 留 | 瀏覽器儲存寫入失敗（可能權限被擋）。請重新整理或改用一般視窗後重試。
D655 | 1244 | return | 使用者動作 | 留 | 歷史持倉快照尚未同步，暫不輸出 PDF。請切回今日報告再試。
D656 | 1246 | return | 使用者動作 | 留 | 瀏覽器儲存空間暫時不可用，無法傳今日資料給列印頁。請按一次後重試。
```

### `src/lib/dailyReportComposer.js`（31 句，改 6）

```text
D657 | 62 | default | 現況 | 改 | 今日資料整理中，先維持既有計畫。
D658 | 80 | default | 現況 | 改 | 今日資料整理中，先維持既有計畫。
D659 | 98 | return | 現況 | 留 | 減碼分批
D660 | 99 | return | 現況 | 留 | 減碼或停損
D661 | 100 | return | 現況 | 留 | 續抱
D662 | 237 | call:firstSentence | 使用者動作 | 留 | 今日收盤摘要已完成，先按既有計畫檢查。
D663 | 270 | call:firstSentence | 使用者動作 | 留 | 今天事件面先看已驗證催化是否延續。
D664 | 277 | call:firstSentence | 使用者動作 | 留 | 風險面先看集中度、回撤與未確認事件。
D665 | 283 | call:firstSentence | 承諾 | 改 | 基本面等待營收、財報或法說資料補齊。
D666 | 327 | call:firstSentence | 使用者動作 | 留 | 今日漲跌 ${…}%，先照原計畫檢查。
D667 | 328 | call:firstSentence | 使用者動作 | 留 | 今日漲跌 NA，先照原計畫檢查。
D668 | 338 | const | 現況 | 留 | 命中率：${…}
D669 | 340 | return | 現況 | 留 | 無資料
D670 | 366 | prop:text | 現況 | 改 | 資料已收齊 · 點下方按鈕開始分析
D671 | 367 | prop:text | 承諾 | 改 | 等明早 08:30 收盤後再開
D672 | 372 | prop:title | 現況 | 留 | 基本面
D673 | 373 | prop:title | 現況 | 留 | 事件
D674 | 374 | prop:title | 現況 | 留 | 風險
D675 | 380 | prop:copyText | 現況 | 留 | 收盤摘要 ${…}
D676 | 381 | prop:copyText | 承諾 | 改 | 等明早 08:30（台北時間）資料補齊。
D677 | 382 | prop:copyText | 現況 | 留 | 基本面：${…}
D678 | 383 | prop:copyText | 現況 | 留 | 事件：${…}
D679 | 384 | prop:copyText | 現況 | 留 | 風險：${…}
D680 | 385 | prop:copyText | 現況 | 留 | 每檔今日該做： ${…}
D681 | 398 | const | 現況 | 留 | 部分紀錄未完成或屬診斷資料，未列入命中率
D682 | 399 | const | 現況 | 留 | 部分紀錄來源日無法確認，未列入命中率
D683 | 400 | const | 現況 | 留 | 部分紀錄盤後資格無法確認，未列入命中率
D684 | 448 | const | 現況 | 留 | 初步
D685 | 450 | const | 現況 | 留 | 已確認
D686 | 451 | const | 現況 | 留 | 歷史紀錄
D687 | 454 | const | 現況 | 留 | ${…} · 盤後數值完整，AI 分析失敗
```

### `src/lib/dailyReportDiff.js`（19 句，改 0）

```text
D688 | 71 | return | 現況 | 留 | 未知版本
D689 | 72 | const | 現況 | 留 | 既有版本
D690 | 88 | return | 現況 | 留（已發生的事） | 因收盤後資料確認而補跑
D691 | 89 | return | 現況 | 留（已發生的事） | 因 FinMind 日終資料齊全而自動補跑
D692 | 90 | return | 現況 | 留 | 因同日手動重新分析而更新
D693 | 91 | return | 現況 | 留 | 因同日版本升級而重新比對
D694 | 211 | prop:label | 現況 | 留 | AI 總結
D695 | 212 | prop:previous | 現況 | 留 | 無
D696 | 213 | prop:current | 現況 | 留 | 無
D697 | 225 | prop:label | 現況 | 留 | FinMind 數據筆數
D698 | 235 | prop:label | 現況 | 留 | 待確認標的
D699 | 236 | prop:previous | 現況 | 留 | 無
D700 | 237 | prop:current | 現況 | 留 | 無
D701 | 243 | const | 現況 | 留 | 待驗證事件
D702 | 244 | const | 現況 | 留 | 異常提醒
D703 | 245 | const | 現況 | 留 | 事件判讀
D704 | 285 | prop:label | 現況 | 留 | 今日損益
D705 | 294 | const | 現況 | 留 | 同日已從 ${…} 升級到 ${…}，共有 ${…} 項可感知更新。
D706 | 295 | const | 現況 | 留 | 同日已從 ${…} 升級到 ${…}，但目前沒有偵測到實質差異。
```

### `src/lib/dailyReportHelpers.js`（16 句，改 5）

```text
D707 | 59 | return | 現況 | 留 | 資料還算新
D708 | 60 | return | 現況 | 留 | 資料有點舊
D709 | 61 | return | 現況 | 留 | 資料太久沒更新
D710 | 62 | return | 現況 | 留 | 資料還不夠
D711 | 70 | return | 現況 | 留 | 資料正常
D712 | 71 | return | 現況 | 留 | 資料有點舊
D713 | 72 | return | 現況 | 留 | 資料需更新
D714 | 73 | return | 承諾 | 改 | 資料還在補
D715 | 74 | return | 現況 | 留 | 同步失敗
D716 | 108 | return | 使用者動作 | 留 | 資料已保留，可以重新開始分析。
D717 | 195 | const | 現況 | 留 | 已用 FinMind ${…} 的收盤後資料確認
D718 | 196 | const | 現況 | 留 | 已用 FinMind 的收盤後資料確認
D719 | 203 | prop:summary | 現況 | 改 | ${…}（大戶持股沿用前次資料）
D720 | 212 | prop:summary | 承諾 | 改 | 仍有 ${…} 檔還在等 FinMind 收盤後資料
D721 | 213 | prop:summary | 承諾 | 改 | FinMind 的收盤後資料還沒到齊
D722 | 219 | prop:summary | 現況 | 改 | 這是較早版本的分析，當時還沒有補做資料確認
```

### `src/lib/dailyReportVisibility.js`（11 句，改 0）

```text
D723 | 17 | prop:aliases | — | 不適用（比對用，不顯示） | 台積電
D724 | 17 | prop:replacement | 現況 | 留 | 上游權值股
D725 | 18 | prop:aliases | — | 不適用（比對用，不顯示） | 鴻海
D726 | 18 | prop:replacement | 現況 | 留 | 非持倉標的
D727 | 19 | prop:aliases | — | 不適用（比對用，不顯示） | 聯發科
D728 | 19 | prop:replacement | 現況 | 留 | 非持倉標的
D729 | 20 | prop:aliases | — | 不適用（比對用，不顯示） | 中信金
D730 | 20 | prop:replacement | 現況 | 留 | 非持倉標的
D731 | 21 | prop:aliases | — | 不適用（比對用，不顯示） | 國泰金
D732 | 21 | prop:replacement | 現況 | 留 | 非持倉標的
D733 | 57 | const | 現況 | 留 | 非持倉標的
```

### `src/lib/dailyRitualCopy.js`（15 句，改 8）

```text
D734 | 15 | const | 現況 | 留 | 收盤分析 · 每日儀式 · 約 8 分鐘
D735 | 18 | const | 現況 | 留 | 每天一次的儀式，比一天看十次的 feed 更接近真相。
D736 | 28 | prop:action | 現況 | 留 | 先別動
D737 | 29 | prop:action | 現況 | 留 | 半套
D738 | 30 | prop:action | 現況 | 留 | 齊了
D739 | 34 | const | 現況 | 改 | 資料齊了，剩下的是你的 8 分鐘。
D740 | 37 | const | 現況 | 留 | 僅預覽
D741 | 42 | prop:narrative | 承諾 | 改 | AI 分析已完成，等更多摘要資料補齊後會更新這段敘事。
D742 | 43 | prop:conclusionHeadline | 承諾 | 改 | AI 分析仍在彙整中，請稍候。
D743 | 44 | prop:conclusionPullquote | 承諾 | 改 | 等資料補齊後，再寫入可引用的總體結論。
D744 | 50 | prop:judgment | 現況 | 留 | 尚無判斷文字
D745 | 52 | prop:outcomeWaiting | 承諾 | 改 | 待今日收盤驗證
D746 | 54 | prop:resultPartial | 現況 | 改 | 待驗證
D747 | 55 | prop:emptyWaiting | 現況 | 改 | 尚無昨日紀錄
D748 | 56 | prop:emptyPartial | 現況 | 改 | 尚無本週課責紀錄
```

### `src/lib/morningNoteBuilder.js`（5 句，改 0）

```text
D749 | 34 | return | 現況 | 留 | 每日交易備忘
D750 | 39 | return | 現況 | 留 | 每日交易備忘 — 截至 ${…}
D751 | 40 | return | 現況 | 留 | 每日交易備忘 — ${…}
D752 | 43 | return | 現況 | 留 | 每日交易備忘 — ${…}
D753 | 43 | return | 現況 | 留 | 每日交易備忘
```

### `src/lib/navigationTabs.js`（1 句，改 0）

```text
D754 | 1 | const | 現況 | 留 | 籌碼
```

### `src/lib/reportUtils.js`（7 句，改 0）

```text
D755 | 75 | prop:label | 現況 | 留 | 收盤後儀式模式
D756 | 93 | prop:title | 現況 | 留 | 明日動作卡
D757 | 139 | call:trimReportText | 現況 | 留 | 知識庫
D758 | 139 | prop:sourceTag | 現況 | 留 | 知識庫
D759 | 384 | prop:analysisStageLabel | 現況 | 留 | 資料確認版
D760 | 386 | prop:analysisStageLabel | 現況 | 留 | 收盤快版
D761 | 387 | prop:analysisStageLabel | 現況 | 留 | 既有版本
```

### `src/lib/stockSignalContract.js`（16 句，改 6）

```text
D762 | 6 | const | 現況 | 留 | 順風 · 加碼有理
D763 | 7 | const | 現況 | 留 | 穩 · 按計畫檢查
D764 | 8 | const | 現況 | 留 | 熱 · 不建議追價
D765 | 9 | const | 現況 | 留 | 逆風 · 留意停損
D766 | 10 | const | 現況 | 留 | 危險 · 建議停損
D767 | 13 | const | 承諾 | 改 | 個股判定待補
D768 | 14 | const | 承諾 | 改 | 個股判定待補（待 AI 升級補上）
D769 | 15 | const | 承諾 | 改 | 明天先等個股 AI 判定補齊，再做加減碼結論。
D770 | 16 | const | 使用者動作 | 留（契約 2 指名「點重試」） | AI 分析失敗 · 點重試
D771 | 17 | const | 使用者動作 | 改 | AI 個股分析失敗，請點重試重新產出這批判定。
D772 | 31 | const | 承諾 | 改 | AI 分析逾時，個股判定尚未產出 · 可在面板重試
D773 | 32 | const | 現況 | 留 | AI 已產出總結，但個股結構化判定缺漏
D774 | 33 | const | 使用者動作 | 留（契約 2 指名「點重試」） | AI 分析失敗 · 點重試
D775 | 34 | const | 現況 | 留 | 個股結構化判定未啟用
D776 | 35 | const | 承諾 | 改 | 尚未跑收盤 AI · 點重新分析後補上個股判定
D777 | 36 | const | 現況 | 留 | 暫無高信心結論，按計畫檢查。
```

### `src/lib/targetEligibility.js`（1 句，改 0）

```text
D778 | 284 | return | 現況 | 留 | 含本人登錄 ${…} 家
```

### `src/lib/brainRuntime.js`（2 句，改 1）

```text
D779 | 1739 | prop:reason | 承諾 | 改 | 今日分析未明確覆蓋此舊規則，先標記為待更新，避免在缺乏驗證時被當成仍然有效。
D780 | 1818 | prop:reason | 現況 | 留 | 台股 hard gate：${…}
```

### `src/lib/dailyAnalysisRuntime.js`（4 句，改 0）

```text
D781 | 3090 | prop:title | 現況 | 留 | 明日動作卡
D782 | 3121 | call:trimReportText | 現況 | 留 | 知識庫
D783 | 3121 | prop:sourceTag | 現況 | 留 | 知識庫
D784 | 3183 | default | 現況 | 留 | 收盤快版
```

### `src/lib/viewModeContract.js`（2 句，改 0）

```text
D785 | 117 | return | 現況 | 留 | ${…} 目前是合規壓縮檢視 · ${…}
D786 | 117 | return | 現況 | 留 | 這組
```

### `src/lib/insiderCopy.js`（1 句，改 0）

```text
D787 | 3 | prop:B | 現況 | 留 | 此檔為管理階層相關部位，以下內容以資訊整理與風險提示為主。
```

### `src/lib/watchlistReference.js`（6 句，改 0）

```text
D788 | 3 | const | 現況 | 留 | 報價未取得
D789 | 11 | prop:market | 現況 | 留 | 收盤價
D790 | 12 | prop:manual | 現況 | 留 | 手動參考價
D791 | 84 | const | 現況 | 留 | 日期未記錄
D792 | 89 | return | 現況 | 留 | ${…}${…}（截至 ${…}）
D793 | 92 | return | 現況 | 留 | ${…}${…}（截至 ${…}，偏舊）
```

### `src/hooks/useDatasetStatus.js`（14 句，改 3）

```text
D794 | 181 | return | — | 不適用（目前沒有任何元件呼叫） | 狀態暫不可知
D795 | 187 | return | — | 不適用（目前沒有任何元件呼叫） | 無資料
D796 | 188 | return | — | 不適用（目前沒有任何元件呼叫） | 狀態暫不可知
D797 | 190 | return | — | 不適用（目前沒有任何元件呼叫） | 狀態暫不可知
D798 | 199 | return | — | 不適用（目前沒有任何元件呼叫） | 卡住
D799 | 206 | return | — | 不適用（目前沒有任何元件呼叫） | 已就緒
D800 | 209 | return | — | 不適用（目前沒有任何元件呼叫） | ${…} 分鐘前更新
D801 | 211 | return | — | 不適用（目前沒有任何元件呼叫） | ${…} 小時前更新
D802 | 213 | return | — | 不適用（目前沒有任何元件呼叫） | ${…} 天前更新
D803 | 216 | return | — | 不適用（目前沒有任何元件呼叫） | 今日不適用
D804 | 218 | return | — | 不適用（目前沒有任何元件呼叫） | 等待更新
D805 | 235 | return | 承諾 | 改 | 下一批 ${…}
D806 | 243 | return | 承諾 | 改 | 下一批 ${…}
D807 | 251 | return | 承諾 | 改 | 下一批 ${…} ${…}
```

### `src/hooks/useDailyAnalysisWorkflow.js`（53 句，改 0）

```text
D808 | 246 | call:Error | 現況 | 留 | AI 串流分析失敗
D809 | 405 | prop:label | 現況 | 留 | 收盤後儀式模式
D810 | 408 | prop:checklist | 現況 | 留 | 同步收盤價
D811 | 408 | prop:checklist | 現況 | 留 | 回看今日偏差
D812 | 408 | prop:checklist | 現況 | 留 | 排定明日動作
D813 | 412 | default | — | 不適用（prompt 或內部值，不顯示） | 無漲跌資料
D814 | 844 | call:console.warn | — | 不適用（console，不顯示） | 大盤指數取得失敗（不影響分析）:
D815 | 886 | const | 現況 | 留 | 收盤快版
D816 | 931 | call:setAnalyzeStepForRun | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 整理 FinMind 資料中（FinMind ${…}/${…}）...
D817 | 979 | call:console.warn | — | 不適用（console，不顯示） | 收盤分析 FinMind prompt hydration 超過時間預算，先產出收盤快版。
D818 | 992 | call:console.warn | — | 不適用（console，不顯示） | 收盤分析 FinMind prompt hydration 失敗（改用既有 dossier）:
D819 | 1054 | return | 現況 | 留 | 資料確認版
D820 | 1054 | return | 現況 | 留 | 收盤快版
D821 | 1236 | prop:text | — | 不適用（prompt 或內部值，不顯示） | 目前沒有持股 dossier。
D822 | 1272 | const | — | 不適用（prompt 或內部值，不顯示） | 看漲
D823 | 1272 | const | — | 不適用（prompt 或內部值，不顯示） | 看跌
D824 | 1272 | const | — | 不適用（prompt 或內部值，不顯示） | 中性
D825 | 1273 | const | — | 不適用（prompt 或內部值，不顯示） | （知識引擎）
D826 | 1275 | return | — | 不適用（prompt 或內部值，不顯示） | [eventId:${…}] [${…}] ${…} — 預測:${…}${…} ${…} — 狀態:${…}
D827 | 1275 | return | — | 不適用（prompt 或內部值，不顯示） | 因為:${…}
D828 | 1280 | const | — | 不適用（prompt 或內部值，不顯示） | 看漲
D829 | 1282 | const | — | 不適用（prompt 或內部值，不顯示） | 看跌
D830 | 1284 | const | — | 不適用（prompt 或內部值，不顯示） | 持平
D831 | 1286 | return | — | 不適用（prompt 或內部值，不顯示） | [auto] [${…}] ${…} — 來源:${…} ${…}
D832 | 1286 | return | — | 不適用（prompt 或內部值，不顯示） | — 知識引擎預測:${…}
D833 | 1298 | const | — | 不適用（prompt 或內部值，不顯示） | 無
D834 | 1304 | const | — | 不適用（prompt 或內部值，不顯示） | 跨組合教練教訓： ${…}
D835 | 1318 | const | — | 不適用（prompt 或內部值，不顯示） | ══ 策略大腦（累積知識庫）══ ${…}🤖 核心規則（AI/系統整理，confidence ≥ 0.5）： ${…} 🧪 候選規則（需持續驗證，confidence ≥ 0.5）： ${…} 📋 決策檢查表： ${…} ⚠️ 今日任務不是盲目沿用規則，而是先驗證這些規則今天是否仍成立；只有當現有規則無法解釋今日表現時，才新增少量候選規則。 ⚠️ 注意：AI 建議規則可能存在確認偏差，不要因為「策略大腦這樣說」就不加質疑地套用。 ⚠️ 驗證規則時，要盡量對照過往台股相似案例；若結果失準，需分清楚是規則失準，還是個股 / 流動性 / 市場節奏差異。 歷史教訓： ${…} 勝率統計：${…} 常犯錯誤：${…} ${…} ══════════════════════════
D836 | 1322 | const | — | 不適用（prompt 或內部值，不顯示） | ✅ 已驗證規則（用戶確認）： ${…}
D837 | 1346 | const | — | 不適用（prompt 或內部值，不顯示） | 尚無
D838 | 1347 | const | — | 不適用（prompt 或內部值，不顯示） | 尚無
D839 | 1362 | const | — | 不適用（prompt 或內部值，不顯示） | 反轉追蹤持股： ${…}
D840 | 1369 | return | — | 不適用（prompt 或內部值，不顯示） | ${…}(${…}) ${…} | 反轉條件：${…} | 停損：${…}
D841 | 1369 | return | — | 不適用（prompt 或內部值，不顯示） | 未設定
D842 | 1403 | const | — | 不適用（prompt 或內部值，不顯示） | 目前沒有持股 dossier。
D843 | 1435 | call:console.warn | — | 不適用（console，不顯示） | 盲測預測失敗（不影響主分析）:
D844 | 1639 | const | — | 不適用（prompt 或內部值，不顯示） | 框架 ${…}${…}
D845 | 1641 | const | — | 不適用（prompt 或內部值，不顯示） | 人格 ${…}
D846 | 1655 | call:setAnalyzeStepForRun | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 個股 STOCK_SIGNALS 並行分析中（${…} 檔 / concurrency 2）
D847 | 1696 | default | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 補跑個股 STOCK_SIGNALS
D848 | 1731 | call:setAnalyzeStepForRun | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | ${…}（${…} 檔 / ${…} 批並行）
D849 | 1784 | call:setAnalyzeStepForRun | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | ${…}（Batch ${…}/${…} · ${…} 檔）
D850 | 1944 | call:console.warn | — | 不適用（console，不顯示） | 收盤分析串流失敗，改走非串流 fallback:
D851 | 1945 | call:setAnalyzeStepForRun | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | AI 串流失敗，切換一般模式重試...
D852 | 2047 | return | 現況 | 留 | **${…} ${…}**（${…}，${…}） - 判定：${…}（分數 ${…}） - 依據：${…}
D853 | 2047 | return | 現況 | 留 | 回測準確度 ${…}%
D854 | 2047 | return | 現況 | 留 | 無回測資料
D855 | 2049 | return | 現況 | 留 | 無特殊訊號
D856 | 2053 | return | 現況 | 留 | ${…} --- ## 📊 量化快掃（高可信度持股，不經 AI） ${…}
D857 | 2069 | prop:stepPrefix | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 主分析逾時，補跑個股 STOCK_SIGNALS
D858 | 2072 | call:console.warn | — | 不適用（console，不顯示） | 主分析失敗後補跑 STOCK_SIGNALS 也失敗:
D859 | 2249 | call:emitSaved | 現況 | 留 | ❌ 分析失敗
D860 | 2265 | call:setAnalyzeStepForRun | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 策略大腦進化中（fallback）...
```

### `src/lib/appMessages.js`（6 句，改 3）

```text
D861 | 241 | prop:dailyLoadingMarketCache | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 讀取收盤價快取...
D862 | 242 | prop:dailyPreparingPromptData | 承諾 | 改 | 整理 FinMind 資料中（最多 12 秒）...
D863 | 243 | prop:dailyBlindPrediction | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 盲測預測中（不含今日漲跌）...
D864 | 244 | prop:dailyAiAnalysis | 承諾 | 改 | AI 策略分析中（約15-30秒）...
D865 | 245 | prop:dailyAiStreaming | 承諾 | 改 | AI 串流輸出中（應在 5-10 秒內看到首段）...
D866 | 246 | prop:dailyAiPostProcess | 現況 | 留（analyzeStep，只在 analyzing 為真時顯示） | 整理事件與策略附錄中...
```

### 沒有中文的可見字

```text
src/components/reports/DailyReportEvidenceSections.jsx:57	prop:label	FinMind
src/components/reports/DailyReportStateRouter.jsx:560	prop:title	daily panel freshness
src/components/reports/DailyRitualStateToggle.jsx:30	prop:aria-label	Daily demo state
src/components/reports/SourceCompletenessBadge.jsx:58	prop:label	FinMind
src/components/reports/StockBreakdownSection.jsx:721	prop:label	PER
src/lib/dailyRitualCopy.js:28-30	prop:english	WAITING / PARTIAL / READY（經 buildRitualStatusStamp 印在狀態列）
```

全部是名稱或狀態代號，標記＝現況，處置＝留。

---

## 4. 掃到但不列入的模組

- 資料源欄位與資料集名稱：`api/_lib/twse-market-data.js`(56)、`src/lib/dataAdapters/finmindDatasetRegistry.js`(20)、`src/lib/dataAdapters/twseRiskAdapter.js`(21)、`src/lib/finmindHistory.js`(21)。
- `common/index.js` 的其他匯出；`src/components/reports` 沒有使用：`src/components/common/DataError.jsx`(3)、`src/components/common/DataSourceBadge.jsx`(6)、`src/components/common/Dialogs.jsx`(7)、`src/components/common/OperatingContextCard.jsx`(23)、`src/lib/copyTokens.js`(24)、`src/lib/dataError.js`(11)。
- AI prompt、知識規則或 dossier 文字；不由本頁元件直接印出：`src/constants.js`(18)、`src/lib/accuracyGate.js`(3)、`src/lib/analysisFramework.js`(122)、`src/lib/dossierUtils.js`(126)、`src/lib/holdingDetailDossier.js`(27)、`src/lib/knowledgeBase.js`(51)、`src/lib/tradeAiResponse.js`(7)、`src/lib/tradeParseUtils.js`(24)。
- 殼層狀態或其他頁使用：`src/hooks/useAppShellUiState.js`(2)、`src/hooks/usePortfolioReadingsRuntime.js`(1)、`src/lib/datetime.js`(6)、`src/lib/staleBadge.js`(8)。
- 放進列印 payload 的免責句，印在列印頁：`src/lib/dailyReportSurfaceSelection.js`(1)。
- 估值／看板／列印揭露字，本頁元件不印（列印揭露歸契約 7）：`src/lib/dashboardMetricMeaning.js`(20)、`src/lib/holdingDisplayMetrics.js`(4)、`src/lib/holdingsPriceIndexDisclosures.js`(4)、`src/lib/valuationEngine.js`(13)。
- 型別、分類、組合名稱或其他頁的交易訊息：`src/lib/eventTypeMeta.js`(28)、`src/lib/holdings.js`(24)、`src/lib/instrumentTypes.js`(15)、`src/lib/portfolioDisplay.js`(14)、`src/lib/portfolioUtils.js`(12)、`src/lib/targetReportMerge.js`(11)、`src/lib/watchlistUtils.js`(6)。
- 寫進事件紀錄的文字，在事件頁顯示：`src/lib/eventUtils.js`(11)、`src/lib/events.js`(9)。
- 種子資料（事件、持股名稱），不是頁面文案：`src/seedData.js`(276)、`src/seedDataEvents.js`(58)、`src/seedDataDemoinsider.js`(37)。

同檔但不印在本頁的列（首頁、研究、列印 payload、比對用或 prompt）：`src/lib/accuracyGateUi.js`(22)、`src/lib/dailyPrintPayload.js`(16)、`src/lib/morningNoteBuilder.js`(24)、`src/lib/navigationTabs.js`(9)、`src/lib/reportUtils.js`(3)、`src/lib/stockSignalContract.js`(52)、`src/lib/targetEligibility.js`(9)、`src/lib/brainRuntime.js`(134)、`src/lib/dailyAnalysisRuntime.js`(183)、`src/lib/viewModeContract.js`(2)、`src/lib/insiderCopy.js`(2)、`src/lib/appMessages.js`(130)。

殼層共用、不屬本頁：`ErrorBoundary.jsx`（錯誤卡）、`AppPanels.jsx` 的 loading 骨架（`aria-label`＝「每日分析面板 loading」）、Header、導覽列。

---

## 5. 相鄰面（有承諾句，但不是本頁，另開任務）

```text
$ rg -n "等資料齊全後再輸出|由 AI 補上|等明早 08:30 再看" public
public/daily-print-render.js:22:  var BLANK_COPY = '今日分析未完成 · 請從持倉看板重新進入 PDF 輸出流程，等資料齊全後再輸出'
public/daily-print-render.js:596:          '。完整版會在「資料確認版」階段由 AI 補上。'
public/daily-print-render.js:598:        editorEl.textContent = '今天沒有顯著的個股異動可反思；先把資料對齊，等明早 08:30 再看。'
public/daily-report-print.html:1276:    document.body.innerHTML = '<div class="daily-print-blank">今日分析未完成 · 請從持倉看板重新進入 PDF 輸出流程，等資料齊全後再輸出</div>';
```

列印頁是另一個頁面（`public/daily-report-print.html`），gate 也不掃 `public/`。本契約不改它；契約 7／8 的列印條款照舊。

---

## 6. 釘住舊句的測試（第二支要一起改）

以每句最長的固定片段（加上測試常用的較短片段）對 `tests/` 做逐字搜尋得到；不相干的檔列在「不要改」。

- `tests/components/AnalysisStageCard.test.jsx`：10、25-27、42、59、61。
- `tests/components/AppPanels.contexts.test.jsx`：889、1056、1521。
- `tests/components/DailyPartialState.test.jsx`：95、123、135、146、152-155、162、168、347、349、377-378、412、425。
- `tests/components/DailyReadyState.test.jsx`：232、239、245、254、263、413、526、647、830、844、858-859、900-902。
- `tests/components/DailyReportPanel.test.jsx`：280。
- `tests/components/DailyReportStateRouter.routeShellPolicy.test.jsx`：179-180、211。
- `tests/components/DailyRitual3StateFuzz.test.jsx`：308。
- `tests/components/DailyRitualCommon.test.jsx`：18、20、73-74、79-80、104-105。
- `tests/components/DailyWaitingState.test.jsx`：109、377、383、403、405、411、425、450、455、483、498。
- `tests/components/StockBreakdownSection.test.jsx`：158、164、201、411、425、451、492-493、495、511、560、575、590、1022-1023、1031-1032、1037-1043。
- `tests/components/accessibilitySmoke.test.jsx`：40。
- `tests/components/dailyPdfExportButton.test.jsx`：191。
- `tests/components/dailyRitual.test.jsx`：162、337、747、779、848-849、892、899、901、904、906、908、1167。
- `tests/components/dailyV3RitualSurface.test.jsx`：32、61、63、67、71、86、95。
- `tests/components/reports/dailyStateActionRowContract.test.jsx`：29。
- `tests/e2e/accuracyGate.spec.mjs`：187、191。
- `tests/e2e/dailyLiveRegion.spec.mjs`：317、320、330、338、350-351、387、407。
- `tests/e2e/dailyStateMachine.spec.mjs`：58、71。
- `tests/e2e/r30a-claude-qa.spec.mjs`：57。
- `tests/fixtures/dailyReports.js`：61。
- `tests/hooks/useDailyAnalysisWorkflow.test.jsx`：2432。
- `tests/hooks/useDatasetStatus.test.jsx`：268、284。
- `tests/lib/accountabilityRow.test.js`：92。
- `tests/lib/dailyConfirmationStatus.test.js`：4-7、56、68。
- `tests/lib/dailyReportComposer.state.test.js`：40、49。
- `tests/lib/dailyReportComposer.test.js`：556。
- `tests/lib/dailyReportHelpers.buildDailyStageMeta.test.js`：31。
- `tests/visual/screenshot-parity/fixtures.mjs`：465、471、717、734。
- 基準圖：`tests/visual/canonical-baselines/daily-waiting--chromium--desktop-1280x800.png`、`daily-waiting--webkit--mobile-390x844.png`。
- 太短、無法用字串搜尋的句子（「今天」「已產出」「重新分析」等）由對應元件測試與 design-fidelity 斷言把關。
- `tests/fixtures/dailyReports.js` 的命中是封存舊句測資，留著當 10.6 的輸入。測試內的註解、`autoConfirmHint` 測資命中也在清單裡，改不改由第二支判斷。
- **不要改**：`tests/scripts/check-missing-data-sinks.test.mjs` 與 `tests/fixtures/missing-data-sinks/**`（固定版本的紅側對照，不讀現行 `src`）、`tests/api/research.test.js`、`tests/lib/lintNoInlineSoftStateDriftGuard.test.js`、`tests/lib/accuracyGateUi.test.js`、`tests/lib/brain.test.js`（不相干的字或測資）。

---

## 7. `inv.mjs`

在 repo root 執行：`node inv.mjs <檔案…>`，輸出 `檔案:行<TAB>綁定名<TAB>節點<TAB>原句`。

```js
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(path.join(process.cwd(), 'package.json'))
const espree = require('espree')
const CJK = /[㐀-鿿]/u
const text = (n) => {
  if (!n) return null
  if (n.type === 'JSXText') return n.value
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value
  if (n.type === 'TemplateLiteral')
    return n.quasis
      .map(
        (q, i) =>
          (q.value.cooked ?? q.value.raw) +
          (i < n.expressions.length ? (text(n.expressions[i]) ?? '${…}') : '')
      )
      .join('')
  if (n.type === 'BinaryExpression' && n.operator === '+') {
    const l = text(n.left),
      r = text(n.right)
    return l === null && r === null ? null : `${l ?? '${…}'}${r ?? '${…}'}`
  }
  return null
}
const name = (k) =>
  k?.name ??
  k?.value ??
  (k?.type === 'MemberExpression' ? `${name(k.object)}.${name(k.property)}` : (k?.type ?? ''))
function ctx(node, anc) {
  const p = anc.at(-1)
  for (let i = anc.length - 1; i >= 0; i--) {
    const a = anc[i]
    if (
      a.type === 'ImportDeclaration' ||
      (a.type === 'ExportNamedDeclaration' && a.source === node)
    )
      return 'import'
    if (a.type === 'BinaryExpression' && ['===', '!==', '==', '!='].includes(a.operator))
      return 'compare'
    if (a.type === 'SwitchCase' && a.test === (anc[i + 1] ?? node)) return 'compare'
    if (a.type === 'JSXAttribute') return `attr:${name(a.name)}`
    if (a.type === 'JSXElement' || a.type === 'JSXFragment') return 'jsx-child'
    if (a.type === 'Property') {
      if (a.key === (anc[i + 1] ?? node)) return 'prop-key'
      return `prop:${name(a.key)}`
    }
    if (a.type === 'CallExpression' || a.type === 'NewExpression') {
      const c = name(a.callee)
      if (a.callee === (anc[i + 1] ?? node)) continue
      return `call:${c}`
    }
    if (a.type === 'AssignmentPattern') return 'default'
    if (a.type === 'ReturnStatement') return 'return'
    if (a.type === 'VariableDeclarator') return 'const'
    if (a.type === 'ArrowFunctionExpression') return 'return'
  }
  return p?.type ?? ''
}
const sink = (anc) => {
  for (const n of [...anc].reverse()) {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier') return n.id.name
    if (n.type === 'FunctionDeclaration' && n.id) return n.id.name
  }
  return '<module>'
}
const rows = []
for (const f of process.argv.slice(2)) {
  const ast = espree.parse(fs.readFileSync(f, 'utf8'), {
    ecmaVersion: 'latest',
    sourceType: 'module',
    loc: true,
    ecmaFeatures: { jsx: true },
  })
  const eaten = new Set()
  const eat = (n) => {
    if (!n || text(n) === null) return
    eaten.add(n)
    if (n.type === 'TemplateLiteral') n.expressions.forEach(eat)
    if (n.type === 'BinaryExpression') {
      eat(n.left)
      eat(n.right)
    }
  }
  const visit = (n, anc) => {
    if (!n || typeof n !== 'object') return
    if (n.type && !eaten.has(n)) {
      const t = text(n)
      if (t !== null) {
        eat(n)
        if (CJK.test(t))
          rows.push({
            f,
            line: n.loc.start.line,
            sink: sink(anc),
            ctx: ctx(n, anc),
            t: t.replace(/\s+/gu, ' ').trim(),
          })
      }
    }
    for (const [k, v] of Object.entries(n)) {
      if (k === 'loc' || k === 'range') continue
      if (Array.isArray(v)) v.forEach((c) => visit(c, n.type ? [...anc, n] : anc))
      else if (v && typeof v === 'object') visit(v, n.type ? [...anc, n] : anc)
    }
  }
  visit(ast, [])
}
for (const r of rows) console.log([r.f + ':' + r.line, r.sink, r.ctx, r.t].join('\t'))
```
