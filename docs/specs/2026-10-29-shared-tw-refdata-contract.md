# 共用台股參考資料 v1.1：方案 A 步驟 0 契約草稿

日期：2026-10-29(Thu)。狀態：**DRAFT / OFFLINE_ONLY / P3_P4_SIGNATURE_PENDING**。本人同日裁示「採用 a」由 P4 `jcv-courses-17` 轉達；批准 P1 認領資料 owner、起草契約與離線樣本，未批准 consumer 切換、publisher、排程或正式部署。

既有設計：本機 `.tmp/shared-refdata/2026-10-29-inventory-and-proposal.md` §5 步驟 0 與 `p4-refdata-admission-contract.md`；前者 Pi R2 ACCEPT 是前案提案複核，不能當本契約簽認。兩份 `.tmp` 檔僅是歷史脈絡，不具規範效力；本次簽認的規範範圍只含本 Git 版本的契約與樣本／raw-index。年度表沿用 [P1 官方封存與離線生成契約](../../config/market-calendar/README.md)。產品行為遵循 [R1–R6](../decisions/2026-06-14-post-close-data-freshness-contract.md)。#1445 管額度、原件取得、庫存與取件權；本案管事件語意與生效日期，不重建額度帳、不取得 token。

## 1. Owner、代理與簽認

| 責任                 | 具名入口                                           | 權責與目前狀態                                                                                                      |
| -------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| 資料 owner／裁決窗口 | P1 `test` 主對話                                   | 已認領；定 schema、scope、來源、版本撤銷及未知事項；衝突不按最後寫入者勝出                                          |
| 實作／日常維護       | Codex（由 P1 主對話派工）                          | 負責原件索引、離線 producer、對帳、缺件通報及證據交付；步驟 0 尚無自動工作                                          |
| 具名代理             | Claude Code（P1）                                  | 提議的代理；須在協調檔明確接單才可代班。未接單由 P1 owner 承接，不因代理未定而默認無人負責；此次窄審不等於接班      |
| consumer 簽認        | P3 主對話／Claude Code；P4 `jcv-courses-17`／Codex | 前版 7ad0a39e：P4 ACCEPT-WITH-CHANGES（C1–C5）、P3 暫不簽（三點）；本版收修後仍待兩方重簽，不沿用前版簽認、不得代簽 |
| 正式執行             | O1 正式執行 owner                                  | 另案；此契約不授權安裝、發布、搬運、通知或修改正式 writer                                                           |

簽認需列：reviewer／日期／contract Git SHA＋樣本 raw-index SHA／市場與證券類別／必需事件族群與日期窗／accepted、not-applicable、pending 理由。P1、P3、P4 三方解析與語意比對完成才結束步驟 0 的跨 repo 驗收；本 PR 合併也只保存草稿，不表示三方已簽。請審行追加到 P1 `.tmp/session-coordination.md`，不寫其他 repo。

### 1.1 Consumer 必需 scope 與時槽（owner 原文收件，v1.1 重簽 pending）

下列 accepted 是 consumer 要求納入的方向，**不是本版來源 coverage 已 complete 或 owner 已簽新 HEAD**。未簽／來源缺件仍維持 local，不自動放寬 gate。

