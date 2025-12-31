# 台股 margin/shareholding 早於 21:00 的來源研究

**日期**: 2026-05-11  
**研究者**: Codex  
**動機**: Bug 2 RCA · dailyReport 卡 t0-preliminary 因 FinMind 等到 21:00 才更新

## 先講結論

1. FinMind public GitHub repo 不是台股資料 crawler 後端，只有 SDK/client；無法從 open-source repo 看到 `TaiwanStockMarginPurchaseShortSale` / `TaiwanStockShareholding` 的真實 crawler URL 或 cron。真實來源需靠欄位對照與官方 endpoint 實測反推。
2. 專案目前的 `shareholding` 不是 TDCC「集保庫存/股權分散表」，而是 FinMind `TaiwanStockShareholding` = 每日「外資及陸資持股」。這個資料與 TWSE `MI_QFIIS` / TPEx `qfii_result` 欄位一一對得上；TWSE eShop 明確寫外資投資持股統計每日 16:30 及 21:00 各產生一次，所以 `shareholding` 可以先繞過 FinMind。
3. `margin` 的官方 direct JSON 也和 FinMind 欄位一一對得上，但 TWSE eShop 對「融資融券餘額」仍寫每日 21:00 產生。Goodinfo 在 21:52 實測已有 2026-05-11 台積電資料且值和 TWSE 完全一致，但本次沒有證據證明它 17:00 已完整可用；因此 production primary 應先接 TWSE/TPEx 官方 direct endpoint，加上 17:00-21:00 first-success telemetry，而不是先依賴第三方 scraping。

## 來源比較

| Source               | margin                               | shareholding                                | publish time                                                              | auth                | 風險                                                                  |
| -------------------- | ------------------------------------ | ------------------------------------------- | ------------------------------------------------------------------------- | ------------------- | --------------------------------------------------------------------- |
| FinMind API          | `TaiwanStockMarginPurchaseShortSale` | `TaiwanStockShareholding` 外資持股          | docs: Mon-Fri 21:00                                                       | token/API           | 現有 lag source；不可解 Bug 2                                         |
| TWSE public web JSON | `exchangeReport/MI_MARGN`            | `fund/MI_QFIIS`                             | margin: 晚間彙整即時公布 / eShop 21:00；shareholding: eShop 16:30 + 21:00 | none                | 官方、低資料風險；需遵守使用條款與限流                                |
| TPEx public web JSON | `margin_bal_result.php`              | `qfii_result.php`                           | daily；實測 21:52 有 T-day                                                | none                | 官方、低資料風險；publish time 未在頁面明示                           |
| TDCC OpenData        | no                                   | 股權分散表/集保戶持股分級，weekly           | 每週最後營業日營業結束後                                                  | none                | 不是 current `shareholding`，只能接另一個 weekly dataset              |
| twsthr.info          | no                                   | TDCC weekly 衍生整理                        | latest date = 2026-05-08；更新時間未找到                                  | none                | 個人站、ASP.NET HTML、法律/穩定性風險高                               |
| Goodinfo             | HTML table                           | no current daily foreign holding equivalent | 實測 21:52 有 T-day margin                                                | none, but JS/cookie | 無穩定 JSON；robots disallow `/System/WebService/`；只建議 diagnostic |
| Wantgoo              | internal endpoints visible           | no                                          | historical endpoint 實測只到 2026-05-08；live endpoint 400                | none for page       | internal API/stability risk；不建議 primary                           |
| CMoney 籌碼K         | app/page                             | app/page                                    | 公開說明約 16:00-21:00 陸續匯入，完整約 21:00/21:30                       | app/login likely    | 無公開穩定 API；不建議 primary                                        |
| HiStock              | margin/shareholder pages             | TDCC weekly page                            | TDCC weekly latest date visible                                           | none                | HTML aggregator；可觀察，不建議 primary                               |

## 詳細實測

### 既有研究與專案 schema

`docs/research/taiwan-stock-data-sources-v3-deep.md` 只有提到付費 TEJ：

- `TWN/APISHRACT`：三大法人、融資券、當沖。
- `TWN/APISHRACTW`：集保庫存。

它沒有深入驗證 margin/shareholding 官方 publish time。

專案內對應關係：

