# 籌碼 core 快取 winner 政策（#1335）

日期：2026-10-11(Sun)。狀態：**設計採納（Codex／Claude 雙方簽字）；PR-S1 → PR-S2 → PR-C 分期實作，三支皆未實作、未驗收、未部署。** #1335 在三支各自實作 review 與本檔 §6 有界驗收完成前保持 open。

本檔是籌碼 core 快取（`chips-snapshot` 的 holdings core row）選列規則的唯一契約：完整度先於來源、S1 同 provider 類 C/C incoming 過渡、S2 可信原始觀測偏序、PR-C 完整 row／metadata 原子 LKG；未證實窗口與未知觀測保守處理。下文 file:line 皆指固定 base `b3cfde12feee77a4e13b4e40a3fb80d2bf766f44`。相關：#1319、#1334、#1296（sector pair）、#1338（交易日曆，另案）。沿用 [盤後新鮮度契約](./2026-06-14-post-close-data-freshness-contract.md) 的 typed walk-back 權威與 CHIPS-PAGE-SPEC／`docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md` §5.1；本檔只補本題 scoped 政策，不改寫既有 decision 的歷史簽字。

設計 SIGN 不是實作 LGTM、merge 或部署授權；三支 PR 各自依本檔 §6 驗收。

> 🜕 **#1385 scoped 修訂**：本檔品質序與 S2 guards 在同 domain C/C 恰一方 DC(K) 時改依 [籌碼 core 完整交易日（DC）權威](./2026-10-15-chips-day-complete-authority.md) §5；§3、§6、§7 的 finite-partial serving 口徑對 `chips-overview` holdings reader 不再適用（新 decision §3 只服務 DC）。其餘適用情境保留；§2 其他條款不變，#1109 另案。

## 1. 三支 PR 範圍、依賴與共同規則

交付順序 **PR-S1 → PR-S2 → PR-C**。PR-C 使用 S2 最終 helper／schema；不再維護一份永久 S1 client 規則。三支各自獨立 review／驗收，不把設計 SIGN 當實作 LGTM、merge 或部署授權。

| PR                       | 必交付                                                                                                                                                                                                                                         | 不可冒稱已解                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| PR-S1 completeness-first | 純 browser-safe classification／domain／winner；builder resolved domain；endpoint merge 與 core cron 共用同一 helper；fresh CAS／整 row；保 #1296 sector pair；attempt marker 不洗白；server reader applicability repair；server reload oracle | 原始 observation 排序、最新官方更正、browser LKG、verified-only serve                  |
| PR-S2 observation        | 全必要 TWSE／TPEx core raw→cache／singleflight→range→SourceResult／compact→row 透傳與驗證；兩 writer 統一切換 S2 偏序，刪除 S1 incoming 同分分支；producer serialization witness                                                               | official revision 保證、未接線 FinMind correction、無證據 legacy 同分更新              |
| PR-C client LKG          | 同 identity 每 code 整 row winner＋row/section evidence；query return／storage／reload 同一投影；最後 holdings 的 coverage／日期／sector derivation；自然 App／籌碼驗收                                                                        | 單靠 storage 存在就算畫面安全；新 response metadata 認證舊 row；未知舊 schema 一律清除 |

共同分類先驗 usable，再依顯式 core gap 決定；類別互斥：

- usable：非 fetch_failed 且 inst、margin 均 Number.isFinite。0 是有效資料；string／boolean／null 不 coercion 成數字。F = 非 usable。
- P：usable 且任一 structured core source 顯式 partial／empty／failed 或 isPartial:true。顯式 core gap 優先於 row.status:ok，也優先於 TDCC 缺失。兩 core 有矛盾 gap 時不得判 C。
- C：usable、兩 structured core source 明確 status ok／fallback、isPartial:false、無顯式 core gap 或完整度矛盾；row.partial 只有能確定為 TDCC-only 缺口才不降 C。TDCC 不影響 core 的缺口可保 C；不明原因 partial（含 finite big 卻 partial）不能升 C。
- U：其餘 usable，包括 legacy source strings、metadata 缺失或分類不明。UI 免計數不認證 C。P／U 同一品質層。
- C 的意思僅 **source-declared complete**，不等 expected trading-window verified；#1338 calendar 工作仍另案。
- Qfinite = 1 + 2×finite(inst) + 2×finite(margin) + finite(big)。品質按 (isC, Qfinite) lexicographic 比較；C5 必須勝 P6。不改 aggregates／額外 institutional breakdown 缺值規則。

整 row 指原 metrics、institutional、verdict／tone／reason、sources、asOf／asOfWindow、domain／coreBuild／observations 一起選；不得 field-splice，不能先保 metrics 再用 incoming verdict／來源。選保舊也不補它的時間或 domain。attempt 診斷可以另存，不能改成原 row 的證據。

## 2. Domain、legacy 與 server applicability（S1 即完成）