| consumer                            | 市場／證券類別                                                                                                                                | 必需事件與尚缺項                                                                                                                                                                                                                                       | 日期窗                                                                     | 消費時槽與供應落差                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P4 `jcv-courses-17`                 | TWSE／TPEx 普通股（含 KY）accepted；ETF、興櫃、權證、特別股、指數 benchmark not-applicable（IMAP 不收前四類；benchmark 自有官方報酬指數來源） | sessions 雙市場（含臨時休市）、listing、market_transfer、delisting、cash_dividend／stock_dividend、capital_reduction、split／reverse_split、par_change、comparisonExceptions accepted 方向；rename、suspension／resumption pending，保留 P4 v3.5 local | rolling 最近 60 交易日＋當日；shadow 比對自 2026-10-15(Thu) 起             | 15:10 early／18:30 full 前各釘版；星期六 10:00 與 20:00／22:40 重試沿工作起始版本（§4）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| P3 `jcv-podcast-f9`（owner 再確認） | TWSE＋TPEx 普通股（is_common_stock）accepted 方向；ETF、ESB、權證 not-applicable；其餘證券類別尚未簽，不推定納入                              | sessions 雙市場 confirmed_closed、listing／market_transfer／delisting／rename、cash_dividend／stock_dividend、capital_reduction、par_change；suspension／resumption pending（現不用）；股數／面額依 §3 not-applicable 留 local；現增 coverage unknown  | 2025-01-01(Wed) 至當週＋當年剩餘年表；2027 年表須在 2027-01-01(Fri) 前備妥 | recording-preflight 週二／四 20:00、週三／五 09:30／12:30；postclose 週三／五 15:01 起，錄前截止 17:30／18:15。週三／五 08:30 candidate 須在 09:30 前可讀；現僅時槽規格、沒有供應 SLA／可讀 witness，尚不能證明趕上。C3 補齊前，08:30 版 TPEx 當日 unknown 會使雙市場盤前 09:30／12:30 工作依 §3 停止；此段 sessions 保留 P3 local，若未來要補證須沿 P3 受審 local 官方原件／可信取得時刻與 lineage，不能靠 TWSE 推定。這是已知 availability 缺口，還不是只有 SLA 缺證。前晚 20:00 不能證隔日臨時休市，未知維持 unknown；14:15／17:45 共用版非 P3 必需；15:01 postclose 若用 08:30 版，今日交易／生效須由 P3 既有受審 local 官方原件與可信取得時刻補證、留 lineage，缺件即停，不能把 announced 當 effective |

## 2. 範圍與身分

首批範圍：TWSE、TPEx 的年度排程與臨時休市；普通股掛牌／轉板／下市／更名／停復牌事件；權息、減資、分割／合併與面額變更的原始事實。ETF 僅在明列證據與 consumer scope 後納入；興櫃、權證、特別股、債券、海外市場及盤中局部中止預設 `unknown`，不因代號長度推種類。來源清單不是完整覆蓋聲明。

- `securityId` 為 P1 配發的永久證券身分（草稿例 `twsec:000001`），不是裸股票代號或公司名稱；實際 ID 登錄帳待步驟 1，不把本樣本 ID 當正式已配號。
- `issuerId`（公司身分）與 `securityId`（發行證券身分）分開；同公司可有多種證券。
- `codeAssignments` 包含 `code, market, instrumentType, validFrom, validTo`，期間採 `[validFrom,validTo)`、null end 表示尚無已知終點。單一市場＋代號＋時間最多映射一個 securityId；衝突 pending。
- 更名與同一證券跨市場移轉不換 ID；代號重用不得接續舊證券歷史。興櫃轉上櫃固定為 `kind=listing, fromMarket=ESB, toMarket=TPEx`；理由是本契約以首次進入 TWSE／TPEx 普通股市場作 listing，ESB 不在首批交易市場 scope，`market_transfer` 留給 TPEx↔TWSE。兩者均須市場前後值的官方證據，不混叫 IPO、不據此授價格豁免；僅當期 TPEx 名錄不能推定 fromMarket=ESB，未知維持 pending。market enum 為 `TWSE/TPEx/ESB/unknown`（ESB 本階段 scope 仍 unknown）。配錯 ID 以新 release 追加 `aliasOf/supersededBy` 與理由／證據，tombstone 禁新採用；不重用或改舊 ID／歷史。合併消滅後的新發行證券、不同股別不得只因 issuer 相同沿用 securityId。公司名錄證當期 membership；公告證事件與日期，差分只產候選。
- 日期以 Asia/Taipei 的 `YYYY-MM-DD` 儲存，另附程式產生的 `dateLabel=YYYY-MM-DD(ddd)`。時間欄位是帶時區 RFC3339，禁止手算 epoch。非同一日期意義不能共用一欄。

## 3. 檔案與必要欄位

目標格式 `tw-refdata/v1`，UTF-8 JSON manifest＋分片＋content-addressed 原件。**本目錄只是文件與樣本，沒有可供 runtime 採用的 release。** 下表規範步驟 1 的 producer，不聲稱 schema validator 已實作。

