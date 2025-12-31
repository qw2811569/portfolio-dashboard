# QS-R 官方收盤證人規則 — 凍結候選稿

日期：2026-10-10(Sat)；狀態：**DRAFT / DISABLED——設計已雙方簽字（原設計稿 SHA `bb2f00d5…`，見 §10）；施工、私人 SDK 抓取與任何啟用均未授權**。

**SIGN**：Shioaji 是唯一價格 authority；交易所日檔只當核對者。**STOP**：施工、施工 PR（QS-R1–R4）的發布／merge、私人 SDK 抓取、writer／timer／rule 啟用（設計本身已雙方簽字，見 §10）。本輪由 P1 主責派工設計與本地 staged 文件；本人尚未授權任何施工、私人 SDK 抓取或啟用；本文不是 GO-mutate 授權。

## 1. 問題、語意與權威

現有 QS 保存 observation／certification，但未批准 real provider rule；numeric ts 又會被拒絕。官方檔可觀測、可更正，瀏覽器保存的 lastComplete 不會自行得知撤銷。新 rule `shioaji-close-official-match-v1` 只證「特定官方發布版本與 Shioaji 同碼、同市場、同交易日的 close 精確相等，且資格目前仍有效」；`finality=revisable-publication`，不宣稱兩份独立真值、永久正確或市場數字發布雙證。

保留 snapshot／proof schema 1 的 exact keys、basis=`shioaji-raw`、daily create-only、讀側只降級。官方價格不得成為另一條價格 lane；不由 current close 認證 previousClose／delta，不改 HPI supersession。既有 lane authority：[Shioaji Phase B](./2026-06-20-shioaji-phase-b-design.md)；盤後日期：[Freshness R1–R6](./2026-06-14-post-close-data-freshness-contract.md)。NAV 契約 4 的舊日完整集合仍須覆蓋**目前**持倉後重算。

本稿與主責對詰原文：`/home/chenkuichen/app/test/.tmp/p1-qsr/discussion.md` Round 2 Claude:301–320。程式引用固定在 fetched `origin/main` **`722bbafddb5101a14da891fb7906fd4b2815b435`**，由 `git show origin/main:<path>` 封存：`.tmp/p1-qsr/main-r3/source-manifest.json`（主工作樹）。graph generation 2026-10-05(Mon) 僅定位；missing／excluded 及 stale snippet 全部以該 Git source 覆核。

| 契約／現況                        | 固定 main 證據                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| numeric 被拒、read 不補票         | `api/_lib/close-price-evidence.js:124–131,163–167,199–205`                                             |
| proof exact keys／row projection  | 同檔 `7–37,52–97,100–109`                                                                              |
| snapshot 不覆寫                   | `api/_lib/close-price-store.js:468–504`                                                                |
| writer／reader 尚未傳批准 policy  | `api/cron/collect-close.js:792`；`api/_lib/close-price-evidence.js:247–254`                            |
| QP 保留舊完整包、會重選           | `src/lib/priceEnvelope.js:147–192`；`src/lib/priceEnvelopeStorage.js:54–57`                            |
| 舊日 fallback／落後 ≥2 交易日驗收 | `docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md:79–83,128`              |
| 現行 collector 封存窗             | `deploy/systemd/jcv-collect-close.timer:5`，14:00 UTC＝22:00 Asia/Taipei（source，非 live timer 證明） |

## 2. 批准包與身分 gate

所有物件 exact-key-set；未知 key／schema／enum、缺必填、非有限數、無 offset 時刻、非法 Gregorian 日期、future clock／calendar 缺失均 fail closed。ISO 日期資料欄維持 `YYYY-MM-DD`；人讀收據與每列日期摘要必加完整年與星期。Refs 是 content-addressed store key，不接受任意 URL；SHA256 是 64 位 lowercase hex。

`RuleManifest@1` exact fields：

```text
schemaVersion, policyVersion, ruleId, finality, endpointRules,
calendarAuthority, identityProfileRef, decoderProfiles, officialDocRefs,
maxRetainedAgeTradingDays, preOpenCheckTime, postSealCheckTime,
preOpenCheckGraceSeconds,
maxHeadReadAgeSeconds, maxPublishSeconds, maxRecoverySeconds, maxHeadBytes,
clientPollSeconds,
clientReadLeaseSeconds, observerHeartbeatSeconds, observerHealthSeconds, observerWriterLeaseSeconds,
observerWriterLeaseRenewSeconds,
maxClockSkewSeconds, legacyCacheDrainSeconds,
sealTime, measurementEvidenceRef
```

候選值：schemaVersion=1、policyVersion=2、finality 上述字串，calendarAuthority=`src/lib/market.js`（權威位置，不是某版假日表 hash）；其餘固定參數見 §5。ruleEvidenceRef=`JCS hash(完整 immutable manifest)`，沒有 self digest、enabled 或動態calendarRef。**啟停由floor.disabled與floorEpoch控制**；同樣 manifest bytes re-enable 可回同digest，防舊mint復活靠epoch，不假稱一定新digest。

本稿 `decoderProfiles=[]`、`identityProfileRef=null`、`measurementEvidenceRef=null`，runtime 全disabled，代表尚無 native-approved profile；NULL只准draft，不准verified receipt。QS-R2補native分類與type證據後對新批准包重簽。floor帶`acceptedRuleEvidenceRefs`，可同時接受多個已批准digest；每個cert按自己的policyVersion/rule/digest找profile評估，不用全域最新policy.version誤拒舊cert。新參數只適用新mint，舊mint採原manifest與期限，所有read另取floor.safetyCapsRef所指批准SafetyCaps的min（只收緊短lease/head/health上限，不改旧mint的保留日數）；舊digest留到最後相關mint硬到期才正常退場。安全問題需提前停用時明文撤銷該digest；全域disable／rollback／re-enable另推epoch，接受舊fallback全失效的代價。不能藉單一digest輪換偷偷作全域撤銷。

calendar版本由原authority單調採用，原始calendarRefAtMint只稽核；reader用**目前**canonical calendar算age，且硬validUntil永不延長。日曆更新本身不造成UNKNOWN_RULE；若目前calendar已不承認D是交易日則拒絕該D，不能以舊calendar逃過。