builder 依實際 resolved options 加 additive coreBuild.domain：schemaVersion、owning snapshotDay、code、requestedStartDate／requestedEndDate、aggregationVersion，以及會改 row verdict 的 includePriceSanity、priceStartDate／priceEndDate、price aggregation version。省略 options 先按 builder defaults 解決再成 identity；版本是聚合規則版本，不是每次 deploy SHA。timeout budget／attemptId／generatedAt 不屬 identity；actual asOfWindow 也不屬 requested identity，不能把 partial 少日另造 domain。

- 所有 incoming 先驗 owning key/date/code。absent／existing F 可收合法 usable incoming；S1 起的新 producer 必附合法 domain。明確矛盾的 incoming 不可收。無 domain 的舊 fixture／replay 若沿既有 compatibility 路徑入空槽，只能算 legacy unknown，不能補猜成可比較新列。endpoint 不持久化 F；cron 可留本次 F evidence。both F 沿 cron 當次 failure 語意，不授 usable／complete 認證。
- existing usable 遇 incoming F 保舊；兩 usable 中任一 domain unknown／invalid、或兩合法 domain 不同，保存 existing 並診斷 domain-incomparable。不得逆推 legacy 的 trailing9，不清 cache、不自動添 metadata。〔#1109 修訂：existing 屬已撤回聚合（v1／legacy）時改依 §2.1，草案待簽〕
- 〔#1109 修訂：已撤回聚合的遷移在品質比較之前，見 §2.1〕只有合法完整 domain exact 相等才比較品質。品質嚴格改善整 row 取代，嚴格降低保舊；非 C 同分保舊。品質改善可能有不同 actual window，正如 C5 勝 P6；不能偷加 all-window-equal 前置條件凍結這項修復。
- **reader repair 的具體行為**：同日 snapshot 存在但某 requested code 的合法 domain 不符，該 code 不進 usable cache-hit 集合，也不抑制既有 missing/live/fallback 路徑。歷史 candidate 同樣檢查適用性，不另寫一套 calendar；legacy unknown 沿既有兼容可用性，不標 verified request-window。〔#1109 修訂：legacy unknown 與 v1 屬已撤回聚合，不再兼容，見 §2.1〕
- storage 保 A 不代表 A 可回作 request B。B 可真 live attempt 回傳但未持久化；有舊可用 A 佔同日 code 槽時，可能重複取 B。這是本題單槽限制，非新增多域 key／刪快取的理由。

domain 包含 price-sanity 口徑後，若兩 writer 實際 options 不同，不能假稱兩列可比較。本題不改取數策略／預設窗口來硬對齊；由 domain oracle 明確暴露差異。

### 2.1 聚合遷移例外（#1109 殘餘 1 修訂 · 草案）

狀態：**Claude FIX2 提案（2026-10-15(Thu)）；Codex R3 逐條裁決、整體 NO（原文見 §8）；Claude FIX3（2026-10-16(Fri)）依 R3 收窄第 1 點、補 3. 的 client holdings admission，待 Codex 複審。** 簽字前本節只是 branch `fix/issue-1109-null-sum` 的施工依據，不是已採納的 authority；討論原文 `.tmp/p1-1109r/discussion.md`（本機，不進版控）。本節只改「已撤回聚合」列的 writer／reader 處理，§2 其餘條文不變。