| 物件                   | 必填欄位與語意                                                                                                                                                                                                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| manifest               | `schemaVersion, rulesVersion, releaseId, producerRevision, publisherId, createdAt, observedThrough, validFrom, expiresAt, supersedes, shards[], rawRefs[], coverage[]`；`publishedAt` 在正式發布才有，離線為 null；版本 ID 不可重用                                                                                                          |
| shard descriptor       | `kind, path, sha256, bytes`；每個 JSON 分片固定排序規則／schema；`rawRefs` 可沿 #1445 的 observation ID，不能偷偷取 latest                                                                                                                                                                                                                   |
| raw observation        | `observationId, exactUrl, requestParams, acquiredAt, declaredPublishedAt, bodySha256, bodyBytes, locator, sourceOwner, evidenceClass, acquisitionEvidence`；bodySha256/bodyBytes 永遠指 HTTP body；選填 storedSha256/storedBytes/encoding 指存放物。未知時間為 null 並列 reason，不能由檔案 mtime／importedAt 推得取得時間                   |
| sessions               | `market, sessionDate, dateLabel, state, reason, evidenceRefs, coverageRef`；state=`scheduled_open \| confirmed_open \| confirmed_closed \| settlement_only \| unknown`；不把年度 scheduled_open 當已實際交易                                                                                                                                 |
| securities             | `securityId, issuerId, codeAssignments[], names[], externalIds[], evidenceRefs`；名稱也附有效期間；未證身分的樣本只給 proposedSecurityId 與 pending。`issued_common_shares`（已發行普通股數）與 `par_value`（每股面額，含有效期間）在 v1.1 明列 not-applicable，完全不輸出 issued_common_shares／par_value 這兩個 key；P3 留 local           |
| listingEvents          | `eventId, securityId, kind, announcedAt, effectiveDate, validTo, fromMarket, toMarket, evidenceRefs, status, statusAsOf`；kind=`listing \| market_transfer \| delisting \| rename \| suspension \| resumption`；無法確定具體生效日即 pending                                                                                                 |
| corporateActions       | `eventId, securityId, kind, exDate, haltFrom, resumeDate, effectiveDate, announcedAt, values[], evidenceRefs, status, statusAsOf`；kind=`cash_dividend \| stock_dividend \| capital_reduction \| split \| reverse_split \| par_change \| cash_capital_increase`；不適用日期為 null＋reason，不把公告日、停止買賣日、除權息日或恢復交易日互換 |
| action value           | `name, value, unit, basis, evidenceRef, missingReason`；金額／比率用十進位字串或整數 rational（`numerator/denominator`、denominator>0），原數值不可四捨五入重寫。缺值必為 null＋reason，不能沿用前值；0 是有來源的實際零                                                                                                                     |
| comparisonExceptions   | `eventId, securityId, market, instrumentType, sessionFrom, sessionTo, comparisonBasis, values[], limitState, ruleVersion, evidenceRefs, status, statusAsOf`；交易制度豁免與價格比較斷層分開；上市日、轉板或大漲本身不取得豁免資格                                                                                                            |
| coverage／sourceStatus | `market, instrumentType, eventFamily, from, through, status, completenessEvidence, evidenceRefs, reason`；status=`complete \| not_published \| source_error \| conflict \| unknown`，分頁需 total／pages／去重／範圍證據。零事件不等於未抓全                                                                                                 |

**C1 比較價數值契約：** `comparisonExceptions.values[]` 沿 action value 的全部六欄；依 comparisonBasis 記官方承銷價、轉板前收盤價、減資／面額變更恢復參考價或除權息參考價，unit 必須含幣別及每股口徑。`basis` 明列官方欄位與事件／日期／市場，`evidenceRef` 定位本包 raw path＋bodySha256＋欄位 locator；無官方原件時為 null＋missingReason=source_not_acquired，不能假造 ref。pending 是 comparisonExceptions 整筆 status，不能填進 value 取代 null。`comparisonBasis` enum=`underwriting_price / pre_transfer_close / capital_reduction_resume_reference / par_change_resume_reference / ex_right_dividend_reference`；values[] 必須恰好一筆 name==comparisonBasis，它才是基準值；其餘 name!=comparisonBasis 的項目只作 auxiliary 證據，不新增 action value 欄位，不能取第一個非 null、承銷價或其他輔助值頂替。基準缺值時整筆例外 pending。已找到對應官方原件就保存原十進位精度；缺官方原件／空欄一律 value=null＋missingReason、該比較例外 status=pending，不計算替代值或沿前值。已知數值也不自行取得 limitState 豁免或生效資格，仍須制度規則與截止證據。

