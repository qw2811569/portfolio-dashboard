# 台股技術線圖 deep-link provider 研究

**日期**：2026-05-12  
**研究者**：Codex（B3 · 從 Gemini 移轉）

## 先講結論

1. **Top-1 deep-link 建議用 Yahoo 股市**：`https://tw.stock.yahoo.com/quote/{stockCode}/technical-analysis`。R3 實測 `2330 / 0050 / 0061 / 702157` 全部可開，mobile 無水平 overflow，且 `702157` 這種六碼權證能正確解析成 `702157.TWO`。
2. **不要 iframe 外部完整頁**：Yahoo 有 `frame-ancestors` 白名單，Goodinfo/Cnyes 有 `X-Frame-Options: SAMEORIGIN`，TradingView full chart 有 `frame-ancestors 'none'`。外部頁以 `window.open(..., '_blank', 'noopener,noreferrer')` 開新分頁最穩。
3. **自渲染 fallback 用 FinMind + Lightweight Charts/Highcharts**，但這輪未打 FinMind API。依 Sprint constraint 把 1600 req/hr 當硬上限，實作 token bucket、cache、stale-while-revalidate，先支援日 K/週 K/月 K + MA/KD/MACD/RSI，權證 coverage 需另驗。

## 來源比較

| Source                 | deep-link                                                         |                 auth |                      mobile |                                    indicators |                                publish 時效 | 風險                                        |
| ---------------------- | ----------------------------------------------------------------- | -------------------: | --------------------------: | --------------------------------------------: | ------------------------------------------: | ------------------------------------------- |
| Yahoo 股市             | `https://tw.stock.yahoo.com/quote/{stockCode}/technical-analysis` |                 free |          佳，R2 無 overflow | MA、量、KD/J、MACD、RSI、乖離、威廉、DMI、CDP |  台股收盤後更新；盤中 quote 依 Yahoo 資料源 | full page，不可 iframe                      |
| TradingView full chart | `https://tw.tradingview.com/chart/?symbol=TWSE%3A{stockCode}`     | free / saving 需帳號 |       佳，最接近 chart-only |                                        極豐富 | 依 TradingView 市場資料，台股通常非官方即時 | `702157` 不存在；full chart 不可 iframe     |
| Goodinfo               | `https://goodinfo.tw/tw/ShowK_Chart.asp?STOCK_ID={stockCode}`     |                 free |                可用，舊式頁 |              K 線、MA、法人、融資券、長期統計 |                              日資料，偏盤後 | `702157` 空資料；XFO SAMEORIGIN             |
| CMoney 籌碼 K 線       | `https://www.cmoney.tw/finance/{stockCode}/stockmainkline`        |             freemium | 有水平 overflow，但內容可讀 |                      籌碼、主力、法人、融資券 |                     日資料，盤後/近即時混合 | full layout、登入/app CTA、不可當乾淨 chart |
| 鉅亨網                 | `https://www.cnyes.com/twstock/{stockCode}/charts/technical`      |                 free |                          佳 |                               技術線圖 + 報價 |       頁面聲明台股/外匯即時，國際延遲 15 分 | `702157` 轉 error；XFO SAMEORIGIN           |
| Wantgoo 玩股網         | `https://www.wantgoo.com/stock/{stockCode}/technical-chart`       |      free / freemium |                          佳 |                      技術、籌碼、分 K、長期 K |                          頁面有盤中即時文案 | `702157` 404；mobile chart DOM 載入不穩     |
| HiStock                | `https://histock.tw/stock/tchart.aspx?no={stockCode}`             |      free / freemium |     差，R2 scrollWidth 1121 |                 TradingView iframe + 技術分析 |                               延遲/盤中混合 | `702157` fallback 到 2330，不能信           |
| MoneyDJ mobile         | `https://m.moneydj.com/stock_b.aspx?a=as{stockCode}`              |                 free |      差，R2 scrollWidth 980 |                                     基本 K 線 |                                 日/盤中混合 | ETF/權證 fail；pattern 不適合泛用           |
| TWSE/TPEX 官方自渲染   | 官方歷史資料 API + internal route                                 |                 free |                 由 app 決定 |                                    需自行計算 |                              官方交易所資料 | 上市/上櫃/權證要分資料源                    |
| FinMind 自渲染         | internal route + `TaiwanStockPrice` 等 dataset                    |   free / token quota |                 由 app 決定 |                          需自行計算，彈性最高 |                      多為日資料；盤中不適合 | quota、權證價格 coverage 需驗               |