1. **範圍：只限已證實用被撤回規則算出的列。** `aggregationVersion` 是聚合規則的語意版本。`chips-core-v2`（#1109）撤回 v1「法人任一類缺值仍部分加總、空字串當 0」的規則。「已撤回聚合」= `CHIPS_CORE_WITHDRAWN_AGGREGATION_VERSIONS`（目前只有 `chips-core-v1`）加上所有沒有 domain 的 legacy 列（S1 起 producer 一律附 domain，所以無 domain 列必早於 v2）。其他非 current 版本（未知、未來、rollback 後遇到的較新版本）**不證明較舊**，沿 §2 原規則：domain 不同 → `domain-incomparable` 保存 existing，reader 不當命中。理由：遷移是覆寫，只對已證實較舊的語意成立；未知版本保守保留，失敗模式是「不命中、走 live」，不是覆寫可能較新的資料。**升版本身不構成撤回。** 日後升版時，前一版只有另有明文撤回裁決（寫明它哪條聚合規則被撤回、為何其數字不可信）並修本節，才加進撤回清單；沒有撤回裁決的前版，writer 端沿上句未知版本處理（保存、不覆寫），reader 端因不是 current domain 而不命中。
2. **writer。** incoming 是合法 domain 的 current 版本、existing 屬已撤回聚合 → `aggregation-supersede`，整 row 取代，排在 F 分支與品質／domain equality 比較之前。**incoming 是 F 也成立；requested／price window 不同也成立。** 理由：撤回列的有限值可能正是被撤回的部分加總，raw 元件沒有以數字持久化，無法事後分辨；保留它只是讓同一槽繼續存一個 reader 已拒用的值。§1 整 row 原子性不變（不 field-splice、不補 lineage）。incoming 本身 invalid 或沒有 domain 不觸發。兩 writer（endpoint `mergeFreshIntoSnapshot`、cron `writeChipsCoreSnapshotCas`）共用同一 helper。
3. **reader admission。** server 的 today cache-hit、historical walkback、inventory fallback（`isApplicableCachedRecord` → `chipsCoreApplicable`）只認合法 domain 且與 request domain exact 相等；已撤回聚合列一律不是命中。拒用後走既有路徑，不新增 UI 狀態：today 該 code 進 missing → live fetch；live 失敗 → 既有 walkback（只收 current domain 列）→ inventory；都沒有 → 既有 `fetch_failed`／unresolved。client reader（#1493 N1 文字訂正，2026-11-04）：`src/hooks/api/useChipsOverview.js` 使用 `src/lib/chipsClientLkg.js` 的 `resolveChipsLkgEntry` → `projectChipsOverview` → `finalizeChipsProjection` 完成 holdings LKG 投影，只回填 row **自身** `coreBuild.domain` 合法（`chipsCoreDomainState` 為 valid，domain code 等於該 code）、`aggregationVersion` 與 `priceAggregationVersion` 都是 current、owning day（`snapshotDay`）不晚於 response `date` 的列；response 沒有合法 `date` 時一律不回填。legacy／v1／未知版本／invalid 列不用，該 code 保持 response 原本的 `fetch_failed`。domain 的 requested／price window **不**與當前 request 比對（§5 有日期的歷史 LKG 保其原日）；選中的 holdings row 保留原 verdict 的 `isFallback`，不因 LKG 回填而額外改成 true，缺 TDCC 原本為 true 也不清成 false（依 [DC authority](./2026-10-15-chips-day-complete-authority.md) §9 PR-C'）；借用揭露由最終投影的 `meta.clientLastGood` 提供；不以新 response 或 LKG payload 外層 metadata 認證舊列；不清 storage。§5 PR-C 的新 LKG 入口必須保住同一 admission（PR-C `selection-rules.md` J3(c)「domain null → legacy unknown 沿兼容」需改為「domain null 一律不用」）。
4. **歷史可用性代價（明列）。** 部署後所有 v1／legacy 列，包括其實完整正確的列，都不再被 server 命中或退回使用，直到同槽被 v2 列取代或新 owning day 寫入。影響面（repo 可查 consumer）：
   - `api/chips-overview.js` today cache-hit：改走 live fetch，到 cron 用 v2 重寫前上游負載上升。
   - 同檔 walkback／inventory：早於部署日的快照不能退回；live 失敗時該 code 走既有 unavailable，不顯示舊值。
   - `scripts/chips-correctness-cron.mjs`（dryRun 觀測，`readRecentChipsSnapshots` 直接讀列的 `inst`、不經 applicability）：v1 部分加總值會進觀測 artifact 的比對，屬觀測雜訊、不是使用者畫面；本修不處理。
   - 瀏覽器 localStorage LKG：部署前存下的 v1／legacy 列與未知版本列不再回填（見 3.）。server 回應 degraded 且該 code `fetch_failed` 時，畫面維持既有 fetch_failed 列（法人顯示「—」），不顯示舊值；健康 v2 列（含真 0）照常回填。storage 不清，舊 entry 留到同 identity 下一次健康回應覆寫。
   - 取捨理由：持久化欄位分辨不出「完整正確」與「部分加總／'' 當 0」，只能整類拒用；不清 cache、不刪檔、不自動補 metadata。
5. **cron all-failed 限制（明文）。** `api/cron/collect-chips.js` 在 `summary.succeeded === 0` 時先 throw（`buildAllFailedError`），writer 不可達。修正後所有持股都是 F 的那次 cron（例如只追蹤一檔、而那檔受影響），**不會**把舊 v1／legacy 落盤值換成 null；使用者不再看到舊值靠的是 3. 的 reader 拒用，不是落盤替換。只有混合成功／失敗時，真 writer 才把該列換成 null，且 cron 仍按 attempt 回報失敗（Codex R2 程序外 witness：`aggregation-supersede:1`，handler 500／`usable_ratio_floor`）。本節不承諾每次 cron 都清掉舊值。
6. **與 #1385 的界線。** 本節是語意版本失效；#1385 的 DC／當日發布判斷是另一種例外。v2 遷移不代表資料已於 owning day 發布，#1385 也不能拿來修 v1／legacy admission，兩者不互相證明。

## 3. PR-S1：過渡 winner、writer 與 response 契約

S1 按 §1–2 完整度／Q／domain 選完後，equal C/C 依下列次序處理：

