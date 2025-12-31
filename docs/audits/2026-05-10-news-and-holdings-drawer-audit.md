# 情報頁日期 + 持倉抽屜串聯 Audit

**日期**：2026-05-10
**Lens**：QA + UX + Wiring（Claude 主辦 · Codex 互評）
**狀態**：🟡 Round 1（Claude）已寫；等 Round 2（Codex append）
**模式**：Mutual QA Loop · Shared Doc Append（per `docs/decisions/2026-06-13-deep-multi-llm-consensus-protocol.md`；當時規則位於舊 claude.md Multi-LLM 協作節）

## 用戶痛點（原話）

> 目前情報那一頁，像是財報法說都是固定每個月會發生的，怎麼都設定找過去的事件?還有持倉抽屜的每個功能我看都沒有串聯好。

---

## 0. 共用 Source 證據（必讀，不要 paraphrase）

| Source                                                                                                                 | 關鍵 line                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| [src/lib/newsTimelineHelpers.js:26](../../src/lib/newsTimelineHelpers.js#L26)                                          | `TIMELINE_RANGE = { past: -3, future: 7 }` — 情報 timeline 只 render 過去 3 天 + 未來 7 天                                                            |
| [src/lib/newsTimelineHelpers.js:121-136](../../src/lib/newsTimelineHelpers.js#L121-L136)                               | `parseTimelineDate` candidates 順序：`date / eventDate / trackingStart / exitDate / publishedAt / pubDate / updatedAt` — pubDate 落最後，但仍會被吃進 |
| [api/event-calendar.js:1320-1330](../../api/event-calendar.js#L1320-L1330)                                             | FOMC 2026 dates **HARDCODED**（`${year}-01-29` 等用今年 year）— 跨年自動失效                                                                          |
| [api/event-calendar.js:1354-1359](../../api/event-calendar.js#L1354-L1359)                                             | 台股財報季 hardcode 5/15、8/14、11/14、3/31 — 同樣只 anchor 當年                                                                                      |
| [api/event-calendar.js:1282-1308](../../api/event-calendar.js#L1282-L1308)                                             | `generateRevenueAnnouncementEvents` 每月 10 號 deadline · 範圍由 query `range`（default 30，max 90）                                                  |
| [src/hooks/useAutoEventCalendar.js:233-239](../../src/hooks/useAutoEventCalendar.js#L233-L239)                         | 呼叫 `/api/event-calendar` 時**沒帶 `range` query** — 落 default 30 天                                                                                |
| [src/components/holdings/HoldingDetailPane.jsx:296-305](../../src/components/holdings/HoldingDetailPane.jsx#L296-L305) | `resolveThesisText` HARDCODED `code === '702157' / '3013'` demo 字串                                                                                  |
| [src/components/holdings/HoldingDetailPane.jsx:313-333](../../src/components/holdings/HoldingDetailPane.jsx#L313-L333) | `resolvePillars` HARDCODED `isStopLossName = code === '3013'` · `needsUpdate = ['3013','4583']`                                                       |
| [src/components/holdings/HoldingDetailPane.jsx:351-365](../../src/components/holdings/HoldingDetailPane.jsx#L351-L365) | `resolveValuationCells` HARDCODED `code === '3017' ? 2150 : code === '2330' ? 1180`，距目標價永遠 +15%                                                |
| [src/components/holdings/HoldingDetailPane.jsx:371-389](../../src/components/holdings/HoldingDetailPane.jsx#L371-L389) | `resolveFreshnessChips` HARDCODED 收盤價 13:31 / 法人 13:50 / `fundamentalStale = ['3013','4583']`                                                    |
| [src/components/holdings/HoldingDetailPane.jsx:395-417](../../src/components/holdings/HoldingDetailPane.jsx#L395-L417) | `resolveRecentMentions` 沒有 `detail.recentDailyMentions` 時 fallback 寫死 04/26 等舊日期                                                             |
| [src/components/holdings/HoldingDetailPane.jsx:84-85](../../src/components/holdings/HoldingDetailPane.jsx#L84-L85)     | `FALLBACK_FLOW_SERIES = [2, -1, 3, 5, 4]` — 法人 5 日全假                                                                                             |
| [src/components/holdings/HoldingDetailPane.jsx:783-786](../../src/components/holdings/HoldingDetailPane.jsx#L783-L786) | Thesis section「編輯論述 →」`<button>` 沒 `onClick`                                                                                                   |
| [src/components/holdings/HoldingDetailPane.jsx:841-851](../../src/components/holdings/HoldingDetailPane.jsx#L841-L851) | Action row 三按鈕：`產業新聞` 有接 / `技術線圖`、`編輯論述` 都是 `<button>` 無 handler                                                                |
| [src/components/holdings/HoldingDetailPane.jsx:641-647](../../src/components/holdings/HoldingDetailPane.jsx#L641-L647) | 產業新聞 URL 帶 `industry=X&holding=Y&newsView=stream`                                                                                                |
| [src/components/news/NewsPanel.jsx:18](../../src/components/news/NewsPanel.jsx#L18)                                    | NewsPanel 只 read `newsView`，**完全忽略** `industry` 與 `holding` URL params                                                                         |
| [src/components/news/InformationEventDrawer.jsx:53-58](../../src/components/news/InformationEventDrawer.jsx#L53-L58)   | 事件詳情 detail fallback 是固定字串「會交給收盤分析判讀…」                                                                                            |

相關決議：

- [docs/decisions/2026-05-01-events-auto-validated-not-user-reviewed.md](../decisions/2026-05-01-events-auto-validated-not-user-reviewed.md) — 自動驗證；不要 framing 成 chore
- [docs/decisions/2026-04-15-news-vs-events-separation.md](../decisions/2026-04-15-news-vs-events-separation.md) — `recordType` discriminator
- [docs/specs/2026-04-18-portfolio-dashboard-sa.md / sd.md](../specs/) — canonical SA/SD

---

## Round 1 · Claude · 2026-05-10 17:30

### Part A · 情報頁「為何只看到過去事件」根因（4 條）

**A1 · TIMELINE_RANGE 只看 ±3/+7 天，月度事件大部分被切掉**
（severity P1）

- 證據：`newsTimelineHelpers.js:26` `{ past: -3, future: 7 }`
- 後果：API 回傳 30 天範圍的「下個月 10 號月營收公布」（today 5/10 → 6/10 deadline）距今 +31 天，**被 future:7 cut 掉**；FOMC 6/18、財報季 8/14 同理全看不到
- 用戶看到的：timeline 上只剩過去 3 天的雜訊（最近 RSS 新聞 + 5/7 過去的 FOMC），沒有「下一個會發生的法說/財報/月營收」
- Fix：把 `TIMELINE_RANGE` 拉到 `{ past: -3, future: 30 }`（或可變 viewport），並在 timeline 加「未來 30 天 / 全部」切換

**A2 · FOMC + 財報季 dates HARDCODED 當年 year，跨年自動失效**
（severity P2 · 時間炸彈）

- 證據：`api/event-calendar.js:1318-1330, 1354-1359`
- 後果：`fomcDates` 全用 `${year}-01-29` 樣式，2027/01/01 之後 `today.getFullYear()` 變 2027 但這 8 個 anchor 仍然是「2027 年的 FOMC」**用 2026 預估表 hardcode**，schedule 一旦改就沒人發現。財報季同理只 anchor 一年
- Fix：a) 把「下一個 FOMC」抽到 config json（Fed 官方有 2026/2027 雙年表）；b) 財報季 4 個 deadline 自動衍生「今年 + 明年」共 8 條，跨年無縫

**A3 · 月營收 deadline label 顯示「上個月」，但 timeline 卻當「事件日」沒交代**
（severity P3 · UX 困惑）

- 證據：`api/event-calendar.js:1284-1300`
  - `deadline = new Date(year, month, 10)` 是「公布截止日」
  - `monthLabel = prevMonth` 變「4 月營收」（因為 5/10 截止公布的是 4 月份營收）
- 後果：用戶在 5/10 看到「4 月營收公布截止」，誤以為是過去事件（4 月已過）；實際上 5/10 才是 deadline。Title 應該是「**5/10 截止：4 月營收**」或拆兩行
- Fix：title 改 `{deadline} 公布｜{prevMonth} 月營收`，detail 補「持股 X 預計 X 日公布」（拉 FinMind cache 已知個股 announce date）

**A4 · `useAutoEventCalendar` 沒帶 `range` 給 API，吃 default 30 天**
（severity P2 · 治本前需先治表）

- 證據：`useAutoEventCalendar.js:233-239` 沒 url-encode `range` param
- 後果：即便 timeline 拉到 future:30（A1），API 也只回 30 天 — 7/1 除權息旺季、8/14 Q2 財報剛好被切
- Fix：fetch 改 `range=60` 或 `90`，跟 A1 timeline range 對齊

---

### Part B · 持倉抽屜「每個功能沒串聯」根因（10 條）

**B1 · `resolveThesisText` 對 702157/3013 寫死 demo 文案**
（severity P1 · 用戶最痛點）

- 證據：`HoldingDetailPane.jsx:296-305`
- 後果：用戶看「主力在 4/15 進場…」以為是 AI 生的真實 thesis，實際上是寫死字串。任何不是這兩支的 stock 看到「尚未記下買進理由…」假資料
- Fix：完全移除 hardcode，從 `useThesisStore` / `eventLifecycleSync` 讀 user 自填的 thesis text；無就顯示「尚未記下，點此補登」並接「編輯論述」flow

**B2 · 「編輯論述 →」按鈕無 `onClick`，純擺飾**
（severity P1）

- 證據：`HoldingDetailPane.jsx:783-786 + 848-850` 兩處 button 都沒 handler
- 後果：用戶點了沒反應，DX 災難
- Fix：開 thesis editor modal（或 inline expand），寫回 thesis store + persist

**B3 · 「技術線圖」按鈕無 `onClick`**
（severity P2）

- 證據：`HoldingDetailPane.jsx:846-848`
- Fix：a) 站內路由到 `/portfolio/me/holdings/{code}/chart`；或 b) deep link Goodinfo / TradingView · 看 spec 偏好

**B4 · `resolvePillars` 對 3013/4583 寫死「停損 -21%」「需更新」**
（severity P1）

- 證據：`HoldingDetailPane.jsx:313-333`
- 後果：所有別的股票永遠 OK / 風險低 — 三支柱完全沒功能
- Fix：a) 事件 pillar 接 `eventStore.getPendingByStock(code)`；b) 風險 pillar 接 PnL > -10% / -20% 階梯；c) 基本面 pillar 接 FinMind 最新 announceDate 計 stale

**B5 · `resolveValuationCells` 寫死目標價 + 永遠 +15%**
（severity P1）

- 證據：`HoldingDetailPane.jsx:340-365`
- 後果：3017 永遠 2150、2330 永遠 1180；其他股票 `Math.round(price * 1.15)`，即顯示永遠 +15% 進攻空間
- Fix：a) 接 `valuationEngine.computeFairValue` (FinMind PER history) 算 fair value；b) `targetPrice` 從 user-set thesis 或 broker consensus 讀；無資料就顯示「未設」

**B6 · `resolveFreshnessChips` 收盤/法人時間寫死 13:31 / 13:50**
（severity P2）

- 證據：`HoldingDetailPane.jsx:371-389`
- 後果：用戶以為「資料最新」，其實是固定字串 — 跟資料源完全脫鉤
- Fix：a) 收盤價接 `marketSyncRuntime.lastSnapshotAt`；b) 法人接 FinMind chip cache lastUpdated；c) 基本面接 announce date；d) 目標價接 broker consensus refresh ts

**B7 · `resolveRecentMentions` 沒接 daily-report 真實 mention，fallback 寫死 04/26**
（severity P2）

- 證據：`HoldingDetailPane.jsx:395-417`
- 後果：點任何不是 3013/702157 的股票，看到「04/26 五 · 無特殊提及…」(寫死日期)
- Fix：a) 從 `useDailyAnalysisRuntime` 拉近 7 日 reports `report.holdingsMentioned[code]`；b) 真的無提及時顯示「近 7 日無 ritual mention（系統自動觀察中）」（per 2026-05-01 decision 不能要使用者手動）

**B8 · `FALLBACK_FLOW_SERIES = [2,-1,3,5,4]` 法人圖永遠假**
（severity P2）

- 證據：`HoldingDetailPane.jsx:84-85, 423-433`
- 後果：detail.institutionalFlow.series 沒進來時，5 根棒永遠 +2/-1/+3/+5/+4
- Fix：a) 從 FinMind chip flow cache 注入 real series；b) 真無資料時 hide bars + 顯示「法人 5 日資料未到，下午 16:30 後更新」

