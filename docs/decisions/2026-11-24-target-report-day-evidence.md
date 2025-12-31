# 券商目標價的同日衝突只認帶得出憑據的報告日（#1170 PR3c 後續，PD-51）

**Date**：2026-11-24(Tue)
**Status**：設計已定、隨同 PR 落地；獨立審查結果以 PR／Herdr 任務紀錄為準
**Owner**：Claude（設計與施工，Herdr PD-51）／獨立 Claude reviewer（L3）
**依據**：本人 2026-10-10(Sat) 裁決（有日期＋報告來源才進券商共識與距離，留空照存、可見、不算入）、HOLDINGS LOCK 契約 9 第 5 點（舊三欄 broker 資料讀取時投影為未知）。本檔不改這兩者。

## 問題

PR3c（PD-43，#1808）起自動來源一律存 `date: null`。但三種舊資料仍把沒有憑據的日期帶進同券商同日衝突檢查，讓本人登錄的 140 元從共識 `[140]` 掉成 `[]`：

1. 舊備份裡沒有來源標記的列（`{ firm, target, date }`）。
2. 已存下來的衝突紀錄：自動列後來轉成 `date: null`，紀錄仍隔離整家券商。
3. 切版前快取的 `/api/target-prices` 回應（允許快取 300 秒）。

## 一條規則、一個邊界

**沒有來源證明的日期只是候選值。** 只有列自己帶得出憑據的日期，才能當報告日進入 `findTargetConflicts`（`src/lib/targetReportMerge.js` 的 `provenTargetReportDay`）。寫入（`reduceTargetReportBatch`）與讀取投影（`projectTargetConflicts`）都只經過這一個函式，所以舊備份、快取回應、雲端 fallback 列與未來的 writer 不必各補一次轉換。

| 列的憑據                                                                                   | 日期地位                     |
| ------------------------------------------------------------------------------------------ | ---------------------------- |
| `owner-form` 本人登錄，券商／股票／數值／日期／來源五項綁定與列一致                        | 報告日（沿用讀側同一個判定） |
| `original-source-matched`（研究抽取對過原始報告），同樣五項綁定與列一致；目前沒有 producer | 報告日                       |
| 其他一切：自動來源、OCR、沒有標記的舊列、只填日期沒填來源的手動列、綁定對不上              | 候選值，照存、照顯示、不比對 |

OCR 也是候選值：prompt 只要求 `"date":"日期"`（`src/constants.js`），writer 只檢查日期格式（`src/lib/tradeParseUtils.js`），所以交易日、截圖日、新聞日都會通過；PR3b 的報告與獨立審查也都寫明「無法證明它和報告欄位的語意綁定」。OCR writer 一行未改：日期照存、照標「原登錄日期（未核對）」，只是不再拿來比同日。TRADE LOCK 契約 3 對衝突的要求（只說 target 未同步、不得說成目標成功）仍由結果列的同一條路負責；變的是兩張 OCR 同日異值不再整批拒寫，而是都存成參考。

### 為什麼不分辨「舊自動列」與「舊手動列」

分不出來，也不需要分。PR2（#1360）以前三個 writer 都經同一個 `upsertTargetReport` 落成同樣的三欄，而且日期都可能是機器補的：

- 自動：`date: item.publishedAt || todayLabel`（新聞日或採集日）。
- 手動：`reportDate = String(date || '').trim() || toSlashDate()`（沒填就是登錄日）。
- OCR：`normalizeTradeDate(update.date, toSlashDate())`（讀不到就是掃描日）。

以上是 `9145892c2^` 的原始碼。所以判準是「這一列帶了什麼憑據」，不是「這一列是誰寫的」。三欄列本來就不合格（讀側不變），這裡只是不再讓它擋住合格的報告。**備份與儲存的原值一個 byte 都不改**：候選日期留在 `date`，畫面照舊標「原登錄日期（未核對）」。

## 舊衝突紀錄何時停止隔離