1. provider 必須是 structured source 能明確識別且對 code／market 適用的 TWSE／TPEx 或 FinMind；freshness:fallback、source:fallback、fallbackReason 單獨不是 FinMind 身分。
2. **同 provider 類：兩 row 都全 core official，或兩 row 都全 core 明確 FinMind → incoming 整 row 取代。** 此分支不要求尚未接線的 observations，也不使用 generatedAt／fetchedAt／builtCompletedAt 排序。全 official 還要每 metric provider 對該 market 正確適用，不能把 TWSE／TPEx 互換當同類合法值。
3. **全 official 對全 FinMind**：僅在兩邊既有合法 asOfWindow.inst 日期集合、asOfWindow.margin 聚合端點及 per-metric core asOf 相同，finite big 的 asOf.big 已知且勝出 incoming big 日期不早於 existing 時，official 勝、不由時間反轉。這些欄位現在已在 builder row（固定 base build-record.js:292–308），不依賴 S2 observation；不可以 owning snapshotDay 代 actual date。資訊不足保舊。existing official／incoming FinMind 保舊。
4. mixed／unknown、provider 不適用，或跨類 tie 無上述可證條件，一律整 row 保舊；不按「官方個數」／主來源排全序。

§3.2 有意維持 incoming 語意：**S1 同 provider 類 C/C 不新增 actual-window 相等或 big-date 不倒退 guard。** 同 domain 的 C 若 actual window 不同，或 big 週別較舊，S1 仍可能取 incoming；這些是 §6 的明列殘餘，S2 才收窄。不得偷偷把 S2 guard 放入 S1 又宣稱完全同意 Claude 過渡規則。跨 provider 的 §3.3 是原 Round 2 bounded official 優先，與同 provider 過渡分支分開驗。

S1 必接真正 producer／consumer：

- endpoint mergeFreshIntoSnapshot 与 writeChipsCoreSnapshotCas 共用同一 pure browser-safe helper，不留兩份近似 comparator。generic writeChipsSnapshotCas／plain write 保原 replacement 契約；focus／sector addon field patch 不變成 core winner writer。
- 兩 writer 每次 read／CAS retry 都重讀最新 base，再重新逐 code 選 row。最多 4 次含初次，讀取失敗 consume 同一 bounded budget，不猜 absence；耗盡／非 conflict write error 沿各自失敗路徑。incoming 原 row 不在 retry 重建時間。
- endpoint 只更新其 fresh usable codes，保其他 codes 與原 top-level sections；core cron 只留起跑捕捉 normalized stockUniverse 內的本次 candidates／同日 existing winners。deadline skipped 可保舊 usable，仍按本次 skippedTimeBudget 失敗；全無新 usable 仍沿原 all-failed throw，不以 old winner 洗成功。
- #1296／#1334 sectorFlow 與 sectorFlowSource 用每次 fresh base 的原 pair 保留，含 rows／buildResult／來源證據；不把舊日 pair 搬今天，不套 core comparator。focus 與 generic full-write 語意沿現有契約。
- 「退役不復活」只承諾起跑輸入已移除 code 不因 existing union 回來；run 途中另一程序改 universe 無跨 store 原子保證。
- summary／generatedAt／lastEndpointMergeAt 是本次 attempt／寫入診斷；保舊 row 保原 lineage。reason/count 至少區分品質保舊、domain 不可比、provider 不可比、S1 transitional replacement，不能稱 transitional reason 為 newer-observation。
- marker 仍按本次 attempt ratio／caps／deadline。finite partial 仍可算 succeeded；sector-only failure 不改 core marker；markSuccess／markFailure 走既有真程序，handler 外讀 marker，不用 spy 取代。持久化完整 winner 不代表本次 source 完整，也不把 outcome.degraded 當已存 amber marker。
- 保留 endpoint fire-and-forget，不加新的 await/latency 契約。立即 HTTP 描述讀到的 snapshot 或本次 live attempt，可是 P；不能宣稱 durable winner。**最小 server oracle = 真寫成功落盤後，下一個 fresh handler reload 讀回 winner**。write 失敗不得聲稱 durability。
- finite partial 的 cache-hit／bounded walkback 口徑維持；本題不改 strict verified-only serve 或逐 code 全歷史搜尋。

## 4. PR-S2：全路徑 observation 與最終偏序

S2 同時完成觀測 producer 接線與兩 writer 的 tie 政策切換；不能只新增欄位後仍留 S1 incoming 分支，也不以「遇到有 envelope 才猜 phase」作永久雙政策。S1 helper 的品質／domain／applicability 規則保持；S2 取代 entire equal C/C 決勝，包括品牌決勝所需可信證據。

coreBuild 除 domain，包含 attemptId／builtCompletedAt（僅 lineage），以及 observations.institutional／margin 每個實際 usedDate 的 provider、observedAt（合法 UTC ISO）、clockAuthority、observation schema。與 metric/source/asOf／window 必須一致；inst 用實際全部輸入日期，margin 用聚合實際端點。來源多個 payload 合成一 usedDate 时，不可用 max 掩蓋子 evidence；保留其必要證據或判 unknown。