**P3 股數／面額取捨：** v1.1 只規範事件事實，封存樣本沒有可驗歷史有效期間的 issued_common_shares／par_value 來源鏈，故這兩個度量（不是整個 securities family）在契約 scope 為 not-applicable；producer 完全不輸出 issued_common_shares／par_value 這兩個 key（不是輸出 null 或值層 not_applicable_documented），由 P3 自己取證、保留有效期間與 local 處理。P3 掃描股數分母與以 t187ap03_L 面額算配股率不能改吃本版缺值，不預設面額 10 元、不由股本反推股數。未來擴充必另審來源與歷史期間，不宣稱本版供給它們。

**P3 現金增資：** `cash_capital_increase` 是明確 kind；TWT49U 不含可證現金增資的欄位，現有減資 detail 的並辦現增欄也不證完整現增事件史。官方獨立現增事件來源尚未補證，兩市場該 family coverage=unknown；缺事件不能當零現增，依 P3 原 gate fail closed，不能假裝已支援完整現增。

consumer 不得以裸代號解析證券身分，必須提供市場與日期。`externalIds[]` 僅作身分證據（例如 ISIN、官方統編），須附來源，不代替 securityId 主鍵。

共同規則：

`listingEvents/corporateActions/comparisonExceptions.status` enum=`announced/effective/cancelled/superseded/pending`，另附 `statusAsOf` 與證據；cancelled/superseded 禁新套用，announced 不因日期到了自動升 effective，仍驗原件與工作截止。**C2：14:15 時槽以「該市場、該證券、當日官方行情列」作 announced→effective 的必要證據。** 適用 kind 為 listing、market_transfer、cash_dividend、stock_dividend、capital_reduction、split、reverse_split、par_change 及其 comparisonExceptions；仍須公告中的事件日期／身分與原件逐項核對，不能單憑有成交就推定行動生效。原公告＋行情 raw 均附 evidenceRefs，可信 acquiredAt 不晚於 consumer 截止；缺列或行情取得時刻未知，事件 status 維持 announced，consumer 處置標 pending-for-deadline（不是 status enum）。C1 基準缺值／規則不足的 comparisonExceptions 則維持 pending，與 listing/action 的 announced 分別記錄。08:30 盤前版本中預定今日生效的事件不靠排程升 effective。delisting、rename、suspension、resumption、cash_capital_increase 不適用本次行情列升級規則，須另審 family 官方生效證據；resumption 有行情列仍不能免除此 family 規則。行情列不替代 C1 參考價／豁免證據，也不替代事件公告。`haltFrom` 是停止買賣首日，`[haltFrom,resumeDate)` 表停止買賣區間，resumeDate 不是公告日。requestParams 的 `FILE_DATE/T1` 是取件定位，不自行當公告日。