`endpointRules` 是兩個 exact records `{provider,market,url,closingField,dateField,codeField,volumeField,countField,parserVersion}`：

- TWSE／TSE：`https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL?response=json`；`ClosingPrice,Date,Code,TradeVolume,Transaction`。
- TPEx／OTC：`https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes`；`Close,Date,SecuritiesCompanyCode,TradingShares,TransactionNumber`。

HTTPS exact URL，禁 redirect／隱性 retry；200、JSON array、來源 required string 欄全批形狀驗證、嚴格 ROC→Gregorian round-trip、逐列 D、canonical calendar 真 session。沒有目標日不是休市證據。duplicate code/date、市場衝突不任選。closing decimal 嚴格非負十進位語法（逗號僅合法三位分組），有限且正、顯示捨入仍正；volume/count 嚴格整數且 >0 才 mint。空價／sentinel／零成交／未知成交語意只存 observation 不 mint；不填均價、參考價、昨收。

`Identity@1` exact fields：

```text
schemaVersion, code, market, securityType, category, instrumentType,
sdkVersion, contractClass, contractMetadataRef, contractMetadataHash,
contractUpdatedDate, capturedAt, effectiveFrom, effectiveTo,
classificationRef, classificationHash, identityProfileRef
```

market 僅 TSE／OTC；instrumentType 僅 equity／etf。原始 contract 只封存批准的 public metadata projection `{code,exchange,security_type,category,update_date}`，不封存帳戶、reference 等行情或秘密；Identity 另保存版本、來源與有效範圍。`category` 可 null（缺值不猜）；SDK／class／profile 必須符合批准的精確版本清單。contract 與 official market/code/date 必須一致，身分有效區間包含 D。

**反駁 Claude Round 2:308 的充分性**：保留其欄位，但 `STK + category` 不是完整普通股／ETF 分類 oracle。官方 contract 頁稱 category 為 industry category；新舊 SDK 的 contract class 也有差異。`classificationRef` 必須指向批准且有 D 有效區間的 public instrument catalog／正式 SDK 分類對照表。無可靠分類就 `IDENTITY_UNVERIFIED`；不憑 prefix／名稱、ETF 成分旗標、endpoint 每列或 `STK` 全批准。分類表實際來源／映射尚待 QS-R2 凍結，首版 ETF 共用價格規則，不等於免身分批准。

## 3. Exact receipts、head 與 hash projection

`BatchReceipt@1` exact fields：

```text
schemaVersion, provider, market, endpoint, requestedSessionDate,
requestStartedAt, requestFinishedAt, httpStatus, httpDate, lastModified,
etag, contentType, rawRef, rawSha256, rawBytes, rowCount,
observedSessionDates, parserVersion, parseStatus
```

httpDate／lastModified／etag 可 null，只是 representation metadata；沒有 `publishedAt`。requestedSessionDate 不是歷史 query。rawRef 以 hash 定位原始 response body；rawBytes hash 在解析前計算，禁止先 stringify JSON 再稱 raw。parseStatus 僅 valid／invalid；invalid 批次不能批准。observedSessionDates 排序去重，另輸出含星期的摘要，不逐列打印價。

`OfficialDecision@1` 撤銷 projection exact fields：

```text
schemaVersion, provider, market, code, sessionDate, instrumentType,
closeDecimal, tradeOccurred, identityDecision
```

identityDecision exact `{code,market,securityType,instrumentType}`；tradeOccurred=true當且僅當嚴格volume/count均>0。判定改變才撤銷；原始正量數值更正仍為正、筆數正值更正、parser版本／分類表有效期延長不改predicate。`decisionHash=JCS hash(此projection)`。身份真的變成未批准商品或市場改變則撤銷。

`OfficialAudit@1` exact `{schemaVersion,decisionHash,volumeInteger,transactionCountInteger,identityHash,parserVersion,ruleEvidenceRef}`，`auditHash=JCS hash(完整audit)`。decimal／integer為canonical decimal string，合法分組後去前導／末零，不float解析再比較。Shioaji close用既有finite Number的JCS十進位轉同canonical string完全相等，不准epsilon或顯示捨入相等。identityHash及rawRowHash另綁全部批准metadata，讓audit完整但不連坐決策。parser/policy改版按accepted digests共存，不混入row撤銷predicate。

`MintReceipt@1` exact fields：

```text
schemaVersion, ruleId, policyVersion, ruleEvidenceRef, sourceKey,
snapshotHash, code, sessionDate, rowBindingHash, rowExchange,
identityRef, identityHash, decoderProfileRef, decoderReceiptRef,
batchReceiptRef, officialRowIndex, officialRawRowHash, officialDecisionHash,
officialAuditHash, calendarRefAtMint,
checkedAt, validUntil, freshnessUntil, floorEpochAtMint, mintedAt, finality
```

snapshotHash **直接等於既有 sourceRecordHash**：對真正stored payload（含certification）的hashRecord結果；禁止對normalizeReadPayload補basis/errors後的物件hash。snapshot 本身不含 mint receipt hash，避免循環。officialRowIndex 是 raw array 的 0-based index；rawRowHash 是原解析 row 全 keys 的 JCS hash（非 raw bytes hash）；batchReceiptRef 加 raw row index 綁原始列。rowBindingHash 完全沿用 QS 既有 observation projection，**不得新增 exchange／SDK 欄改 hash**；缺的身份與 decoder 證據由 sidecar receipt 綁 rowExchange、snapshotHash 與 raw identity。mint receipt 沒有自 digest 欄；key 就是其 JCS hash。

`RevalidationReceipt@1` exact fields：

```text
schemaVersion, ruleEvidenceRef, checkPurpose, checkedAt, batchReceiptRef,
previousHeadHash, previousHeadSequence, resultRows, retainedRows
```

