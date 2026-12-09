# Historical calendar coverage (#1327)

日期：2026-10-10(Sat)。狀態：本機施工候選，未 commit／未部署。

沿用 [盤後新鮮度 R5](./2026-06-14-post-close-data-freshness-contract.md)：日曆資料保留在 `src/lib/twse-holidays.js` 本體，讓既有 calendar fingerprint 與 worker source-copy 包繼續涵蓋完整資料。取得與重播流程見 [封存說明](../../config/market-calendar/README.md)。

`hasCalendarCoverage` 只宣告年度股票市場排程涵蓋；`classifyMarketDate` 將官方列區分 closed／settlement-only、平日 scheduled-open、表外 unknown。範圍內未列週末依結構推論為 closed，refs 為空；官方列週末保留來源。年度表不能證明臨時停市已收齊，未列平日不得作為實際交易的證據。

保留 boolean API 的相容語意。2026 年表投影維持封存 pre-fix oracle；依 [臨時休市疊加層決策](./2026-11-24-emergency-market-closure-overlay.md)，runtime membership 是 oracle 加兩市場皆有正文證據的日期（目前僅 `2026-10-23(Fri)`），resolver／lag／count 只可因這些日期而改變。增補日期按日期排序接在 Set 尾端；官方週末列不加入舊 holiday Set。兩家股票市場排程不一致、年份回聲不符、2026 平日年表投影與基準不同，均中止產生，不自行裁決。

依本人 #1327 brief，static 在 coverage 到期前 30 天（inclusive、Asia/Taipei）阻擋，既有 health 60 天提醒仍保留。Claude 主張不以牆上時鐘阻擋 CI；Codex 駁回，因本人已明確要求此 gate。兩者採同一 coverage，差別是提醒與阻擋的政策。

#1294 未合，實際 handler／filesystem 證據採來源 SHA 固定的本機 overlay；本候選不複製其 cache 修法。`generate-daily-analysis.js` 重複表與臨時停市補證交由上述疊加層決策接手；benchmark coverage 下界與 shareholding 限流仍是 follow-up。
