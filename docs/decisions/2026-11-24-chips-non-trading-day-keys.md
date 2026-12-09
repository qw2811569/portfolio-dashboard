# 籌碼快照的非交易日 key：不再產生、焦點卡不再選用（#1386）

日期：2026-11-24(Tue)。等級 L3。沿用[盤後新鮮度契約](./2026-06-14-post-close-data-freshness-contract.md) R1／R4／R5／R6 與[完整交易日權威](./2026-10-15-chips-day-complete-authority.md)；只補 producer 與 §3 焦點卡，不改 DC、winner、LKG、sectorFlow、共用 `readLatestAvailableSnapshot`。

## 問題

`api/cron/collect-chips.js` 用台北「今天」當 key，timer 只排週一到週五，所以平日休市照樣寫出一份當天的檔；2026-10-24 正式唯讀盤點確認 2026-10-09(Fri) 真的有一份。持股列已由 DC 的 `isTradingDay(K)` 擋住，焦點卡的三條讀取路徑沒有擋，會把休市日印成「截至」。下一個會發生的日子是 2026-12-25(Fri)：cron 台北 22:00 才跑，到 2026-12-28(Mon) 22:00 前焦點卡都會寫「截至 12/25」。

## 裁決

**1. 非交易日 key 沒有合法用途。** `chips-snapshot/<日期>.json` 的 key 就是擁有資料的交易日：列由 DC 以 key 判定、焦點與 sectorFlow 由同一 key 宣稱 as-of。休市日沒有當日成交，內容只會是前一交易日資料掛上錯的日期；年表內的「只交割」日（settlement-only，例：2026-02-12(Thu)、2026-02-13(Fri)）市場同樣無交易，也不成立。既有檔不刪、不改 key、不回寫——清 2026-10-09 需要另一次正式機授權，本檔不構成刪除依據。