必要官方覆蓋是 **TWSE 法人 T86、TWSE margin、TPEx 法人、TPEx margin 的 raw 成功結果及各自現有 cache／singleflight／range 分支**。evidence 在 raw 成功讀取並解析驗形後固定，跟 payload 保存，再經 per-stock filter、range、SourceResult、compact、builder、store serialization 到 row。TTL hit、不同 code、singleflight waiter 共用原 evidence，不重新觀測；失敗時間不認證成功值。保既有 rows/arrays API 與 provenance.fetchedAt 語意，使用 additive envelope 或 metadata 透傳；不改全 repo normalizeSourceProvenance 的 default。

新 validator 不使用 sourceAdapter 的缺值補 now；缺／非法 timestamp、clock 不可比、schema 不符、future stamp 晚於可信 build completion、evidence 日期不齊或矛盾，均 unknown／abstain。多 host 時鐘比較不能只因 UTC ISO 就認可，須有可證 clockAuthority；不支援或不可證時保舊。不為驗 comparator 新增 FinMind fallback fetch；fallback 沒 trustworthy evidence 仍可 C、仍可依品質嚴格改善，只是 equal abstain。

S2 equal C/C：

- 必須同實際 inst window、同 margin 聚合端點及相符 per-metric core asOf；finite big 兩側須有已知日期，incoming big 日期不可更早。這是 **同日期／同統計窗口更正** 的排序，不承諾等 Q 的 actual usedDate 前進或窗口不同一定換新。品質嚴格改善仍按 §2；不同 owning day／domain 按自身槽與適用性處理。
- 兩邊 envelope 都可信，才逐 (metric, usedDate) 評來源／觀測。same provider 且時計可比：incoming observedAt ≥ existing；至少一分量嚴格更晚才整 row 更新。全部 evidence／值相同是 no-op；timestamp 全同但值不同保舊並診斷，不能 equal-replace。
- 適用 official 分量對明確 FinMind 是来源改善，時間不反轉此來源優先；official→FinMind 退步，TWSE↔TPEx／unknown 不造全序。同 provider 的其他分量仍須不退步；不能藉一項升 official 蓋掉另一項較新觀測。
- 任一分量倒退／unknown，或 inst 新、margin 舊，或 mixed provider 互有勝負，整 row 保 existing。只有全部分量 non-worse 且至少一個 strict improvement 才整 row replace。TDCC／price 尾端慢不參與 core 排序。
- 即使全 official 對全 FinMind，S2 也要求兩侧 envelope 可認證；legacy equal 缺 observation 不以品牌逃過 abstain。這與 S1 不要求 observation 是明文 phase 差異。
- S2 保舊 reason 須區分觀測退步／互有勝負／未知 evidence／window 不同／big-date 回退／equal evidence 值衝突；不重寫 kept row。

不補 now、不清 legacy、不以同 row 較晚寫入重標 observation。S1／更舊存量 C 無 observation 時，同分可能持續保舊；**沒有時間上界**。凍結限該 owning snapshotDay／code／domain 的既有可用槽；新日若 bucket／code absent，且真 producer 有合法 envelope，可建立可比列，其後同窗口 correction 可更新。這是有條件的新槽路徑，不保證「隔天一定解凍」，也不抹掉仍被 walkback/LKG 使用的舊槽。需 §6 新槽 oracle 實跑，不能拿此設計當解除證據。

observedAt 是原始 payload 的可信接收／解析觀測，不是官方 revision。舊內容晚回／官方回滾等仍可能出現；不宣稱最新版官方更正已獲絕對保證。

## 5. PR-C：畫面與 LKG 的同一原子投影

PR-C 依 S2 helper／schema。身份包含 portfolioId、requested code scope、query contract version、requested day／cacheIdentity，再驗每 code 的 row domain／applicability。不同 identity 不拿舊列補回；僅 requested codes，退出 scope／不同 portfolio 不能 union 復活。

真 queryFn 每次得到有效 payload 時，將 incoming 和該 identity 的 LKG 逐 code 選整 row，**用同一選中投影作 query return 與 localStorage payload**，包括 response 未整包標 degraded 但個別 finite core partial 的情況。只改 persist 或只改 return 都不合格。明確 domain mismatch 不回作當前 request 命中；legacy unknown 沿明文兼容且保 unknown，不猜其 requested window／resolved day。〔#1109 修訂：已撤回聚合列（v1／legacy）不回填，見 §2.1 第 3 點〕

