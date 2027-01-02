# 第四批（PD-106、107、108）：60 筆數字紀錄

- reviewer：`claude-opus-5-6`（Claude，強度 xhigh，唯讀）；implementer：PD-106、107 和 PD-108 前半是 Gemini，PD-108 最後幾個提交是 Codex（`gpt-6.3-astra`）。寫的人和簽的人不能同一家模型，所以這批由 Claude 簽；紀錄的 `implementerModel` 欄只能放一家，填最後動程式的 Codex
- 程式：`8077c9e840c7c403547bad050f8a62c8293c274a`
- 為什麼要看：這次改了幾支被這些紀錄引用的檔（或它們載入的檔），簽名失效，所以重新確認。另外 5 筆是新的退場：幾勝幾敗的損益 4 筆改由 `classifyHoldingWinLoss` 判斷，策略分組的市值 1 筆改由 `resolveHoldingMarketValue` 給。
- 共用讀法 `parseFormattedNumber`、`parseNonNegativeCount` 本身沒有改；使用檔有變的那幾支重簽，見 `raw-number-pd108-20270102-helper-review.md`。那份文件的文字由整合的人先擬好（它的內容要算進指紋，不能簽完再寫），審查員看過後同意結論，並自己重算指紋。
- `b4fe05f1` 審了兩次：第一次登記成「搬走、機器找不到」，GitHub 重算時認得出新位置，改成一般登記後由同一個審查員補審那一筆；程式沒有動，其他 59 筆的指紋沒有變。
- 其他紀錄沒有失效，沿用原本的複審文件。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd108-20270102-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

