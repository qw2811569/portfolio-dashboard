# P1 臨時休市 P0 離線重現

2026-10-29(Thu) 重新 `git fetch origin main`，base `3da9aa4974275320ad9882ed7465f38755be3240`。本報告只描述此 revision；不是舊 checkout 獨有問題。未部署／未改 consumer。追蹤 [#1598](https://github.com/qw2811569/portfolio-dashboard/issues/1598)，修法併方案 A 步驟 2。

| 原函式輸入（Asia/Taipei） | classifyMarketDate        | isTradingDay／resolver | server 日曆 gate  | 唯一有效快照為 10-22 的 walk-back               |
| ------------------------- | ------------------------- | ---------------------- | ----------------- | ----------------------------------------------- |
| 2026-10-23(Fri)           | scheduled-open            | true／2026-10-23(Fri)  | 通過此層          | 2026-10-22(Thu)，晨報 fallback=true、程式 lag=1 |
| 2026-10-26(Mon)           | closed（兩市場年表 refs） | false／2026-10-23(Fri) | 年度 holiday 擋住 | 2026-10-22(Thu)，晨報 fallback=true、程式 lag=1 |

P0 先執行再診斷。直接 import pinned base 的市場判定與 snapshot helper；server 以 acorn AST 擷取原本兩個函式與年度 Set，注入原純函式依賴，不啟 server、不觸發 token 或外部取料。storage presence 是明示 synthetic fixture，**不是正式儲存原件或實際 UI 重現**。輸出與每個來源 SHA 在 [JSON](p1-calendar-reproduction.json)。

根因：`src/lib/twse-holidays.js:278` 起明示僅 annual coverage／臨時不完整；`src/lib/market.js:88` 的相容 boolean 及 `:140` resolver 不讀臨時事件；server `api/cron/generate-daily-analysis.js:153` 的年度 Set、`:1833` weekday gate 與 `:2929` holiday gate 是另一套。同日 TWSE 官方 HTML 已在本樣本封存，TPEx 臨時公告無此批原件，不能跨市場推定。

R1–R6 影響：`api/_lib/snapshot-walkback.js:111` 按曆日讀可用資料，本輪兩日都能回正確舊日期，**沒有證成必然空卡／假行情**。實際檔名沒有 `snapshot-walk-back.js` 的中間連字號。`api/morning-note.js:380` 比較 resolver 給的 expected day，使正常休市舊快照被判 fallback；程式 lag=1 不等於真的落後一交易日。`api/report.js:257` 同樣從錯誤 expected date 開始，但保留 certified snapshot 的原 as-of。本 helper fixture 只示範 R1/R3/R6 的回退／as-of；R2 完整性及 R4 真正零歷史需 consumer certification 另驗；R5 與 freshness 意義有缺口。server 只證日曆 gate 沒擋，未證全流程必然取料／生成。若有以 10-23／10-26 為 key 的非 null 快照，helper 會直接選該日；consumer readFn 只驗 payload 品質／格式：morning-note 的健康狀態、report 的 schema／date-key 一致性／非空 prices，兩者都不驗日曆。因此健康且格式正確的 10-23 key 快照可被採用，isFallback=false；report 遇 schema／key 錯會回 invalid-snapshot 停止，不會回退到 10-22。本輪未讀正式 storage，不能由 helper 推完整 API 必採錯快照。每個實際 consumer 的 certification 與正式畫面未驗。

沒有足夠證據要求緊急止血，本次只開 issue。若另案要最小修法：以官方 SHA／市場 scope 的受審 emergency overlay 同步 client/server 所有日曆 caller，保留 walk-back／舊 as-of；不可只補單一 Set 或用 API 空回應推休市。

圖譜：先 search_graph／trace_path／check_index_coverage；圖譜 generation `2026-10-05T09:23:47Z` 是 root 舊 checkout，不能冒充 main。已以此 pinned worktree source／SHA 全部補讀；圖譜只作候選 caller 提示。否定結論僅限列出的 source、scripts／api/cron 搜尋與間接 import 路徑，非全 repo 完整稽核。

在釘定 base 的 repo root、既有 node_modules 下執行（只印 stdout）：

```bash
node --input-type=module <<'JS'
import fs from 'node:fs';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { parse } from 'acorn';
const {isTradingDay,resolveLastTradingDayKey,isMarketDateFallback,computeTradingDayLag}=await import(process.cwd()+'/src/lib/market.js');
const {classifyMarketDate}=await import(process.cwd()+'/src/lib/twse-holidays.js');
const {isDatasetApplicableNow}=await import(process.cwd()+'/src/lib/dataAdapters/finmindDatasetRegistry.js');
const {formatTaipeiDate}=await import(process.cwd()+'/src/lib/datetime.js');
const {readLatestAvailableSnapshot}=await import(process.cwd()+'/api/_lib/snapshot-walkback.js');
const root=process.cwd();
const source=fs.readFileSync(root+'/api/cron/generate-daily-analysis.js','utf8');
const ast=parse(source,{ecmaVersion:'latest',sourceType:'module'});
const wanted=['TW_EXCHANGE_HOLIDAYS_2026','TW_EXCHANGE_HOLIDAY_SET','isTradingGenerationDay','isTwExchangeHoliday'];
const nodes=ast.body.filter(n=>n.type==='FunctionDeclaration'&&wanted.includes(n.id.name)||n.type==='VariableDeclaration'&&n.declarations.some(d=>wanted.includes(d.id.name)));
assert.equal(nodes.length,4);
const gate=new Function('isDatasetApplicableNow','formatTaipeiDate',nodes.map(n=>source.slice(n.start,n.end)).join('\n')+'\nreturn {isTradingGenerationDay,isTwExchangeHoliday}')(isDatasetApplicableNow,formatTaipeiDate);
const label=k=>k+'('+new Date(k+'T00:00:00Z').toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'})+')';
const cases=[];
for(const date of ['2026-10-22','2026-10-23','2026-10-26','2026-10-27']){
 const walk=await readLatestAvailableSnapshot(async d=>d==='2026-10-22'?{asOf:d,fixture:'synthetic-valid-snapshot-presence'}:null,date);
 const serverDate=new Date(date+'T16:00:00+08:00');
 cases.push({date:label(date),classification:classifyMarketDate(date),isTradingDay:isTradingDay(date),resolvedLastTradingDay:label(resolveLastTradingDayKey(date)),server:{weekdayGate:gate.isTradingGenerationDay(serverDate),annualHoliday:gate.isTwExchangeHoliday(serverDate),passesCalendarGates:gate.isTradingGenerationDay(serverDate)&&!gate.isTwExchangeHoliday(serverDate)},walkback:{status:walk.status,resolvedDate:label(walk.resolvedDate),scannedDates:walk.scannedDates.map(label)},morningNoteFallback:isMarketDateFallback(walk.resolvedDate,resolveLastTradingDayKey(date)),tradingDayLag:computeTradingDayLag('2026-10-22',resolveLastTradingDayKey(date))});
}
assert.equal(cases[1].isTradingDay,true);assert.equal(cases[2].isTradingDay,false);assert.equal(cases[2].resolvedLastTradingDay,'2026-10-23(Fri)');assert.equal(cases[1].server.passesCalendarGates,true);assert.equal(cases[2].server.passesCalendarGates,false);assert.equal(cases[1].walkback.resolvedDate,'2026-10-22(Thu)');
const files=['src/lib/market.js','src/lib/twse-holidays.js','api/_lib/snapshot-walkback.js','api/cron/generate-daily-analysis.js','src/lib/dataAdapters/finmindDatasetRegistry.js','src/lib/datetime.js','api/morning-note.js','api/report.js'];
const result={base:'3da9aa4974275320ad9882ed7465f38755be3240',scope:'offline pure imports; exact AST-extracted server calendar predicates; synthetic storage existence only; no HTTP, credentials, full handler or live UI',cases,sourceSha256:Object.fromEntries(files.map(p=>[p,crypto.createHash('sha256').update(fs.readFileSync(root+'/'+p)).digest('hex')]))};
console.log(JSON.stringify(result,null,2));
JS
```