- 所選 row 的原來源 evidence／domain／observations 不改。LKG 選中標記是外層 projection 診斷，不改原 observedAt、不偽造新 fetch。
- payload 保存 row 與 section 的來源版本／lineage。requested/resolved coverage 從最後所選 usable codes 計算；bigAsOf／bigAsOfCoverage 從真 finite big 和 asOf.big 導出，缺日期 unknown。不同 row 日期不能被一個新 snapshot day 洗齊。
- 非可導出的 holdings storage／freshness／history／read-error 保原 row/response envelope evidence；混合来源只能表達可證的 mixed/degraded。若舊 LKG 缺 section evidence，投影須明示 unknown／degraded，不能偷借新 response metadata 宣稱一致。實作 packet 必列每個實際 meta 欄位的「保原／重算／unknown」及依據，再交 Claude 審；這是對已簽原則的實作逐欄驗收，不能先簽所有 metadata 已對。
- focus／sectorFlow 各按既有 section authority 選 section＋provenance 原包，sectorFlow／sectorFlowSource 不拆。sector 的 holdings 衍生資料依最後選中 holdings 用既有 derivation 重算（固定 base endpoint:1209–1213 的責任）；PR-C 不能用新 section 來源掩蓋舊 holdings 日期。
- corrupt／unsupported legacy localStorage schema 依實作列出的相容策略處理，不能默清所有存量來假裝防降級。setItem 失敗只算持久化失敗，畫面仍用已選結果但不得聲稱 reload 已存；read-error 與 no-history 分開。
- canonical LOCK §5.1 的 counts、legacy exemption、0／available metrics 與原「推估」維持。原文：「This exemption does not certify source completeness or suppress the explicit structured-source gaps above.」以及「Keep available metrics; this disclosure does not clear them or force a refetch.」（docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md:425–436）。本輪 cache C/P/U/F 不偷變 UI counts。
- 不加「本次未齊，保留前次完整」新文案；若要變 disclosure 先獨立 LOCK/seal PR，不混本三支。實作若觸 UI geometry／文案，375／1280 實看＋對應 design-fidelity checks；即使沒有 geometry 改動，真 HTTP→hook→localStorage→reload→自然 App→籌碼 witness 仍必需。

## 6. 獨立 oracle／mutation 表與 phase 差額

全部封存 raw／SourceResult 與 synthetic 時序 t1<t2<t3，非外部當日行情。日期若具體展開用 datetime 產完整年＋星期，不手算 epoch。expected 是獨立 fixture 常數／封存輸入，不能由 winner helper 自己算。兩 writer、兩次序與 fresh store／handler reload均要驗；observation 不能只在 row fixture 手填。