resultRows 是排序的 exact `{rowKey,mintReceiptRef,priorDecisionHash,observedDecisionHash,observedAuditHash,outcome,reason}`；observedDecisionHash／observedAuditHash缺列可null，outcome 僅 unchanged／revoked；retainedRows 是**未出现在當次 latest 檔的舊日 rowKey**，只能保留先前期限，不能叫 revalidated／續 checkedAt。checkPurpose僅post-seal／pre-open／publication。正常D+1 rollover不撤銷D；同一 D 的 authoritative valid 表缺列、價／身分／認定條件變動則撤銷。network/parse failure 是 attempt，不把不完整表當缺列，但也不續 freshness。

`Head@1` exact fields：

```text
schemaVersion, sequence, previousHeadHash, floorEpoch, acceptedRuleEvidenceRefs,
preparedAt, batchReceiptRefs, revalidationReceiptRef, rows, revocations
```

rows 是按 rowKey 排序 map；每 leaf exact `{snapshotHash,rowBindingHash,mintReceiptRef,officialDecisionHash,officialAuditHash,checkedAt,validUntil,freshnessUntil,preOpenCheckRef,state,reason}`，state 僅 active／revoked。rowKey=`JCS hash({sourceKey,snapshotHash,code,sessionDate,rowBindingHash})`。revocations 是 append-only tombstone refs；其 record exact `{schemaVersion,rowKey,mintReceiptRef,revokedAt,reason,oldDecisionHash,newDecisionHash,floorEpoch}`，不可用清單覆寫忘掉舊撤銷。不同交易日或不相干列不連坐；policy disabled、floor 缺失／未知 rule 是整體拒絕。

Root pointer exact `{schemaVersion,headHash,floorRef}`；floorRef與headHash同一次root CAS切換。`HighWaterGuard@1` exact `{schemaVersion,floorEpoch,minHeadSequence,pendingIntentRef,writerFence,observerHeartbeatAt,observerHealthUntil}`；放在**不隨root備份回復的獨立權威storage**，native restore反證是啟用gate，沒有這種backend就STOP。

`ActivationIntent@1` exact `{schemaVersion,sourceKey,snapshotHash,mintReceiptRefs,batchReceiptRefs,baseRootToken,floorEpoch,createdAt}`；先create-only到可由`sourceKey+snapshotHash`直接找到的immutable key，**先於snapshot seal**，找回孤兒不靠列目錄或重抓API。`RootWriteIntent@1` exact `{schemaVersion,candidateHeadHash,candidateFloorRef,expectedRootToken,minimumSequence,createdAt}`另存candidate headHash/floorRef與預期root token，guard先持久化pendingIntentRef/high-water再CAS root。pending／guard超前時全部fail closed。

**恢復不是强制完成舊intent**：任何可信writer先讀current root/floor/tombstones/guard，**必讀guard.pendingIntentRef的RootWriteIntent、其candidate head/revalidation/tombstones及原始batch；合併全部尚未發布的撤銷與current已公布tombstones，不得因取代intent丟失撤銷知識**，可發sequence≥guard.minHeadSequence的新head，包含已知撤銷、拒絕舊activation並取代pending intent；永遠不能為完成W1而暫時啟用已知錯誤mint。candidate或任何撤銷證據讀不到維持fail closed，不能重建active當恢復；root切成功且guard重新驗證後才CAS清pending；W1 stale token不可覆蓋。maxRecoverySeconds=120s，supervisor在0/10/30/60s只讀封存嘗試恢復，不GET；逾時持續fail closed並告警，不降低guard、不拖到次日check才修。epoch只能隨global事件前推，一般row撤銷只推sequence。

reader完整判定：`guard.floorEpoch == floor.floorEpoch == head.floorEpoch == mint.floorEpochAtMint`、`head.sequence >= max(guard.minHeadSequence,floor.minHeadSequence)`、root refs/hash一致、floor.disabled=false、mint.ruleEvidenceRef在floor/head相同accepted集合、該row active且mint未tombstoned；pending／health失效一律拒絕。tombstone.floorEpoch須等於它所撤銷的mint epoch；Eligibility.floorEpoch取目前相同epoch。global epoch前推令全部舊mint不可用，明文可用率代價。

headHash是完整Head的JCS hash，storage token不入內容；preparedAt是真準備時刻，不造committedAt。另封`HeadCommitReceipt@1` exact `{schemaVersion,headHash,rootVersion,writeStartedAt,writeFinishedAt}`記CAS實際起訖（不指回root，避免循環）。hash/receipt只證binding，不是交易所簽章。immutable內容可按hash快取；root、guard每次權威read且10s內完成，fallback／shadow／promoteOnFallback對witness root/guard**一律禁用**，root缺失不能拿舊備份當現況。

observer每次scheduled GET前先持久`ObservationIntent@1` exact `{schemaVersion,jobKey,provider,requestedSessionDate,requestStartedAt,priorHeadHash}`（key由target/acquisition date、purpose/slot/provider及attempt序號确定，每個attempt單job不重打；post-seal/pre-open的有限窗口嘗試依§5/§7逐次journal，其他slot仍單發）；GET前intent寫失敗即不GET。成功raw/receipt及分析/RootWriteIntent完成後才以`ObservationCompletion@1` exact `{schemaVersion,jobKey,batchReceiptRef,revalidationReceiptRef,headHash,finishedAt}`關閉job。有限attempt的已確認失敗另封create-only `ObservationFailure@1` exact `{schemaVersion,jobKey,outcome,batchReceiptRef,finishedAt}`，outcome僅transport-error／parse-error；transport-error須確認請求已終止且沒有待處理有效raw，batchReceiptRef可null，parse-error須已封raw及invalid BatchReceipt並綁其ref。supervisor須核實該失敗終態與封存一致，且無未處理有效batch／pending撤銷，才視該attempt已關閉、允許下一預定attempt；不得冒充成功Completion、不續checkedAt/freshness，也不單憑failure receipt恢復health；無法確認／失敗終態寫不成仍UNKNOWN。supervisor/恢復必讀未關閉journal與pending撤銷；raw丟失、unknown crash或journal不可讀不得resume health，不能先宣告healthy再慢慢查。這使guard写失敗前的更正知識仍有durable待辦，未知狀態保持fail closed。journal權威/restore與guard同級、不可fallback，immutable內容留封存。