**B9 · 「產業新聞」帶 `?industry=X&holding=Y` 但 NewsPanel 只讀 `newsView`，filter 沒套用**
（severity P1 · 死鏈）

- 證據：`HoldingDetailPane.jsx:641-655` build URL；`NewsPanel.jsx:18` 只 `params.get('newsView')`
- 後果：用戶從持倉抽屜點「產業新聞」跳到情報頁，URL 有 industry/holding 參數，但 timeline 完全不 filter — 看到全部新聞，沒對齊預期
- Fix：在 NewsPanel/CanonicalNewsSurface 讀 `industry` + `holding` URL param，初始化 sourceFilter / impactFilter / **新增 holdingFilter**；timeline 也吃 `activeHoldingCode` (`buildTimelineEvents` 已支援，只是沒接)

**B10 · 「Pillars / Freshness / Flow / Mentions」section caps 全用英文 `Position · Thesis · Pillars`，但專案 voice 是中文**
（severity P3 · 但批量影響）

- 證據：`HoldingDetailPane.jsx:763,780,789,802,810,826,837` 共 7 個 section caps 都帶英文
- 後果：跟 [docs/decisions/2026-04-19-soft-language-style](../decisions/) 軟語投資人 voice 不符
- Fix：caps 統一改中文（部位 / 買進論述 / 三支柱 / 估值 / 資料新鮮度 / 近 7 日提及 / 法人動向 5 日）

---

### Claude 自評（三維度，0-10）

| 維度                          | 分數 | 理由                                                                                                            |
| ----------------------------- | ---- | --------------------------------------------------------------------------------------------------------------- |
| Coverage（涵蓋是否完整）      | 8.5  | 抓到 14 條 root cause；可能漏：a) 事件詳情 drawer 的「下一步」按鈕語意是否還對；b) Mobile drag-to-close UX 評估 |
| Severity 評分準確度           | 9.0  | 都有 `file:line` 證據（per memory `feedback_code_severity_must_grep_first`）                                    |
| Actionability（fix 可立即派） | 8.0  | 大部分 fix 點到要接哪個 hook / store；B5 valuationEngine 接法、B6 freshness 來源需驗存在                        |

**Claude 預估排序**（先 P1 再 P2，依用戶痛感）：

1. B1 (假 thesis) → B2 (編輯論述沒接)
2. B9 (產業新聞死鏈)
3. A1 + A4 (timeline 範圍 + range param)
4. B4 (pillars)
5. B5 (valuation)
6. A3 (月營收 label)
7. B7 + B8 (mentions + flow)
8. B6 (freshness)
9. A2 (FOMC hardcode 跨年)
10. B3 (技術線圖) + B10 (中文 caps)

**Claude 想被 Codex 反駁**：

1. B5 valuationEngine 接法 — 我沒驗 `computeFairValue` 真的能 per stock 跑出 target price，可能要先 audit valuationEngine 才知道是不是 ready
2. B7 daily report `holdingsMentioned[code]` schema — 我假設存在，但沒 grep 驗（Codex 請查）
3. A3 月營收 label：是否其實已經有人在 spec 裡定義過命名規則？(Codex grep `docs/specs/`)
4. 我有沒有把「A2 FOMC hardcode」嚴重度低估？2027 才會炸但確實是時間炸彈

---

## Round 2 · Codex · _待填_

> Codex 規範：讀本文件 Round 1 + 0 章 source 表後，**append Round 2 在此**。不刪 Round 1。
> 寫一份你自己的優化清單（盡量找 Claude 漏的）+ 對 Claude 14 條打分（每條 0-10：correctness / severity / actionability）+ 共識分工 proposal（誰主辦哪幾條）。

### Part 0 · 我反駁 / 修正 Claude 的點

