# 今日損益、買進均價（PD-93）：32 筆數字紀錄重新確認

- reviewer：`gpt-6.3-astra`（Codex，強度 high，唯讀）；implementer：Gemini
- 程式：`ea64016a87d1a218f9064c6e8b73669f007f7c01`
- 為什麼要重看：這次改了幾支被這些紀錄引用的檔（或它們載入的檔），簽名失效。32 處的程式本身沒有改，也沒有增減裸 `Number()`。
- 其他紀錄沒有失效，沿用原本的複審文件。兩支共用讀法的指紋沒變，不用重簽。
- 方法：審查員逐筆讀這次改的檔會不會讓原本的理由不成立，並從原始碼自己算每一筆的指紋。審查員在唯讀環境，沒有跑測試；「改回舊寫法會不會紅」用的是 `raw-number-pd93-20270102-evidence.json`，由整合的人另外跑（本機 Node v24.13.1，不是 CI）。

## 結論

32 筆都 ACCEPT。6 筆的程式早就刪掉了（`214e06eb`、`334ea4a3`、`4fbf22fa`、`805feb1c`、`98cbd5f4`、`c6435ca8`），沒有東西可以改回去。其他 26 筆改回舊寫法，23 處會讓測試變紅；3 處（`1b66463c`、`5a793c3a`、`e0aa1a9b`）看不出差別，理由寫在 `config/raw-number-ratchet-dispositions.json` 各筆的 `override` 裡，審查員逐筆看過，可以接受。

## 逐筆

「現在」那欄前面的數字是行號。