在讀回儲存的邊界（`projectStoredPortfolioTargetDates`，備份匯入、瀏覽器讀回、補齊清單的 `readFieldOutcome`、日報 cron 共用）判一次。一筆未解紀錄同時符合下面三點才改成 `resolved: true`＋`resolvedReason: 'automatic-report-date'`：

1. 至少一筆 observation **自己帶自動來源標記**（`ingestionChannel`／`source`／`tags`），且不是 `owner-form`／`ocr`、也沒有宣稱自己的憑據（`evidenceKind` 只能缺席或 `unknown`）。這是「日期被誤用」的證明；讀回時把自動列日期轉成候選值用的是同一個判定。
2. 拿掉這些 observation 後，剩下的不再有兩個不同數值。
3. observation 非空。

紀錄本身（key、每筆 observation、原始日期）原樣保留供追查。沒有標記的 observation 兩邊都證明不了，**照舊隔離**；兩份有憑據的異值照舊隔離；同一個 key 之後再出現真衝突會重新打開（`mergeTargetConflictLedger` 的 AND 語義）。被撤下的紀錄不再算「已知觀測」，所以先前被拒寫的 140 元重新登錄會真的存進去，不會只回「資料相同」；但紀錄裡自己帶得出憑據的 140 元仍參與同日比對，本人若改登錄同日 150 元照樣回衝突、重開紀錄，升級前後結果相同。

`conflict: true` 只是從紀錄算出來的列上註記：讀回儲存時照撤下後的紀錄重算；投影沿用原行為（只加不清），因為沒帶紀錄的列不能替自己解除隔離。

### 存下來的 dossier 只是投影

`holding-dossiers-v1` 是 `usePortfolioPersistence` 從 `targets-v1` 的列與 ledger 重建的，所以它的 `targetConflicts`＝ledger＋當時從列推出來的紀錄，只有 ledger 是證據。載入（`applyPortfolioSnapshot`）與補齊清單（`readCompletionHistory`）時，用同一次讀到的 `targets-v1` 核對（`projectHydratedDossierConflicts`）：

- ledger 有的 key 留（內容不同時留 dossier 那份，之後重建以 ledger 為準）。
- ledger 沒有的，只有 observations 裡宣稱自帶憑據的不同數值超過一個才留。這裡只看列有沒有宣稱（`evidenceKind`），不驗綁定：它只決定「要不要多留」：留錯只會讓這次讀取多隔離一次（列宣稱憑據、綁定卻對不上，現行 writer 不會產生），重建存檔後消失；寫入與投影的比對仍由 `provenTargetReportDay` 判。
- 其餘丟掉、重算註記；列如果仍證明得出衝突，投影會再推一次。

範圍只到「載入當下」與「補齊清單那一次讀取」。主畫面接著由 `usePortfolioPersistence` 只用 `targets-v1` 重建 dossier，ledger 已遺失的紀錄在重建後就不在了——和 base 相同，本票不改。補齊清單在 `targets-v1` 讀取未確認（缺、壞 JSON、種子備援）時一筆都不動；載入路徑拿到的不是物件時也不動，拿到 `{}` 或種子時照上面核對。

## 邊界外

- 讀側資格（`src/lib/targetEligibility.js`）、手動表單、OCR writer、UI、LOCK、#1171 都不改。
- 已經寫進 `targets-v1` 的舊紀錄，如果裡面的舊列沒有自動來源標記（例如切版前快取的三欄 120 元對本人 140 元），證明不了，依本規則繼續隔離；重送原本被拒的 140 元會回「資料相同，未新增」。正式資料有幾筆未知。
- 已經寫進 `targets-v1`、含 OCR 列的舊紀錄（OCR 120 對本人 140，或兩筆 OCR）同樣繼續隔離：brief 只准「能證明來自自動日期誤用」才撤下，OCR 是本人上傳的文件，不是自動來源。新的 OCR 列不會再產生這種紀錄。要不要另外撤下這兩類，需本人裁定。
- 已存的歷史日報（`targetReadEvidence`）是當天的證據快照，不回頭改寫。
- 不加新的 import 邊：規則放在既有模組，raw-number ratchet 的 resolution map 不變。

## 鐵律 11 五欄