60 筆都 ACCEPT。8 筆的程式早就刪掉了（`214e06eb`、`334ea4a3`、`4fbf22fa`、`805feb1c`、`98cbd5f4`、`b8829c31`、`c6435ca8`、`e9baf21a`），沒有東西可以改回去。其他 52 筆改回舊寫法，46 處會讓測試變紅；6 處（`1b66463c`、`3f312aa0`、`5a793c3a`、`814288d0`、`ae4ea12d`、`e0aa1a9b`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號 | 檔案 | 以前 | 現在 | 指紋 |
| --- | --- | --- | --- | --- |
| `02a55623` | `src/hooks/useLocalBackupWorkflow.js` | `Number(payload.version)` | `205: parseFormattedNumber(payload.version)` | `49b585834bf621f08b7d12909e9464ccb15d7d380ef612ea64a77744dda2d0d5` |
| `02a6ae9d` | `src/lib/holdingsGlanceMetrics.js` | `Number(metric.pnl)` | `src/lib/holdingsGlanceMetrics.js:314: parseFormattedNumber(metric?.pnl)` | `2094eb4f0c5555193499d9eef64344837652eea6701497baaa86bc7f23f80518` |
| `06c1ee5f` | `src/lib/dailyPrintPayload.js` | `Number(c.todayPnl)` | `src/lib/dailyPnlAggregate.js:101: parseFormattedNumber(value)` | `ab7899122bae8e725b1beeceed7e4e0e1dcd5111ed1b344a0164f8b7122e9c57` |
| `19d4ef63` | `src/lib/stressTestRuntime.js` | `Number(change.qty)` | `55: parseFormattedNumber(change.qty)` | `9b8862775e8ef9c22455b3e8e24c5a66281289b585afd4c10340ea29b394351f` |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx` | `Number(signalMeta?.targetCount)` | `230: parseNonNegativeCount(signalMeta?.targetCount)` | `c2769579f1681ab8a6263063cd17d7f17d2d554a318d1526228da4dd52ee8157` |
| `20aac556` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.revenueMoM)` | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)` | `1075e4a7e211118ff8a8826b899b8f50714dd5812b2dedc7ef199a32374ce2dd` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx` | `Number(steps.finmindHydration?.requestedCodes)` | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)` | `be107d2c213b4605c1d6ee8c6239bee794705919a0c4ff50d2b956445c8e9d05` |
| `214e06eb` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.medianTarget)` | `（已刪除）` | `a7f6a48868afe31563410dd18ba49da5bf414fe1c7bcd8c89574c164be929ad3` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx` | `Number(manual.price)` | `src/lib/tradeParseUtils.js:84: parseFormattedNumber(priceRaw)` | `4c3e067a26c0e5100332973fbcf613aa4204ee0916b83314fc9852cb79475bf6` |
| `234644b1` | `src/lib/dailyPrintPayload.js` | `Number(c.changePct)` | `1098: toNullableNumber(c?.changePct)` | `5fcdbd60168074bd1525569233dc946b248c61c68224d752c185daadfcd9da47` |
| `24f162a7` | `src/lib/researchRequestRuntime.js` | `Number(stock.pct)` | `37: parseFormattedNumber(stock.pct)` | `4e790ba696f1d4cdb81be12dea41bf43ace22b9b459b24b468c2c8d9b08dbe55` |
| `29129fcd` | `src/lib/dailyPrintPayload.js` | `Number(holding?.price)` | `287: parseFormattedNumber(holding?.price)` | `135f0eeb9ce85c8727c6c673cde2ab5d37a2efb0c45749ef1a91668bfe8b47b4` |
| `334ea4a3` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.meanTarget)` | `（已刪除）` | `455ab4986f3c3890ecea82947d8c4e05e5332758aaa153c0064c0590c028c516` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx` | `Number(signalMeta?.validCount)` | `231: parseNonNegativeCount(signalMeta?.validCount)` | `9cf72e79c51ff9612eca1db20832307c87f416e9c7691658caf6be79043ad582` |
| `3f312aa0` | `src/hooks/usePortfolioDerivedData.js` | `Number(item.qty)` | `1682: parseFormattedNumber(item.qty)` | `97964b99353fdd14f87eb6696cf673efb2088e978cffb0c263728b8c9ad2f82e` |
| `429d67bf` | `src/lib/holdingsGlanceMetrics.js` | `Number(row.metric.pnl)` | `src/lib/holdingsGlanceMetrics.js:303: parseFormattedNumber(options.pnl)` | `0553f3432faddf8033840d39b05198b724e95fb00c58cc8a22b8887962f74742` |
| `4fbf22fa` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.meanTarget)` | `（已刪除）` | `3180f331f158097129a07f0fbf5c6ede99d687d7a919ca82d4a16494eeab84e1` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.grossMargin)` | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)` | `2f278e30e59da9a7146ead98aefdda955db973f9e1e55f583675d6edcbd62431` |
| `5a793c3a` | `src/components/reports/DailyV3RitualSurface.jsx` | `Number(meta?.targetCount)` | `39: parseNonNegativeCount(meta?.targetCount)` | `d74d938e8d076fef6d5c866f1fdfb0c85986609e8a7e6d460a039f1123c8c5bf` |
| `5c9d448f` | `src/lib/market.js` | `Number(quote.price)` | `34: parseFormattedNumber(quote.price)` | `e0cc0bf2b88d21d24613e02290360256eaee0302406ec98bbd8b4e293e7a22b9` |
| `6adf0c10` | `src/lib/holdings.js` | `Number(holding?.value)` | `src/lib/holdings.js:147: parseFormattedNumber(item?.[field])` | `e0af1390c36ecadb554b5273d382d5fa9f86e09dc4a638d8006cb4f2941f3a67` |
| `6f4be37d` | `src/lib/market.js` | `Number(quote.yesterday)` | `35: parseFormattedNumber(quote.yesterday)` | `496c17fa0841488ae9c9e33c3263426f05cb22a677fba856903dd5f5f2511fa9` |
| `6fb19a7a` | `src/lib/dailyPrintPayload.js` | `Number(holding?.value)` | `331: parseFormattedNumber(holding?.value)` | `1e9cab4d7535600c9a512c9a3647a2869afe51775adf71bda46dce89ca047c9d` |
| `763781b6` | `src/lib/reportUtils.js` | `Number(value.finmindDataCount)` | `424: parseNonNegativeCount(value.finmindDataCount)` | `37d4d8492443327e7c7ba425424d7921665598efd1267f304dba36858dffd392` |
| `78fefb5a` | `src/lib/holdingsGlanceMetrics.js` | `Number(metric.pnl)` | `src/lib/holdingsGlanceMetrics.js:314: parseFormattedNumber(metric?.pnl)` | `534f14c08db53c3c2ebec340e44f06f24d8442d47379da2ff255847e697c4f91` |
| `7bac9b0d` | `src/lib/holdingsGlanceMetrics.js` | `Number(row.metric.pnl)` | `src/lib/holdingsGlanceMetrics.js:303: parseFormattedNumber(options.pnl)` | `6655e9e070e746fcb9a7ebde9c0278263cf9c074d17a4caabae0c19d85f4c7e2` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx` | `Number(manual.qty)` | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(qtyRaw)` | `dc7fc0920350a62769eb1c4030166ef8da6cc3cec6d615d31bd7d1e128f65e39` |
| `805feb1c` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.meanTarget)` | `（已刪除）` | `8002025a925454f8f1736e774304082523c640cfa42560be75926b77fef37fef` |
| `814288d0` | `src/hooks/useWatchlistActions.js` | `Number(comparisonItem.currentPrice)` | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `2d66bb940b2d7db0d6c30d53a6bf25ff230a123d59f728eb749a4450252a6e40` |
| `83f36b03` | `src/lib/dailyPrintPayload.js` | `Number(holding?.price)` | `335: parseFormattedNumber(holding?.price)` | `f700fff9f22891554b89a0eda5d794fabb804d37f88fa703a95ea2e44ca501af` |
| `88d7bba8` | `src/lib/researchRequestRuntime.js` | `Number(stock.price)` | `11: parseFormattedNumber(stock.price)` | `1884f1d32177ed4dfd67ed8e8e7d27c058ed065a0ed972c10b36990b586c486c` |
| `8f49d078` | `src/lib/market.js` | `Number(quote.changePct)` | `40: parseFormattedNumber(quote.changePct)` | `9a2e35950b8fdf18c23901ea7126b6dc28c06e9bf93abe011daaa25da94f082f` |
| `924a6da9` | `src/lib/researchRequestRuntime.js` | `Number(stock.pnl)` | `34: parseFormattedNumber(stock.pnl)` | `81f274005ef10cdafb042bbf417bdd5f68f969483f7a6fada7e46cdc2f91c378` |
| `98cbd5f4` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.medianTarget)` | `（已刪除）` | `d8343c43859e3659402806e8f1fe3569703db2fd92aa13df09fa065484787852` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js` | `Number(stock.qty)` | `12: parseFormattedNumber(stock.qty)` | `5fb9109a3360c7ff9e131ea8ad5f6bc008575b6a62a3e290d2f8166563488c04` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.revenueYoY)` | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)` | `12aa97952102f4df381cd581a4568b44d03871d6ca038bab0ca49e1c709011a6` |
| `a98cdb3f` | `src/components/reports/DailyV3RitualSurface.jsx` | `Number(meta?.validCount)` | `40: parseNonNegativeCount(meta?.validCount)` | `b36837fb1ec055b347ef51da11ece4a00c48a77655b238aef7e5dfa7b35a4c55` |
| `ac8ce42e` | `src/lib/dailyReportDiff.js` | `Number(previousReport?.finmindDataCount)` | `220: parseNonNegativeCount(previousReport?.finmindDataCount)` | `27ef1cd096040d2a5baaae5f24fdd4f9e6ecc3a3328f41a1dcbc3eaed403b99a` |
| `ae4ea12d` | `src/lib/stressTestRuntime.js` | `Number(change.price)` | `54: parseFormattedNumber(change.price)` | `e5c6b877181318e612d85d47fa7cda3820d929f0b4fe544c12ebb25d1e802891` |
| `b0a2e501` | `src/lib/dailyPrintPayload.js` | `Number(holding?.value)` | `285: parseFormattedNumber(holding?.value)` | `a983f656f7831551d0944910d11220a614698706e3ee336aefc5b792d0fd9cb1` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx` | `Number(portfolio.qty)` | `679: parseFormattedNumber(portfolio.qty)` | `838bfae68ba4193d6a261344ba5066895aefbb7473e83ee201ec90f4214207e3` |
| `b4fe05f1` | `src/lib/dailyPrintPayload.js` | `Number(holding?.qty)` | `311: parseFormattedNumber(holding?.qty)` | `915ef43fc97f4ab417b0ca87f27ef3971789111b598f92c45ebb460ed41cfdbe` |
| `b8829c31` | `src/lib/accuracyGateUi.js` | `Number(context.holdingCount)` | `（已刪除）` | `33a1ca0b14a29f75e6fffee93703e9adc13658b4c48ad50b44ddad2eae09ce39` |
| `b89e02b6` | `src/lib/dailyPrintPayload.js` | `Number(holding?.qty)` | `288: parseFormattedNumber(holding?.qty)` | `0c1cde2fc824099fd6f2c5f9b790cef3c2eacf483c2bfd05d1c882b1b1c35625` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.eps)` | `1548: parseFormattedNumber(fundamentalDraft.eps)` | `66546f171fe202e4bf03cab0ef0964c4a4f9f3ac8cdb9661953ebec15af51884` |
| `c6435ca8` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.medianTarget)` | `（已刪除）` | `53cc329bca8cc6c9919dca1880ef742c1ea1fa5a5b373118159f2a4474987cd5` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx` | `Number(t.qty)` | `909: parseFormattedNumber(t.qty)` | `1b378b64aad2c0fede81c9f380beb76b0b79bb8e72c44c56f8c0dc5bf9a31397` |
| `d179232d` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.roe)` | `1553: parseFormattedNumber(fundamentalDraft.roe)` | `ec89ba0ad31a69ff41bd75e27c24db5e8567dc5180cb4c5e75f5dc6b5f989bf9` |
| `d3c1ce9a` | `src/lib/dailyReportDiff.js` | `Number(resolvedCurrentReport?.finmindDataCount)` | `219: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)` | `5c92ed7cab87d77b9029b783439ff284be37dd3be269c3003dcde04273e35226` |
| `d73cf3ff` | `src/lib/market.js` | `Number(quote.change)` | `527: parseFormattedNumber(quote.change)` | `f65f9188c864351e498e302784d4606bb18bf24945af9446043b0c8acb5c8429` |
| `d97c8933` | `src/hooks/useLocalBackupWorkflow.js` | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])` | `222: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])` | `559963d118704fab1700f10116d1d46a6dc6faa48c775699c8901f199e5c74b9` |
| `da5823b3` | `src/lib/dailyPrintPayload.js` | `Number(c?.todayPnl)` | `src/lib/dailyPnlAggregate.js:101: parseFormattedNumber(value)` | `2fd149a5d669686132c3579f8e5156614526bc2a987d2fa6efb7167cefc83a9c` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)` | `47: parseNonNegativeCount(report?.finmindDataCount)` | `66353a7db548d7d159ff8acab8665cf83c4383ddf9ee55f4bc2228648aa708b2` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx` | `Number(report.finmindDataCount)` | `150: parseNonNegativeCount(report.finmindDataCount)` | `8d2da08b4a482235d8097017206bc40a496c8a0bab62dff4884bc84d5dfba8ea` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)` | `35: parseNonNegativeCount(report.finmindDataCount)` | `f31c2c24be872009558993282d4c2ef3fe8fd81b5a35b74c1facca6efc65bbe1` |
| `e9baf21a` | `src/lib/dailyPrintPayload.js` | `Number(parsed.expiresAtMs)` | `（已刪除）` | `831311e041f0afc7901f8b2274b0ab7087777f9d640e73d327474bb172c6c342` |
| `f0a788e9` | `src/lib/market.js` | `Number(quote.change)` | `39: parseFormattedNumber(quote.change)` | `6e495c7502db2bd2cbb60434eea1ae40ef73be593c5e6de1620d5d5310f35676` |
| `f44c967c` | `src/lib/dailyPrintPayload.js` | `Number(c.todayPnl)` | `src/lib/dailyPnlAggregate.js:101: parseFormattedNumber(value)` | `941ba0e984f99da18a04a15c6306dd1b021d26850bdac0acbe769b0ea3f6a3a4` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx` | `Number(steps.finmindHydration?.missingCodes)` | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)` | `f41ee4f07add2da168231f9ed696abccf5b80e28d28fa0f7b65142d90fd03a29` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js` | `Number(stock.value)` | `18: parseFormattedNumber(stock.value)` | `d7377cf8c9ff5f5aa7f2eb64ef86808178e6dfb551be899931c3bc3ca33e4c20` |