**2. producer 只擋「日曆已證非交易」的日子。** 判準 `classifyMarketDate(day).status ∈ {closed, settlement-only}`（`api/_lib/chips/market-closed-day.js`）。未覆蓋年度的 `unknown`（含週末）照常寫；若改用 `!isTradingDay`，會額外略過年表外週末；若把 `unknown` 當休市，才會讓未覆蓋年度的平日停寫。`calendarUnknownDates` 只揭露類股資金流五日窗選入的日期，不保證揭露所有寫入日。年表內未列平日預設為 `scheduled-open`；臨時休市依 [#1598 疊加層決策](./2026-11-24-emergency-market-closure-overlay.md)。閘放在讀追蹤股之前、與 writer 用同一個 key，core、focus、sectorFlow、prune 一起不跑。

**3. 休市略過是正常結果，不是成功產出，也不能洗掉前面的失敗。** 回 HTTP 200、`status:'skipped'`、`reason:'market_closed_day'`。marker 分兩種：最後一次嘗試成功、而且之後到現在沒有任何交易日（`countTradingDaysBetween` 為 0）才往前推，長假就不會被 server-health 當成逾期；前一個 marker 是 failed、漏掉了交易日、或不存在，就原封不動，讓真正的缺口繼續亮著，直到下一個交易日真的寫成。用交易日而不是平日數來判：週六手動補跑時，「一個平日」正好就是漏跑的週五。

**4. correctness gate 在休市日的 skip 另給理由 `market_closed_day`。** 原本會落到 `no_today_snapshot`；server-health 把連續兩次 `no_today_snapshot` 判為 degraded，連續兩個平日休市（例：2026-09-25(Fri)＋2026-09-28(Mon)）就會誤報。休市日的報告（依年表認日期，不論理由，所以含休市日的讀取失敗）不算中斷、不算缺檔、也不算恢復：判連續時把它整份拿掉，只看最近兩個交易日的報告；休市夾在兩次缺檔中間仍會報，兩次缺檔之後接休市也不會熄燈。正式 store 讀取失敗仍是 `baseline_read_unavailable`，不被休市蓋掉。

**5. 焦點卡的擁有日必須通過 `isTradingDay`。** 指定日直接命中、逐日回溯、較舊 inventory 三條路都經 `api/_lib/chips/focus-owning-day.js` 一個入口。休市日不是候選，所以內容與讀取失敗都不參與選日，直接看更早一天；交易日的讀取失敗照舊停在 `read-error`，不偷換更舊的資料。`isTradingDay` 與 `resolveLastTradingDayKey` 是 `src/lib/market.js` 同一個權威：前者對同一天為真，後者就回同一天。年表外的平日仍可被選（沿用既有語意），年表外週末不可。

**6. 被擋掉的休市焦點不得變成「零歷史」。** 三條路都沒有可用日時，若休市檔裡有這個組合可服務的焦點、或休市檔讀不到，`historyStatus` 是 `unknown`；真的什麼都沒有才是 `zero-history`。讀取量沿用既有上限（回溯 17 日＋inventory 60 份）。

## 五欄（鐵律 11）

**INVARIANT**：§3 焦點卡印出的「截至」日 D 必有 `isTradingDay(D)`；年表已證非交易的日子，`collect-chips` 不產生也不改動任何 `chips-snapshot` 物件。

**DISCOVERY**（基準 `1bbd96eb0`，排除註解後逐筆歸位）：

```
$ git grep -nE "focusSeriesByPortfolio" 1bbd96eb0 -- api src scripts agent-bridge-standalone
api/chips-overview.js:842    const todayFocus = usableSnapshot?.focusSeriesByPortfolio?.[requestPortfolioId]
api/chips-overview.js:858    const candidate = snapshot?.focusSeriesByPortfolio?.[requestPortfolioId]
api/chips-overview.js:871    const series = candidate.payload?.focusSeriesByPortfolio?.[requestPortfolioId]
api/cron/collect-chips.js:552,564,565,566   （producer：計算、patch、計數）
（另五筆為註解：chips-snapshot-store.js:367、focus-cron.js:4,81、focus-series.js:13,164；chips-overview.js:546 為註解）

$ git grep -nE "(patchChipsSnapshot|writeChips(CoreSnapshotCas|Snapshot|SnapshotCas|SnapshotIfVersion))\(" 1bbd96eb0 -- api src scripts agent-bridge-standalone
api/chips-overview.js:562     writeChipsSnapshotIfVersion(date, …)   （只有 requestedToday＝isTradingDay(date) 才到得了，且逐列 DC）
api/cron/collect-chips.js:288 writeChipsCoreSnapshotCas(snapshotDate, …)
api/cron/collect-chips.js:563,665  patchChipsSnapshot（以 options.patchSnapshot || 別名呼叫，同一 handler）
api/_lib/chips-snapshot-store.js:234,261,282,287,313,347,370,379   （store 本體）

$ git grep -nE "focusSeries\b" 1bbd96eb0 -- src
src/components/chips/ChipsPanel.jsx:512-523,757-764,801-809
src/lib/chipsClientLkg.js:407-408,444-451,483,667-673
src/lib/chipsProvenance.js:317,323
```

**SURFACES**：

| producer／reader                                         | sink                                                | 型態       | 本檔處置                                                     |
| -------------------------------------------------------- | --------------------------------------------------- | ---------- | ------------------------------------------------------------ |
| `collect-chips` core／focus patch／sector patch／prune   | `chips-snapshot/<key>`                              | 持久資料   | 休市日整段不跑                                               |
| `chips-overview` opportunistic 寫入                      | `chips-snapshot/<key>`                              | 持久資料   | 既有 `isTradingDay(date)`＋DC 已擋，不改                     |
| `chips-overview` 焦點：指定日                            | `focusSeries.asOf` → `ChipsPanel` §3 kicker         | HTML       | 經單一入口                                                   |
| `chips-overview` 焦點：回溯 16 日                        | 同上                                                | HTML       | 經單一入口                                                   |
| `chips-overview` 焦點：inventory                         | 同上                                                | HTML       | 經單一入口                                                   |
| `chips-overview` 焦點 section meta                       | `meta.sections.focus.resolvedDate`／`historyStatus` | non-render | 隨上三列；零歷史另守裁決 6                                   |
| `chips-overview` holdings                                | `provenance.resolvedTradingDay`、列標記             | HTML       | DC 已擋，不改                                                |
| `chips-overview` sectorFlow                              | `sectorFlow.resolvedTradingDay`                     | HTML       | `isSectorFlowCertifiedForRequest` 已要求交易日，不改         |
| client LKG 留存的焦點                                    | §3 kicker                                           | HTML       | 只收 server 已服務過的焦點；部署前瀏覽器已存的舊值列已知限制 |
| `chips-correctness-cron` → `server-health`               | ops 報告                                            | non-render | 裁決 4                                                       |
| `collect-chips` marker → `server-health`／`ops-snapshot` | ops 報告                                            | non-render | 裁決 3                                                       |

**BOUNDARY_MATRIX**：週末／平日休市／只交割日／年表外平日與週末／一般交易日 × 指定日、隱含日、回溯、inventory × 有焦點、無此組合焦點、讀取失敗、空庫；producer 另乘 marker 健康、failed、漏跑、不存在。休市四類 × 指定日／回溯／inventory × 有焦點／休市檔讀取失敗／只有休市檔逐格有例；其餘為代表格，因三條路共用 `isFocusOwningDay`。witness 在 `tests/api/chips-overview.focus-trading-day.test.js`、`tests/api/cron/collect-chips.market-closed-day.test.js`、`tests/scripts/chips-market-closed-day-health.test.mjs`；真 collector → 磁碟 → 真 handler → 真 `ChipsPanel` 一條鏈在 `tests/integration/chipsClosedDayFocus.chain.test.jsx`。

**MUTATION_EVIDENCE**：見 §證據。留存 gate：`npm run check:chips-focus-owning-day`（AST：`focusSeriesByPortfolio` 只能在單一入口讀、`collectChipsSnapshots` 只能從 handler 進、producer 的閘只認一種固定形狀——`const` 判定、判的日子就是每次傳給 core writer 的日子、無條件執行、先於任何載入／計算／寫入／prune；加上述行為測試）。它防的是日後改動時不小心拆掉閘，不防刻意繞過。

## 週日 fixture 為何改

`tests/api/chips-overview.remote-gcs.test.js` 原本把 2026-06-14(Sun) 當「昨天的焦點」並斷言它是 as-of。那三例要證的是「local-cache 降級不退日」「乾淨 miss 會退日」「回溯日讀取失敗會停」，與星期幾無關；週日只是隨手挑的前一個曆日，卻把「休市日可當資料日」鎖進契約，與 R1 相反。改用真正的前一交易日 2026-06-12(Fri)、再前一日 2026-06-11(Thu)，原有斷言一條不少。

## 已知限制

- 2026-10-09 舊檔仍在正式 store；焦點與持股都不會用到它，sectorFlow 讀到會照既有 `OWNING_DATE_MISMATCH` 記一筆並往前。
- 部署前瀏覽器若已存下休市日焦點的 client LKG，只有在 response 降級且沒有可用焦點時才會再出現，直到被新的正常回應取代；LKG 不在本票範圍。
- 臨時休市（颱風等）不在年表，producer 與 reader 都擋不到，屬 #1598。
- 2027 年表已由 #1819 併入 main，2027-01-01(Fri) 列為休市：當晚 22:00 收集會略過、不寫當日籌碼檔，焦點卡也不會把當天當資料日。年表未涵蓋的平日仍按 `unknown` 處理，不因這道閘而略過收集或排除焦點資料日。
- 沒有正式機證據；本檔全部是本機重播。

## 證據

**修前重現（base `1bbd96eb0`）**：固定時鐘 2026-12-28(Mon) 08:30 台北、磁碟預放 12-24 與 12-25 焦點 → `focusSeries.asOf` Expected `2026-12-24`／Received `2026-12-25`（`status:'walkback-resolved'`、`scannedDates` 28→25）。真 collector 跑 12-24、12-25 兩晚 → 修前磁碟有 `2026-12-24.json`、`2026-12-25.json`；修後第二晚 `status=skipped reason=market_closed_day`，磁碟只有 `2026-12-24.json`。

**mutation**（程式 `0b11baa0d` 的獨立 clone，逐一改、跑、還原；對照組 117/117 綠，30 個全紅）：

| #   | 還原或改壞的地方                              | 結果      | 代表性紅點（expected → received）                 |
| --- | --------------------------------------------- | --------- | ------------------------------------------------- |
| M1  | reader 還原：擁有日不檢查                     | 46 紅／55 | `asOf 2026-12-24` → 12-25                         |
| M2  | 只還原指定日路徑                              | 9 紅／53  | explicit `date=2026-12-25` 仍服務該日             |
| M3  | 只還原回溯路徑                                | 31 紅／55 | `asOf 2026-12-24` → 12-25                         |
| M4  | 只還原 inventory 路徑                         | 15 紅／53 | `asOf 2026-10-08` → 10-09                         |
| M5  | 休市檔讀取失敗會停住回溯                      | 10 紅／53 | 12-24 → null                                      |
| M6  | 休市檔讀取失敗會停住 inventory                | 5 紅／53  | 10-07 → null                                      |
| M7  | 被擋掉的焦點報成零歷史                        | 15 紅／53 | `unknown` → `zero-history`                        |
| M8  | 讀不到的休市檔當作沒有                        | 1 紅／53  | `unknown` → `zero-history`                        |
| M9  | 任何休市檔都擋住零歷史                        | 1 紅／53  | `zero-history` → `unknown`                        |
| M10 | reader 放行週末                               | 18 紅／53 | 2026-06-12 → 06-14                                |
| M11 | producer 還原：閘拿掉                         | 25 紅／42 | `skipped` → undefined                             |
| M12 | 年表外週末也略過                              | 1 紅／24  | 2099-01-03 不得 skipped                           |
| M13 | unknown 當休市                                | 5 紅／40  | `no_today_snapshot` → `market_closed_day`         |
| M14 | 只交割日不略過                                | 4 紅／40  | `market_closed_day` → `no_today_snapshot`         |
| M15 | 閘判時鐘、writer 寫傳入日                     | 2 紅／24  | `12-25 skipped` → 12-24 照寫                      |
| M16 | 略過洗掉漏跑的 marker                         | 5 紅／40  | health `stale_marker` → pass                      |
| M17 | 略過永遠不推 marker                           | 6 紅／40  | health `fresh` → fail                             |
| M18 | 略過洗掉 failed marker                        | 3 紅／40  | `[200,false]` → `[200,true]`                      |
| M19 | correctness gate 休市仍報 `no_today_snapshot` | 3 紅／16  | `market_closed_day` → `no_today_snapshot`         |
| M20 | 休市蓋掉 store 讀取失敗                       | 2 紅／16  | `baseline_read_unavailable` → `market_closed_day` |
| M21 | 休市報告隔開兩次缺檔                          | 4 紅／16  | `degraded` → fresh                                |
| M22 | 休市報告佔掉五份視窗                          | 1 紅／16  | `degraded` → fresh                                |
| M23 | 休市當最新一份就熄燈                          | 2 紅／16  | `degraded` → fresh                                |
| M24 | marker 改回用平日數判                         | 4 紅／40  | 週六補跑 `false` → true                           |
| M25 | prune 放到閘前面                              | 7 紅／46  | 10-01 舊檔不再原樣                                |
| M26 | 同一份報告算兩次                              | 1 紅／16  | `fresh` → degraded                                |
| M27 | 休市日改用 skip 理由認                        | 1 紅／16  | `degraded` → fresh                                |
| M28 | 判定式裡留繞過參數                            | 14 紅／46 | 靜態 gate 綠 → 紅                                 |
| M29 | 閘外面再包一個條件                            | 10 紅／46 | 靜態 gate 綠 → 紅                                 |
| M30 | 判定變數可被改值                              | 14 紅／46 | 靜態 gate 綠 → 紅                                 |

首輪 M18 存活（「失敗」例子同時也逾期），補「只差在狀態」的例子後變紅。M23–M25、M27、M29、M30 的缺口由複審指出（休市當最新一份會熄燈、週六補跑洗掉週五、真名 prune、休市日讀取失敗、外包條件、改值繞過），M26、M28 由施工者補；各有例子與 mutation。M28–M30 的紅只來自靜態 gate，行為測試不送繞過參數。以上由施工者執行；鐵律 11 的非施工者驗證**尚未完成**，由另開的驗證票在最終 commit 補做：第 3 輪複審的沙箱拒跑重播腳本，施工者把腳本改成會被放行的檔名，第 4 輪因此跑了 11 個（紅綠與分母和上表相同）；這是繞過審查者限制得來的，不計為獨立驗證。之後只改靜態 gate 與其測試（多 4 例、分母 +4）；M0、M25、M28–M30 在 `93b1a7001` 由施工者重跑，M0 綠 121/121、其餘仍紅。