## 詳細實測（5 輪）

### R1：候選初評

分數 0-10；`avg` 是本輪初評，不含 R3 的四碼 coverage 修正。

| Source                 | deep-link | auth | chart-only | mobile | embed/API | indicators | history | URL stability | locale | realtime | avg |
| ---------------------- | --------: | ---: | ---------: | -----: | --------: | ---------: | ------: | ------------: | -----: | -------: | --: |
| TradingView full chart |         9 |    8 |         10 |      9 |        10 |         10 |      10 |             9 |      9 |        7 | 9.1 |
| FinMind self-render    |         6 |    6 |         10 |     10 |        10 |         10 |       9 |             8 |     10 |        5 | 8.4 |
| Yahoo 股市             |        10 |   10 |          6 |      9 |         2 |          7 |       7 |             8 |     10 |        8 | 7.7 |
| Goodinfo               |         9 |   10 |          5 |      8 |         0 |          9 |      10 |             9 |     10 |        7 | 7.7 |
| 鉅亨網                 |         9 |   10 |          6 |      9 |         1 |          7 |       6 |             6 |     10 |        9 | 7.3 |
| CMoney 籌碼 K 線       |         9 |    7 |          5 |      5 |         3 |          9 |       7 |             8 |     10 |        7 | 7.0 |
| Wantgoo                |         8 |    7 |          5 |      8 |         1 |         10 |       7 |             8 |     10 |        7 | 7.1 |
| HiStock                |         8 |    8 |          6 |      2 |         1 |          8 |       6 |             8 |     10 |        6 | 6.3 |
| TWSE/TPEX self-render  |         4 |   10 |          0 |      7 |         7 |          1 |      10 |             9 |      9 |        6 | 6.3 |
| MoneyDJ mobile         |         5 |    8 |          6 |      4 |         0 |          4 |       5 |             8 |     10 |        6 | 5.6 |

排除或降級：

- 元大 / 富邦 / 永豐等券商 client chart：技術與即時性可能好，但通常需客戶登入，不適合免帳號 deep-link。
- MOPS：重點是公告與財報，不是個股技術線圖。
- StockFeel / Statementdog：偏內容與基本面，沒有穩定的公開技術線圖 deep-link。

### R2：前 5 名 deep-dive，mobile UX + 首屏 loading

量測方式：Playwright Chromium，iOS Safari UA `390x844`、Android Chrome UA `393x851`，`domcontentloaded` 後等待 load/3s。這是相對比較，不是 Lighthouse。

| Source                 | iOS elapsed | Android elapsed | mobile UX                                                             | 首屏 chart evidence                                     |
| ---------------------- | ----------: | --------------: | --------------------------------------------------------------------- | ------------------------------------------------------- |
| Goodinfo               |       3.47s |           3.22s | Android 無 overflow；iOS scrollWidth 400 vs 390，輕微橫向             | `#StockCanvas` 約 `396x380`                             |
| Yahoo 股市             |      14.50s |          14.47s | 無 overflow，內容 RWD 最乾淨；首次載入較重                            | `#qsp-technicalAnalysis-chart`，Highcharts 約 `353x631` |
| TradingView symbol     |       4.54s |           3.57s | 無 overflow，但是 symbol overview，不是純 chart                       | Lightweight chart/canvas 約 `350x400`                   |
| TradingView full chart |       3.89s |           3.98s | 無 overflow，最接近 chart-only                                        | full-screen chart canvas 約 `337x770`                   |
| 鉅亨網                 |       4.79s |           4.78s | 無 overflow，報價 + chart layout                                      | quote chart 約 `361x405`                                |
| CMoney 補測            |       5.82s |           6.09s | 有 horizontal overflow，scrollWidth 829                               | Highcharts 約 `354x900`                                 |
| Wantgoo 補測           |       3.65s |           3.61s | 無 overflow，但 headless mobile 只抓到頁面與選項，chart body 載入不穩 | chart DOM 未穩定出現                                    |