**INVARIANT**：沒有憑據的日期不得進入同日衝突比對，也不得靠「能證明來自自動日期誤用」的舊紀錄隔離本人合格的報告；兩份日期都有憑據、同券商同日、數值不同的報告仍必須隔離。

**DISCOVERY**（`git grep -nE`，範圍 `src api scripts agent-bridge-standalone/workers`，第 4 輪審查修正後重跑；超過 150 字的行截斷）：

跨列比同日異值的地方全列如下，沒有漏接進 canonical 的：

- `src/lib/targetReportMerge.js` `findTargetConflicts`：本檔的規則；只有讀取投影與寫入 reducer 兩個呼叫點。
- `src/lib/targetEligibility.js` `readTargetEligibility`：只比已合格（本人綁定成立）的列，本來就不看候選日期；讀側不改。
- `api/research-extract.js`：只比伺服器載入的原始報告彼此，不看持倉列；#1171 範圍，不改。
- `api/analyst-reports.js` 在 #1808 已不再呼叫 `findTargetConflicts`，只回 `targetConflicts: []`，前端沒有讀那個欄位。

<details><summary>完整輸出</summary>

```
$ git grep -nE 'findTargetConflicts|provenTargetReportDay' -- src api scripts agent-bridge-standalone/workers
src/lib/targetReportMerge.js:103:export function provenTargetReportDay(row, code = '') {
src/lib/targetReportMerge.js:113:export function findTargetConflicts(rows, code = '') {
src/lib/targetReportMerge.js:119:    const date = provenTargetReportDay(row, stock)
src/lib/targetReportMerge.js:219:    findTargetConflicts(reports, dossier?.code)
src/lib/targetReportMerge.js:301:      ...findTargetConflicts(

$ git grep -nE 'targetConflicts' -- src api scripts agent-bridge-standalone/workers
api/analyst-reports.js:935:      targetConflicts: [],
src/components/holdings/HoldingDrillPane.jsx:617:    targetConflicts: dossier?.targetConflicts,
src/lib/contracts/index.js:192:    targetConflicts: z
src/lib/contracts/index.mjs:190:    targetConflicts: z
src/lib/dailyAnalysisRuntime.js:1338:      targetConflicts: dossier?.targetConflicts,
src/lib/dailyAnalysisRuntime.js:1363:      targetConflicts: dossier?.targetConflicts || [],
src/lib/holdingDetailDossier.js:203:    targetConflicts: dossier?.targetConflicts,
src/lib/ownerTargetReport.js:68:      targetConflicts: entry.targetConflicts,
src/lib/portfolioReadings.js:95: * @param {any} record @param {'reports' | 'targets'} field @param {any[]} targetConflicts */
src/lib/portfolioReadings.js:96:function withTargetConflicts(record, field, targetConflicts) {
src/lib/portfolioReadings.js:98:    targetConflicts.filter((item) => item?.resolved !== true).map((item) => item?.firm)
src/lib/portfolioReadings.js:102:    targetConflicts,
src/lib/portfolioReadings.js:123:  return Array.isArray(record.targetConflicts)
src/lib/portfolioReadings.js:124:    ? withTargetConflicts(projected, field, record.targetConflicts.map(projectStoredTargetConflict))
src/lib/portfolioReadings.js:147:    if (!Array.isArray(dossier?.targetConflicts)) return dossier
src/lib/portfolioReadings.js:148:    const ledger = targets[dossier.code]?.targetConflicts
src/lib/portfolioReadings.js:153:      dossier.targetConflicts.filter((item) => keys.has(item?.key) || holdsDisputedEvidence(item))
src/lib/reportUtils.js:635:      targetConflicts: entry?.targetConflicts,
src/lib/targetConsensus.js:73:/** @param {{targets?: any[], targetAggregate?: any, currentPrice?: any, today?: string | Date | null, freshnessDaysThre
src/lib/targetConsensus.js:82:  targetConflicts = [],
src/lib/targetConsensus.js:85:    { code, targets, targetAggregate, targetConflicts },
src/lib/targetConsensus.js:237:    targetConflicts: dossier?.targetConflicts,
src/lib/targetConsensus.js:292:    targetConflicts: stored?.targetConflicts || [],
src/lib/targetConsensus.js:329:    targetConflicts: dossier?.targetConflicts,
src/lib/targetEligibility.js:192:    const conflicts = Array.isArray(dossier?.targetConflicts) ? dossier.targetConflicts : []
src/lib/targetReportMerge.js:214:    dossier?.targetConflicts || [],
src/lib/targetReportMerge.js:215:    entry?.targetConflicts || []
src/lib/targetReportMerge.js:217:  const targetConflicts = mergeTargetConflictLedger(
src/lib/targetReportMerge.js:221:  if (targetConflicts.length === 0)
src/lib/targetReportMerge.js:224:    targetConflicts.filter((item) => item.resolved !== true).map((item) => item.firm)
src/lib/targetReportMerge.js:228:    targetConflicts,
src/lib/targetReportMerge.js:277:      current[code]?.targetConflicts,
src/lib/targetReportMerge.js:278:      observedDossiersByCode[code]?.targetConflicts
src/lib/targetReportMerge.js:320:        targetConflicts: mergeTargetConflictLedger(
src/lib/targetReportMerge.js:322:            current[code]?.targetConflicts,
src/lib/targetReportMerge.js:323:            observedDossiersByCode[code]?.targetConflicts
src/lib/targetReportMerge.js:358:    const targetConflicts = mergeTargetConflictLedger(
src/lib/targetReportMerge.js:359:      existing.targetConflicts,
src/lib/targetReportMerge.js:360:      observedDossiersByCode[code]?.targetConflicts
src/lib/targetReportMerge.js:363:      JSON.stringify(targetConflicts) !== JSON.stringify(existing.targetConflicts || [])
src/lib/targetReportMerge.js:369:        ...(targetConflicts.length ? { targetConflicts } : {}),

$ git grep -nE '\.conflict\b|conflict = true|conflict: true' -- src api scripts agent-bridge-standalone/workers
scripts/hpi-history-export.mjs:362:        manifestKeys: [...conflict.origins].sort(),
scripts/lib/podcast-finmind-fetcher.mjs:403:          source_conflict: true,
scripts/server-health-report.mjs:997:  if (resolved.conflict) {
src/hooks/usePortfolioBootstrap.js:335:          setHoldingsSyncConflict(meta?.conflict || null)
src/hooks/usePortfolioPersistence.js:242:      if (isCurrentHoldingsSyncPortfolio()) setHoldingsSyncConflict(meta?.conflict || null)
src/hooks/usePortfolioPersistence.js:270:        if (currentMeta?.conflict) {
src/hooks/usePortfolioPersistence.js:324:    if (syncMeta?.conflict) setHoldingsSyncConflict(syncMeta.conflict)
src/hooks/usePortfolioPersistence.js:329:      !syncMeta.conflict &&
src/hooks/usePortfolioPersistence.js:344:        if (syncMeta?.dirty && !syncMeta.conflict) scheduleHoldingsCloudSave(holdings)
src/hooks/usePortfolioPersistence.js:355:      if (syncMeta?.dirty && !syncMeta.conflict) scheduleHoldingsCloudSave(holdings)
src/hooks/usePortfolioPersistence.js:365:    setHoldingsSyncConflict(dirtyMeta.conflict)
src/hooks/usePortfolioPersistence.js:367:    if (!dirtyMeta.conflict) scheduleHoldingsCloudSave(holdings)
src/lib/holdingsSync.js:101:    conflict: normalizeConflict(value.conflict),
src/lib/holdingsSync.js:196:    conflict: current?.conflict ?? null,
src/lib/holdingsSync.js:321:    normalizedMeta.conflict != null ||
src/lib/holdingsSync.js:340:      decision: normalizedMeta.conflict ? 'conflict' : 'keep-local',
src/lib/holdingsSync.js:345:      canAutoSave: normalizedMeta.conflict == null,
src/lib/portfolioReadings.js:106:            if (row?.conflict !== true || isolated.has(String(row.firm).replace(/\s+/g, '')))
src/lib/portfolioReadings.js:109:            delete unmarked.conflict
src/lib/targetEligibility.js:101:    row?.conflict !== true &&
src/lib/targetEligibility.js:111:      row?.conflict === true && dateStatus === 'valid' && isIdentifiableTargetFirm(firm)
src/lib/targetReportMerge.js:231:      return { ...row, ...(isolated.has(firm) ? { conflict: true } : {}) }
src/lib/valuationRulers.js:557:      conflict = true

$ git grep -nE 'projectStoredTargetReportDates|projectStoredPortfolioTargetDates|projectStoredTargetConflict|isAutomaticTargetRow|projectHydratedDossierConflicts|holdsDisputedEvidence' -- src api scripts agent-bridge-standalone/workers
api/_lib/target-prices-store.js:3:import { projectStoredTargetReportDates } from '../../src/lib/portfolioReadings.js'
api/_lib/target-prices-store.js:40:            reports: projectStoredTargetReportDates(snapshot.targets.reports, true),
api/_lib/target-prices-store.js:48:            items: projectStoredTargetReportDates(snapshot.analystReports.items, true),
api/cron/generate-daily-analysis.js:118:import { projectStoredPortfolioTargetDates } from '../../src/lib/portfolioReadings.js'
api/cron/generate-daily-analysis.js:588:  return projectStoredPortfolioTargetDates(suffix, storage[pfKey(portfolioId, suffix)])
src/hooks/usePortfolioSnapshotRuntime.js:15:  projectHydratedDossierConflicts,
src/hooks/usePortfolioSnapshotRuntime.js:112:          projectHydratedDossierConflicts(snapshot.holdingDossiers, snapshot.targets)
src/lib/holdingCompletion.js:12:import { projectHydratedDossierConflicts, readFieldOutcome } from './portfolioReadings.js'
src/lib/holdingCompletion.js:83:    history.holdingDossiers.value = projectHydratedDossierConflicts(
src/lib/portfolioReadings.js:49:function isAutomaticTargetRow(row) {
src/lib/portfolioReadings.js:64:export function projectStoredTargetReportDates(reports, automaticSnapshot = false) {
src/lib/portfolioReadings.js:70:    if (!automaticSnapshot && !isAutomaticTargetRow(row)) return row
src/lib/portfolioReadings.js:83:function projectStoredTargetConflict(item) {
src/lib/portfolioReadings.js:85:  const standing = item.observations.filter((row) => !isAutomaticTargetRow(row))
src/lib/portfolioReadings.js:121:    ? { ...record, [field]: projectStoredTargetReportDates(record[field]) }
src/lib/portfolioReadings.js:124:    ? withTargetConflicts(projected, field, record.targetConflicts.map(projectStoredTargetConflict))
src/lib/portfolioReadings.js:131:function holdsDisputedEvidence(item) {
src/lib/portfolioReadings.js:144:export function projectHydratedDossierConflicts(dossiers, targets) {
src/lib/portfolioReadings.js:153:      dossier.targetConflicts.filter((item) => keys.has(item?.key) || holdsDisputedEvidence(item))
src/lib/portfolioReadings.js:159:export function projectStoredPortfolioTargetDates(suffix, value) {
src/lib/portfolioReadings.js:330:    value: projectStoredPortfolioTargetDates(PORTFOLIO_ALIAS_TO_SUFFIX[field], value),
src/lib/portfolioUtils.js:39:import { projectStoredPortfolioTargetDates, validationError } from './portfolioReadings.js'
src/lib/portfolioUtils.js:43:  projectHydratedDossierConflicts,
src/lib/portfolioUtils.js:224:  return projectStoredPortfolioTargetDates(suffix, data)
src/lib/portfolioUtils.js:444:      mapped[key] = targetSuffix ? projectStoredPortfolioTargetDates(targetSuffix, value) : value

$ git grep -nE 'setHoldingDossiers\(|holding-dossiers-v1' -- src api scripts agent-bridge-standalone/workers
api/_lib/finmind-snapshot-fallback.js:107:      const matched = /^pf-([^/]+)-(?:holding-dossiers-v1|targets-v1|fundamentals-v1)$/.exec(key)
api/_lib/finmind-snapshot-fallback.js:125:      readPortfolioField(storage, portfolioId, 'holding-dossiers-v1')
api/_lib/finmind-snapshot-fallback.js:127:      ? readPortfolioField(storage, portfolioId, 'holding-dossiers-v1')
api/cron/generate-daily-analysis.js:1754:  const holdingDossiers = readPortfolioField(storage, portfolioId, 'holding-dossiers-v1') || []
src/constants.js:206:    suffix: 'holding-dossiers-v1',
src/hooks/usePortfolioPersistence.js:494:      setHoldingDossiers(nextDossiers)
src/hooks/usePortfolioSnapshotRuntime.js:110:      setHoldingDossiers(
src/lib/portfolioReadings.js:168:  if (suffix === 'holding-dossiers-v1' && Array.isArray(value)) {
src/lib/portfolioUtils.js:441:      const targetSuffix = ['targets-v1', 'holding-dossiers-v1'].find((suffix) =>

$ git grep -nE 'left\.date === right\.date|other\.target\) !== target|new Set\(group\.map' -- src api scripts agent-bridge-standalone/workers
api/research-extract.js:88:          toNullableNumber(other.target) !== target
scripts/lib/provider-identity-from-output.mjs:266:  const groupIndexes = new Set(group.map(({ index }) => index))
src/lib/targetEligibility.js:197:      group.some((right) => left.date === right.date && left.value !== right.value)
src/lib/targetReportMerge.js:129:    .filter(([, group]) => new Set(group.map((row) => toNullableNumber(row.target))).size > 1)
```

