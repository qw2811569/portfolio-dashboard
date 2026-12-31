# 復原成交：28 筆數字紀錄重新確認

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`423f0686d942740f8748e59d81b475e3c8bbc2ce`
- 為什麼要重看：復原成交改了 9 支被這些紀錄引用的檔，簽名失效。28 處的程式本身沒有改，也沒有新增裸 `Number()`。
- 另外 15 筆引用的檔沒變到會失效，沿用 `raw-number-wave4-20261231-review.md`。兩支共用讀法的指紋沒變，不用重簽。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd90-20261231-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

28 筆都 ACCEPT。改回舊寫法，24 處會讓測試變紅；4 處（`814288d0`、`1b66463c`、`e0aa1a9b`、`5a793c3a`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 檔案                                                     | 以前                                              | 現在                                                                                     | 指紋                                                               |
| ---------- | -------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `02a55623` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(payload.version)`                         | `203: parseFormattedNumber(payload.version)`                                             | `a92ce950d2ca7ab97446ca2f664e6cd67ce348c0672360fcd98a4942890a106e` |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                 | `229: parseNonNegativeCount(signalMeta?.targetCount)`                                    | `dbe2bff09e485dc90c0d603c5d5b9fe8d1290b4a51b601266e21fdea817c6714` |
| `20aac556` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueMoM)`             | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)`                                | `ec677b1dc41621cfbfd74d6f536cbbfb450160453c962eb4c8942a7cd4ab5efe` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)`  | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`                     | `b7e7f8ae4626c45dfadf669779274b31e60e99ed65e216af1a74eaba1a9cc70b` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.price)`                            | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(priceRaw)`                          | `fb38c87a94b95fa9158181f9b06e54a9e61ef3d5b2b3e7e1c5e425215f528694` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                  | `230: parseNonNegativeCount(signalMeta?.validCount)`                                     | `fed30e76a578182c6217600e4ec15d552234072b46f3cd813a930e40a692a38c` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.grossMargin)`            | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)`                               | `e6374b9f79f138c08a6e4826d9aa232e8d1ea62f438b7e68e9f6699bacbcecaa` |
| `5a793c3a` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.targetCount)`                       | `39: parseNonNegativeCount(meta?.targetCount)`                                           | `198f9e5ef66e10a4bab666ace39926647098b38aaab745f4a8de4114ccb4cef7` |
| `5c9d448f` | `src/lib/market.js`                                      | `Number(quote.price)`                             | `34: parseFormattedNumber(quote.price)`                                                  | `81abffc83a6be53eb9d662323cca72ec394a7a49ad3d5239527fb208f94d785a` |
| `763781b6` | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                  | `422: parseNonNegativeCount(value.finmindDataCount)`                                     | `a6ab44595c920e70d3be9e9725940dc080681566dff4dffcbd4c42c583308823` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.qty)`                              | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(qtyRaw)`                            | `c9e39333dedc2d42a98512f6ed6757d9172b2f6be5bec88bd6f3e7ed0fdc8767` |
| `814288d0` | `src/hooks/useWatchlistActions.js`                       | `Number(comparisonItem.currentPrice)`             | `src/hooks/useWatchlistActions.js:41: parseFormattedNumber(comparisonItem.currentPrice)` | `aeb4d8bf9bc9b2f15552690fa73561361ca461ad9f346e48446c747d1e953d17` |
| `88d7bba8` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.price)`                             | `10: parseFormattedNumber(stock.price)`                                                  | `434d9681cd870a9d43457d839ee107545bd26874ddd68a9c8eac6756a3fa9fbb` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.qty)`                               | `11: parseFormattedNumber(stock.qty)`                                                    | `75f7e4f46204b4ac24331bcf2511dfe60d2158670f8447de9dd312f45324e541` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`             | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`                                | `62f5e15042d54fc57d4d486da24879e0a6800964510c055006837210c20bc3fb` |
| `a98cdb3f` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.validCount)`                        | `40: parseNonNegativeCount(meta?.validCount)`                                            | `0a5146737498bf6f70184cacc0fb702f5af0ec3c14c1a47a4f67c57341b875a5` |
| `ac8ce42e` | `src/lib/dailyReportDiff.js`                             | `Number(previousReport?.finmindDataCount)`        | `223: parseNonNegativeCount(previousReport?.finmindDataCount)`                           | `e3b3d921667b09aa710117c53589ce900c742d0b158925d7ff7b4d4eb693e75c` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx`              | `Number(portfolio.qty)`                           | `646: parseFormattedNumber(portfolio.qty)`                                               | `6d577bc44b965d0b9ed57ada29226cdf23b3dc7331b981340ee557d1af7ce626` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.eps)`                    | `1548: parseFormattedNumber(fundamentalDraft.eps)`                                       | `2d9d884dc5d51d85493c0d7e4b6a9affbe16592ef2916a91c13b75ae422d1b71` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx`                    | `Number(t.qty)`                                   | `909: parseFormattedNumber(t.qty)`                                                       | `c89a22a62726bbc32b5a7c4327046214e83f440b5fe93a7675203d0a9f78bf2e` |
| `d179232d` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.roe)`                    | `1553: parseFormattedNumber(fundamentalDraft.roe)`                                       | `a6c8f037c165fb9e6f02719831f25e72cbc4e89b02af4fac970707459fd79cd9` |
| `d3c1ce9a` | `src/lib/dailyReportDiff.js`                             | `Number(resolvedCurrentReport?.finmindDataCount)` | `222: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)`                    | `f52b24e634c38791d0aa6fa04ed82e341362ca2e8bb1e3afeeaeb4ef4419bebf` |
| `d97c8933` | `src/hooks/useLocalBackupWorkflow.js`                    | `Number(parsedStorage.data[SCHEMA_VERSION_KEY])`  | `220: parseFormattedNumber(parsedStorage.data[SCHEMA_VERSION_KEY])`                      | `a6eb48834fec895abfae91a9ea724b95260821d33a41f202c40cf276fe4b7e29` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`                | `47: parseNonNegativeCount(report?.finmindDataCount)`                                    | `b4239d4fbaa781a8283c06849c79343d995d5fdc4faf1c2d0e62f177c6cde29f` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                 | `149: parseNonNegativeCount(report.finmindDataCount)`                                    | `472c568cd5e8177174352b9e63ce15c36e94a40eee7694552b856a8e8f442a1a` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                 | `35: parseNonNegativeCount(report.finmindDataCount)`                                     | `5ed3d9bb06b7af3422da8d01648da08b9f9ee94890d77705f7fff0372148015e` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`    | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`                       | `5e452358c210a02be15ddf118d496850f5b5c454db8f6bed3dd9b395a73f4131` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                             | `18: parseFormattedNumber(stock.value)`                                                  | `e3f209a22f23513bc89aa71f887957c5fde29de1607306ae8722f82417168a45` |
