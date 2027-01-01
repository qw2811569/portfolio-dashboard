# 重複算法只留一份＋讀不到不准當 0，第三批（PD-97、98、100、103、104、105）：55 筆數字紀錄

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`7cb69042fa4639d7adf5982482b22910de822dc1`
- 為什麼要看：這次改了幾支被這些紀錄引用的檔（或它們載入的檔），簽名失效，所以重新確認。另外 11 筆是新的退場：收盤 PDF 的市值、股價、股數、今日損益（9 筆）和壓力測試的股價、股數（2 筆），`Number(...)` 換成共用讀法，「1,080」讀得懂、讀不到就是讀不到。今日損益那 3 筆改叫 `dailyPnlAggregate.js` 的 `parseTodayPnl`，全站只剩這一支讀今日損益。
- 共用讀法 `parseFormattedNumber`、`parseNonNegativeCount` 本身沒有改；同一個檔多了一支四捨五入的函式，使用檔也有變，所以兩支的登記都重簽，見 `raw-number-pd98-20270102-helper-review.md`。
- 其他紀錄沒有失效，沿用原本的複審文件。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd98-20270102-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

55 筆都 ACCEPT。8 筆的程式早就刪掉了（`214e06eb`、`334ea4a3`、`4fbf22fa`、`805feb1c`、`98cbd5f4`、`b8829c31`、`c6435ca8`、`e9baf21a`），沒有東西可以改回去。其他 47 筆改回舊寫法，41 處會讓測試變紅；6 處（`1b66463c`、`3f312aa0`、`5a793c3a`、`814288d0`、`ae4ea12d`、`e0aa1a9b`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號 | 檔案 | 以前 | 現在 | 指紋 |
| --- | --- | --- | --- | --- |
| `02a55623` | `src/hooks/useLocalBackupWorkflow.js` | `Number(payload.version)` | `204: parseFormattedNumber(payload.version)` | `f571a7cfd474cc3e27fedac8f1a45bd426df4c2a110c989e885fe9e26f6579c8` |
| `06c1ee5f` | `src/lib/dailyPrintPayload.js` | `Number(c.todayPnl)` | `src/lib/dailyPnlAggregate.js:101: parseFormattedNumber(value)` | `d9b1d27a4255119b8bb946c7ea05f1a1d553b7fd556653ff2a7ad022ae9ffb22` |
| `19d4ef63` | `src/lib/stressTestRuntime.js` | `Number(change.qty)` | `55: parseFormattedNumber(change.qty)` | `4df8d2304c812331ba468886b523cd4628390ff3a06613c43a2ec7bf21676ce2` |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx` | `Number(signalMeta?.targetCount)` | `230: parseNonNegativeCount(signalMeta?.targetCount)` | `20ca266755ccc98c7852b6826aef874bb048af5cee46373817018d30c502dd90` |
| `20aac556` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.revenueMoM)` | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)` | `6dc3197eb8fd3767b9bed1afedc86694d33101a41e73a50caddd0c9a740075eb` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx` | `Number(steps.finmindHydration?.requestedCodes)` | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)` | `2cba2702454bc37cd44a21fa88f7b3aadaf3e9b3aaf96a44e59d429722f280e9` |
| `214e06eb` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.medianTarget)` | `（已刪除）` | `8e3d93d2ee11b571119f52883f291b2d5ae899e31b7eb3f112f11a3455f68402` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx` | `Number(manual.price)` | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(priceRaw)` | `e7d8a1e3fa6d60f8ef86d38952925c7f06e77a752070e3b325e3a244e75b7e46` |
| `234644b1` | `src/lib/dailyPrintPayload.js` | `Number(c.changePct)` | `1036: toNullableNumber(c?.changePct)` | `05cf5ca46fb4915323f0827b99d3c1384b9f71585524f2fe837ccae1edf89743` |
| `24f162a7` | `src/lib/researchRequestRuntime.js` | `Number(stock.pct)` | `37: parseFormattedNumber(stock.pct)` | `4794eafbb770a09e9889d801479f76894275af2f27e35209f2d07da6e95d19d4` |
| `29129fcd` | `src/lib/dailyPrintPayload.js` | `Number(holding?.price)` | `282: parseFormattedNumber(holding?.price)` | `920f7f875016f127fae13d36f2d210ca0c6d95fa34f2876a3c0d6a0913a353b0` |
| `334ea4a3` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.meanTarget)` | `（已刪除）` | `3d604e4443de4438edb973675f844804d73c42c1b993745d142ff30c18c9ccd3` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx` | `Number(signalMeta?.validCount)` | `231: parseNonNegativeCount(signalMeta?.validCount)` | `64d4f406b7cf105cc2c3b058566739eea9dfcf3a63b8ea8d1ffd96d95483c676` |
| `3f312aa0` | `src/hooks/usePortfolioDerivedData.js` | `Number(item.qty)` | `1683: parseFormattedNumber(item.qty)` | `87dc104eb2c9ccc55daa29f866a527790ace74956ce67b123ab50d8f8a8e7fd0` |
| `4fbf22fa` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.meanTarget)` | `（已刪除）` | `dc41cebe69ca98d6e8d28e6e33ec4be52a8000e8008d30a3a85982da40400207` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.grossMargin)` | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)` | `b42182c1842ae327accdbbe9b3359af5e3be58df397e41fbdbb9ebcca2eae59a` |
| `5a793c3a` | `src/components/reports/DailyV3RitualSurface.jsx` | `Number(meta?.targetCount)` | `39: parseNonNegativeCount(meta?.targetCount)` | `5fc9f52abfb518e2dc725144897cb6b7fe8d1cb00906399b354ed80f3fd20b88` |
| `5c9d448f` | `src/lib/market.js` | `Number(quote.price)` | `34: parseFormattedNumber(quote.price)` | `30513df40eda87ac40ed397636900d0cad0249438b4461144aafc9763df1a1ec` |
| `6f4be37d` | `src/lib/market.js` | `Number(quote.yesterday)` | `35: parseFormattedNumber(quote.yesterday)` | `9adcb0475b2ba134701eb9554e89b4ad0310dc243df31294ba5f080c48061bd8` |
| `6fb19a7a` | `src/lib/dailyPrintPayload.js` | `Number(holding?.value)` | `306: parseFormattedNumber(holding?.value)` | `f826ead55b4cec570bbfcd5ce54d674b21c79a0c2d312ff306c215ddb116093d` |
| `763781b6` | `src/lib/reportUtils.js` | `Number(value.finmindDataCount)` | `422: parseNonNegativeCount(value.finmindDataCount)` | `e31967d485b4468d8f6ca0cd9b78978893246a6c3a7092ae38be949b73d611cc` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx` | `Number(manual.qty)` | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(qtyRaw)` | `c9055c4b560d0ebd9d91da5adaa5bcc29cbbbdbf91b7ce98ad74eb084c7a947f` |
| `805feb1c` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.meanTarget)` | `（已刪除）` | `adae1927d3bddf59388f7e532010d59c791fec90068fc4946da194b19ba22184` |
| `814288d0` | `src/hooks/useWatchlistActions.js` | `Number(comparisonItem.currentPrice)` | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `6150e6f20c6ee4e1a54e0a762f436e6b636d0f0ffbde20e28c8c83903d852557` |
| `83f36b03` | `src/lib/dailyPrintPayload.js` | `Number(holding?.price)` | `308: parseFormattedNumber(holding?.price)` | `f12ff2362fbeb514e595b0c87dc94747bde598356f4d87857f42d89277d5331d` |
| `88d7bba8` | `src/lib/researchRequestRuntime.js` | `Number(stock.price)` | `11: parseFormattedNumber(stock.price)` | `3ec8517c9d947454f627b435e960ceaaaba298d1ca52b163f8a4d193bacb63ee` |
| `8f49d078` | `src/lib/market.js` | `Number(quote.changePct)` | `40: parseFormattedNumber(quote.changePct)` | `6ac848054aefb1fe87355cf8f45d002007dc4429453c625b479aa3f7adf30c80` |
| `924a6da9` | `src/lib/researchRequestRuntime.js` | `Number(stock.pnl)` | `34: parseFormattedNumber(stock.pnl)` | `5475651aeeaa19f60e6aa030067f183d36bb651be9c32320a7ce8628e4e7b693` |
| `98cbd5f4` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.medianTarget)` | `（已刪除）` | `1c15afc3f7ab42f249fd5d00a24e9e0893b5a83d3be80b2949635412292ab0b4` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js` | `Number(stock.qty)` | `12: parseFormattedNumber(stock.qty)` | `07d0956e91446d03358ab53a85a4572600c8487c4a618205d440d3b53bd392ca` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.revenueYoY)` | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)` | `90daa7bb4ed19ec11d2a7e1b53eb528df8f3a5ebe2b06b06b78cec2b698af02f` |
| `a98cdb3f` | `src/components/reports/DailyV3RitualSurface.jsx` | `Number(meta?.validCount)` | `40: parseNonNegativeCount(meta?.validCount)` | `8e0171da12cecd3ef7cd1bfc22ceb68fe89cc002fb3e06d2a97119e8b0ac36e8` |
| `ac8ce42e` | `src/lib/dailyReportDiff.js` | `Number(previousReport?.finmindDataCount)` | `220: parseNonNegativeCount(previousReport?.finmindDataCount)` | `05cc15e6a9b46ce38f0d14c3edf440cbf3a7a1cea5a014a1455246512ecfc542` |
| `ae4ea12d` | `src/lib/stressTestRuntime.js` | `Number(change.price)` | `54: parseFormattedNumber(change.price)` | `3127301a8e355414bb579914dfc6f536b6112f005e801b7eb2db98484eaead3d` |
| `b0a2e501` | `src/lib/dailyPrintPayload.js` | `Number(holding?.value)` | `280: parseFormattedNumber(holding?.value)` | `0dfe1330a9589dcc518a196b94c9a42eeb6efdaec51999161c5907b5baf2644a` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx` | `Number(portfolio.qty)` | `674: parseFormattedNumber(portfolio.qty)` | `87467f2fc8914d60dcffab60f6d88a37b8aa69e976926bcf58350069b8759a15` |
| `b4fe05f1` | `src/lib/dailyPrintPayload.js` | `Number(holding?.qty)` | `309: parseFormattedNumber(holding?.qty)` | `5cb64ed8b97b2d1d167370c8ff7e604475b1eac777c19fec85cfd45346120170` |
| `b8829c31` | `src/lib/accuracyGateUi.js` | `Number(context.holdingCount)` | `（已刪除）` | `124e92a95eb05ef30f51dd9b5fcc29de1032c111d9fa3d09cd9b9f07b833db1b` |
| `b89e02b6` | `src/lib/dailyPrintPayload.js` | `Number(holding?.qty)` | `283: parseFormattedNumber(holding?.qty)` | `4d953e6a040a0d6dd837584e08f1c5b07ee30aac85740347899d1015c056b60f` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.eps)` | `1548: parseFormattedNumber(fundamentalDraft.eps)` | `ec3c64779d8d601b990fa2a3ae0b45a18a15bc0096c53799d3b1c05d2050c005` |
| `c6435ca8` | `src/hooks/usePortfolioDerivedData.js` | `Number(aggregate.medianTarget)` | `（已刪除）` | `42b1a850418b3cf38b37676cfc439bb53265790c7c43832e580eed82e1b764c5` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx` | `Number(t.qty)` | `909: parseFormattedNumber(t.qty)` | `b8d5ed145171fa200d049d37c3fc510f448d8082d6d087452d55167bfdf0741c` |
| `d179232d` | `src/components/trade/TradePanel.jsx` | `Number(fundamentalDraft.roe)` | `1553: parseFormattedNumber(fundamentalDraft.roe)` | `a55a43504a8f8a21deecaf848b74638fd61823e3160e4add073e563f4db6b52f` |
| `d3c1ce9a` | `src/lib/dailyReportDiff.js` | `Number(resolvedCurrentReport?.finmindDataCount)` | `219: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)` | `da20c4bf083d0cd17828a5af0442feafad341d74fcaa08a9c74ad44984f77007` |
| `d73cf3ff` | `src/lib/market.js` | `Number(quote.change)` | `527: parseFormattedNumber(quote.change)` | `f5ad71d9748e826332372477748468414db2b751aeb2e5272484327bfeebec5c` |
| `d97c8933` | `src/hooks/useLocalBackupWorkflow.js` | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])` | `221: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])` | `b739735a1d1778333c1634c9d48027deaa44c9f06250d3d75365d6ef9c3b7a6b` |
| `da5823b3` | `src/lib/dailyPrintPayload.js` | `Number(c?.todayPnl)` | `src/lib/dailyPnlAggregate.js:101: parseFormattedNumber(value)` | `4cfc232d029b79e79f47824175fdab76b4670e3cd553a2297acfdab1b3d2dae3` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)` | `47: parseNonNegativeCount(report?.finmindDataCount)` | `f7e84ff0829fe0694e65776448bde353a65697b1c5ea5eabd0ed7acd79547c2a` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx` | `Number(report.finmindDataCount)` | `150: parseNonNegativeCount(report.finmindDataCount)` | `b2635ffd29217a633eb589fca099f8af5cbc80cb806e6bae3bd80d934d94b4e7` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)` | `35: parseNonNegativeCount(report.finmindDataCount)` | `ae7490bfb2965e6ef86cccab97df46a4b22a9d7bc2bbab79937fd6820e0a1167` |
| `e9baf21a` | `src/lib/dailyPrintPayload.js` | `Number(parsed.expiresAtMs)` | `（已刪除）` | `407b875ee56c6adbd2a7132f969986df724c36397f37bf36b7ed8ea48794b1fb` |
| `f0a788e9` | `src/lib/market.js` | `Number(quote.change)` | `39: parseFormattedNumber(quote.change)` | `61e7f9c5b7d1f1321f96b03a9d13ebc11cc19138f35faaa0d18fe58ae8ee70ea` |
| `f44c967c` | `src/lib/dailyPrintPayload.js` | `Number(c.todayPnl)` | `src/lib/dailyPnlAggregate.js:101: parseFormattedNumber(value)` | `c8c16af79cc74c154dddbe73db73f1033028e1dd5df72631fa96916502d3ce4f` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx` | `Number(steps.finmindHydration?.missingCodes)` | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)` | `4dea4e533c44090a35f2567b78368d798e57664d4f14034a1f46711d3dc76729` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js` | `Number(stock.value)` | `18: parseFormattedNumber(stock.value)` | `7b7ea7028176b3bb789ab8ac6bf7f4c42cfb080e8e2bdb2dc69e1297727c814a` |