observer持單writer lease，每30s heartbeat、health最多60s；存在pending更正、guard/head發布失敗或無法確認publication即停heartbeat退出。API不可代續。observerHeartbeatAt固定為heartbeat CAS開始時刻、healthUntil≤start+60s且不超writer lease；失敗後在飛行的舊heartbeat不以稍晚finish續時。healthy只證觀測器運作，不續checkedAt或官方lease。head寫前移除已獨立硬到期的leaf；其tombstones只移出active index到append-only archive，不刪歷史，expiry由reader獨立驗。尚未硬到期的tombstone必留；head cap8MiB，超過拒寫/停止mint，先做shard另案，不能丟active revocation騙小檔。

`Eligibility@2`（API 每列 runtime outcome，**不在 stored proof 裡**）exact fields：

```text
schemaVersion, status, reason, ruleId, policyVersion, ruleEvidenceRef,
snapshotHash, rowBindingHash, mintReceiptRef, witnessRevision,
witnessSequence, floorEpoch, checkedAt, validUntil, freshnessUntil,
servedAt, serveUntil, calendarRef, mode
```

schemaVersion=2；status verified／unverified；mode latest／retained／none。verified 的所有 refs／time 必填；unverified 證據未解析可 null，mode=none，絕不能因 API 形狀合法變 verified。witnessRevision=headHash。servedAt 固定為本次**權威 root read 開始時刻**，不能改為稍晚組好回應／送出時刻；serveUntil 是短 read lease，見 §5；checkedAt 只來自成功官方觀測，不由 read／poll 更新。QP 同時驗 stored cert.status、runtime status、全部 binding／revision／期限後才計 coverage。

API每列runtime evidence exact `{proof,eligibility,eligibilityV2}`：**舊eligibility位置永遠unverified**（`READER_PROTOCOL_REQUIRED`），新結果只在eligibilityV2。新client另明示`X-QS-Reader-Protocol: 2`，未帶／未知版本不能取verifiedV2；header不是auth。即使舊tab忽略schemaVersion，讀舊key仍必拒絕，不靠「所有舊tab已消失」遙測自證。R3 header/CORS/client先於R4部署；stored proof schema1不變。

`SafetyCaps@1` exact `{schemaVersion,maxClientReadLeaseSeconds,maxHeadReadAgeSeconds,maxObserverHealthSeconds}`，候選120/10/60；floor.safetyCapsRef是唯一目前caps權威，跟root CAS一起切，unknown ref拒。effective shortTTL=min(mint所屬manifest.clientReadLeaseSeconds,caps.maxClientReadLeaseSeconds)，head/health上限同式；不從accepted manifests選「最新」。若舊manifest保留5日、新manifest保留2日，舊mint age3仍按5日，新的才按2日；要提前收回舊mint須明文退場digest或global epoch裁決。caps收緊不延長既有token，新發token取min，已發token仍最多原120s。

### Retained package 權威讀取（R3必須同支接上）

新唯讀 `GET /api/close-price-eligibility?packages=<URL-encoded JSON>`，auth沿用`withApiAuth`（跟現行/api/close-price相同）、protocol2、no-store。request exact `{schemaVersion,packages}`，schemaVersion=2，最多3個package；各exact `{sessionDate,snapshotHash,codes}`，codes去重排序、合計≤128、URL≤16KiB，不能靜默截斷。D及hash只解白名單sourceKey，不可讀任意store path；超限400，讀不到/mismatch逐列unverified，不回fallback舊資格。

response exact `{schemaVersion,witnessRevision,witnessSequence,floorEpoch,servedAt,packages}`；各package exact `{sessionDate,snapshotHash,rows}`，rows各值Eligibility@2，mode由calendar age決定。一次batch共用同一權威root/guard與servedAt；server讀所指定stored snapshot並核sourceRecordHash/proof/receipt，不只是相信client提交hash。API沒有交易所GET、沒有mint、沒有價格producer。latest /api/close-price也要回stored snapshotHash；QP current/lastComplete/lastVerifiedCandidate均保存它，localStorage envelope升v2，legacy缺hash不可续lease但價格歷史仍可保留。

每origin可見tab以BroadcastChannel單leader，每60s一個batch為最多3包续lease；leader失聯2s後接管。無BroadcastChannel時每visible tab最多1 batch/60s，接受上限16 tabs→16GET/min，超限停續租而非延長資格。foreground/reload可立即batch、同tab合併inflight，無瞬時重試；改持倉新增codes也走完整coverage與同一batch。native/browser回放涵蓋3包、2persona、16tabs、partial D+2仍可指定D重驗。

## 4. 原子寫入與競爭次序

1. 可信collector GET→raw create-only→BatchReceipt create-only→readback；失敗不更新head。
2. 固定批准manifest/decoder/Identity與current root/floor；建立最後snapshot、MintReceipts、ActivationIntent；receipt及intent先持久化/readback。intent可由封存snapshotHash直接找到，孤兒尚無eligibility。
3. snapshot用現行create-only CAS；sealed_conflict作廢**本attempt** intent、保留首包。恢復若讀到同日既有snapshot，按它真正stored sourceRecordHash找**原intent**，重驗原receipts及目前tombstones/floor/lease才可完成activation；不用新acquisition嘗試覆寫。sealed unverified永不能補票。
4. 建Head/revalidation/tombstones與root write intent，先CAS guard high-water/pending，再CAS root一次切換全binding，再清pending。snapshot可見但head未active時unverified；CAS失敗重新權威讀，禁止blind retry或回舊cached verified。
5. 已知更正優先：恢復writer可用更高sequence的撤銷head取代activation intent，不必先發布舊active head；原mint不能復活。first-seal不重寫價格；當日錯價失資格，下一日才另mint。

R2 sidecar**只能**放Python payload頂層`sidecars` map（每code exact `{identity,decoderReceipt}`），不放prices row或schema1 observation。R2同支修改Node merge收/丟頂層sidecar（flag-off完全丟棄、flag-on獨立writer context傳遞），price destructure/row keys不變；既有Node若收到新payload也只忽略頂層key，不能让sidecar漏到store。兩旗標off的collector output與最終價格snapshot golden bytes必等價；新decoder只有opt-in且rule全disabled，normalizer legacy row.ts不暗改。decoder新輸出與row.ts不逐字相同時拒絕，不偷偷改price row。