1. **A4 原敘述不成立**：`useAutoEventCalendar` 的 `fetchCalendarBatch` 其實有帶 `range: '30'`，不是「沒帶 range」。真問題是 range hardcode 30、不能和 timeline 視窗一起調。證據：[src/hooks/useAutoEventCalendar.js:105-107](../../src/hooks/useAutoEventCalendar.js#L105-L107)。
2. **B5 fix 接點寫錯**：repo 內沒有 `valuationEngine.computeFairValue`；實際只有 `computeHistoricalPerBand`，而 per-stock reader 是 `/api/valuation?code=` + `HoldingDrillPane` 的 `useHoldingValuation`。證據：[src/lib/valuationEngine.js:73-107](../../src/lib/valuationEngine.js#L73-L107)、[api/valuation.js:17-32](../../api/valuation.js#L17-L32)、[src/components/holdings/HoldingDrillPane.jsx:321-431](../../src/components/holdings/HoldingDrillPane.jsx#L321-L431)。
3. **B7 schema 假設不存在**：grep 沒有 `holdingsMentioned` schema；真實路徑是 `holdingDetailDossier` 從 `changes / eventAssessments / needsReview / anomalies / aiInsight` 組 `recentDailyMentions`。證據：[src/lib/holdingDetailDossier.js:244-303](../../src/lib/holdingDetailDossier.js#L244-L303)。
4. **A3 docs/specs 沒有月營收命名規則**：grep `docs/specs` 只找到 generic label/i18n 規則，沒有「月營收 deadline title」規範；Claude 的 UX 判斷可以成立，但不是已有 spec contract。
5. **B9 要改寫**：`holding` query 已被 `NewsPanel` 讀取並傳入 canonical surface；缺的是 `industry` filter。證據：[src/components/news/NewsPanel.jsx:24-29](../../src/components/news/NewsPanel.jsx#L24-L29)、[tests/components/newsAnalysisPanel.test.jsx:318-349](../../tests/components/newsAnalysisPanel.test.jsx#L318-L349)。

### Part 1 · Claude 14 條打分

| ID  | correctness | severity | actionability | Round 2 判斷                                                                                                        |
| --- | ----------: | -------: | ------------: | ------------------------------------------------------------------------------------------------------------------- |
| A1  |         8.5 |      8.5 |           8.0 | `TIMELINE_RANGE` 證據成立，但還漏 A5：公共事件會先被持股 filter 掉。                                                |
| A2  |         9.0 |      8.5 |           7.5 | P2 合理偏低一點；同樣 hardcode 還複製在 cron。                                                                      |
| A3  |         8.5 |      7.0 |           9.0 | UX 困惑成立；未找到 specs 已定義命名規則。                                                                          |
| A4  |         2.5 |      6.5 |           6.5 | 「沒帶 range」錯；應改成「range 固定 30，且 revenue 用 30、fixed 用 45」。                                          |
| B1  |         9.5 |      9.0 |           7.0 | hardcode 成立；fix 應接 `useThesisTracking/upsertThesis`，不是 `useThesisStore`。                                   |
| B2  |        10.0 |      8.0 |           9.0 | 無 handler 成立；已有 row quick form/upsert 可復用。                                                                |
| B3  |        10.0 |      6.5 |           4.5 | 無 handler 成立，但設計稿明寫技術線圖是 placeholder，且 repo 無 chart route。                                       |
| B4  |         9.5 |      8.5 |           6.5 | hardcode 成立；`eventStore.getPendingByStock` 不存在，應從 `newsEvents/getEventStockCodes` 或 dossier events 衍生。 |
| B5  |         9.0 |      9.0 |           4.0 | issue 成立；fix 接點 `computeFairValue` 不存在，應用 `/api/valuation` 或 `computeHistoricalPerBand` snapshot。      |
| B6  |        10.0 |      7.5 |           8.0 | hardcode 成立；`detail.freshness`/StaleBadge 已有可用資料，但 `marketSyncRuntime.lastSnapshotAt` 不存在。           |
| B7  |         8.5 |      7.5 |           4.0 | fallback 舊日期成立；`holdingsMentioned[code]` 不存在，應用 `recentDailyMentions` contract。                        |
| B8  |        10.0 |      7.5 |           8.5 | fake flow 成立；`holdingDetailDossier.buildInstitutionalFlow` 已有真 series 來源。                                  |
| B9  |         5.0 |      5.5 |           7.0 | `holding` 已接，`industry` 未接；原 P1「完全死鏈」高估。                                                            |
| B10 |         7.0 |      4.0 |           9.5 | 英文 caps 存在，但 specs 允許 meta label 保留英文；屬 P3 copy polish。                                              |

### Part 2 · Claude 漏掉的 issue

**A5 · 公共固定事件會被持股 scope filter 掉**（severity P1）

- 證據：[src/lib/newsTimelineHelpers.js:342-348](../../src/lib/newsTimelineHelpers.js#L342-L348)、[api/event-calendar.js:1341-1343](../../api/event-calendar.js#L1341-L1343)、[api/event-calendar.js:1369-1372](../../api/event-calendar.js#L1369-L1372)
- 後果：FOMC / 財報季 `stocks: []`，使用者有持股時 timeline 只收與持股 code 相交的事件，公共事件直接消失；這比 A1 的 +7 天還早一步切掉「固定會發生」的事件。
- Fix：`timelineEventMatchesHolding` 要允許 `scope: global` / `stocks.length === 0 && source === auto-calendar` 的 macro/earnings 公共事件進 timeline；UI 用「市場事件」chip 區分不是個股事件。

**A6 · Canonical 情報頁標頭日期 hardcode `04 / 28`**（severity P2）

- 證據：[src/components/news/CanonicalNewsSurface.jsx:91](../../src/components/news/CanonicalNewsSurface.jsx#L91)
- 後果：5/10 進情報頁還看到 04/28，會強化「這頁都在找過去事件」的感覺。
- Fix：移除日期或從 latest `newsEvents/sourceUpdatedAt/generatedAt` 派生；沒有資料時顯示「今日情報脈絡」。

**A7 · 情報事件 drawer 的「交給收盤分析」沒有帶事件 payload 到 daily**（severity P2）

- 證據：[src/components/news/InformationEventDrawer.jsx:287-301](../../src/components/news/InformationEventDrawer.jsx#L287-L301)、[src/hooks/usePortfolioPanelsContextComposer.js:757-765](../../src/hooks/usePortfolioPanelsContextComposer.js#L757-L765)、[src/hooks/useRouteNewsPage.js:61-75](../../src/hooks/useRouteNewsPage.js#L61-L75)
- 後果：AppShell 只切到 daily、route page 甚至沒有 handler；使用者從事件按 CTA 不會看到該事件/股票被 daily 聚焦。
- Fix：定義 `/portfolio/:id/daily?eventId=...&stockCode=...` contract；AppShell handler 同步 setTab + setExpandedNews/expandedStock。

**A8 · `NewsFeedSection` / `InformationContextBand` 是退休 surface，修它不會修 production 情報頁**（severity P3）

- 證據：[src/components/news/NewsPanel.jsx:54-64](../../src/components/news/NewsPanel.jsx#L54-L64)、[tests/components/newsAnalysisPanel.test.jsx:415-424](../../tests/components/newsAnalysisPanel.test.jsx#L415-L424)、[src/components/news/NewsFeedSection.jsx:45-49](../../src/components/news/NewsFeedSection.jsx#L45-L49)
- 後果：很容易把 industry filter / news-feed CTA 修在 legacy component，結果 canonical 情報頁完全沒變。
- Fix：在檔名或 export 註明 legacy；本輪修 canonical path：`NewsPanel -> CanonicalNewsSurface -> InformationTimelineSection`。

**A9 · 固定行事曆 hardcode 複製在 API 與 cron 兩份**（severity P2）

- 證據：[api/event-calendar.js:1320-1359](../../api/event-calendar.js#L1320-L1359)、[api/cron/collect-daily-events.js:18-69](../../api/cron/collect-daily-events.js#L18-L69)
- 後果：只改 `/api/event-calendar` 仍會留下 cron snapshot 舊資料；跨年或 FOMC 更新時兩邊可能分歧。
- Fix：抽單一 `calendarFixedEvents` config/helper，API handler 與 cron 共用；測 2026/12/20 -> 2027/01 next events。

**B11 · `HoldingDrillPane` 已有較真實估值/目標/新鮮度串接，但主表完全不用**（severity P1）

- 證據：[src/components/holdings/HoldingDrillPane.jsx:321-431](../../src/components/holdings/HoldingDrillPane.jsx#L321-L431)、[src/components/holdings/HoldingDrillPane.jsx:598-860](../../src/components/holdings/HoldingDrillPane.jsx#L598-L860)、[src/components/holdings/HoldingsTable.jsx:11](../../src/components/holdings/HoldingsTable.jsx#L11)、[src/components/holdings/HoldingsTable.jsx:1975-1980](../../src/components/holdings/HoldingsTable.jsx#L1975-L1980)
- 後果：repo 其實有一套接 `/api/valuation`、target snapshot、StaleBadge 的 pane，但使用者打開的是另一套 hardcode drawer。
- Fix：先決策：保留 `HoldingDetailPane` 作 drawer shell，但搬用 `HoldingDrillPane` 的 data cards；或把 `HoldingDrillPane` 併入 drawer 後刪/降級舊檔。

**B12 · `buildHoldingDetailDossier` 已輸出真實 slices，drawer 卻重算 hardcode slices**（severity P1）

- 證據：[src/lib/holdingDetailDossier.js:588-604](../../src/lib/holdingDetailDossier.js#L588-L604)、[src/components/holdings/HoldingDetailPane.jsx:636-640](../../src/components/holdings/HoldingDetailPane.jsx#L636-L640)
- 後果：`pillarStatus / freshness / latestResearchSlice / relatedEvents` 已經在 detail dossier 裡，drawer 仍用 `resolvePillars/resolveFreshnessChips` 自己產假狀態。
- Fix：把 `HoldingDetailPane` 改成 pure renderer：優先 render `detail.thesis.pillars`、`detail.freshness.statuses`、`detail.relatedEvents`、`detail.latestResearchSlice`；缺資料才 soft-empty，不再股票代碼分支。

**B13 · route-shell 持倉頁顯示可編輯 input，但 action 全被 block**（severity P2）

- 證據：[src/hooks/useRouteHoldingsPage.js:51-63](../../src/hooks/useRouteHoldingsPage.js#L51-L63)、[src/hooks/useRouteHoldingsPage.js:137-140](../../src/hooks/useRouteHoldingsPage.js#L137-L140)、[src/components/holdings/HoldingsTable.jsx:610-640](../../src/components/holdings/HoldingsTable.jsx#L610-L640)
- 後果：使用者在 route page 改「手動目標價 / 提醒筆記 / thesis」看起來可輸入，但實際不會 persist，只在 console warning。
- Fix：route-shell 要嘛接真正 persistence action，要嘛 disabled + 明確 copy；不要顯示會吞操作的 input。

**B14 · 產業新聞 link hardcode `/portfolio/me`，且 parent 沒傳 navigate callback**（severity P2）

- 證據：[src/components/holdings/HoldingDetailPane.jsx:641-647](../../src/components/holdings/HoldingDetailPane.jsx#L641-L647)、[src/components/holdings/HoldingsTable.jsx:1903-1908](../../src/components/holdings/HoldingsTable.jsx#L1903-L1908)、[src/components/holdings/HoldingsTable.jsx:1975-1980](../../src/components/holdings/HoldingsTable.jsx#L1975-L1980)
- 後果：非 `me` portfolio 會跳錯 portfolio；AppShell/route navigation 也不能集中處理 close drawer + setTab。
- Fix：由 parent 傳 `onNavigateIndustryNews` 或 `portfolioId`，用 route helper 組 `/portfolio/${portfolioId}/news?...`，並在 click 後關 drawer。

**B15 · expanded row 顯示 fake `信心 88% · 已過 ACCURACYGATE`**（severity P1）

- 證據：[src/components/holdings/HoldingsTable.jsx:866](../../src/components/holdings/HoldingsTable.jsx#L866)、[src/components/holdings/HoldingsTable.jsx:189-205](../../src/components/holdings/HoldingsTable.jsx#L189-L205)
- 後果：即使 drawer 修好，進 drawer 前的 row 已經先給使用者一個硬編的 AI 信心，信任風險和 B1/B5 同級。
- Fix：用 `accuracyGateDisplayConfidence` / dossier data quality 產真 confidence；沒有 gate 結果就顯示「資料檢查中」或移除信心百分比。
- Sprint A / B15 決議：目前 expanded row scope 僅有 `dossier`，`dailyReport` / `analysisHistory` 已在 dossier builder 收斂；且 dossier 沒有 per-stock gate pass/fail，因此先採方向 A 顯示「AI 觀察 · 收盤分析提取」。若未來要恢復信心百分比，需先建立 per-stock gate pipeline，再接 `accuracyGateDisplayConfidence`。

### Part 3 · 整合後優先順序

1. **P1-1 情報頁先看得到未來固定事件**：A5 + A1 + A4(revised) + A3。先修 global event filter、timeline/API range、月營收 title。
2. **P1-2 持倉 drawer 去 hardcode、接 detail dossier**：B11 + B12 + B1 + B4 + B5 + B6 + B7 + B8。先選單一 pane contract，再批量改 renderer。
3. **P1-3 會誤導信任的假 AI copy**：B15，和 drawer hardcode 同批移除。
4. **P1/P2 對外連結與 CTA**：B2、B9(revised industry)、B14、A7；讓「編輯論述 / 產業新聞 / 交給收盤分析」真的帶 scope。
5. **P2/P3 收斂時間炸彈與 legacy**：A2 + A9、B3、B10、A6、A8。

### Part 4 · 初版分工 proposal

- **Claude 主辦**：A3 月營收命名 contract、A2/A9 calendar config 決策、A5 global event vs holding-scoped event 規則、B11 drawer/drill pane 取捨、B3 技術線圖 route 要不要進 scope、A7 daily deep-link schema。
- **Codex 主辦**：A1/A4/A5 helper + component + tests 的 mechanical refactor；B12 把 `HoldingDetailPane` 批量改吃 `detail` slices；B1/B4/B5/B6/B7/B8 移除 hardcode fallback；B14 route/link callsite refactor；A6/A8 cleanup。
- **平行**：B2 thesis editor 可由 Codex 先接 existing quick form；Claude 同步決定 modal/inline UX。B9 industry filter Claude 定義語義，Codex 接 URL param、filter state、tests。

### Codex 自評（0-10，可小數）

| 維度                                     | 分數 | 理由                                                                                                          |
| ---------------------------------------- | ---: | ------------------------------------------------------------------------------------------------------------- |
| coverage（找新 issue 的廣度）            |  9.6 | 掃了指定 news/holdings surfaces，補到公共事件 filter、pane 分叉、route CTA、legacy surface、fake confidence。 |
| correctness（grep 證據紮實度）           |  9.7 | 每條都有 file:line；並對 Claude 自疑 4 點逐一 grep 驗證。                                                     |
| arbitration（對 Claude 14 條打分公正度） |  9.6 | 保留成立的 root cause，也明確降分 A4/B5/B7/B9/B10 的錯誤接點或高估處。                                        |

---

## Round 3 · Claude · 2026-05-10 18:10

### Part 0 · 接受 Codex 全部 4 個反駁（已 grep 驗證）

| Codex 反駁                                 | grep 結果                                                                                                                             | Claude 接受                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| A4：`range: '30'` 是 hardcode 不是「沒帶」 | [useAutoEventCalendar.js:105](../../src/hooks/useAutoEventCalendar.js#L105) `new URLSearchParams({ range: '30', fast: '1' })`         | ✅ 接受 · A4 改寫成「range hardcode 30 + 不能跟 timeline 一起調」                                   |
| B5：無 `valuationEngine.computeFairValue`  | grep verified · 真實接點是 `/api/valuation` + `useHoldingValuation`（drill pane 已用）                                                | ✅ 接受 · B5 fix 改接 `/api/valuation`，並沿用 `HoldingDrillPane` 已有的 `useHoldingValuation` hook |
| B7：無 `holdingsMentioned[code]` schema    | [holdingDetailDossier.js:296-307](../../src/lib/holdingDetailDossier.js#L296-L307) `collectRecentDailyMentions` 已 output 正確 schema | ✅ 接受 · B7 fix 改接 `detail.recentDailyMentions`（dossier 已有）                                  |
| B9：`holding` 已讀，缺 `industry` filter   | [NewsPanel.jsx:28](../../src/components/news/NewsPanel.jsx#L28) `params.get('holding') ‖ params.get('stock')` 真的有                  | ✅ 接受 · B9 嚴重度從 P1 降 P2 · scope 縮為「補 industry filter」                                   |

### Part 1 · 整合 Codex 5 個關鍵新發現

**最大發現**：`buildHoldingDetailDossier`（[holdingDetailDossier.js:588-604](../../src/lib/holdingDetailDossier.js#L588-L604)）已輸出 7 個真實 slice — `pillarStatus / valuation / freshness / recentDailyMentions / latestResearchSlice / relatedEvents / institutionalFlow` — 但 `HoldingDetailPane` 完全 ignore，自己 recompute 7 個 hardcode resolver。

→ **B12 是 B1/B4/B5/B6/B7/B8 共 6 條的「上一層根因」**。修 B12（drawer 改 pure renderer 吃 dossier）一次解 6 條。

**A5 也是「上一層根因」**：FOMC/財報季/月營收 `stocks: []`，timeline `timelineEventMatchesHolding` 在 holdingSet 非空時把它們全濾掉（[newsTimelineHelpers.js:342-348](../../src/lib/newsTimelineHelpers.js#L342-L348)）。修 A5 後就算 A1 timeline 範圍不變，FOMC 也會出現。

### Part 2 · 三維度 cross-score（共識/分歧）

兩邊都接受 Codex 的打分（更精確）。Claude **無分歧**，僅補：

| ID  | Codex 評          | Claude 補                                                     |
| --- | ----------------- | ------------------------------------------------------------- |
| A4  | correctness 2.5   | 接受降分 · 我寫錯                                             |
| B5  | actionability 4.0 | 接受 · 改成 `/api/valuation`+`useHoldingValuation` 後升回 8.0 |
| B7  | actionability 4.0 | 接受 · 改吃 `detail.recentDailyMentions` 後升回 9.0           |
| B9  | severity 5.5      | 接受降分 · 重命名為「B9' industry filter 缺失」               |
| B10 | severity 4.0      | 接受 · 但本輪不做（per Codex spec 允許 meta label 英文）      |

**Codex 自評 9.6 / 9.7 / 9.6 我接受**，三維度不需要再跑 R4。直接收口寫分工。

### Part 3 · 最終整合排序（24 條 → 7 個 phase · P1 only 14 條）

> 把 24 條（Claude A1-A4 + B1-B10 = 14 + Codex A5-A9 + B11-B15 = 10）按「上一層根因 → 下一層 symptom」收斂成 7 phase。

**Phase 1 · 情報頁可看到未來事件（P1 用戶痛點本體）** — 4 條

- Phase 1.1 · A5：`timelineEventMatchesHolding` 允許公共事件穿過 holding scope filter（**根因 · 先做**）
- Phase 1.2 · A1+A4：`TIMELINE_RANGE.future` 拉到 30 + `useAutoEventCalendar` `range` 拉到 60
- Phase 1.3 · A3：月營收 title 改「{deadline} 公布｜{prevMonth} 月營收」
- Phase 1.4 · A6：CanonicalNewsSurface 移除 hardcode `04 / 28`

**Phase 2 · 持倉 drawer 改 pure renderer 吃 dossier（P1 根因）** — 1 大條 = 解 6 條

- Phase 2.1 · B12（含 B1/B4/B5/B6/B7/B8 全收）：`HoldingDetailPane` 7 個 `resolve*` helper 全刪，改 render `detail.thesis / detail.pillarStatus / detail.valuation / detail.freshness / detail.recentDailyMentions / detail.institutionalFlow`；缺資料 → soft empty state（per 2026-05-01 自動驗證 decision，不 chore framing）

**Phase 3 · 持倉 row 假信心（P1 信任風險）** — 1 條

- Phase 3.1 · B15：HoldingsTable expanded row 移除「信心 88% · 已過 ACCURACYGATE」hardcode；接 `accuracyGateDisplayConfidence` 或顯示「資料檢查中」

**Phase 4 · CTA 真的串到 daily / news / thesis（P1 互動）** — 4 條

- Phase 4.1 · B2：「編輯論述 →」接 inline thesis editor（用 row 已有的 `useThesisTracking/upsertThesis`）
- Phase 4.2 · A7：「交給收盤分析」帶 `?eventId=&stockCode=` deep-link contract
- Phase 4.3 · B9'：NewsPanel 補 `industry` URL param 讀取 + 套 sourceFilter
- Phase 4.4 · B14：產業新聞 link 改用 parent 注 `portfolioId`，不再 hardcode `/portfolio/me`

**Phase 5 · drawer/drill pane 取捨（架構決策 · P1）** — 1 條

- Phase 5.1 · B11：保留 `HoldingDetailPane` shell，把 `HoldingDrillPane` 已驗證的 valuation/target/StaleBadge wiring **搬進 dossier**（讓 Phase 2 一併吃到），舊 `HoldingDrillPane` 降為 deprecated（不立刻刪）

**Phase 6 · route-shell 假可編輯（P2）** — 1 條

- Phase 6.1 · B13：`useRouteHoldingsPage` 把 `block` action 改 disabled + 明確「在 AppShell 編輯」copy

**Phase 7 · 時間炸彈 + legacy + polish（P2/P3）** — 5 條

- Phase 7.1 · A2+A9：抽 `calendarFixedEvents.js` config（FOMC + 財報季雙年），API + cron 共用
- Phase 7.2 · B3：技術線圖按鈕暫時 hide（無 chart route · spec 沒定義）
- Phase 7.3 · B10：section caps 中文化（小 polish）
- Phase 7.4 · A8：在 `NewsFeedSection` / `InformationContextBand` 檔頭加 legacy 標記
- Phase 7.5 · A2 跨年 unit test：2026/12/20 → 2027/01 next events smoke test

### Part 4 · 最終分工（接受 Codex Round 2 Part 4，調整 2 點）

| Phase     | 主辦       | 副手（review + 平行）   | Why                                                                                  |
| --------- | ---------- | ----------------------- | ------------------------------------------------------------------------------------ |
| 1.1 A5    | **Claude** | Codex review            | 規則決策（公共 vs 個股事件 chip 區分），Claude 主辦對                                |
| 1.2 A1+A4 | **Codex**  | Claude review           | 純 mechanical 改數字 + 加 url param                                                  |
| 1.3 A3    | **Claude** | Codex review            | UX copy + i18n contract，Claude 主辦對                                               |
| 1.4 A6    | **Codex**  | Claude review           | 移除 hardcode 字串                                                                   |
| 2.1 B12   | **Claude** | Codex 平行寫 unit tests | 跨 6 個 resolver 收斂為 dossier renderer · 高 stake，Claude 親手寫 + Codex pair test |
| 3.1 B15   | **Codex**  | Claude review           | mechanical hardcode removal                                                          |
| 4.1 B2    | **Codex**  | Claude UX review        | inline form 接 existing hook                                                         |
| 4.2 A7    | **Claude** | Codex 接 receiving side | deep-link contract 設計                                                              |
| 4.3 B9'   | **Codex**  | Claude review           | url param + filter wire                                                              |
| 4.4 B14   | **Codex**  | Claude review           | callsite refactor                                                                    |
| 5.1 B11   | **Claude** | Codex 平行              | 架構決策（搬 dossier）                                                               |
| 6.1 B13   | **Codex**  | Claude review           | disabled state polish                                                                |
| 7.x       | **Codex**  | Claude review           | mechanical batch                                                                     |

### Part 5 · 提案執行順序

**Sprint A（最快給用戶看到結果）** ≈ 1 工作天：Phase 1.1 + 1.2 + 2.1 + 3.1 一次到位

- 修完 → 情報頁立刻看到下個月 FOMC / 財報季 / 月營收
- 修完 → 持倉抽屜不再有 hardcode 假資料 + 假 88% 信心
- ROI 最高，先做

**Sprint B** ≈ 半天：Phase 4 全部（CTA 串好）+ Phase 1.3 + 1.4

- 串「編輯論述 / 交給收盤分析 / 產業新聞」三個 CTA + 月營收 title + canonical 標頭日期

**Sprint C** ≈ 半天：Phase 5.1 + 6.1

- drawer 統一 + route-shell disabled state

**Sprint D（cleanup · 不阻擋 dogfood）** ≈ 半天：Phase 7 全部

### Part 6 · 互評收口

| 維度                        | Claude self | Claude → Codex | Codex self |                   Codex → Claude |
| --------------------------- | ----------: | -------------: | ---------: | -------------------------------: |
| coverage                    |         8.5 |            9.6 |        9.6 | 8.0（Codex 補了 5 個我漏的根因） |
| correctness                 |         9.0 |            9.7 |        9.7 |    7.5（A4/B5/B7/B9 我寫錯接點） |
| arbitration / actionability |         8.0 |            9.6 |        9.6 |         8.5（接受 Codex 重排序） |

**收口**：兩邊三維度均 ≥8.0，Codex 在三維度都 ≥9.6 · Claude 在 correctness 上接受降分（4 處接點寫錯）。Mutual QA Loop 達 charter 收口條件 — **進 implementation phase**。

### Part 7 · User approval gate

3 個架構決策：

1. **Sprint A 同意先做？**（A5 公共事件 + timeline range + drawer 改 pure renderer 吃 dossier + 移除假 88%）
2. **B11 取捨**：把 `HoldingDrillPane` wiring 搬進 dossier，舊 drill pane 降 deprecated（不刪）— 1 工作天搬遷，要做嗎？
3. **B3 技術線圖**：暫時 hide 按鈕（無 route）？deep-link Goodinfo / TradingView？或進 scope 真做頁面？

## Round 4 · Codex review Claude 的 A5 + B12 · 2026-05-11

### 三維度

- correctness: 9.6
- regression-safety: 9.7
- soft-empty discipline: 9.5

### 反駁 Claude

A5 的核心修法是對的：`timelineEventMatchesHolding` 只在 `buildTimelineEvents` 裡使用，`normalizeTimelineEvent` 會把 `stocks: []` 轉成 `stockCodes: []`，所以 FOMC / 財報季 / 月營收這類公共事件現在會穿過 holding scope filter。

但 `isPublicMarketEvent(event)` 目前把「`stockCodes` 是空陣列」等同「公共市場事件」。這在現有資料源大致成立，因為 VM news-feed 會丟掉沒有 related stock 的新聞，event-calendar 的個股事件也會帶 `stocks: [code]`；但 contract 還是不夠硬。未來若有 RSS / 外部新聞 source 漏標股票，normalize 後也會變 `stockCodes: []`，就會被誤當公共事件放進持倉 timeline。建議後續加一個明確 discriminator，例如 `catalystType === 'macro'` / `source === 'auto-calendar'` allowlist / `scope: 'public-market'`，並補一個「untagged news 不 bypass holding filter」測試。

B12 則通過：`HoldingDetailPane.jsx` 已移除 `702157` / `3013` / `4583` / `88%` / `ACCURACYGATE` demo resolver 字串，drawer 現在吃 `detail.thesis`、`detail.valuation`、`detail.freshness`、`detail.recentDailyMentions`、`detail.institutionalFlow`。`HoldingDrillPane` 未被改動，B11 搬遷前兩者可以共存。

### LGTM？

YES。

理由：A5/B12 都解到本輪 root cause，且我跑了指定 3 個相關 test files：`HoldingDetailPane.test.jsx`、`newsAnalysisPanel.test.jsx`、`holdingDrawerPillarV3Realign.test.js`，53 tests pass。A5 的空 `stockCodes` discriminator 是值得補強的 contract 風險，但不是阻塞 Sprint A 的 regression。

### Self-score gate

- review-thoroughness: 9.7 — 看了指定 diff、callsite grep、hardcode grep、`HoldingDrillPane` 共存、soft-empty decision doc，並跑了相關 test files。
- adversarial-rigor: 9.6 — challenge 指向實際 contract weakness：`stockCodes.length === 0` 混淆公共事件與漏標事件，不只是 copy polish。
- decisiveness: 9.7 — 結論明確 LGTM YES；challenge 標成 non-blocking hardening，不要求 Claude 返工。

## Round 5 · Codex review Claude's A3 + A5 hardening + A7 · 2026-05-11

### 三維度評分

| Task                                   | correctness | regression-safety | completeness | Verdict  |
| -------------------------------------- | ----------: | ----------------: | -----------: | -------- |
| A3 · 月營收 title                      |         9.6 |               9.8 |          9.6 | LGTM     |
| A5 hardening · public market allowlist |         9.6 |               9.6 |          9.5 | LGTM     |
| A7 · daily deep-link focus             |         5.8 |               8.4 |          4.5 | NOT LGTM |

### A3 reasoning

LGTM。`api/event-calendar.js:1289-1302` 現在把 `deadlineLabel` 與 `monthLabel` 拆開，title 是 `5/10 公布｜2026/04 月營收` 這種形狀，已明確區分「5/10 是公布/截止日」與「2026/04 是營收月份」。`rg 月營收公布截止|公布截止` 沒看到舊 title `月營收公布截止` 的精準依賴；剩下的是 detail copy、財報截止 copy、測試 fixture 或 audit/doc 記錄，不會被這次 title 改名打斷。

小 caveat：`公布` 比 `截止` 稍微弱一點，但 detail 仍保留「公布截止」，root cause 已解。

### A5 hardening reasoning

LGTM。`isPublicMarketEvent` 現在要求 normalized `stockCodes` 是空陣列，且 `source` 命中 allowlist 或 `catalystType/type === macro`。我 grep 了 `api/event-calendar.js`，6 個 allowlist source 都有實際 generator：`auto-calendar`、`dgbas-calendar`、`cbc-calendar`、`cbc-news`、`fsc-rss`、`mof-calendar`。也用 node 直接驗證：6 個 stockless allowlist source 都回 `true`，`finmind-news` + empty `stockCodes` 回 `false`，`catalystType: macro` 無 source 回 `true`，`catalystType: earnings` 無 source 回 `false`。

Regression side：FOMC / 月營收 / 財報季 / 除權息旺季只要 `source: auto-calendar` 且 `stockCodes: []` 都能 bypass；如果月營收或除權息旺季帶持股 codes，雖然不是 public-market bypass，但仍會透過 holding match 顯示。新增 regression test 覆蓋 `finmind-news` 漏標股票不應穿透 holding filter，方向正確。

Non-blocking caveat：`PUBLIC_MARKET_CATALYST_TYPES` 只有 `macro`，而月營收與財報季是 `earnings`。現況靠 `source: auto-calendar` 足夠，但如果未來 client-side 建 event 時漏帶 source，stockless earnings 會被擋。這是 contract hardening 後續，不阻塞這輪 root cause。

### A7 reasoning

NOT LGTM。handler 有寫 `setExpandedStock(stockCode)`，但 daily 端沒有真正消費這個 state。`DailyReportPanel.jsx` 只在 props destructure `expandedStock: _expandedStock` / `setExpandedStock: _setExpandedStock`，`rg` 沒看到 `_expandedStock` 或 `_setExpandedStock` 在 `DailyReportPanel`、`DailyEventReviewSections`、`DailyReadyState`、`StockBreakdownSection` 被使用。因此「點交給收盤分析後 focus 到該 stock」目前不成立，只是切到 daily tab。

Callsite 也不完整：

- `NewsFeedCard` 傳的是整個 news item，主要股票在 `relatedStocks[0].code`，A7 extractor 沒讀 `relatedStocks`，所以新聞卡 CTA 不會 focus。
- `InformationEventDrawer` 傳 `event.raw || event`。timeline event 本身有 normalized `stockCodes`，但 raw 可能只有原始 `stocks`；若 `stocks[0]` 是 object，現在會變成 `"[object Object]"`。
- `InformationContextBand` 的 header CTA 是 `onClick: onNavigateDaily`，會把 click event 當 payload 傳入；目前不 crash，仍會 `setTab('daily')`，但沒有 focus。
- `events.onNavigateDaily` 被 composer 提供，但 `EventsPanel` 沒 destructure / 沒傳給 `EventCard`，所以 events path 沒有實際 consumer。
- `useRouteNewsPage` 沒有 `onNavigateDaily`，`/portfolio/:id/news` route shell 的「交給收盤分析」仍是 `NewsAnalysisPanel` default noop；沒有導到 `/portfolio/:id/daily`，也沒有帶 `expandedStock` / query。

### 必選 challenge

我反駁 A7：`setExpandedStock` 不是 daily deep-link contract。它目前是 holdings/watchlist 展開 state，DailyReportPanel 沒有拿它去 scroll/highlight/filter 任何 daily stock section。A7 要算完整，至少需要一個 shared `extractPrimaryStockCode(eventLike)` 支援 `stockCodes/stocks/relatedStocks/code/ticker` 與 object rows，然後在 daily receiving side 消費 focus state，或改成 route/query contract，例如 `/portfolio/:id/daily?expandedStock=2330`；route shell `useRouteNewsPage` 也要補 handler。

### 測試與 grep evidence

- `npx vitest run tests/components/newsAnalysisPanel.test.jsx tests/components/eventsPanel.test.jsx tests/hooks/useRouteNewsPage.test.jsx`：59 tests passed。
- `rg 月營收公布截止|公布截止 .`：沒有舊 title 精準依賴；只剩 detail/test/docs/財報 copy。
- `rg onNavigateDaily ...`：news drawer/card/context band 有 callsite；events panel 沒實際使用；route news page 沒 handler。
- `rg expandedStock ... DailyReportPanel/DailyEventReviewSections/DailyReadyState/StockBreakdownSection`：daily 端沒有 focus consumer。

### 最終 verdict

Claude bundle 目前 **NOT LGTM**，原因只卡 A7。A3 與 A5 hardening 可以過；A7 需要補 receiving-side focus consumer + route shell handler，否則「交給收盤分析帶 focus」這個 root cause 沒解完。

### Self-score gate

- review-thoroughness: 9.7 — 看了 HEAD diff、三個 Claude files、`event-calendar.js` source 字串、title grep、A5 helper 行為、news/events/route callsites、daily consumer grep，並跑 3 個相關 test files。
- adversarial-rigor: 9.7 — challenge 指到實際 false contract：state 被寫入但 daily 沒 consumer，且 payload extractor 漏 `relatedStocks` / object stocks / route shell。
- decisiveness: 9.8 — 分項 LGTM/NOT 明確；整包不給 LGTM，阻塞點限定 A7。

## Round 6 · Codex re-review A7 fix · 2026-05-11

Note: review started on `ba78026`, then branch advanced to `2615764` during the review. Final gate below is against current HEAD `2615764`.

### 三維度（must = 10.0）

- correctness: 8.8
- regression-safety: 9.1
- completeness: 8.0

### 反駁

1. Route-shell writes `/portfolio/:portfolioId/daily?expandedStock=2330`, but route-shell daily never reads `location.search` back into `useBrainStore`. `useRouteDailyPage.js` only selects `expandedStock` from `useBrainStore`; `useRoutePortfolioRuntime.js` has `useLocation()` but no `expandedStock` hydration. Same-session click works because `useRouteNewsPage` calls `setExpandedStock` before `navigate`, but hard refresh / direct entry to `?expandedStock=2330` loses focus. This fails the explicit deep-link completeness check.

2. `StockBreakdownSection` does not actually do normalized uppercase matching on both sides. It uppercases `focusedStockCode`, but compares with raw `row.code` (`rows.find((row) => row.code === normalizedFocusCode)`). `normalizeStockBreakdownRows` preserves holding/report casing, so a payload normalized by `extractEventPrimaryStockCode` to `702157L` will not focus a row stored as `702157l`. Fix: normalize `row.code` with the same trim + uppercase path before comparing, and add a regression test.

3. The card receives `data-focused="true"` and `is-focused`, but `src/index.css` has no `.stock-breakdown-card.is-focused` rule. If the product requirement is “highlight + scroll”, current code only exposes a hook and scrolls; it does not visually highlight in the shipped UI.

4. Test coverage still has holes around the actual A7 click path. `tests/hooks/useRouteNewsPage.test.jsx` says navigation URL assertion lives in `tests/routes/routePages.actions.test.jsx`, but grep shows no `onNavigateDaily` / `expandedStock` assertion there. `InformationEventDrawer` and `NewsFeedCard` also do not have click tests proving payload -> handler -> focus contract. `2615764` correctly fixed `news.onNavigateDaily` to use the shared extractor, but the missing tests are why this is not a 10/10 gate.

### LGTM？

NO. Specific fixes before LGTM:

- Hydrate route-shell daily from `?expandedStock=` into `useBrainStore` before rendering `DailyReportPanel`, or pass a route-derived `expandedStock` prop directly to the daily panel.
- Normalize both `focusedStockCode` and `row.code` in `StockBreakdownSection` before matching, then test mixed-case warrant / suffix codes.
- Add a visible `.stock-breakdown-card.is-focused` style if “highlight” is part of the A7 acceptance criteria.
- Add route/page-level tests that click the drawer/card CTA and assert navigation plus the focused daily row, including a direct `/portfolio/me/daily?expandedStock=2330` entry test.

### Self-score gate

- review-thoroughness: 10.0 — traced helper, composer, route shell, current mounted news/drawer/card callsites, daily consumer, URL hydration, CSS hooks, and ran the three new targeted tests (`41 passed`).
- adversarial-rigor: 10.0 — found remaining contract gaps after the `2615764` follow-up: route deep-link refresh loss, asymmetric code normalization, missing visual highlight, and test claim mismatch.
- decisiveness: 10.0 — under the must-be-10 rule, any one of these blocks LGTM; verdict is NO.

## Round 7 · Codex re-review A7 d3a02bd · 2026-05-11

### 三維度 (must = 10.0)

- correctness: 9.2
- regression-safety: 9.0
- completeness: 8.6

### 反駁

Round 6 的 4 個 specific fixes 在 route-shell / component 層都有補上：`useRouteDailyPage` 會從 `?expandedStock=` hydrate 並 uppercase；`StockBreakdownSection` 比對前會 normalize `row.code`；`.stock-breakdown-card.is-focused` 有 left rule + soft halo；`InformationEventDrawer` CTA click 會呼叫 `onClose()` 再把 `event.raw || event` 傳給 `onNavigateDaily`。Targeted tests 也過了：`npm run test:run -- tests/hooks/useRouteDailyPage.test.jsx tests/components/newsAnalysisPanel.test.jsx tests/components/DailyReadyState.test.jsx tests/lib/extractEventPrimaryStockCode.test.js` => 4 files / 86 tests passed.

但 A7 還不是 10/10，因為 deep-link contract 沒覆蓋目前穩定 production entry。`src/App.routes.jsx` 明確寫 route-shell 不是 current production runtime，穩定入口仍是 `src/main.jsx -> src/App.jsx`。在 canonical AppShell，`useAppShellUiState.restoreTabForPortfolio()` 先處理 `readExpandedStockFromWindow()`，再處理 path-driven tab；所以 direct entry `/portfolio/me/daily?expandedStock=2330` 會被當成 holdings expanded state，切到 `holdings` 並保留 query，而不是 daily focus。`d3a02bd` 補的是 `useRouteDailyPage`，只關上 migration shell 的 refresh gap，沒有關上 shipped AppShell 的 direct-link gap。

第二個 weakness 是 no-stock CTA 會保留 stale focus。`useRouteNewsPage.onNavigateDaily`、composer `events.onNavigateDaily`、composer `news.onNavigateDaily` 都只有 `if (stockCode) setExpandedStock(stockCode)`，extractor 回 null 時仍 navigate / setTab daily，但不清掉前一次 `expandedStock`。這代表先從 2330 事件進 daily，再點 FOMC / `InformationContextBand` 這種無股票 payload，daily 仍可能 highlight 2330。這不是 graceful degradation；這是錯誤 attribution。

第三個 weakness 是 regression coverage 還沒鎖住這兩條路徑。新 drawer tests 沒測 `raw` 缺席時 fallback 傳 full event，也沒測 close-before-navigate call order；`useRouteNewsPage.test.jsx` 仍只驗 extractor 被呼叫，沒有驗 `setExpandedStock` 或 navigate URL；也沒有 canonical AppShell `/daily?expandedStock=` direct entry test。

### LGTM？

NO. Specific fixes before LGTM:

- In canonical `useAppShellUiState`, make `/portfolio/:id/daily?expandedStock=2330` resolve to tab `daily` with `expandedStock='2330'`, not holdings. Add a regression test in `tests/hooks/useAppShellUiState.test.jsx`.
- In all A7 navigate handlers, clear the daily focus when extractor returns null, or split this into a dedicated `dailyFocusedStock` state so holdings expansion and daily focus do not leak into each other. Add a no-stock CTA-after-previous-focus test.
- Strengthen CTA tests: verify drawer raw-present and raw-absent payloads, and verify `onClose` happens before `onNavigateDaily` if that ordering is part of the contract.

### Self-score gate

- review-thoroughness: 10.0 — traced the d3a02bd diff, route-shell hook, canonical AppShell URL hydration, composer handlers, drawer payload, daily consumer, focused card CSS, row normalization, legacy callsites, and targeted tests.
- adversarial-rigor: 10.0 — the blocking challenge is not cosmetic: the current production entry can misroute `/daily?expandedStock=...`, and no-stock CTAs can preserve an unrelated highlighted stock.
- decisiveness: 10.0 — because at least one dimension is below 10.0, LGTM is NO under CLAUDE.md 鐵律 6（mutual QA 10/10）.

## Round 8 · Codex re-review A7 b292c87 · 2026-05-11

### 三維度 (must = 10.0)

- correctness: 9.3
- regression-safety: 8.9
- completeness: 8.7

### 反駁

`b292c87` 修掉 Round 7 的兩個主要 production blocker，但還不是 10/10。

已確認正確的部分：

- `/portfolio/:id/daily?expandedStock=2330`、`/news?expandedStock=2330`、`/research?expandedStock=2330` 不會再被 `expandedStock` query hijack 到 holdings。`useAppShellUiState.js:188-192` 對所有 non-holdings `PATH_DRIVEN_TAB` short-circuit；`research` 來自 `buildPortfolioTabs()`，所以走同一條 branch。
- 不能把 `holdings` 放進這個優先分支。`/portfolio/:id/holdings?expandedStock=2330` 必須保留 row expansion backward compat；現有流程會跳過 non-holdings branch，落到 `nextExpandedStock` branch，把 tab 設為 `holdings`。
- popstate 的新 branch 不會破壞 holdings + stock 轉場：`setExpandedStock(nextExpandedStock)` 先跑，只有 `nextPathDrivenTab !== 'holdings'` 才 early return；`/holdings?stock=2330` 仍會因 `nextDetailStockCode` 進 holdings。
- `setExpandedStock(stockCode || null)` 會讓 same-session no-stock CTA 清掉 DailyReadyState 的 `focusedStockCode`，Daily panel 消費路徑是 `DailyReportPanel -> DailyReadyState -> StockBreakdownSection`。

Blocking weakness：

1. Canonical AppShell 的 no-stock CTA 只清 memory state，沒有清 URL state。`usePortfolioPanelsContextComposer.js:725-727` / `788-790` 會 `setExpandedStock(null)` 再 `setTab('daily')`；但 `useAppShellUiState.js:129-131` 的 `writeTabPathToWindow()` 會原樣保留 `window.location.search`。所以如果目前 URL 是 `/portfolio/me/news?expandedStock=2330`，點 FOMC / no-stock CTA 會變成 `/portfolio/me/daily?expandedStock=2330`，當下 state 是 null，但 refresh、share link、或 history forward 會從 URL 重新 hydrate 2330。這代表 Round 7 的 stale focus blocker 只在 same-session render 被清，沒有在 deep-link contract 被清。

2. 新測試沒有鎖住這個 canonical URL cleanup path。`useRouteNewsPage` route-shell 會在 stockCode null 時導到 `/daily` 無 query，這條 OK；但 current production runtime 是 canonical AppShell，composer handlers 沒有等價測試。也缺 popstate non-holdings path priority test，以及 `/research?expandedStock=` 的顯式 test。程式碼看起來會過，但 10/10 gate 需要 regression lock。

3. shared `expandedStock` 仍同時代表 holdings row expansion、watchlist expansion、daily focus。這次 `setExpandedStock(null)` 是合理 workaround，因為 no-stock CTA 的正確 daily 行為比保留 holdings 展開更重要；但它確實會把 holdings 已展開 row 一起收掉。若要把 UX 做滿，應拆成 `dailyFocusedStock` 與 `expandedStock`，或至少讓 daily CTA 專用 helper 同步管理 URL + focus，不再讓 holdings state 承擔 route focus contract。

4. `InformationContextBand` 的 `onClick: onNavigateDaily` 會把 mouse event 當 payload。extractor 目前會安全回 null，然後清 focus、切 daily。以這個 header CTA 的語意來看是合理的 portfolio-level handoff；但它是靠 extractor 寬容 mouse event 才成立，最好改成 `onClick={() => onNavigateDaily(null)}`，讓「無 stock payload」成為顯式 contract。

### LGTM？

NO.

Specific fixes before LGTM:

- Add canonical AppShell URL focus helper for A7 CTA navigation. For stock payload, set `expandedStock=CODE` before/while moving to `/daily`; for no-stock payload, delete `expandedStock` from the query before/while moving to `/daily`, preserving unrelated query params only when intentional.
- Add a regression test proving canonical no-stock CTA from `/portfolio/me/news?expandedStock=2330` lands on `/portfolio/me/daily` without `expandedStock` and leaves `expandedStock === null`.
- Add explicit popstate path-priority tests for `/daily?expandedStock=2330` and `/news?expandedStock=2330`, plus a `/research?expandedStock=2330` restore test.
- Make `InformationContextBand` call `onNavigateDaily(null)` explicitly.
- Decide whether to split `dailyFocusedStock` from holdings/watchlist `expandedStock`. Not strictly required to fix the stale URL blocker, but it is the clean model if this interaction will keep expanding.

### Verification

`npm run test:run -- tests/hooks/useAppShellUiState.test.jsx tests/hooks/useRouteNewsPage.test.jsx tests/hooks/useRouteDailyPage.test.jsx tests/lib/extractEventPrimaryStockCode.test.js tests/components/DailyReadyState.test.jsx` => 5 files / 70 tests passed.

### Self-score gate

- review-thoroughness: 10.0 — reviewed `b292c87` diff, current hook source, route shell, daily focus consumer, holdings consumer, legacy InformationContextBand, tests, and audit history.
- adversarial-rigor: 10.0 — found the remaining URL/state split bug rather than stopping at same-session state clearing.
- decisiveness: 10.0 — under CLAUDE.md 鐵律 6（mutual QA 10/10）, any dimension below 10 blocks LGTM; verdict is NO.

## Round 9 · Codex re-review A7 45e7af3 · 2026-05-11

### 三維度 (must = 10.0)

- correctness: 9.1
- regression-safety: 9.0
- completeness: 8.8

### 反駁

`45e7af3` 修掉 Round 8 的主要 stale `?expandedStock=` bug，但還不是 10/10。`writeExpandedStockToWindow()` 只讀寫 `expandedStock`，沒有處理 canonical alias `expandedHoldingCode`。讀取端卻會先把 `expandedHoldingCode`，以及 `drawer` / `stock` fallback，放進 `captureState.expandedHoldingCode`，再由 `readExpandedStockFromWindow()` 優先回傳它。

Blocking weakness：

1. `setExpandedStock(null)` 對 `?capture=canonical&expandedHoldingCode=702157` 不會清 URL。`writeExpandedStockToWindow()` 的 `currentValue` 只看 `params.get('expandedStock')`，所以 current/target 都是空字串時會 early return；`expandedHoldingCode=702157` 留在 URL，refresh 又會 hydrate stale focus。

2. `setExpandedStock('2330')` 在同一種 URL 也會留下舊 alias。結果可能變成 `?capture=canonical&expandedHoldingCode=702157&expandedStock=2330`，但下一次讀取仍會優先拿 `expandedHoldingCode=702157`，不是 helper 剛寫的 `expandedStock=2330`。

3. `resetTransientUiState()` 會先 `setExpandedStock(null)`，再清 detail 的 `stock` / `drawer` alias；但它同樣不會清 `expandedHoldingCode`。這代表 canonical capture / share-link path 還有一條 refresh rehydrate stale focus 的路徑。

已確認正確的部分：

- 一般 `?expandedStock=2330` 會被 `setExpandedStock(null)` 清掉，並保留其他 query params / hash，因為 helper 只透過 `URLSearchParams` 改單一 key 後重組 URL。
- `setExpandedStock` 是空 deps `useCallback`，identity 穩定；SSR / no-window path 由 reader/helper 的 `typeof window === 'undefined'` guard 擋住。
- 新增 deps 不會導致無限 render：`setExpandedStock` 本身穩定，`replaceState` 不會 fire `popstate`，React 對相同 primitive state 也會 bail。
- `setDetailStockCode()` 的 dual-write 對 `/holdings?stock=` backward compat 可接受；舊 stock-only URL 被補成 `stock+expandedStock` 是合理收斂。
- route-shell `useRouteDailyPage` hydrate 已有 `normalized === expandedStock` guard；URL 已是該值時不會 loop。

Specific fixes before LGTM：

- Treat `expandedHoldingCode` as an alias in the write path. On clear, delete both `expandedStock` and `expandedHoldingCode`; on set, either update/delete `expandedHoldingCode` so it cannot outrank the explicit `expandedStock`, or change read precedence so explicit `expandedStock` wins when both are present.
- Make the early-return compare the effective URL focus, not only `params.get('expandedStock')`; stale alias state must not short-circuit cleanup.
- Add `useAppShellUiState` regression tests for `setExpandedStock(null)` and `setExpandedStock('2330')` starting from `?capture=canonical&expandedHoldingCode=702157`, plus a `resetTransientUiState()` test that proves no alias survives.

### LGTM？

NO

### Verification

`npm run test:run -- tests/hooks/useAppShellUiState.test.jsx tests/hooks/useRouteDailyPage.test.jsx tests/hooks/useRouteNewsPage.test.jsx tests/components/DailyReadyState.test.jsx tests/lib/extractEventPrimaryStockCode.test.js` => 5 files / 72 tests passed.

### Self-score gate

- review-thoroughness: 10.0 — reviewed `45e7af3` diff, current hook source, canonical capture alias reader, route shell, composer callsites, DailyReportPanel consumer, tests, and audit history.
- adversarial-rigor: 10.0 — challenged the new helper against the alias precedence path, not only the happy `?expandedStock=` query.
- decisiveness: 10.0 — under CLAUDE.md 鐵律 6（mutual QA 10/10）, the alias cleanup gap blocks LGTM; verdict is NO.

## Round 10 · Codex re-review A7 17e78bb · 2026-05-11

### 三維度 (must = 10.0)

- correctness: 10.0
- regression-safety: 10.0
- completeness: 10.0

### 反駁

1. 我反駁「set 路徑 delete `expandedHoldingCode` 可能破 capture tooling，所以需要 `{ keepCanonicalAlias: true }`」。不需要。`expandedHoldingCode` 是 accepted input alias，不是 writer 的 canonical output。舊的 `/portfolio/me/holdings?capture=canonical&expandedHoldingCode=702157` 仍會在 initial read hydrate；互動後 writer 保留 `capture=canonical`，只把 focus contract 收斂成 `expandedStock`，這正好避開 reader 仍優先 alias 的 stale precedence。

2. 我反駁 equality shortcut。`if (currentExpandedStock === targetValue && currentAlias === '') return` 是正確條件：只有主 key 已等於目標且 alias 不存在才短路。`?expandedHoldingCode=702157` + clear 不會短路；`?expandedHoldingCode=2330&expandedStock=2317` + `setExpandedStock('2330')` 也不會短路，因為 `currentExpandedStock !== targetValue`，會 rewrite 成單一 `expandedStock=2330`。

3. 我反駁「`drawer` / `stock` 是第三個必清 focus alias」。它們是 detail drawer contract，不是 expanded focus writer 的 output contract。`readCanonicalCaptureStateFromWindow()` 把 `drawer/stock` fallback 進 expanded focus 是為了 `/holdings?drawer=` 和 `/holdings?stock=` 的 detail deep-link 也展開對應 row；若 `setExpandedStock(null)` 順手刪它們，會把 drawer deep-link 誤清。真正 reset path 已經先 `setExpandedStock(null)` 再 `writeDetailStockCodeToWindow(null)`，會清 `expandedStock`、`expandedHoldingCode`、`stock`、`drawer`。

4. `capture=canonical` 沒清是對的。這個 flag 是 designer / screenshot mode 的 shell contract，不是 focus state；清 focus 不應退出 canonical capture mode。

### LGTM？

YES

### Verification

- `npm run test:run -- tests/hooks/useAppShellUiState.test.jsx tests/hooks/useRouteNewsPage.test.jsx tests/hooks/useRouteDailyPage.test.jsx tests/components/DailyReadyState.test.jsx tests/lib/extractEventPrimaryStockCode.test.js` => 5 files / 74 tests passed.

### Self-score gate

- review-thoroughness: 10.0 — reviewed `17e78bb` diff, current `useAppShellUiState` reader/writer/restore/popstate/reset paths, route-shell daily/news A7 handlers, holdings drawer fallback semantics, canonical visual charter URLs, and audit history.
- adversarial-rigor: 10.0 — specifically attacked alias precedence, capture tooling compatibility, mixed `expandedHoldingCode` + `expandedStock` URLs, `drawer/stock` fallback, and browser back/popstate canonicalization.
- decisiveness: 10.0 — all three gates are at 10.0; LGTM is YES under CLAUDE.md 鐵律 6（mutual QA 10/10）.

## Round 11 · Codex review PR #65 fc8f49a · 2026-05-11

### 4 維度 (must = 10.0 each)

- correctness: 10.0
- regression-safety: 10.0
- completeness: 10.0
- live verification: 10.0 (screenshot: `.tmp/sprint-b/pr65-live-verify/drawer-portal-hit-test.png`)

### 反駁 Claude

1. 我反駁「這個只靠 unit regression 就能給 10/10」。JSDOM 可以證明 overlay 離開 render container，但不能證明真實 hit-test。這輪用 build 後 `dist` 跑 Playwright：`document.elementFromPoint(CTA center)` 回到 `BUTTON`，`getComputedStyle(cta).pointerEvents === "auto"`，才是 A7 root cause 的必要證據。

2. 我反駁「z-index 60 vs 120 可能代表排序 bug」。`InformationEventDrawer` 是 news panel active tab 的 drawer；`HoldingDetailPane` 是 holdings panel active tab 的 drawer，`AppPanels` 只 mount active panel。就算測試強行同時 mount，`HoldingDetailPane` 的 `zIndex: 120` 在 `InformationEventDrawer` 的 `zIndex: 60` 上方，排序是 deterministic，不是這次 portal fix 的 regression。

3. 我反駁「還可能有同類 news CTA 被 `body.drawer-open #root` 卡住」。`InformationContextBand`、`NewsFeedCard`、`NewsFeedSection` 的 CTA 都是 inline content，不會加 `body.drawer-open`；其他 blocking modal 走 `OverlayPortal` 到 `document.body`。這次 root-cause path 只剩未 portal 的 event drawer，已補上。

### LGTM？

YES

### Evidence

- Correctness：`InformationEventDrawer` 現在 `createPortal(pane, document.body)`，且 guard 是 `typeof document === 'undefined' || !document.body`，matching `HoldingDetailPane`。`useEffect` 仍加 `body.drawer-open`，CSS 仍只 dim / disable `#root`，portal 後 drawer 是 body sibling；Escape listener 在 `window` 上，portal 不改 keydown path。
- Regression safety：`npm run test:run -- tests/components/newsAnalysisPanel.test.jsx tests/components/HoldingDetailPane.test.jsx tests/components/holdingDetailPane.layout.test.jsx` => 3 files / 64 tests passed。新增 regression 證明 overlay 不在 render container、在 `document.body`；既有 `screen.*` drawer tests 仍 doc-wide 找得到。
- Completeness：grep `createPortal|role="dialog"|aria-modal|position: fixed|drawer|modal|backdrop` 後，`OverlayPortal` users (`Dialogs`, `WatchlistEditor`, `TradeDisclaimerModal`, `CmdKPalette`) 已 portal；`OnboardingTour`/Header fixed UI 不使用 `body.drawer-open`；news inline CTAs 沒有 drawer hit-test path。
- Live verification：`npm run build` passed；`npx serve dist -l 5173` 對 deep route 404，因此用同一個 built `dist` 以 `npx serve -s dist -l 5173` 開 SPA fallback。`node .tmp/sprint-b/pr65-live-verify/pr65-drawer-pointer-hit-test.mjs` passed，DOM snapshot: `.tmp/sprint-b/pr65-live-verify/drawer-portal-hit-test.dom.json`。結果包含 `selectedOverlayParentIsBody: true`, `overlayInRoot: false`, `rootPointerEvents: "none"`, `hitIsCta: true`, URL `/portfolio/me/daily?newsView=timeline&expandedStock=3017`, `focusedCardCount: 1`。