1. `confirmed_closed` 必須是該市場官方休市／中止證據；TWSE 單邊證據不得填 TPEx confirmed_closed。`confirmed_open` 需該日該市場實際交易證據；空回應、timeout、只有年度表都不成立。
2. 股數因子、官方比較價格、價格調整因子及含息再投資報酬分開；provider-adjusted 是另一來源，不覆寫官方原價。事件須驗 summary/detail 同日同身分、調整方向與去重；衝突 coverage=conflict，不重複套用。值必有 basis，不能把減資換股率直接當價格乘數。
3. 生效時間與知悉時間雙軸保留。同 raw row 只有具官方事件日期語意的欄位掛該事件；例如 1773 summary 的最新季報欄不回填成歷史權息日，它的欄位 as-of 依 acquiredAt 或 unknown。`observedThrough` 為本包已知 acquiredAt 的 observation 最大值，不代表來源已查全；無已知時刻時為 null。acquiredAt=null 的 observation 保留原件，但在有截止時間的工作一律 pending-for-deadline，不以此上界替未知值背書。晚到原件追加新 release，舊版不改；consumer 依工作截止時間釘 observedThrough，不把截止後修訂倒填成當時已知。
4. `source_not_acquired` 僅指本包未取得官方原件的取件缺口，不是官方宣稱缺值；僅此 reason 可令 evidenceRef=null。其餘缺值的 evidenceRef 必須非 null：official_empty_unspecified／official_placeholder_unspecified 指原件空欄／佔位欄；not_applicable_documented 指證明不適用的官方規則原件。`not_published` 要有官方發布狀態或受審發布政策；缺值 reason=`official_placeholder_unspecified/official_empty_unspecified` 與有官方規則證據的 `not_applicable_documented` 分開；空白、`--`、API 缺行、錯誤期間回應皆不直接等於零／休市／無事件。
5. 往回找最後完整交易日（last_complete_session）前，先由工作指定目標日與各市場已收盤截止。盤前／盤中工作若當日為已知 scheduled_open 且尚未收盤，選日候選自前一曆日開始；這是排除尚未結束的 session，不是越過 unknown。若當日本身 unknown，必先停止，不藉起點排除它。盤後候選自當日開始；往回逐日檢查，任一必需市場 sessions=unknown 或 calendar coverage 缺件即 blocked／pending，**不得跳過 unknown**。已證 confirmed_open 但產品完整快照缺件，可依 R1–R6 記錄缺件再退前日，不把行情完整性不足改成休市。已證 confirmed_closed／settlement_only 可跨過；coverage 內週末／例假由受審年表＋週末衍生規則及 rulesVersion 證明，evidenceRefs 指年表原件與規則，不能把現有 refs=[] 當已具證。scheduled_open 既非已實際交易亦非休市，已收盤卻仍只有 scheduled_open 時須補官方實際交易證據，不能跳過。
6. 所有產品依自己的完整性、雙市場、雙證與截止 gate 決定採用，accepted／not-applicable／pending 可合法不同；不可為對齊降低 gate。

## 4. 雜湊、可信版本與 P4 admission

- JSON 語意 hash 使用 RFC8785 JCS canonical bytes，拒 duplicate keys／非有限數／無效日期；原始 HTTP body 的 SHA256 永遠按原 bytes，不能 parse／pretty-print 後再冒充 raw。檔案 SHA 與 body SHA 分欄（gzip 樣本兩者都有）。步驟 1 要以獨立 oracle 驗確定性，不在此新增工具。
- **C5 釘版與重試：** consumer 在工作開始 pin 完整版本（含 manifest SHA、rulesVersion、raw-index／raw refs），同一工作（含其目標交易日）所有重試沿用此版；P4 星期六 10:00 工作及 20:00／22:40 重試不能改抓 latest。新版本留下一工作採用；釘版缺件、過期或撤銷就停止並留收據，不靜默換版。
- **非交易日空窗與期限：** 發版前按當次已批准年度 coverage 的下一 scheduled 交易日及已簽 consumer retry 窗規劃 expiresAt，至少覆蓋該日 08:30 時槽＋已簽最長重試窗；未簽最長窗／跨年 coverage 不足則有效期規劃 pending，不聲稱可支撐長假；此時不得產版／供 consumer 採用，不輸出 expiresAt=null 或猜測期限的 manifest，只保留未成包的離線診斷。issuer 的期限不能凌駕各 consumer 的資料新鮮度 gate，也不能於重試時延長原版 expiresAt。長假反例：若下一交易時槽晚於舊版 expiresAt，週六／春節工作必停止留原 as-of 與缺件，不靠非交易日出新版本或讀 latest 解圍；臨時延長休市越過既定期限亦同。這是明確的 availability 風險，不承諾停牌期間必有可用新證據。
- manifest 不自含自己的 hash；由受審外層 pin 紀錄 manifest SHA，shards/raw 為完整 SHA256＋bytes。工作開始凍結一份完整 manifest，不能跨版本拼 latest；不完整包不採用。
- acquisitionEvidence 可列 `collector-receipt`（抓取當時留下的 URL/params、HTTP status、body hash、取得時刻及收據；Date header 僅佐證，不能單獨當時間權威）、`archived-manifest-row`（固定 Git SHA 的既有取件紀錄）、`archive-date-only` 或 `unknown`。P1 不能事後補發當時 collector receipt。evidenceClass（如 twse-eshop-notice）需由 P1 owner 在受審 source policy 列每 family 接受類別；本樣本只展示原頁公告，未代證政策已批准。
- SHA 只證完整性，不能證官方權威、取得時間或批准資格。初期固定人工審簽 pin 含 publisherId／rulesVersion／manifest SHA；publisher trust root、撤銷名單與壞版名單由 P1 owner 核定。未批准／已撤銷 publisher 或已知壞版即使 hash 正確仍拒新採用。
- 回退須同時符合可信、未撤銷與 consumer schema 相容。已知舊策略對新事件錯誤時維持 pending／舊 as-of，不為 availability 恢復錯資料；歷史釘版原件不改寫。各 consumer 下一次工作開始重驗 trust root／撤銷名單；工作中不拼換版本，重大撤銷可停止工作並留收據。trust root／撤銷清單需由各 consumer 受審版本檔與 SHA pin（具體路徑步驟 1 定案）；本稿沒有已批准 trust root。
- P4 以受審本地入口把外部 observation 的 exact URL、原 bytes、SHA、可信取得時間映射本地 raw member，再綁本次 calendar／baseline／lineage／critical 集合／opening；`importedAt` 不洗 `fetchedAt`，單獨 storeRaw 不能取得 admission。schema 不容新欄時另審 sidecar／版本化收據，不宣稱已有 importer。
- P4 full／early 分開驗；critical-early 維持獨立官方 collector、FinMind 0 與既有 prior-full gate，不能新增「本輪 full 先成功」前置。P1／P3 不替 P4 產可繞過本地 CAS 的內部 receipt。

