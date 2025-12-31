# 「本週台股大事」四週輪播 pilot

- 日期：2026-08-14
- 狀態：四週 pilot 流程契約；不是發布授權，也沒有外部排程
- 共識來源：`.tmp/ep46-weekly-card-policy/three-way-review.md` Round B–E 原文互評與相互簽字
- 實作位置：`docs/self-media/podcast/tools/weekly-market-events.*`

## 決策

新增獨立輪播產品「本週台股大事」，回答：完整交易週內，哪些**已發生、已確認**的新事實，會讓台股散戶重算規則、獲利、現金流、時程或供需。

它不是週三 `sector_board.actual` 的行情榜，也不是週五《下週誰先表態》的第五張卡。EP46 現有四張卡、公開計分母體、Notion 與 Podcast 稿都不因本 decision 改動。

## 四週 pilot 契約

- 每週 0–3 件；0 件直接跳過，不發「本週無大事」空卡。
- 只收 `confirmed`。收盤後才確認的事件滾到下一期，禁止把 partial 當完整週。
- 每件都要有 state transition、scope、散戶 payoff 與 novelty。市場規則／政策優先，其次看影響公司數、權重或成交值 Top 10、狀態新鮮度。
- 每件要有官方／公司 primary source，加上一個 publisher 與 domain 都獨立的 second source；兩者都保留完整日期、published time、URL 與 raw SHA-256。
- 同 issuer 每週最多 1 件，同 category 最多 2 件。
- 禁止複製週三的漲跌排行、代表股 bars、領漲／落後族群；禁止複製週五的法人張數、Q1–Q4、overflow 或 forward roster。
- 可做受控 `podcast_companion`：badge 固定「本集重點」，claim、event date、primary number、source-set hash 必須與 current Podcast artifact 同源；不得新增因果、預測、推薦或目標價。

## 產物與命名

既有 `collect-weekly-scorecard.mjs` 會產生 `weekly-scorecard-<date>-weekly-events.json`，該檔是公司行動資料。新產品不得使用 `weekly-events.*` 這個模糊名稱，固定為：

- `tools/weekly-market-events.schema.json`
- `tools/weekly-market-events.template.json`
- `ep<N>/weekly-market-events.draft.json`
- `ep<N>/weekly-market-events.json`
- `weekly-market-events-history.jsonl`

History 只在實際發布後 append `event_id＋state_version`；同一版本不得覆寫或再次入選。Renderer 未列入本輪 scaffold；後續若出卡，只能讀 checker PASS 的 canonical JSON。

## 機械 gate

`check-weekly-market-events.mjs` fail-closed 驗：

1. closed JSON schema、0–3 件與 0 件跳過；
2. confirmed-only、完整日期與星期、收盤確認時序；
3. primary＋independent second source 與 source hash；
4. scope／payoff／state transition／history novelty；
5. issuer／category 容量與固定 selection order；
6. Wednesday actual／Friday forward current artifact hash 與禁複製詞；
7. Podcast companion 的 claim／date／number／source-set exact equality；
8. 週日 12:00、Asia/Taipei，以及 `external_scheduler_installed=false`。

合法與違規兩側測試同批交付；schema PASS 只證流程契約，不代表內容、視覺或發布已獲主持人核准。

## 節奏與評估

四週都先規劃週日 12:00。週六保留給雙證、去重、render 與 1080／240px／contact view 視讀；只有四週都證明週五晚能完成全部 gates，才另開 decision 討論提前。

Pilot 只評估事件供給、overlap 淘汰率、製作工時、首輪視覺通過率、收藏與分享；不得因點閱率回頭放寬 selection gates。這條四週 pilot 與《誰先表態》Q2 規則或任何八週策略觀察互相獨立，不混算效果。

## 明確不做

- 不抓本週事件資料，不生成 EP46 事件內容、HTML 或 PNG。
- 不修改 EP46 四張既有卡。
- 不寫 Notion、不貼 IG、不 mark-published。
- 不安裝 cron、launchd、GitHub Actions 或社群平台排程。