所有crash cut、兩writer、revoke插隊、guard超前替代恢復、snapshot-only按hash找intent、讀寫不對稱storage failure、flag-off golden須被測程序外重播；expected不得取actual producer。

## 5. Lease、保留與撤銷傳播（補正候選參數）

**只沿用日期calendar，不發明「完成時刻」authority**：age=`countTradingDaysBetween(D,todayTaipeiDate)`，即D之後到今天（含）的真交易**日期**數；不是聲稱當日盤已完成。mode latest當D等於`resolveLastTradingDayKey(todayTaipeiDate)`，否則retained。日期D是否收盤資料只由mint的官方日檔/witness判，不能由calendar或13:30補finality。age0…5可用、age≥6拒；before-open D+1已有age1是刻意保守。

| 參數                                                         | 候選值／定義                                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| maxRetainedAgeTradingDays                                    | **5**；硬validUntil=D後第6個calendar交易日期00:00 TPE；reader用目前calendar age≤5且不越過mint原硬期限                                                                                                                                                                              |
| postSealCheckTime                                            | D **22:30 Asia/Taipei**（已mint後）；對endpoint仍回D的列真正重驗，不能把pre-mint21:30叫復查；窗口22:30:00…22:35:00，依下列共同attempt規則                                                                                                                                          |
| preOpenCheckTime / grace                                     | D後下一真交易日 **08:00 / 300s**，窗口08:00:00…08:05:00；expectedDate由authority對acquisition前一天walk-back求D。量測須證endpoint此時仍回D，否則STOP重設，不假稱有歷史query                                                                                                        |
| freshnessUntil                                               | mint及post-seal後均是下一真交易日08:05；**latest和retained都受此mandatory首次mint後check期限**。pre-open窗口內任一合格同D unchanged觀測才在Head綁preOpenCheckRef（checkPurpose=pre-open；post-seal receipt不能替代它）並延到mint硬validUntil；缺D/錯誤不得續。mode換日不能跳過這項 |
| maxHeadBytes                                                 | **8MiB**，超過停止mint且STOP待shard設計；不得丟仍有效撤銷                                                                                                                                                                                                                          |
| maxHeadReadAgeSeconds                                        | **10**，root/guard讀到回應組成時間；immutable資料可hash快取，權威read不可cache續租                                                                                                                                                                                                 |
| maxPublishSeconds / maxRecoverySeconds                       | **60 / 120**；已辨識更正至撤銷root60s目標，pending恢復120s逾時維持fail closed                                                                                                                                                                                                      |
| observerWriterLeaseSeconds / observerWriterLeaseRenewSeconds | **120 / 30**；單publisher fencing lease，stale holder不得寫guard/root/health；實作要附CAS/fence interleaving witness                                                                                                                                                               |
| observerHeartbeatSeconds / observerHealthSeconds             | **30 / 60**；有pending更正或publish failure不續heartbeat；API不可代續，健康watchdog不額外GET                                                                                                                                                                                       |
| clientPollSeconds / clientReadLeaseSeconds                   | **60 / 120**；retained指定package續租API必實接。serveUntil=min(root-read-start+120s,validUntil,freshnessUntil)                                                                                                                                                                     |
| maxClockSkewSeconds                                          | **5**，提前5s截止；client從請求開始前monotonic標記限120s（含network），reload失標記先fetch。server時間健康不足拒絕                                                                                                                                                                 |
| legacyCacheDrainSeconds / sealTime                           | **60 / 22:00 TPE**；v2與legacykey新回應no-store；22:00僅現行候選seal窗，不是endpoint SLA                                                                                                                                                                                           |

reader計算effectiveFreshUntil：先取mint初始freshnessUntil；只有Head.preOpenCheckRef指向可信RevalidationReceipt，checkPurpose=pre-open、resultRows對同rowKey/mintReceiptRef為unchanged且observedDecisionHash=mint.officialDecisionHash、BatchReceipt逐列D/市場/code一致、對應ObservationIntent jobKey綁target/acquisition date/purpose/slot/provider/attempt且Completion綁同batch/receipt/head、requestStartedAt符合以mint.calendarRefAtMint排定下一交易日的下述attempt窗口且finish≤初始08:05期限，才可取mint.validUntil；其餘仍初始期限。Head.freshnessUntil必須逐字等於推導值，reader不能任信Head任意續期；calendar變更可提前拒，不能延初始或硬期限。serveUntil=min(servedAt+effective短TTL,mint.validUntil,effectiveFreshUntil)，**不是無條件把Mint/Head兩個freshnessUntil取min**，亦不准post-seal receipt代替pre-open。post-seal與pre-open每source/window最多3次，預定start為slot+0/90/180s（例如08:00:00/08:01:30/08:03:00），每次僅可在各預定start至+60s內開始，timeout30s、finish不越slot+300s；每source不可重疊；上一attempt須先有可核實終態，下一發仍在自己原預定start至+60s窗口內開始，若封存/恢復太晚則該下一發記MISSED，不能順延。不提前/補打錯過attempt，不跨窗。首次有效OBSERVED即停止該source後續attempt；只有同row unchanged可延期，有效更正/缺列/no-trade/身分變更仍立即撤銷，後續成功不能復活mint。網路/parse失敗可走下一預定attempt，逐次intent/ledger/raw/receipt留證；unknown crash或未關閉journal先依§3恢復且未釐清前不得GET或續health，同attempt永不重打。漏掉整個首次mandatory窗口的可用率代價明列，沒有事後補checkpoint恢復。

pre-open最低條件是每個mint後至少一次**真能讀到D**的觀測。其後D離開latest檔，不能再續official checkedAt／硬期限；正常rollover不是撤銷，未觀測舊日更正暴露最多5交易日期。22:30與08:00可偵測相等價格變差、缺列、no-trade或身分更正；其他metadata只有audit變化不撤銷。**不再宣稱每天21:30都能對已mint列復查，也不保證一日內看見所有歷史更正。**