## 5. 官方來源與更新窗口

以下是既有 adapter／封存入口清單，**本輪未重抓官方網站**；來源結構、期間或分頁改動就 pending，不能猜新欄位。

| 類型             | 官方入口／用途                                                                                                                                                                   | 完整性限制                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 年度表           | TWSE `/holidaySchedule/holidaySchedule?response=json&date=YYYY0101`；TPEx `/storage/zh-tw/web/bulletin/trading_date/trading_date_<ROC-year>.htm`                                 | 沿 P1 已封存年度 raw、離線生成器；不是臨時公告全覆蓋                                                                 |
| 臨時休市         | TWSE 官網公告／`https://eshop.twse.com.tw/zh/` 的既有封存；TPEx 臨時休市公告的官方入口／公告原件尚缺，需另行取證                                                                 | 本批只有 TWSE 原件；TPEx 相同日期 unknown，不能靠 TWSE 推定                                                          |
| 名錄／掛牌       | `https://openapi.twse.com.tw/v1/opendata/t187ap03_L`；`https://www.twse.com.tw/rwd/zh/company/newlisting?response=json`；`https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O` | TPEx 目前只有當期名錄；新上櫃事件公告來源尚缺，listing 日期不能代證完整事件史／ESB 前身；轉板需 from/to 及生效日公告 |
| 終止掛牌         | TWSE `/v1/company/suspendListingCsvAndHtml`；TPEx `/www/zh-tw/company/deListed`                                                                                                  | 歷史起訖、年度與頁數須驗；停牌不可當下市                                                                             |
| 權息             | TWSE `/rwd/zh/exRight/TWT49U`＋`TWT49UDetail`；TPEx `/www/zh-tw/bulletin/exDailyQ`                                                                                               | summary＋detail 對同 security／日期，空白欄不得造零                                                                  |
| 減資／面額／分割 | TWSE `/rwd/zh/reducation/TWTAUU`＋`TWTAVUDetail`、`/rwd/zh/change/TWTB7U`／`TWTB8U`、`/rwd/zh/split/TWTCAU`；TPEx `/www/zh-tw/bulletin/revivt`、`pvChgRslt`、`decap`、`pvChgAnn` | 預告與實施結果分開；current-only 不冒充歷史。其他停復牌／更名官方入口待 owner 按 family 補證才可 complete            |

**待簽的工作時槽（Asia/Taipei，僅離線時序規格，未安裝 timer）：**