| 編號       | 檔案                                                     | 以前                                              | 現在                                                                  | 指紋                                                               |
| ---------- | -------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `1b66463c` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.targetCount)`                 | `230: parseNonNegativeCount(signalMeta?.targetCount)`                 | `3fc9a962b647043ada298c6ee9519867f08cac7f80d164344d67690d19064ebe` |
| `20aac556` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueMoM)`             | `1546: parseFormattedNumber(fundamentalDraft.revenueMoM)`             | `f2a5492bed36d366377a6a7353848d06a9e9fceb7e80444329fc4981911d4326` |
| `214d5a46` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.requestedCodes)`  | `148: parseNonNegativeCount(steps.finmindHydration?.requestedCodes)`  | `4ebd5532be72dbbe7b9060af39d83856fc03109fdba2dd4bc1927aa098258deb` |
| `214e06eb` | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.medianTarget)`                  | `（已刪除）`                                                          | `f90b3d9b08bd702686570f75ef1c4a568642c806aefc2154af589ff7f8fa7ee2` |
| `21f99653` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.price)`                            | `src/lib/tradeParseUtils.js:83: parseFormattedNumber(priceRaw)`       | `cf00fb7f6ed824cf8ead19e9ac029256d7964b0916c9988be0f27057676815fe` |
| `234644b1` | `src/lib/dailyPrintPayload.js`                           | `Number(c.changePct)`                             | `938: toNullableNumber(c?.changePct)`                                 | `c34d429600b0b22a37653dbba081a4c77a76b41842e0232890fd00932b105bed` |
| `334ea4a3` | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.meanTarget)`                    | `（已刪除）`                                                          | `142deadc8f858e7bc09903e4bb7d2ba9d8ffd5621c3bbe2d93f09f27a44e4045` |
| `3e116ee8` | `src/components/reports/DailyReportPanel.jsx`            | `Number(signalMeta?.validCount)`                  | `231: parseNonNegativeCount(signalMeta?.validCount)`                  | `f911a5997706d9d18a0e29ac00fb3a6623af9e53991824eecb9ce9c8eb88f951` |
| `4fbf22fa` | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.meanTarget)`                    | `（已刪除）`                                                          | `b7935558419f3e12ce853e4e6df4908b7a65e7ed750050bdd6c32bc351947104` |
| `59d0f04e` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.grossMargin)`            | `1552: parseFormattedNumber(fundamentalDraft.grossMargin)`            | `e80c3735c732f1946d1351b3b0c1410d8e4a12348497ec9bc478f0ddae75064f` |
| `5a793c3a` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.targetCount)`                       | `39: parseNonNegativeCount(meta?.targetCount)`                        | `0795f8462924aba775dc9c8cba5d6b4078b942103cbd43c57d1913e6f0b659b2` |
| `5c9d448f` | `src/lib/market.js`                                      | `Number(quote.price)`                             | `34: parseFormattedNumber(quote.price)`                               | `79ad2e635df2bf0e4020deaac7ccfafe247350d2b413ecdd6824c6a053f0ac54` |
| `763781b6` | `src/lib/reportUtils.js`                                 | `Number(value.finmindDataCount)`                  | `422: parseNonNegativeCount(value.finmindDataCount)`                  | `8f50080881d903b169fce3c8c86279445f0d13bf0e3c56559d5ec1828cefe583` |
| `7cc151a4` | `src/components/trade/TradeWizardStep1Upload.jsx`        | `Number(manual.qty)`                              | `src/lib/tradeParseUtils.js:82: parseFormattedNumber(qtyRaw)`         | `6db15211084c8f106f430a80ac9b54d9d16718de71854308d852e5e66d45599e` |
| `805feb1c` | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.meanTarget)`                    | `（已刪除）`                                                          | `b351bd30c1d62114b24c6e17e07ff6a972f2b1eb167b3f16538be45bd81fad0b` |
| `88d7bba8` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.price)`                             | `10: parseFormattedNumber(stock.price)`                               | `4dc5e916a4c95a5f220f2748017780dec7f9bfefbbe49c418f24a4f2c39de347` |
| `98cbd5f4` | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.medianTarget)`                  | `（已刪除）`                                                          | `ebe5adba6eb6d60d8659d020c8634f91a4c3a755c3d93b9b1b4bb3517013d305` |
| `a621f6c1` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.qty)`                               | `11: parseFormattedNumber(stock.qty)`                                 | `b79ec3fb199f839fdb49637b8ef9c15661f6a3085c6e09d944e4178f6b44070d` |
| `a6e5fea7` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.revenueYoY)`             | `1542: parseFormattedNumber(fundamentalDraft.revenueYoY)`             | `516caaa26e6f443bb4807a8b7d619fde569dbe176975165d7dd3329b8a322c3a` |
| `a98cdb3f` | `src/components/reports/DailyV3RitualSurface.jsx`        | `Number(meta?.validCount)`                        | `40: parseNonNegativeCount(meta?.validCount)`                         | `2cbe6993cc135c0d1c0ef9203ac1064daec019ad130fb50ea7caf1c6c141f1ec` |
| `ac8ce42e` | `src/lib/dailyReportDiff.js`                             | `Number(previousReport?.finmindDataCount)`        | `220: parseNonNegativeCount(previousReport?.finmindDataCount)`        | `733c7fcb772543a0d8593df95a3e3ed696e2a24d98fd4fe49f294168beed4d55` |
| `b12ac40b` | `src/components/overview/OverviewPanel.jsx`              | `Number(portfolio.qty)`                           | `646: parseFormattedNumber(portfolio.qty)`                            | `c6f63e88e42e289603cd09bce2ed528e73c283b04a9ff3b2d482fa89d440c620` |
| `c4a59bb1` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.eps)`                    | `1548: parseFormattedNumber(fundamentalDraft.eps)`                    | `31228151421ef43bf2171d75a023d1c206541fc6b2ad56d8564b3a7636a479c1` |
| `c6435ca8` | `src/hooks/usePortfolioDerivedData.js`                   | `Number(aggregate.medianTarget)`                  | `（已刪除）`                                                          | `38d1829fc5586fc12973cd3cb53789e0ce3a3865067fdbcd2b8ccbd8375831f4` |
| `cd6e5b0c` | `src/components/trade/TradePanel.jsx`                    | `Number(t.qty)`                                   | `909: parseFormattedNumber(t.qty)`                                    | `863c037c0d1e78bbc69a9982fd48c7cb537a12ba726f6c59d908785e4a94c963` |
| `d179232d` | `src/components/trade/TradePanel.jsx`                    | `Number(fundamentalDraft.roe)`                    | `1553: parseFormattedNumber(fundamentalDraft.roe)`                    | `55ad6adaa0d4015f6e13012e47ccba1c31a2ed47b31bd14a33b38419acf88159` |
| `d3c1ce9a` | `src/lib/dailyReportDiff.js`                             | `Number(resolvedCurrentReport?.finmindDataCount)` | `219: parseNonNegativeCount(resolvedCurrentReport?.finmindDataCount)` | `ff7ee3fc65b3637a31d640b577dd699aa2536fe6d975223565ed34d4ea58a81d` |
| `e070fa88` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report?.finmindDataCount)`                | `47: parseNonNegativeCount(report?.finmindDataCount)`                 | `62ebfa820657c399a66acf4540ef81a317c0746c7a1d9b20e595e13c0e8c36d9` |
| `e0aa1a9b` | `src/components/reports/DailyReportPanel.jsx`            | `Number(report.finmindDataCount)`                 | `150: parseNonNegativeCount(report.finmindDataCount)`                 | `546f0c849f78a39cfce18434de11fbea9f63339336a844e4f2bc6ba454dcd660` |
| `e28afc10` | `src/components/reports/DailyReportEvidenceSections.jsx` | `Number(report.finmindDataCount)`                 | `35: parseNonNegativeCount(report.finmindDataCount)`                  | `884d4b68b3bb81782122274fccf57a78c524246c9e3d29375e7c348b30293a33` |
| `f9147154` | `src/components/reports/DailyReadyState.jsx`             | `Number(steps.finmindHydration?.missingCodes)`    | `149: parseNonNegativeCount(steps.finmindHydration?.missingCodes)`    | `749eddcc814b2ce07247914e928b10c25e3e262563d2a5e83601547c6c7c7490` |
| `fac5ffad` | `src/lib/researchRequestRuntime.js`                      | `Number(stock.value)`                             | `18: parseFormattedNumber(stock.value)`                               | `ab1879db8741d4455dc2074dfbeb61264c240801d17f5c3b8626abca4a8c4e48` |