| fixture／入口                                                                                        | S1 expected                                                                                                                                                              | S2／C expected 或必交 oracle                                                                                      | 必須殺掉的 mutation                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 同 domain C6／P6 兩次序；TDCC-only C5／P6；finite 0                                                  | 保存 C，C5 勝 P6；保 0                                                                                                                                                   | 同 S1；C5 的 LOCK partialCount=1/coreGapCount=0                                                                   | scalar-only >=；Q 放 C 前；row.partial 全降級；0 當缺值                                                                                                      |
| A1：同 domain、同 provider 類、P6／P6（缺口日不同，incoming 多一個已發布日期）兩次序                 | 保 existing，reason=quality-tie-keep（非 C 同分）                                                                                                                        | 同 S1（S2 只改 equal C/C）                                                                                        | P/P 同分 incoming 取代（還原 base `api/chips-overview.js:604` 等分取代）；只修 endpoint 不修 cron                                                            |
| C fallback／P official                                                                               | C fallback 勝                                                                                                                                                            | 同 S1                                                                                                             | brand 排 completeness 前；freshness fallback 當 gap                                                                                                          |
| 同 C/Q 全 official／全 FinMind、同 actual dates/window/big、evidence t1／t2                          | official 勝，obs 不作 S1 門檻                                                                                                                                            | 兩側 trustworthy envelope 時 official 勝；缺 obs 時保 existing                                                    | 完全忽略品牌；時間反轉 official 優先；S2 無證據品牌 bypass                                                                                                   |
| 同 provider、同 C/Q/domain/window，new raw t2 更正 old t1                                            | incoming 整 row 更新                                                                                                                                                     | 全分量不退且至少一新則更新，真 row/value/verdict/source 對齊                                                      | 所有 C/C 一律保舊；只換 metrics；return/store 選不同 row                                                                                                     |
| **§7 舊 raw t1 TTL hit、包裝／row完成 t3；fresh raw t2 先落地**                                      | **晚落地 incoming t1 取代 t2；已知殘餘**                                                                                                                                 | **S2 保 t2；old cache evidence 仍 t1**                                                                            | S1 假稱觀測防競態；S2 包裝 now／cached hit 重標／row完成排序                                                                                                 |
| 同 payload 多 code／singleflight waiter＋慢 TDCC／price                                              | 不以包裝時點宣稱新觀測                                                                                                                                                   | S2 raw evidence 不變，core winner 不反轉；至少獨立 producer 實例或 process 模擬舊 cache 競態                      | run generatedAt／TDCC completion／TTL expiry 當 observedAt                                                                                                   |
| 同 provider inst 新、margin 舊；A=(official,FinMind)、B 反向                                         | 同類全來源的觀測 tradeoff 仍 incoming；mixed provider tradeoff 保 existing                                                                                               | S2 兩 tradeoff 都保 existing、reason可辨、不可拼接                                                                | max timestamp；官方數量；單一 core 排序；field-splice                                                                                                        |
| 同 domain/C/Q/provider、同 latest inst 但 interior 不同；margin 端點不同；big 週別回退               | 同 provider 過渡分支仍 incoming，明列窗口／週別殘餘                                                                                                                      | S2 保 existing；非只看 latest，big guard 有效                                                                     | S2 只比 latest；漏 actual window；漏 big date                                                                                                                |
| legacy 三 finite/source string；合法 domain 的 C 無 obs；clock 不可比／非法 stamp；全等 stamp 不同值 | source string 為 U；合法 domain/明確同類 C 無 obs 仍可 transitional incoming；unknown domain保舊                                                                         | S2 usable照兼容、同分保舊、不補 now；品質嚴格改善另驗；equal-stamp衝突保舊                                        | UI exemption 升 C；S2 缺 stamp 補 now；跨 clock 強排；把 S1 缺 obs 全保舊                                                                                    |
| unknown domain；合法 A／B；price-sanity 域不同                                                       | storage保 A；reader B 排 A 出 cache hits，真 live／missing／原 fallback 接線                                                                                             | S2/C 同 applicability；query identity 不偽造                                                                      | 只按 day/code；actual window 作 requested identity；有 snapshot 就阻 live                                                                                    |
| S1 old-day 無 obs C；new-day/code absent 真 producer 可觀測新列，再 t2 更正                          | 不清 old-day                                                                                                                                                             | S2 old-day equal保舊；new owning-key absent可建完整 envelope、fresh reload後可 correction；未滿前提不得聲稱解凍   | 舊日 copy 到新日；替存量補 now；沒有 producer却fixture手填；跨 day union                                                                                     |
| #1109（§2.1 草案）：同 raw 的 v1／legacy 600 對修正後 null；兩 writer；未知版本 v9                   | v1／legacy：`aggregation-supersede`（incoming F 亦然）、reader 不命中、walkback／inventory 不退回；v9：保存（F→quality-keep、usable→domain-incomparable）、reader 不命中 | 現行 hook holdings LKG 與 PR-C 回填：v1／legacy／v9 不用、該 code 保 null；健康 v2（含真 0）整 row 回填、保原日期 | supersede 改保 existing；reader 恢復 legacy 兼容；版本改回 v1；撤回清單改成「任何非 current」；撤回清單清空；client admission 拿掉 domain 驗證或允許未知版本 |
| endpoint A→另一 writer 寫 C＋sector pair B→conflict→重讀；反向 cron retry                            | fresh base選 C；每次保 sector B 原 pair；endpoint其他 codes不丟                                                                                                          | S2 同且 evidence 不被 retry 更新；與 generic replacement分開驗                                                    | stale base retry；只修一 writer；清 pair／混 row-source；retry now                                                                                           |
| cron old C→new P／F／deadline；run 起跑移除 code                                                     | inputUniverse內保 C；skipped仍failed；起跑退出不回來；無新usable仍throw                                                                                                  | 同 S1；不承諾途中 universe 變更原子                                                                               | 全 holdings replacement；舊 scope union；winner 重算 attempt summary／marker                                                                                 |
| 真 marker handler 外 readback；read-error／第4次仍conflict／write error                              | marker保既有lastSuccess且lastAttempt誠實；不猜absence、不洗200、不無限retry                                                                                              | 同 S1                                                                                                             | read-error當absent；跳markFailure；stored C洗success；無限 retry                                                                                             |
| fire-and-forget 寫入未完成／成功／失敗                                                               | 立即 HTTP 可 P；真完成後 fresh handler reload C；失敗不假稱 durable                                                                                                      | C 投影後畫面／storage保同identity C；server reload仍另證                                                          | 宣稱HTTP等CAS；helper勝出就當已落盤；只改storage                                                                                                             |
| today finite P／歷史 C；F／真零歷史／read-error                                                      | finite P 原命中政策維持；F按原回退；read-error非no-history                                                                                                               | C 不串不同request day；日期誠實、legacy counts互斥                                                                | strict-only C；全 partial 当 F；storage錯誤顯零歷史                                                                                                          |
| 真 HTTP→queryFn→localStorage→reload→自然 App，換 portfolio／codes／day；setItem fail／corrupt        | PR-C 前 browser 尚可能降級                                                                                                                                               | C 畫面/return/storage選同row；coverage/big/date/sector derivation與原section evidence對齊；錯誤不假稱已存         | persist-only；return-only；新meta配舊row；舊scope union；clear legacy逃fixture                                                                               |

每支實作的 mutation 必須 baseline 綠 → 被測入口確實載入 mutant → **指定數值／row來源／分類／marker或日期 oracle 變紅** → 還原綠。timeout／TypeError／source 字串斷言不算有效 tooth。S1 residual fixture 列的是過渡 expected，**不要求 S1 殺掉 S2 的觀測競態 mutant**；S2 要把同 fixture expected 換為保 t2，並殺掉殘留 incoming branch。測試不能保留 S1 expected 讓 S2 假綠。