</details>

**SURFACES**：

| 舊資料從哪裡進來                                                                              | 進衝突檢查的路                                                                     | 現在                                                                                             |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `targets-v1` 備份／本機（三欄列、有標籤的自動列）                                             | `targetStore.hydrate` → `reduceTargetReportBatch`／投影                            | 規則擋在 `findTargetConflicts`                                                                   |
| `targets-v1`／`holding-dossiers-v1` 的 `targetConflicts`                                      | `projectStoredPortfolioTargetDates`（備份匯入、讀回、日報 cron）                   | 可證明的改 `resolved`，其餘照舊                                                                  |
| `targets-v1`／`holding-dossiers-v1` 經 `readFieldOutcome`（補齊清單 `readCompletionHistory`） | 不經衝突檢查，直接顯示                                                             | 讀回時套同一個投影                                                                               |
| 存下來的 dossier 裡從列推出來的紀錄                                                           | `applyPortfolioSnapshot`、`readCompletionHistory`                                  | 對 `targets-v1` ledger 核對；沒有的，除非自帶憑據的數值互相矛盾，否則丟掉重算                    |
| 日報 cron `createDossierByCode` 讀存下來的 dossier                                            | 不經衝突檢查；重建時不帶 `targetConflicts`，`targets-v1` 有該股就不讀 dossier 的列 | 讀回時套投影；不核對 ledger。只有 `targets-v1` 沒有該股時才會用到 dossier 的列與註記，現行碰不到 |
| `holding-dossiers-v1` 列上的 `conflict: true`                                                 | 同上＋`projectTargetConflicts`                                                     | 讀回時由紀錄重算                                                                                 |
| `/api/target-prices`（HTTP 快取）→ `fetchCronTargets` → enrichment                            | `projectTargetConflicts`、`TradePanel` 的 `observedDossiersByCode`                 | 規則擋在 `findTargetConflicts`                                                                   |
| `/api/analyst-reports` 回應 → `buildAnalystTargetUpserts`                                     | `commitBatch`                                                                      | 同上                                                                                             |
| 雲端 fallback（`api/_lib/finmind-snapshot-fallback.js` 回的原始 dossier）                     | enrichment 的 `fallbackTargets`（現行無 producer：`api/finmind.js` 固定回 null）   | 規則擋在 `findTargetConflicts`；列上原有註記保留                                                 |
| 已存的日報 `targetReadEvidence`（`targetConsensus.js` 讀回）                                  | 不經衝突檢查，是當天的證據快照                                                     | 不改寫歷史日報                                                                                   |