| 時點                      | 要做的事                                                                                                                        | 缺件時                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 交易日開盤前 08:30        | 驗年度 coverage、重播可用官方原件，納入截至時點已公告的當日休市、掛牌／身分及公司行動；以新 immutable candidate 供各 owner 檢查 | 明列市場／family pending；08:30 不是「官方一定已發布」或即時 SLA                      |
| 交易日盤後 14:15          | 依 §3 C2 取同市場當日官方行情列，核兩市場實際交易／休市、權息與恢復交易結果，收晚到修訂；供 P4 15:10 early 前釘版               | 不把取不到資料推成休市；維持前次相容版及原 as-of                                      |
| 交易日盤後 17:45          | 補官方盤後名錄／事件與修訂，凍結 P4 18:30 full 前候選；同時保留 14:15 版                                                        | late observation 另版；各 consumer 可依 deadline 拒採                                 |
| P3 錄前截止／事件特別補證 | P3 由當次錄音工作指定 deadline 與所需版本；當日臨時公告由 Codex 值班、或已接單代理回報 P1 owner，補原件走相同審簽               | 不延誤成品主責；缺必需證據明確 blocked，不能靜默直連旁路                              |
| 年度表公布後              | 各市場每份新年表保存原 bytes／URL／取得收據，逐年對帳 settlement-only／休市及差異，離線重生；兩市場各自簽 coverage              | 單邊先到不標雙市場 complete；跨年前仍缺下一年度則 unknown＋owner 待辦，不沿用舊年推測 |

**C3 缺口：TPEx 新上櫃事件來源與臨時休市公告來源均 pending**；本批 2026-10-23(Fri) TPEx sessions=unknown／coverage.status=unknown（來源補證 pending），不能套 TWSE 休市公告。

**C5 非交易日不出新版：** C3 補齊前，08:30 版 TPEx 當日一律 unknown，不用年表 scheduled_open 代填；TWSE 當日 scheduled_open 須有截至 08:30 已完整檢查受審休市公告入口的收據，否則也 unknown。來源補證後，08:30 才以各市場年度 scheduled_open 加截至當時已取得的臨時公告與完整性收據判定候選適用日，可產盤前 candidate；這不是 confirmed_open 或 effective 證據，事件仍 announced，臨時休市來源缺件的市場維持 unknown／pending。14:15 才依 §3 C2 行情列補生效證據；同一工作重試只讀起始 pin，14:15 後才到的證據留 17:45 或下一交易日新工作納入，不改寫舊版。兩市場均有受審年表／週末規則或官方公告證明 confirmed_closed／settlement_only 的非交易日不產新 release，僅留原件／檢查紀錄供下一交易日。一邊 confirmed_closed、另一邊 unknown 時不出新版，維持 blocked／pending，兩邊 unknown 同理；不以 candidate 掩蓋未知。市場 unknown 就 pending，不推成開市或休市；另一市場 scheduled_open 可產候選包，但另一市場仍 unknown，不能標雙市場 complete。年度表或特別公告若在非交易日取得也只封存，下一交易日納入。交易日也只有新合法事實才新增版本；所有 consumer 重試依 §4 起始 pin。P3 週三／五的交易日 08:30→09:30 是所需可讀窗口；非交易日既有可信版本仍可讀，但須重驗時效／撤銷／coverage，不冒稱含新公告，現無 producer／排程／送達驗收，缺證據不能靠時槽字面承諾準時；臨時休市尚 unknown 時仍須停止依 §3 往回選日。**步驟 0 不取網路、不新增 publisher。** 未來取件沿 #1445／原 owner；實際輪詢次數、來源負載、TTL 與告警送達路徑須在步驟 1 量測並填施工單後才能開啟自動更新，不以此表代替排程授權。

年度停點：現行 client 年表覆蓋到 2026-12-31(Thu)，server 獨立表僅 2026；步驟 1／2 應在 2027-01-01(Fri) 前補齊已公布的官方新年度 coverage。未取得新年官方來源時維持 unknown，不能用相容 boolean 的 weekday fallback 作證。此為後續工單停點，本輪不抓新年度資料。

## 6. 離線樣本與自查

樣本索引：[README](shared-refdata-v1/README.md)、[samples.json](shared-refdata-v1/samples.json)、[raw-index.json](shared-refdata-v1/raw-index.json)。包含 10-23 closure、8908、2249 首日身分、權息、減資與缺值；每筆定位官方原件／SHA，原件都來自既有合法封存。未重新抓取網站、價格或發布行情；數值只作原件重播輸入，不作投資資訊交付。未有當日新聞／雙市場證據的項目不晉升完整發布認證。