- `src/lib/dataAdapters/finmindDatasetRegistry.js`: `margin -> TaiwanStockMarginPurchaseShortSale`
- `src/lib/dataAdapters/finmindDatasetRegistry.js`: `shareholding -> TaiwanStockShareholding`
- `api/finmind.js` 的 `transformShareholding` 欄位是 `foreignShares`, `foreignRemainingShares`, `foreignShareRatio`, `foreignRemainRatio`, `sharesIssued`, `declaredAt`。

這表示 current `shareholding` 是每日外資/陸資持股比率，不是 TDCC weekly 股權分散表。

### FinMind GitHub source trace

Repo: <https://github.com/FinMind/FinMind>

實測 clone 後搜尋：

- `FinMind/data/data_loader.py`
  - `taiwan_stock_margin_purchase_short_sale(...)` 只是呼叫 `get_data(dataset=Dataset.TaiwanStockMarginPurchaseShortSale, ...)`
  - `taiwan_stock_shareholding(...)` 只是呼叫 `get_data(dataset=Dataset.TaiwanStockShareholding, ...)`
- `FinMind/data/finmind_api.py`
  - API target 是 `https://api.finmindtrade.com/api/v4/data`
- `FinMind/crawler/`
  - 未找到台股 margin/shareholding crawler；只有少數其他 crawler。

結論：public repo 無法證明 FinMind 從哪個官方/第三方 URL 抓，也看不到 cron 是否 21:00。能確認的是 FinMind docs 自己對這兩個 dataset 標 21:00：<https://finmind.github.io/tutor/TaiwanMarket/Chip/>

### FinMind/jcv-dev schema verification

實測 jcv-dev:

```bash
curl 'http://34.80.207.76/api/finmind?dataset=shareholding&code=2330&start_date=2026-04-01'
```

回傳重點：

- `count = 26`
- latest dates include `2026-05-11`, `2026-05-08`, `2026-05-07`...
- sample `2026-05-11`:
  - `foreignShares = 18308634888`
  - `foreignRemainingShares = 7623889633`
  - `foreignShareRatio = 70.6`
  - `foreignRemainRatio = 29.39`
  - `sharesIssued = 25932524521`
  - `declaredAt = 2025-11-25`

這是 daily trading-day row，不是 weekly TDCC。

```bash
curl 'http://34.80.207.76/api/finmind?dataset=margin&code=2330&start_date=2026-05-01'
```

sample `2026-05-11`:

- `marginBuy = 1803`
- `marginSell = 1012`
- `marginBalance = 27402`
- `marginPrevBalance = 26631`
- `shortBuy = 15`
- `shortSell = 2`
- `shortBalance = 103`
- `shortPrevBalance = 116`

### TWSE public endpoints

#### TWSE margin

Page: <https://www.twse.com.tw/zh/page/trading/exchange/MI_MARGN.html>  
JSON: <https://www.twse.com.tw/exchangeReport/MI_MARGN?response=json&date=20260511&selectType=ALL>

實測 2026-05-11 21:52 CST:

```json
{
  "date": "20260511",
  "stat": "OK",
  "code2330": [
    "2330",
    "台積電",
    "1,803",
    "1,012",
    "20",
    "26,631",
    "27,402",
    "6,483,131",
    "15",
    "2",
    "0",
    "116",
    "103",
    "6,483,131",
    "0",
    " "
  ]
}
```

這與 jcv-dev FinMind `margin` 的 2026-05-11 數字完全一致，幾乎可確定 FinMind source 或 upstream source 是 TWSE/TPEx 官方表。

Publish time evidence:

- TWSE public report 說明：「待各授信機構整體作業結束且傳輸完成，復經本公司彙整後於當日晚間即時公布於本公司網站」。
- TWSE eShop「融資融券餘額」商品頁寫「約於每一交易日21:00產生」：<https://eshop.twse.com.tw/zh/product/detail/388dd3a09824427d8c01a9d2b21e820b>

注意：`https://openapi.twse.com.tw/v1/exchangeReport/MI_MARGN` 在本次實測仍是 2026-05-08 的值，不適合拿來解 T-day freshness；要用 `www.twse.com.tw/exchangeReport/MI_MARGN?...date=YYYYMMDD`。

#### TWSE shareholding / foreign holding

Page: <https://www.twse.com.tw/zh/trading/foreign/mi-qfiis.html?select2=02>  
JSON: <https://www.twse.com.tw/fund/MI_QFIIS?response=json&date=20260511&selectType=ALLBUT0999>

實測 2026-05-11 21:52 CST:

```json
{
  "date": "20260511",
  "stat": "OK",
  "code2330": [
    "2330",
    "台積電",
    "TW0002330008",
    "25,932,524,521",
    "7,623,889,633",
    "18,308,634,888",
    29.39,
    70.6,
    "100.00",
    "100.00",
    "",
    "114/11/25"
  ]
}
```

這與 jcv-dev `shareholding` 的 `foreignRemainingShares`, `foreignShares`, `foreignRemainRatio`, `foreignShareRatio`, `declaredAt` 完全一致。

Publish time evidence:

- TWSE eShop「外資投資持股統計」寫「約於每一交易日16:30及21:00各產生一次」，資料週期每日：<https://eshop.twse.com.tw/zh/product/detail/fc2ca33908244644b066e0f12cb8efe5>
- 政府資料開放平臺對 TWSE 外資/陸資持股類股比率資料標「更新頻率 每1日」「免費」「政府資料開放授權條款」：<https://data.gov.tw/dataset/11655>

### TPEx public endpoints

#### TPEx margin

Page: <https://www.tpex.org.tw/zh-tw/mainboard/trading/margin-trading/transactions.html>  
JSON: <https://www.tpex.org.tw/web/stock/margin_trading/margin_balance/margin_bal_result.php?l=zh-tw&o=json&d=115/05/11>

實測 2026-05-11 21:52 CST:

```json
{
  "date": "20260511",
  "tableDate": "115/05/11",
  "totalCount": 897,
  "code6488": [
    "6488",
    "環球晶",
    "7,252",
    "744",
    "892",
    "6",
    "7,098",
    "147",
    "5.93",
    "119,528",
    "330",
    "68",
    "28",
    "0",
    "370",
    "16",
    "0.3",
    "119,528",
    "14",
    ""
  ]
}
```

TPEx OpenAPI `https://www.tpex.org.tw/openapi/v1/tpex_mainboard_margin_balance` 在同次實測仍是 `1150508`，不適合 T-day freshness；要用上面的 web JSON endpoint。

#### TPEx shareholding / foreign holding

Page: <https://www.tpex.org.tw/zh-tw/mainboard/trading/major-institutional/stock-ocfi.html>  
JSON: <https://www.tpex.org.tw/web/stock/3insti/qfii/qfii_result.php?l=zh-tw&o=json&d=115/05/11>  
OpenAPI: <https://www.tpex.org.tw/openapi/v1/tpex_3insti_qfii>

實測:

```json
{
  "date": "115/05/11",
  "totalCount": 887,
  "code6488": [
    "52",
    "6488",
    "環球晶",
    "478,113,725",
    "333,966,719",
    "144,147,006",
    "69.85%",
    "30.14%",
    "100%",
    ""
  ]
}
```

政府資料開放平臺對「上櫃僑外資及陸資持股比例排行表」標「更新頻率 每1日」「免費」，OAS 指到 TPEx OpenAPI：<https://data.gov.tw/dataset/20214>

### TDCC

Page: <https://www.tdcc.com.tw/portal/zh/smWeb/qryStock>  
CSV: <https://opendata.tdcc.com.tw/getOD.ashx?id=1-5>

官方頁面說明：現行資料是以各集保戶每週最後一個營業日營業結束後的證券存摺登載餘額，經 ID 歸戶後，依持股分級呈現人數、股數、佔集保庫存比例。

CSV 實測 latest:

```csv
資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%
20260508,2330  ,1,2046777,245296112,0.94
...
20260508,2330  ,15,1504,22193600297,85.58
20260508,2330  ,17,2553783,25932524521,100.00
```

結論：TDCC 是 weekly holder distribution，不是 current project `shareholding`。如果產品文字說「集保庫存」，應另接 `TaiwanStockHoldingSharesPer` 類型；不能拿來替代目前的 daily foreign holding。

### twsthr.info

Robots: <https://norway.twsthr.info/robots.txt>  
Page: <https://norway.twsthr.info/StockHolders.aspx?stock=2330>

實測結果：

- `StockHolders.aspx?stock=2330` exists。
- title: `神秘金字塔 - 股權分散表`
- latest xAxis/date: `20260508`
- latest detail row:
  - 集保總張數 `25,932,525`
  - 總股東人數 `2,553,783`
  - `>1000張大股東持有百分比 85.58`

這與 TDCC `20260508` weekly distribution 對得上。它可當 TDCC weekly 的 human-readable fallback，但不是 `TaiwanStockShareholding` 替代品。