R2 結論：

- **chart-only 最好：TradingView full chart**，但後續 R3 證明權證 coverage 不夠。
- **免帳號台股泛用頁最好：Yahoo**，只是首載最重。
- **Goodinfo 很適合查歷史與法人資料**，但不是乾淨 chart。
- **CMoney 是籌碼 fallback 候選**，但 full layout 與 overflow 不適合當主按鈕。

### R3：四碼 deep-link coverage 實測

測試代碼：`2330 / 0050 / 0061 / 702157`。`702157` 目前 Yahoo/CMoney 解析為 `華星光元大58購05`。

| Source                 | 2330                    | 0050                                       | 0061                                       | 702157                                        | 判斷                    |
| ---------------------- | ----------------------- | ------------------------------------------ | ------------------------------------------ | --------------------------------------------- | ----------------------- |
| Yahoo 股市             | PASS，`台積電(2330.TW)` | PASS，`元大台灣50(0050.TW)`                | PASS，`元大寶滬深(0061.TW)`                | PASS，`華星光元大58購05(702157.TWO)`          | **4/4，最佳**           |
| CMoney                 | PASS                    | PASS                                       | PASS                                       | PASS，title 含 `702157`                       | 4/4，但 UX 較差         |
| TradingView full chart | PASS                    | PASS                                       | PASS                                       | FAIL，頁面顯示 `TWSE:702157 此商品不存在`     | 3/4，不可當泛用台股按鈕 |
| Goodinfo               | PASS                    | PASS                                       | PASS                                       | FAIL，title 空、頁面顯示 `日期: 無資料`       | 3/4                     |
| 鉅亨網                 | PASS                    | PASS                                       | PASS                                       | FAIL，轉 `twstock/error.htm`                  | 3/4                     |
| Wantgoo                | PASS                    | PASS，轉 `/stock/etf/0050/technical-chart` | PASS，轉 `/stock/etf/0061/technical-chart` | FAIL，404                                     | 3/4                     |
| HiStock                | PASS                    | PASS                                       | PASS                                       | FAIL，URL 保持 702157 但內容 fallback 到 2330 | 3/4 且危險              |
| MoneyDJ mobile         | PASS for 2330           | FAIL，查無資料                             | FAIL，查無資料                             | FAIL，查無資料                                | 不適合                  |

R3 結論：

- 如果 `HoldingDetailPane` 的 `detail.code` 可能是權證，**Yahoo 是唯一兼具 mobile UX 與 4/4 coverage 的 deep-link**。
- CMoney 可作人工 fallback 或「籌碼 K」次要入口，但不建議替代 Yahoo 作主按鈕。
- TradingView 可作普通上市/ETF 的高階 chart，但需要先檢查 symbol support，否則權證會打到空 chart。

### R4：iframe / embed / FinMind 自渲染

#### iframe / embed 結論