**BOUNDARY_MATRIX**（`tests/lib/targetReportDayEvidence.test.js`）：本人綁定（正常、斜線日、他值、他股）× OCR（帶／不帶文件、真 writer 輸出、自稱 `rss`）× 原始來源（相符、他日、他股、他券商、他值、他文件、無綁定、無來源）× 自動（標籤、provenance）× 三欄列 × 只填日期的手動列 × `date` 為 `true`／陣列／`Date`／只到月／不存在的日子／空字串／`null` 列；紀錄 × 兩份有憑據／OCR／無標記／自動＋無標記／自動＋兩份有憑據／帶自動標籤的本人列與原始來源列／空 observations／缺 observations／observation 不是物件；重開同 key、二次讀回不變、裝置時鐘落後；存下來的 dossier × ledger 有／沒有這筆 × 兩份有憑據／一份＋三欄列／OCR／無標記／空或壞 observations × `targets-v1`（載入：正常、`{}`、種子、沒有該股、ledger 非陣列、`null`、陣列、字串；補齊清單：正常、壞 JSON、種子備援）× dossier 非陣列或混入壞列。

**MUTATION_EVIDENCE**（施工者 2026-11-24 實跑於 `709f05e50` 的獨立工作樹，之後 `src` 零差異；每個 mutation 跑 `targetReportDayEvidence`／`targetReportMerge`／`activePortfolioBackup`／`manualTargetReport`／`useTradeCaptureRuntime.targetOrigin` 五檔共 207 條，條數不足或逾時就重跑，跑完還原 bytes）：41 個全部變紅、0 存活、0 逾時，每個都跑滿 207 條。還原前修式的主轉換：