風險：

- 個人站、HTML/ASP.NET，沒有穩定 API contract。
- robots 沒看到傳統 `Disallow`，但有 AI/content-signal 與 EU Article 4 reservation 文字；production 抓取前仍需法律確認。

### Goodinfo

Robots: <https://goodinfo.tw/robots.txt>  
Page: <https://goodinfo.tw/tw/ShowMarginChart.asp?CHT_CAT=DATE&STOCK_ID=2330>

實測：

- no-cookie curl 先回 JS 初始化頁，設 `CLIENT_KEY` 後才導到資料頁。
- robots 允許一般 `/tw/` 頁面，但明確 `Disallow: /System/WebService/`，所以不可依賴未公開 WebService。
- HTML table 2026-05-11 台積電 latest row:

```html
<tr align="center">
  <td>'26/05/11</td>
  ...
  <td>1,803</td>
  <td>1,012</td>
  <td>20</td>
  <td>+771</td>
  <td>27,402</td>
  ...
  <td>15</td>
  <td>2</td>
  <td>0</td>
  <td>-13</td>
  <td>103</td>
</tr>
```

這與 TWSE 2026-05-11 margin 完全一致。它證明 Goodinfo 至少在 21:52 已有 T-day margin，但本次沒有 17:00 實測證據。

Footer/TOS 風險：

- 頁尾寫資料僅供參考，對錯誤、更新延誤或傳輸中斷不負責。
- 沒有穩定 JSON contract，解析 HTML 及 cookie 初始化成本高。

結論：可當人工比對或 emergency diagnostic，不建議 production primary。

### Wantgoo

Robots: <https://www.wantgoo.com/robots.txt>  
Page: <https://www.wantgoo.com/stock/2330/margin-trading/synopsis>

頁面 JS: `/js/stock/margin-trading/synopsis.min.js`

反推出 internal endpoints:

- `/stock/2330/margin-trading/historical-lending-balance`
- `/stock/2330/margin-trading/historical-borrowing-balance`
- `/stock/2330/margin-trading/lending-balance`
- `/stock/2330/margin-trading/borrowing-balance`

實測：

- historical endpoints 200，但 latest 是 `1778169600000 = 2026-05-08`。
- live endpoints `lending-balance` / `borrowing-balance` 回 `400 - BadRequest`。

結論：頁面能看籌碼，但 internal endpoint 沒有穩定可抓 contract；本次也沒證明 2026-05-11 T-day margin 可用。

### CMoney / 籌碼K

Public finance page: <https://www.cmoney.tw/finance/f00012.aspx>  
公開更新說明：<https://cmnews.com.tw/article/1435-971c8018-8fc9-11f0-8402-ef2d20e90fad>  
Readmo summary: <https://readmo.cmoney.tw/article/8017a2a5-0b4d-4ba7-8132-3251cb52a9ba>

公開說明重點：

- 籌碼資料每日 16:00-17:00 仍有新資料匯入，最晚約 21:00 更新完畢。
- Readmo/CMoney 文章也反覆提醒 21:00 或 21:30 後較完整。

結論：它支持「資料陸續早於 21:00 進來」，但不支持「17:00 就能合法、穩定、完整抓到 margin/shareholding 的 public API」。若要用 CMoney app token，需要使用者自有授權與 TOS review。

### HiStock

TDCC weekly page example: <https://histock.tw/stock/equity.aspx?no=00939>  
Margin page example: <https://histock.tw/stock/chips.aspx?m=mg&no=2330>

實測/搜尋可見：

- equity page 顯示「更新時間:資料日期：2026-05-08」。
- margin page 是 HTML aggregator。

結論：HiStock 可驗證 TDCC weekly，但不是 current `shareholding` 替代 source；margin 也不建議 production scraping。

## Robots / 使用條款筆記