P1 最新 main 自查見 [重現報告](shared-refdata-v1/p1-calendar-reproduction.md)；issue [#1598](https://github.com/qw2811569/portfolio-dashboard/issues/1598)。主線仍有臨時休市缺口，修法併步驟 2；本 PR 不修程式、不宣稱已部署或正式曾錯價。

## 7. 步驟 1 施工單（待步驟 0 簽認後派工）

- Owner：P1 Codex 實作／主對話整合；P3 Claude Code、P4 Codex 各認領 shadow reader，分別在自己 repo 的明確 allowlist 工單施工。此次不跨 repo 編輯。
- 依賴：三方釘同 contract Git SHA＋raw-index SHA、代理接班狀態與各自 required scopes；未簽片段維持 local。凍結輸入只吃既有檔案，不接外部 API／秘密／排程／publisher。
- P1 範圍：純離線 `tw-refdata/v1` producer／驗證／不可變 candidate＋差異報告，沿現有 annual generator 延伸，不另造年表。先在工單列精確檔案 allowlist／命令／輸入 hashes／rollback，再施工。
- 正例：六樣本可解析；同 security 的轉板、名稱歷史與日期一致；三方用共同事實得各自 accepted／pending／not-applicable，保留產品比較口徑。
- 反例：錯年、表外、單邊市場、空回應／少頁、錯 SHA、可信 hash 但 publisher 未批准／已撤銷、壞版重播、轉板＋更名、代號重用、官方規則所定窗口內外（含首日與後續日）、缺值、晚到／截止後修訂、P4 opening／CAS／lineage 不符。必保留具體 reason，不能造零或以 transfer 冒充 IPO。
- Done：固定包獨立重生 byte deterministic、所有反例安全拒絕、三方 shadow 差異逐筆有採駁、consumer 現行結果 byte／行為不變；交付相同版本本機檢查／CI 收據，完成即停。不把全套 CI 或模型評分當跨 repo／native 驗收。
- Reject／回退：修改 consumer 結果、觸發外部 API 或發布、缺 scope 卻標 complete、缺原件時間卻倒填、弱化原 gate 均退回；停 shadow／丟棄 candidate 即回原讀取，原件與負件保留。步驟 2 切日曆與掛牌必另開有界工單，涵蓋 #1598。

## 8. v1.1 收修對照與版本釘選

基準：`7ad0a39e02dc4806236483fdc339d35f6f3ac684`。P4 舊版 ACCEPT-WITH-CHANGES 與 P3 暫不簽的原文見 P1 協調檔；此節只記收修，不代重簽。

| 要求    | 契約與樣本落點                                                                                                                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1      | §3 comparisonExceptions.values[]／C1 六欄；samples 四筆例外（權息／減資有值，其餘缺證 null＋pending）；同一減資的缺值樣本只留 expected，不重複建例外，README 離線欄位 oracle |
| C2      | §3 共同 status 規則＋§5 14:15 同市場當日官方行情列；缺列仍 announced，C1 值／豁免仍另驗                                                                                      |
| C3      | §5 來源表＋缺口段；2026-10-23(Fri) TPEx unknown，未補 raw                                                                                                                    |
| C4      | §2 固定 listing＋fromMarket=ESB；2249 僅當期名錄，不能推 ESB 前身                                                                                                            |
| C5      | §4 工作起始 pin／同工作重試、§5 非交易日不出新版                                                                                                                             |
| P3 三點 | §3 股數／面額 not-applicable 留 local、cash_capital_increase＋coverage unknown、last_complete_session 遇 unknown 停；scope／日期窗／08:30→09:30 見 §1.1                      |

raw-index SHA256 新舊相同：`6dfff336d04a8c112ed3c23ac41d1c0673b676a17f72e016efc8d582d49bd7b6`，七份原件 bytes 不變。samples SHA256 舊 `7329d77dace8fe5bb2d6f9f1571b60da5c10ada1029cb8a3fb5cb9af43c0afc5`；新 `2871533148c6f1b76d58496bf1ebe091fb152f458427f7f6a278d5b7a3e89c2b`。SHA 證明這版離線輸入，不證消費者認證、新聞雙證或準時可讀。