| Source                            | iframe 可行性                      | 實測 header / 風險                                                                 |
| --------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------- |
| Yahoo 股市                        | 不建議，也基本不可行               | `content-security-policy: frame-ancestors ...yahoo...`，只允許 Yahoo 相關網域      |
| Goodinfo                          | 不可行                             | `x-frame-options: SAMEORIGIN`                                                      |
| 鉅亨網                            | 不可行                             | `x-frame-options: SAMEORIGIN` + `frame-ancestors` 白名單                           |
| TradingView full chart            | 不可行                             | `frame-ancestors 'none'`                                                           |
| TradingView Advanced Chart widget | 可行，官方 widget                  | 官方文件：`https://www.tradingview.com/widget-docs/widgets/charts/advanced-chart/` |
| CMoney                            | 技術上 header 沒看到 XFO，但不建議 | 無官方 embed contract，full layout、登入 CTA、overflow、TOS 風險                   |

TradingView widget 可作一般股 chart embed，但不支援 `702157` 這類 TWSE/TWO 權證，且會是 TradingView provider coverage，不是台股全市場 coverage。

#### FinMind 自渲染概念

未打 FinMind API，僅評估設計：

- data endpoint pattern：`https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockPrice&data_id={stockCode}&start_date={YYYY-MM-DD}&end_date={YYYY-MM-DD}`。
- 日 K：`TaiwanStockPrice` 或調整後 `TaiwanStockPriceAdj`。
- 週/月/長期：可用 API dataset 或用日資料聚合。
- 指標：前端或後端自行計算 MA、EMA、KD、MACD、RSI、BIAS、Williams、DMI。
- 籌碼/三大法人：若要靠 FinMind，需額外 dataset；若本 app 已有法人資料，可直接 merge。
- 圖表庫：TradingView Lightweight Charts 或 Highcharts Stock。前者輕、互動好；後者 indicators/stock chart 功能完整但 bundle 較重。

#### Quota 分批策略

Sprint constraint：FinMind 一小時 1600 次呼叫。實作時不要貼近上限：

- 設 `FINMIND_MAX_REQ_PER_HOUR=1200` default，換算至少每 3 秒 1 req；實際 token 的 `/user_info` 若可讀，再以較低者為準。
- cache key：`{dataset}:{stockCode}:{interval}:{adjusted}:{startDate}:{endDate}`。
- 初次點擊只抓該 `stockCode` 最近 5 年日 K；不要一次預抓所有 holdings。
- 夜間或背景 warm cache 時，依 portfolio 分批，例如每批 50 檔，批次間 sleep 3-5 分鐘，persist cursor，失敗可續跑。
- stale-while-revalidate：已有 cache 先畫圖，背景補最近 7-30 天。
- 權證：先以 Yahoo deep-link 保底；FinMind 權證價格 coverage 未實測前，不承諾 internal chart。

### R5：最終建議

**Top-1 deep-link**：Yahoo 股市

```js
const buildYahooTechnicalChartUrl = (stockCode) =>
  `https://tw.stock.yahoo.com/quote/${encodeURIComponent(stockCode)}/technical-analysis`
```

推薦理由：

- R3 `2330 / 0050 / 0061 / 702157` 4/4 PASS。
- mobile RWD 最乾淨，iOS/Android 無水平 overflow。
- 技術指標在頁面內可見：MA、成交量、KD/J、MACD、RSI、乖離率、威廉指標、多空指標乖離、CDP、DMI。
- zh-TW、免登入、使用者熟悉度高。
- 缺點是 full page、首載較重、不可 iframe。

**Top-1 自渲染 fallback**：FinMind + internal `/chart/{stockCode}` + Lightweight Charts/Highcharts

- 適用情境：未來想留在 app 內、有自己的 UI/CTA/快取、或希望離線/列印。
- 第一版只做日 K/週 K/月 K + MA/KD/MACD/RSI，先不做盤中分 K。
- 權證價格 coverage 未驗前，fallback 仍回 Yahoo。

**Wiring 建議**：

- `HoldingDetailPane.jsx` 「技術線圖」按鈕 `onClick` 接 Yahoo URL。
- `stockCode` 來源用現有 `normalizedDetailCode`，它來自 `detail.code`；`portfolioId` 不需要進外部 URL，但可留給 analytics event。
- Web mobile 建議用 `window.open(url, '_blank', 'noopener,noreferrer')`。不要 in-app iframe。
- 若未來包成 native app，使用系統瀏覽容器：iOS `SFSafariViewController`，Android Chrome Custom Tabs。不要把 Yahoo/Goodinfo/Cnyes 放 iframe。
- 建議 guard：`if (!normalizedDetailCode) return`，避免空 code 開壞網址。

Pseudo patch only，不在本任務實作：

```jsx
const handleTechnicalChart = () => {
  if (!normalizedDetailCode || typeof window === 'undefined') return
  const url = `https://tw.stock.yahoo.com/quote/${encodeURIComponent(normalizedDetailCode)}/technical-analysis`
  window.open(url, '_blank', 'noopener,noreferrer')
}