LOCK:128相容**以新retained API接線/replay為gate**：D+2 partial仍可按保存的D/snapshotHash續120s lease；age2≤5，mandatory preopen receipt合格、目前持倉完整且無撤銷即可重算並標D。D+6或short lease到期拒絕合計。明文接受離線120s後數字改為既有無完整確認分支的產品取捨，不改LOCK既有文案／不把expired叫適用完整集合；需browser驗收而非參數自證。

撤銷目標从**已觀測更正**起≤180s：成功發布≤60s＋client既有token≤120s；servedAt是權威root-read開始，不能改為送出時間。發布寫失敗：observer停heartbeat，最後健康guard≤60s失效，API不再發lease，加最後token120s也是180s目標。guard/head讀失敗立即拒。這個failure bound必有獨立storage/heartbeat/pending交錯witness；若別的writer仍替失败observer續health就**不成立、STOP**。官方尚未觀測的更正僅受mandatory checkpoint／retained硬到期控制，不能混入180s claim。

## 6. Numeric timestamp 查證與批准邊界

取得日 **2026-10-10(Sat)**，三個必要公開文件各 GET 一次，未抓本輪 TWSE/TPEx 價格表、未動私人 API。官方文件 raw、HTTP headers、取得起訖與 SHA256：主工作樹 `.tmp/p1-qsr/numeric-r3/official-doc-receipts.json`。