S2 最低 producer witness 須走 mocked raw transport→真官方 adapter/cache/singleflight/range→真 compact/buildRecord→真 store serialization→fresh handler reload；四個官方來源與各自分支逐項列 coverage，不以一條 TWSE witness 代 TPEx 或 margin。FinMind 未接 evidence 的 abstain 明列，不宣稱該來源 correction coverage。

S1/S2 marker在 isolated local root 讀真程序輸出，不碰正式資料；CAS 沿現有真 store barrier 自然入口，generic full-replace parity另验。PR-C 要保 original response/row/section evidence 讀回；model 自評、hash一致、文件存在各只證其範圍。Claude作非實作方複驗原始收據，Pi同模型不代簽。

## 7. 過渡殘餘與完成條件

已接受的殘餘不是保留反對票：

- S1 同 provider 類 C/C 仍寫入順序勝，舊 cache 晚落地可蓋新值；actual window／big 日期也未全面防回退。這與當前 endpoint equal-or-better 相容，讓 post-cron 完整更正仍可進槽；S1只修品質／domain／provider不可比與writer一致性，不能簽「新鮮度競態已修」。
- S2 unknown observation／legacy等分會犧牲更新活性，可能同日或旧槽持續保舊，沒有解凍時限；等 Q 的不同 actual 窗口也保舊。key新槽路徑須實跑前提，不當自動 migration。
- （A1）S1 起 P/P、P/U、U/U 同 domain 同 Qfinite 一律保舊（base 為 incoming 取代）：兩次都有抓取失敗日時，先寫入的 partial 會擋住後來同分但日期較新的 partial，直到品質嚴格改善或新 owning day；S2 不改這點。理由是兩個 P 的缺口集合不可比，保舊避免互相翻蓋。
- B 全期仍 serve finite partial；marker不證expected窗口齊；即時HTTP可能partial attempt；domain不同占單槽可反覆live；跨run universe retirement不原子。PR-C前browser仍有降級缺口。
- S2不保證官方revision；TDCC同週更正／price sanity revision與其他欄位全系統最新不在此核心排序保證。
- **#1335 在三支（含 PR-C）的各自實作review與本表有界驗收完成前保持 open。** merge敘述以實跑范围列清，不能提前用 closes #1335。真部署/production cron另案，不拿local witness充live。若另需deploy gate則另外保留它，不把本設計SIGN當GO。

## 8. 簽字紀錄

- 原文：`.tmp/p1-1335/discussion.md`（Round 1–4；本機討論檔，不進版控）。本檔 §1–§7 為 Codex Round 3 §1–7 原文（標題層級調整，刪去 §7 的 decision 草稿要點），加上 Claude Round 3 附錄 A1（§6 表「A1」列、§7「（A1）」殘餘）。
- Codex：Round 3 §9「SIGN — I sign off on the plan in Round 3 §1–8 as written …」correctness 10.0／regression-safety 10.0／coverage 10.0（design，static-only）；Round 4「SIGN — §1–8＋A1 as written」correctness 10.0／regression-safety 10.0／coverage 10.0（design，static-only），並逐字 concede A1 兩條。
- Claude：Round 3「SIGN — 我簽署 Codex Round 3 §1–8 原文，加上本節附錄 A1」correctness 10／regression-safety 10／coverage 10（design，static-only）。
- Pi（同模型，不算跨模型簽字）唯讀複核 threadId：Round 3 `97e4e0c5-84dc-4499-9d11-642db3237116`、Round 4 `0f92ff16-270f-4e2f-9b60-053fce671d14`。
- 實作用的具體 fixture（A600／B1300 兩次序、P/U、U/U、C5 嚴格改善）在討論檔 Round 4 §3，屬依本檔推出的 oracle 範例，不是另簽的規則。
- §2.1（#1109 聚合遷移例外）：Claude 2026-10-15(Thu) FIX2 提案；討論檔 `.tmp/p1-1109r/discussion.md`「Claude FIX2 契約修訂提案」。
- §2.1 Codex R3（2026-10-15(Thu)，`.tmp/p1-1109r/codex-review-r3.md`，本機不進版控）：A-1「簽設計位置」；A-2「簽目前 v1＋legacy 範圍；反駁未來自動撤回」；A-3「簽拒用原則；實作未完成」；A-4「簽受限例外」；A-5「簽限制」；A-6「簽要求；須同時保住 focus 修正」；A-7「反駁可獨立放行」；整體「**Codex sign-off: NO**」，correctness 8.0／regression-safety 8.0／coverage 9.0。Claude FIX3（2026-10-16(Fri)）依 R3 改第 1 點與 3.／4. 的 client 條文，待 Codex 複審；**本節仍未簽**。