- 衝突檢查改回 `parseTargetReportDay(row?.date)` → 18 紅（備份匯入、逐種舊列登錄、快取 GET、刷新回應、OCR；還原後全綠）。
- 讀回時紀錄原樣通過 → 6 紅（撤下隔離、重新登錄 140、備份匯入、dossier 註記、補齊清單）。
- 載入時不核對 dossier、補齊清單不核對 dossier、補齊清單讀原始儲存 → 各自變紅。

其餘涵蓋撤下的條件、OCR／owner-form／自帶憑據三種排除、兩種憑據逐欄綁定、裝置時鐘、列註記、批次內參考列、重開同 key、被拒的 140 仍比對、dossier 核對的留與丟、紀錄保留與原始日期不改、備份列不改、`targets-v1` 讀不到時不動。

同一份 `targetReportDayEvidence` 測試檔（第 7 輪補測試前的 79 條）放到修前 `1bbd96eb0` 跑：60 紅 19 綠，60 紅裡 18 條是行為紅，42 條是修前沒有新函式的 TypeError。施工過程中先存活、補測試後才變紅的有 M26、M28、M33。審查者在丟棄式沙箱獨立重做：第 1 輪 7 個、第 2 輪 10 個、第 3 與第 4 輪各 11 個，全部變紅。

獨立驗證 PD-59 在 `3d7c79368` 重跑這 41 個，全部屬實；另指出兩個洞與一個不忠實：X10（瀏覽器讀本機儲存的轉換拿掉）和 X3（合併規則的另一半拿掉）沒有測試會紅，M9 漏比股票代號、不是修前原文。第 7 輪只加測試：併入它的 W10、W10b、W3，並補 X4、X5、X11 的守門；M9 改成修前原文。M9、M11、X3、X4、X5、X10、X11 各跑滿 212 條，全紅（依序 1、3、1、1、1、2、1）。X14（日報 cron 讀儲存的轉換，#1808 就有）仍沒有測試，現行碰不到。

新測試掛在 `npm run check:target-report-merge`（`verify:local:static` 內，清單由 `tests/scripts/verify-chain-wiring.test.js` 釘住）；備份匯入與 OCR 測試沿用 `check:target-provenance-writers`。