- [官方 Shioaji historical](https://sinotrade.github.io/tutor/market_data/historical/)：取得 `2026-10-10T06:35:54.312036+00:00`；raw SHA256=`91663e73d2d25912beecab473926f570373c8d2df258b353d6d860cf4be622b7`。Python historical kbars 範例有 integer ts；它是官方說明範例，**不是本系統 native fixture／SDK 版本收據**。
- [官方 repo MARKET_DATA](https://github.com/Sinotrade/Shioaji/blob/master/plugins/shioaji/skills/shioaji/references/MARKET_DATA.md) §Market Data Time Handling：raw URL 為同 repo 的 `raw.githubusercontent.com/Sinotrade/Shioaji/master/plugins/shioaji/skills/shioaji/references/MARKET_DATA.md`；取得 `2026-10-10T06:35:54.661095+00:00`，SHA256=`2b779b5611c9d8c0234e6212389c2a8dab3932c753e03e35ab431d8db9957a97`。原文短引：「are nanosecond timestamps」；「attach Asia/Taipei without shifting the clock time」。明文限定 Python historical ticks/kbars：ns 解碼已是台灣市場牆鐘；不要當 UTC instant 再轉台北、不要 +8h。不是 order／account／streaming/HTTP timestamp 的通用許可。
- [官方 contract](https://sinotrade.github.io/tutor/contract/)：取得 `2026-10-10T06:35:55.047579+00:00`；SHA256=`fda6db49e0580b0f97b9af3e5ade950da6aff8eec98a1ba4f9c2c38eff400b6f`。原文：「category (str): industry category」。Compatibility 提到 1.7.0 class 變動；**不是正式 collector 已裝 1.7.0 的證明**。未將未固定的 master 網頁當不可變 SDK release。

Repo 核實：`scripts/shioaji/test_collect_close.py:18–74` 是 Python date/datetime 人造資料；`tests/scripts/shioaji-collect-close.test.js:484–505` hardcoded numeric 測試只證 legacy normalizer 的預期；同檔 fake SDK 與 `tests/fixtures/close-price/s3-base-c937aafb-provenance.json:8–9` 明示 fakeSdkHelper／fake SDK。`scripts/shioaji/collect_close.py:281–296` 用 magnitude＋float，`:396–397` numeric 留 unknown；不可以把其註解当 SDK 契約。bounded `git grep` 範圍 scripts/shioaji、tests（raw），scripts、tests、deploy、docs/runbooks（SDK pin）未取得真 raw＋實際 SDK 版本 pair；不是全機／所有歷史 branch 的「不存在」結論。搜尋原文留 numeric-r3/repo-search-\*.txt。

`DecoderReceipt@1` exact fields：

```text
schemaVersion, decoderProfileRef, sdkVersion, pythonType,
rawTimestampIdentity, unit, encoding, timezone,
normalizedTimestamp, timestampPrecision, roundTripRaw, nativeSampleRef
```

rawTimestampIdentity 保留 `{kind,value}`；value decimal string 絕不先經 JS Number／Python float。候選 profile 固定 method=`Python api.kbars`、unit=`ns`、encoding=`taiwan-wall-clock`、timezone=`Asia/Taipei`、原始 kind=`numeric-wall-clock`。**目前已批准 numeric profile 集合為空**；官方語意已補證，SDK/type/native replay 尚未補證。

QS-R2 才可批准 exact SDK version／Python type（首版候選 builtins.int，bool／float 拒絕；numpy scalar 必須另有實測、明確無損 `.tolist()`／type mapping），Python以stdlib datetime／整數運算或批准且封存版本的datetime library解碼逆轉，JS reader用BigInt/string同一組golden vectors解碼逆轉（禁Number承接ns），reader重新驗raw identity而非盲信DecoderReceipt，禁 magnitude 猜單位。首版 numeric 僅批准 raw ns **整秒可表示**的 kbar（ns remainder=0），precision=second；所有不足秒的 numeric 先拒絕，避免 schema1 的 second normalizedTimestamp／JS Date 較低精度掩蓋 loss。roundTripRaw 必須逐字等於原值；normalizedTimestamp 同 raw 解得牆鐘加 +08:00，不補 13:30，需 D、requested range 與合法 session scope 一致。minute kbar 是時間欄精度／區間標記，不因此宣稱 final close；finality 仍來自 official witness。

date-only、unknown string、未知 SDK／type／unit／其他 API 繼續拒絕；既有合格 datetime/string 路徑維持原 gate，不以相等價格跳過 timestamp。更新 evaluator 只走批准 decoder 分支，不把 rawMatches 放寬為任何 numeric。reader 仍不能升級舊 sealed unverified。

**需本人授權才可取得native sample**（本輪不執行）：請授權在正式collector主機，用既有唯讀設定一次查上市股、上櫃股及ETF的指定交易日K棒與一個ETN的商品身分，僅保存無價格/帳戶/token的timestamp、型別與SDK證據及對既有官方封存的MATCH/MISMATCH結果，不下單、不改排程、不寫正式snapshot。

精確budget為一次readonly登入、3次kbars（指定既有raw日2026-10-08(Thu)）、ETN metadata-only，不新增official GET；記raw首末ts/type、最後auction-labelled bar是否整秒、type(close)/小數位數類別與public contract metadata。比對只印MATCH/MISMATCH，ETN絕不mint。Python/JS共享vectors、legacy row.ts逐字相等property tests及SDK分類矩陣都是R2 gate；這些尚未取得，不得填native PASS。

## 7. 發布時刻量測 CLI 規格（只有設計）

候選入口 `node scripts/measure-official-close-publication.mjs --session-date YYYY-MM-DD --slot 14:30 --out <local-dir> --manifest <disabled-measurement-manifest>`；一次 invocation 主slot只跑兩 endpoint 當次各一次公開 GET，post-seal/pre-open invocation依§5在同窗口內每source最多3次，任一有效OBSERVED後停止該source。`--plan` 只輸出 calendar 真交易日×slots與attempts計畫、不 GET；`--summary <receipt-dir>` 只讀本地封存產生報表。不登入／不讀 env credentials／不碰正式 store／不加 production timer。

使用 §2 兩個 exact endpoints；每個 **≥3 個真交易日**，主slots為Asia/Taipei **14:30／16:00／18:00／20:00／21:30**，另每個target D加D **22:30**與下一真交易日 **08:00**；後兩個直接驗mint後更正窗口，expected date仍D，attempt規則與§5一致。native 執行在已授權開發端；主slot起始容差 ±60s、單發，post-seal/pre-open各attempt起始/finish依§5；每發timeout30s、每源 decoded-body cap16MiB、redirect／HTTP client隱性retry禁止，只有journal控制的明列attempt可續。output date 每列完整年份＋星期。錯過slot/attempt只記MISSED，不補打；manual再跑同 `(targetDate,acquisitionDate,slot,provider)` window guard拒絕，不重置attempt budget。run原子claim/create-exclusive（key含target/acquisition日期與slot/provider），每發另以含attempt序號的ObservationIntent jobKey create-only；crash after dispatch視UNKNOWN，同attempt不重GET，未關閉journal依§3釐清前不繼續。

`MeasurementReceipt@1` exact fields：

```text
schemaVersion, runId, manifestHash, cliRevision, calendarRef, host, egressIdentityRef,
sessionDate, sessionDateLabel, acquisitionDate, acquisitionDateLabel,
timezone, slot, checkPurpose, plannedAt,
requestStartedAt, requestFinishedAt, elapsedMs, endpoint, provider,
httpStatus, httpDate, lastModified, etag, contentType,
rawRef, rawSha256, rawBytes, rowCount, observedSessionDates,
observedSessionDateLabels, targetRowCount, targetPresent,
parseStatus, observedDecisionProjectionHash, outcome, attempts
```

時間／hash／raw failed 時相應欄可 null，不印任何個股价／response body。outcome 枚舉 OBSERVED／NOT_OBSERVED／ERROR／MISSED／UNKNOWN；每發各自封MeasurementReceipt，attempts是該window內attempt序號，未dispatch為0，主slot只准1、post-seal/pre-open可1…3，實際GET總數由ledger的dispatch逐發計，不用序號加總。逐發封存raw、摘要与原始headers，receipt的runId綁對應ObservationIntent jobKey；ledger按 `(targetDate,acquisitionDate,slot,provider,attempt)`分配且window最多3發，start後不可重打同attempt、不可重開window逃budget。每target D兩源×7基準14GET，兩checkpoint最多各3發則每D上限22GET；恰好3D計畫基準**42 GET**（不是實際dispatch下限，MISSED/intent寫入失敗/UNKNOWN可少於42）、本候選量測批次待批准hard budget上限**66 GET**（主slot30＋postseal最多18＋preopen最多18），body hard budget1056MiB、含receipts目錄quota1280MiB，免費公開 GET、FinMind/Shioaji 0 calls。若計畫超過3D，仍受本批66GET全域cap、不得按日期重置；完整主slot與checkpoint/attempt額度須先做budget admission，額度不足則STOP重提另案批准budget，不能宣稱4D也各有完整三發額度。超次數／cap／df <20G 停，不清空舊證據。CLI實作才作壓力與crash重播，本輪沒有運行這42–66 GET。

CLI不查SDK/catalog，observedDecisionProjectionHash僅按全表排序的`{code,date,closeDecimal,tradeOccurred}`做publication差異觀測，不冒充正式Identity decisionHash；summary每源每target D列跨slot price/trade projection變動次數與日內/overnight末版變化，保留raw hash差異。另記native hostname與本地egress receipt（不為量IP新增外部GET），未知egress誠實null。

summary每源每D先定首次OBSERVED finishedAt（U），L只取**U之前**最後一次有效NOT_OBSERVED finishedAt，僅為**採樣觀測區間**，不是官方 publishedAt；14:30 已有D則 left-censored，未出現則 right-censored；網路失敗／MISSED不作不存在的下界；首次OBSERVED後的NOT_OBSERVED另記availability regression，再出現另列episode，不把它拿回首發區間造成L>U。targetPresent 必須有效 parsed rows 真包含D且全部 row date/shape通過；混日表回 ERROR/停止認證，不靠第一列。列數是 coverage觀測，不保證未來所有持倉都存在。

三日兩源都在21:30或之前觀測到D、post-seal與次交易日pre-open窗口依§5至少一發有效OBSERVED仍能重驗D且逐發收據/journal完整，才是timer candidate最低evidence；未達則 STOP 改晚封存或另案 producer 認證版本。通過不等於 SLA／未來保證；正式 daily mint 仍需當次 receipt 合格，miss照原 lane sealed unverified且當日不可補票。測量日需由 calendar resolve，不能本輪星期六假裝量了交易日。

## 8. PR 順序、GO 與本人授權點

**同意 Claude Round 2:313：R2→R1→R3→R4**；編號是責任名，不依數字排序。R1 的 disabled store／CLI 可獨立准备，但 active mint 必須等待 R2 native profile。所有 PR 默认 disabled；本轮未获任何 PR 施工／發布／merge 授權。

| PR    | 明確責任                                                                                                                                                         | GO-static／GO-replay／GO-mutate                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QS-R2 | `scripts/shioaji/collect_close.py`、新精確decoder＋identity sidecar／evaluator分支、`api/cron/collect-close.js`頂層sidecar merge/flag-off丟棄最小接線、對應tests | 官方 docs＋版本/type/schema盲測是 static；真raw無秘密封存＋独立expected/timezone/round-trip/分類重播才 replay。取正式native sample須本人一句授權；不下單／不更新SDK                                                                                                                                                                                                                                                    |
| QS-R1 | 新 P1 witness store／official parser、append-only receipts／CAS、opt-in 量測 CLI；不提供價格API                                                                  | 第一步先實際點名獨立guard/journal backend（例如與root不同bucket的GCS object＋generation precondition CAS；不在hybrid store、無promoteOnFallback），並以root restore不回退guard/high-water的反證作R1 entry gate；沒有此backend就STOP，不延到R4。raw fixtures、shape/hash/crash/CAS為static；本地封存重播＋3D×slots觀測＋native storage semantics才對應replay。測量實際啟動另需本人批准時間／GET budget，CLI合併不能自啟 |
| QS-R3 | `api/_lib/close-price-evidence.js`／read guard、`api/close-price.js`及retained eligibility API、QP priceEnvelope/storage/useMarketData lifecycle                 | 啟用entry gate先取得本人對離線120s後頁首行為的明文裁決，白話選項：維持「暫不合計」／改顯示「上次確認 HH:MM，離線未重新確認」（後者須改NAV LOCK並重審）；§5取捨只作候選，LLM不得代本人接受，本輪不問。expiry-before-select、no-store、兩persona完整集合、D+2/floor/multi-tab/offline重播，浏览器HTTP端witness；static PASS不能冒充client runtime驗收                                                                    |
| QS-R4 | collector writer policy／sidecar mint／head activation、observer service/heartbeat/watchdog／兩個mint後check timer接線                                           | 前三支批准bytes凍結、開發 replay PASS後才提execution charter；正式接線／新增timer／floor啟用批准manifest為GO-mutate **本人授權點**，逐一實際consumer驗；非本輪授權                                                                                                                                                                                                                                                     |

合併的disabled artifact不證正式無影響：每支都需flag-off golden／legacy價格bytes等價與review；production合併會觸發既有deploy，仍須独立授權。外部sample與正式mutation是不同授權，不能一張涵蓋。雙方簽字只准對 exact candidate SHA256及審查範圍，不沿用Round2提案SIGN作schema簽字。

## 9. 回滾 floor 與驗收停點

首個eligible前持久floor exact `{schemaVersion,floorEpoch,minReaderProtocol,minHeadSequence,acceptedRuleEvidenceRefs,safetyCapsRef,disabled,updatedAt}`；floor與head/guard一致性依§3。一般row revoke只推sequence，epoch不動；**disable/rollback/re-enable各前推epoch**，全舊mint失效是明文授權代價。backup root不可低於獨立guard，缺guard/floor拒；header/新key使舊tab永不接到新verified，非靠無法證的「所有舊tab已走」。

回滾：先guard pending＋新global floor.disabled=true/epoch++＋撤銷head→權威讀fail closed→最多120s短token排空（legacy先60s cache drain）→停新mint/observer，再回writer。consumer最低回滾是識floor/protocol/key/expiry的R3已審artifact；不能回舊server/reader然後說floor仍有效。現有price歷史/無價格證據照保留，不能當verified NAV合計。

raw、intents、mint、tombstones全部保留append-only，不刪；只修剪硬到期active索引。恢復可作廢舊intent，先查tombstones；重新enable用新epoch，新writer次日mint，不復活舊receipt、不替sealed unverified補票。guard backend無獨立持久性／讀写失敗續heartbeat／promotion fallback/舊root restore繞high-water時STOP。

開啟前必驗：nativeSDK/type/分類與跨語言decoder、基準42GET／上限66GET三日/overnight逐發journal發布及更正版變化、sidecar flag-offgolden、daily-first-seal晚到代價、ActivationIntent各crash/CAS/revoke優先與120s恢復、floor完整判定式、已觀測撤銷180s含write-only failure、指定舊package續租/3包/兩persona/16tabs/離線、age2与age6、legacy key必unverified、manifest共存/calendar更新不延hard期限、bounded head/archive不復活。這些都是待實作與native replay，**設計檔存在不證其中任何動態PASS**。

## 10. 本稿簽字

簽字紀錄（原設計稿 exact SHA256 `bb2f00d5f44c9b16c26ba34ca11a4b162c16bbc048aa3be5e65c896c89fc3622`；原文在 `.tmp/p1-qsr/discussion.md`）：Codex 於 Round 4 · Codex 明文 SIGN 設計凍結；Claude 於 Round 5 · Claude 明文 SIGN，並評 correctness／regression-safety／coverage 10／10／10（設計靜態）。歷輪 STOP（Claude 初稿 SHA `91e041ea…` 的 8 blockers、`c59d1e01…` 的 N1–N4）均已改稿關閉。之後文字內容只改寫三段：第 3 行狀態、第 5 行停點措辭（區分施工 PR 與本決策檔）、本段簽字紀錄；其餘差異為 prettier 排版與 Markdown 等價跳脫，契約條款內容未改。本決策檔本身以 docs PR 合併由 P1 主責裁定（A/B 級：純設計文件、DRAFT／DISABLED、無程式或部署變更）。**STOP 仍在**：native profile 批准、施工、施工 PR（QS-R1–R4）的發布／merge 與其他任何發布、私人 SDK 抓取、VM／正式操作與啟用；任何 LGTM 都不是 GO-mutate。