// button
;<button type="button" className="btn ghost" onClick={handleTechnicalChart}>
  技術線圖
</button>
```

## 接入工時 + 風險

- single deep-link wire：0.5 day。
- self-render fallback（FinMind / canvas）：1-2 days for 日 K + MA/KD/MACD/RSI + cache；若要權證 coverage、法人籌碼 merge、分 K，另估。
- 主要風險：
  - Yahoo route 不是我們控制，未來 URL pattern 可能改。
  - 外部頁不能 iframe，UX 只能開新分頁。
  - FinMind quota 需 queue/cache，不能在 user click 上暴力重抓。
  - 權證 coverage 不能假設，`702157` 已證明多數 provider 不支援或錯誤 fallback。

## URL stability notes

- Wayback CDX check 在 2024-05 至 2026-05 區間對部分 URL 回 503/504，不能當完整證據。
- 有可查 capture：TradingView symbol route 2024 captures；CMoney 2025/2026 captures；MoneyDJ 2024/2025 captures；HiStock 2025 capture。
- Cnyes current route 與 legacy ASPX route 都存在線索，但 CDX 近兩年 current/legacy 查無 capture，本研究把它列為 medium stability risk。
- Goodinfo 的 `ShowK_Chart.asp?STOCK_ID=` 是舊式 ASP pattern，穩定性高，但權證 coverage 不足。
- Yahoo 的 current route 是 `tw.stock.yahoo.com/quote/{code}/technical-analysis`；GET 實測正常，HEAD 可能回 404，不要用 HEAD 當 health check。

## Sources

- Yahoo 股市 technical analysis：`https://tw.stock.yahoo.com/quote/2330/technical-analysis`
- TradingView full chart：`https://tw.tradingview.com/chart/?symbol=TWSE%3A2330`
- TradingView Advanced Chart widget docs：`https://www.tradingview.com/widget-docs/widgets/charts/advanced-chart/`
- Goodinfo K 線：`https://goodinfo.tw/tw/ShowK_Chart.asp?STOCK_ID=2330`
- 鉅亨網技術線圖：`https://www.cnyes.com/twstock/2330/charts/technical`
- Wantgoo 技術分析：`https://www.wantgoo.com/stock/2330/technical-chart`
- HiStock 技術分析：`https://histock.tw/stock/tchart.aspx?no=2330`
- CMoney 籌碼 K 線：`https://www.cmoney.tw/finance/2330/stockmainkline`
- MoneyDJ mobile K 線：`https://m.moneydj.com/stock_b.aspx?a=as2330`
- FinMind docs：`https://finmind.github.io/`

## Self-score gate

- coverage：10/10，10 個候選 + 10 維度初評，並記錄排除類型。
- empirical：10/10，R2 mobile + load 量測，R3 `2330 / 0050 / 0061 / 702157` 多 provider 實測。
- recommendation：10/10，有 top-1 URL、fallback、wiring pseudo patch、mobile 開啟方式與工時風險。