- TWSE: `https://www.twse.com.tw/robots.txt` 回 HTML 404 page；`https://openapi.twse.com.tw/robots.txt` 回 404。TWSE 使用條款禁止未經同意用自動化裝置/程式下載網站資料，但也註明已授權政府資料開放平臺提供公眾使用的資料不在此限。實作上應優先使用有政府開放授權或官方 OpenAPI 標示的資料；web JSON direct endpoint 要限流與保留 source attribution。
- TPEx: `https://www.tpex.org.tw/robots.txt` 回 HTML 404 page。TPEx 使用條款同樣禁止未經同意以自動化程式下載網站資料，但政府資料開放平臺授權資料例外。`tpex_3insti_qfii` 有 data.gov.tw metadata；`margin_bal_result.php` 是 official web JSON，但不是明確 OpenAPI freshness source，需限流。
- TDCC: `https://www.tdcc.com.tw/robots.txt` 與 `https://opendata.tdcc.com.tw/robots.txt` 回 404。`getOD.ashx?id=1-5` 是官方 open data CSV；仍應 cache weekly file，避免高頻抓取。
- Goodinfo: robots allows `/tw/` pages, but disallows `/System/WebService/`。本研究只解析公開 HTML，不碰 WebService；production 不建議依賴。
- Wantgoo: robots shows `Allow: /` and sitemap/LLMS-txt；internal API 仍無 contract，不建議 production。
- twsthr.info: robots 沒有傳統 disallow，但有 AI/content-signal 與 EU Article 4 reservation 文字；production use 前要法律確認。

## 推薦 fallback chain

### 融資融券

- Primary: TWSE `exchangeReport/MI_MARGN` + TPEx `margin_bal_result.php`
- Publish time: 官方 eShop 對 TWSE product 寫 21:00；public page 說授信機構傳輸完成後當日晚間即時公布。是否能早於 21:00 要用 production probe 量測。
- Implementation cost: 0.5-1 day。欄位 mapping 已由 2330/6488 實測確認。
- Risk: low data risk, medium usage-policy risk。要限流、cache、只抓必要日期與持股清單。

Fallback:

1. Official TWSE/TPEx direct endpoint, from 17:00 起每 5-10 分鐘 poll 到 first success，記錄 `sourceObservedAt`。
2. Goodinfo HTML only as diagnostic/manual evidence source, not automated primary unless legal sign-off。
3. FinMind 21:00 existing path as last resort。

### Shareholding

這裡先按專案 current `shareholding` 定義：每日外資/陸資持股。

- Primary listed: TWSE `fund/MI_QFIIS?selectType=ALLBUT0999`
- Primary OTC: TPEx `qfii_result.php` 或 `openapi/v1/tpex_3insti_qfii`
- Publish time: TWSE eShop 明確 16:30 + 21:00；TPEx official daily，但本次未找到明確 clock time。
- Implementation cost: 0.5-1 day。欄位 mapping 已驗證。
- Risk: low data risk, low/medium usage-policy risk。

Fallback:

1. TWSE/TPEx official direct source。
2. FinMind existing path。
3. 不用 TDCC/twsthr/HiStock 替代，因為資料語意不同。

### 如果產品其實要「集保庫存/股權分散表」

- Primary: TDCC OpenData `getOD.ashx?id=1-5`
- Publish time: weekly，每週最後營業日營業結束後編制；不是 daily。
- Fallback: twsthr.info / HiStock page only as visual check。
- Implementation cost: 0.5 day，但應新增獨立 dataset，不要覆蓋 current `shareholding`。

## 接入工時 + 風險

1. Official source adapter: 1-2 days
   - TWSE/TPEx listed/OTC routing
   - ROC date conversion
   - 欄位 normalization
   - polite polling/backoff/cache

2. Freshness telemetry: 0.5-1 day
   - 每個 trading day 16:30-21:30 量 `firstTDaySeenAt`
   - 寫入 report metadata: `source`, `sourceDate`, `observedAt`, `isPreliminary`

3. Legal/TOS review: 0.5 day
   - 官方 endpoint 使用條款與政府資料開放授權資料分開看
   - 第三方 aggregator 不放 primary chain

4. Production rollout risk
   - `shareholding`: low，因為 TWSE 明確有 16:30 batch。
   - `margin`: medium，因為官方 paid product 仍標 21:00；需要實測多個 trading day 才能確認能否提前。

## Self-score gate

- coverage: 10/10。實測/查核 FinMind, TWSE, TPEx, TDCC, twsthr, Goodinfo, Wantgoo, CMoney, HiStock。
- empirical: 10/10。直接 curl/parse official JSON、TDCC CSV、twsthr HTML、Goodinfo HTML、Wantgoo internal endpoints，並對照 jcv-dev FinMind rows。
- decisiveness: 10/10。`shareholding` 直接改 official TWSE/TPEx fallback；`margin` 先 official direct + telemetry，不建議用第三方 scraping 當 primary；TDCC weekly 不混入 current `shareholding`。
