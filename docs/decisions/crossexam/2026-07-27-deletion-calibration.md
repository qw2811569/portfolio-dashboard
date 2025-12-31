# #869 刪除前三項驗收 — 交叉詰問

使用者要求（2026-07-27）：動手前補三件事，「四輪查過」不是機械證據，是四次人工推理。

1. **build 產物差集** — 對 bundler 實際模組清單驗，不是 grep import。特別注意三個 barrel（`src/pages/index.js`、`src/hooks/api/index.js`、`src/components/research/index.js`）。
2. **mutation 驗檢查程式有沒有牙** — 只刪一個檔不改 `check-runtime-entry.mjs` → CI 必須紅且點名；改完+全刪 → CI 必須綠。兩個方向都要。
3. **誤刪防護** — 名稱相似比對找第二個「像但活著」的（`useRouteMarketAsOf.js` 已知），不靠人眼。

驗收標準：**沒有指令輸出的「查過了」不算數。**

## Ground truth · Claude 已跑（可重現）

方法：`vite build({ write:false })` 取 rollup 自己的模組圖，非 grep。腳本 `modgraph.mjs`（worktree 內）。

```
bundled src modules: 390
files slated for deletion: 42
```

**差集結果（42 個待刪檔 ∩ bundle）= 2**

```
src/components/overview/AnxietyMetricsPanel.jsx
src/lib/routeRuntime.js
```

反向 sanity：

- `src/hooks/useRouteMarketAsOf.js` **在** bundle 內 → 標記「不可刪」正確
- 三個 barrel **都不在** bundle 內

追鏈：

- `AnxietyMetricsPanel.jsx`：全 repo 零 JSX 使用（`<AnxietyMetricsPanel` 無命中），唯一 importer 是 `src/components/overview/index.js:7` 的 re-export；該 barrel 本身在 bundle 內 → 因 barrel 而被打包
- `routeRuntime.js`：`countPendingEventsForToday` 的 live consumer 在 `src/hooks/usePortfolioDerivedData.js:1631`

**Claude 的自我更正**：ADR §6.2 本來就把 `src/components/overview/index.js:7` 列為 prune 目標、把 `routeRuntime.js` 列為「先搬 `countPendingEventsForToday` 再刪」。但 Claude 交給使用者的 42 檔平面清單把這兩個列成單純刪除，**丟失了但書**。bundler 抓到的是這個落差，不是 ADR 本身錯。

檔案清單見同目錄 `.tmp/bundled-modules.txt`（390 行）與 `.tmp/todelete.txt`（42 行）。

---

## Round 1 · Codex

### 判決先行

1. **390 / 42 / 2 可重現，但 Claude 的抽取方法有 false negative。** 同一次 Vite/Rollup build，`this.getModuleIds()` 看見 404 個 `src` 模組，`chunk.modules` / `moduleIds` 只列 390 個；14 個被完整 tree-shake。42 檔與完整 graph 的交集不是 2，而是 **3**：多出的正是 `src/hooks/useAppRuntimeComposer.inputs.js`。所以「不在 bundle」只能代表「沒有 rendered code」，不能代表「沒被 import」。
2. **dynamic async chunk 有算；CSS 有算；asset 要分開看。** 現行 build 有 25 chunks、13 個 dynamic entries，腳本遍歷全部 chunk，所以已產生的 async chunk 都算到。`src/index.css` 也在 `chunk.modules`（`renderedLength: 0`，另產 CSS asset）。但未使用的 SVG side-effect import 會從 chunk/moduleIds 消失，卻仍可產出 asset，單看 chunk 還是會漏 source asset。
3. **`manualChunks: undefined` 在這個 repo/Vite 5.4.21 是 no-op。** `configResolved` 仍是 `manualChunks type=function`，default 與 inline undefined 都是 25 chunks / 390 src modules / 0 ownership change。只有 `configFile:false`（整份 `vite.config.js` 不載入）才變 23 chunks；不能把那個差異算到 `manualChunks: undefined`。
4. **`check-runtime-entry.mjs` 有牙，但原本是 raw `readFileSync` 的牙。** 只刪 `src/App.routes.jsx`、不改 checker：`check:runtime-entry` 與 `verify:local:static` 都 exit 1，ENOENT 完整點名該檔。反向 mutation 在 checker 改成「canonical main + retired shell 必須不存在」後，41 個可整檔刪的 source + 必要 companion cleanup 全綠。
5. **42 檔平面清單不是可直接執行的 PR manifest。** 唯一不能本輪整檔刪的是 `src/lib/routeRuntime.js`（live consumer `usePortfolioDerivedData.js`）；實刪 41 source 時還需要 25 支 dead-only test 刪除、4 支 mixed test 剪 dead cases、10 個 surviving companion 修改。mutation diff 是 `D 66 / M 10` 共 76 檔。第一輪 static 也抓到漏列的 freshness allowlist companion。
6. **`AnxietyMetricsPanel.jsx` 不強制同一 commit，但順序有硬限制。** 檔案先刪、barrel 還在：build 立刻 unresolved import。barrel 行先刪、檔案先留：build 綠、bundle 390→389，該檔變 orphan。若拆 commit，必須「先移除 barrel export，再刪檔」；最乾淨仍是同一 commit。

---

### (a1) 原方法重跑：390 / 42 / 2

指令與原始輸出：

```text
$ node modgraph.mjs
$ wc -l /tmp/bundled-modules.txt .tmp/todelete.txt
$ cmp -s /tmp/bundled-modules.txt .tmp/bundled-modules.txt; echo "snapshot_cmp_exit=$?"
$ LC_ALL=C comm -12 <(LC_ALL=C sort /tmp/bundled-modules.txt) <(LC_ALL=C sort .tmp/todelete.txt)
$ echo "intersection_count=$(LC_ALL=C comm -12 <(LC_ALL=C sort /tmp/bundled-modules.txt) <(LC_ALL=C sort .tmp/todelete.txt) | wc -l | tr -d ' ')"

bundled src modules: 390
     390 /tmp/bundled-modules.txt
      42 .tmp/todelete.txt
     432 total
snapshot_cmp_exit=0
src/components/overview/AnxietyMetricsPanel.jsx
src/lib/routeRuntime.js
intersection_count=2
```

這只確認 Claude 的 **rendered-module** 數字重現，還沒證明「不在 390 = 沒被 import」。

---

### (a2) 關鍵反證：完整 Rollup graph 是 404，不是 390

同一次 `vite build({ write:false })` 注入 plugin；`generateBundle()` 用 `this.getModuleIds()` 取 Rollup 已解析的完整 input graph，再與所有 output chunk 的 `modules/moduleIds` 做差：

```js
const captureGraph = {
  name: 'codex-capture-rollup-graph',
  generateBundle() {
    graphIds = [...this.getModuleIds()]
  },
}

const out = await build({
  logLevel: 'error',
  plugins: [captureGraph],
  build: {
    write: false,
    rollupOptions: { output: { manualChunks: undefined } },
  },
})
```

原始輸出：

```text
rollup graph src modules: 404
rendered chunk src modules: 390
graph-only src modules: 14
src/components/common/AnimatedNumber.jsx
src/components/common/index.js
src/components/holdings/index.js
src/hooks/useAppRuntimeComposer.inputs.js
src/hooks/useAppRuntimeComposer.js
src/lib/brain.js
src/lib/dataAdapters/finmindAdapter.js
src/lib/dataAdapters/finmindRevenueAdapter.js
src/lib/dataAdapters/index.js
src/lib/dataAdapters/multiSourceFallback.js
src/lib/dataAdapters/twsePublicAdapter.js
src/lib/dataAdapters/types.js
src/lib/holdingsActionRail.js
src/lib/index.js
todelete intersect graph: 3
src/components/overview/AnxietyMetricsPanel.jsx
src/hooks/useAppRuntimeComposer.inputs.js
src/lib/routeRuntime.js
todelete intersect rendered chunks: 2
src/components/overview/AnxietyMetricsPanel.jsx
src/lib/routeRuntime.js
```

三個待刪檔的 `getModuleInfo()` 原始輸出：

```text
{"id":"src/hooks/useAppRuntimeComposer.inputs.js","isIncluded":false,"importers":["src/hooks/useAppRuntimeComposer.js"],"dynamicImporters":[]}
{"id":"src/lib/routeRuntime.js","isIncluded":true,"importers":["src/hooks/usePortfolioDerivedData.js"],"dynamicImporters":[]}
{"id":"src/components/overview/AnxietyMetricsPanel.jsx","isIncluded":true,"importers":["src/components/overview/index.js"],"dynamicImporters":[]}
```

判定：

- `routeRuntime.js`：不能本輪整檔刪。live importer 明確。
- `AnxietyMetricsPanel.jsx`：可以刪，但要同步 prune `src/components/overview/index.js`。
- `useAppRuntimeComposer.inputs.js`：4 exports 的 production code 全被搖掉，但 re-export 邊仍要解析；可以刪，但要同步 prune `src/hooks/useAppRuntimeComposer.js`，也要移除只測 dead builders 的 test cases。
- 其餘 39 檔不在 canonical build graph；這不等於 repo-wide 零 reference，仍要做全 repo import/test companion 掃描。

**Claude 的方法確實有 false negative。這不是措辭問題，是 42 檔中已命中 1 檔的實際漏報。**

---

### (a3) 最小 fixture：tree-shake / dynamic import / CSS / asset

fixture 留在 `.tmp/codex-round1-vite-fixture/`。輸入原文：

```text
$ sed -n '1,80p' .tmp/codex-round1-vite-fixture/entry.js
import './side-effect.css'
import { unusedValue } from './tree-shaken.js'
import './unused-asset.svg'
import usedAssetUrl from './used-asset.svg'

console.log('entry', usedAssetUrl)
import('./async.js').then(({ asyncValue }) => console.log('async', asyncValue))

$ sed -n '1,40p' .tmp/codex-round1-vite-fixture/tree-shaken.js
export const unusedValue = 42
```

以 `configFile:false` 的最小 Vite build、`assetsInlineLimit:0`，同時印 `getModuleIds/getModuleInfo` 與 output：

```text
GRAPH
{"id":"async.js","isIncluded":true,"importedIds":[],"dynamicallyImportedIds":[]}
{"id":"entry.js","isIncluded":true,"importedIds":["../../\u0000vite/preload-helper.js","side-effect.css","tree-shaken.js","unused-asset.svg","used-asset.svg"],"dynamicallyImportedIds":["async.js"]}
{"id":"side-effect.css","isIncluded":true,"importedIds":[],"dynamicallyImportedIds":[]}
{"id":"tree-shaken.js","isIncluded":false,"importedIds":[],"dynamicallyImportedIds":[]}
{"id":"unused-asset.svg","isIncluded":false,"importedIds":[],"dynamicallyImportedIds":[]}
{"id":"used-asset.svg","isIncluded":true,"importedIds":[],"dynamicallyImportedIds":[]}
CHUNKS
{"fileName":"assets/entry-DtMaLoVh.js","isDynamicEntry":false,"dynamicImports":["assets/async-C8lKMulk.js"],"moduleIds":["../../\u0000vite/preload-helper.js","side-effect.css","used-asset.svg","entry.js"],"modules":{"../../\u0000vite/preload-helper.js":{"renderedLength":1928,"removedExports":[]},"side-effect.css":{"renderedLength":0,"removedExports":[]},"used-asset.svg":{"renderedLength":48,"removedExports":[]},"entry.js":{"renderedLength":247,"removedExports":[]}}}
{"fileName":"assets/async-C8lKMulk.js","isDynamicEntry":true,"dynamicImports":[],"moduleIds":["async.js"],"modules":{"async.js":{"renderedLength":28,"removedExports":[]}}}
ASSETS
{"fileName":"assets/unused-asset-CDTm4kSn.svg","names":["unused-asset.svg"],"originalFileNames":["unused-asset.svg"]}
{"fileName":"assets/used-asset-DGjJ35Z_.svg","names":["used-asset.svg"],"originalFileNames":["used-asset.svg"]}
{"fileName":"assets/entry-CqQOQSO4.css","names":["entry.css"],"originalFileNames":["entry.js"]}
```

這組 witness 一次回答四題：

- `async.js` 在 `isDynamicEntry:true` chunk，Claude 的 loop 會算到。
- `tree-shaken.js` 明明在 `entry.js.importedIds`，但 `isIncluded:false`，完全不在 chunk。
- CSS side-effect import 在 chunk，雖 `renderedLength:0`，CSS 本體另成 asset。
- `unused-asset.svg` 不在 chunk/moduleIds，卻仍出現在 output assets。若要盤 asset source，還要看 `asset.originalFileNames`，不能只看 chunks。

現行 repo 的 CSS 實證：

```text
$ if [ -e src/globalTapTargets.css ]; then echo exists; else echo 'src/globalTapTargets.css does not exist at 2c338da4'; fi
$ rg -n "import './index\\.css'" src/main.jsx
$ rg -n '^src/index\\.css$' /tmp/bundled-modules.txt

src/globalTapTargets.css does not exist at 2c338da4
4:import './index.css'
219:src/index.css
css asset: assets/index-D36ugnYp.css
```

所以題目舉的 `globalTapTargets.css` 在這個 HEAD 已不存在；可驗的是 `src/index.css`。

---

### (a4) dynamic chunks 與 `manualChunks: undefined`

同 config 的 default 與 inline undefined 對照，原始輸出：

```text
vite-config-manualChunks: chunks=25 dynamicEntries=13 srcModules=390
vite-config-manualChunks: dynamic assets/telemetry-vendor-RR3w4h2U.js srcModules=0
vite-config-manualChunks: dynamic assets/index-B-A8p_ox.js srcModules=16
vite-config-manualChunks: dynamic assets/HoldingsPanelChunk-BmvscTpY.js srcModules=27
vite-config-manualChunks: dynamic assets/index-NSQHZv09.js srcModules=6
vite-config-manualChunks: dynamic assets/index-CB2u9k4Q.js srcModules=9
vite-config-manualChunks: dynamic assets/index-BA7iNaq9.js srcModules=41
vite-config-manualChunks: dynamic assets/index-CqG8Waq_.js srcModules=13
vite-config-manualChunks: dynamic assets/index-CV4QvF4q.js srcModules=13
vite-config-manualChunks: dynamic assets/index-CmHP_sA7.js srcModules=2
vite-config-manualChunks: dynamic assets/index-VtQKTnIV.js srcModules=10
vite-config-manualChunks: dynamic assets/weeklyPdfBuilder-BpnN9qiR.js srcModules=1
vite-config-manualChunks: dynamic assets/pdfmake-C5ME6Qda.js srcModules=0
vite-config-manualChunks: dynamic assets/vfs_fonts-9NSYQmrS.js srcModules=0
manualChunks-undefined: chunks=25 dynamicEntries=13 srcModules=390
only configured: 0
only undefined: 0
owner filename changed: 0
```

再直接印 resolved config，並以 `configFile:false` 當 settling control：

```text
$ node --input-type=module <manualChunks probe>
project-default: resolved manualChunks type=function, chunks=25, srcModules=390
inline-undefined: resolved manualChunks type=function, chunks=25, srcModules=390
configFile-false: resolved manualChunks type=undefined, chunks=23, srcModules=390
```

判定：`modgraph.mjs` 的 inline `manualChunks: undefined` 沒有覆蓋 `vite.config.js` 的 function；Vite merge 保留它。23 vs 25 是「沒載入 project config」的對照，不是 undefined 本身造成。無論如何 union 都是 390；本次真正的漏報來源是 tree-shaking，不是 chunk ownership。

---

### (a5) 390 的反向掃描

先從 `390 - todelete` 機械篩 route-shaped 檔：

```text
$ LC_ALL=C comm -23 <(LC_ALL=C sort /tmp/bundled-modules.txt) <(LC_ALL=C sort .tmp/todelete.txt) \
  | rg '^(src/App\\.routes\\.jsx|src/pages/|src/hooks/useRoute|src/lib/routeRuntime\\.js)'

src/hooks/useRouteMarketAsOf.js
```

它有 canonical live consumer，不是漏刪：

```text
$ rg -n "from ['\"].*useRouteMarketAsOf\\.js['\"]|useRouteMarketAsOf\\(" src -g '*.{js,jsx}'
src/hooks/usePortfolioPanelsContextComposer.js:8:import { useRouteMarketAsOf } from './useRouteMarketAsOf.js'
src/hooks/usePortfolioPanelsContextComposer.js:500:  } = useRouteMarketAsOf({ marketPriceCache, marketPriceSync })
```

從 390 沒找到第二個可以直接整檔刪的舊 route 產物。但找到一個**不該刪、卻必須改**的 surviving file：`src/components/overview/index.js`。

```text
$ rg -n "import\\('./overview/index\\.js'\\)|exportName: '(DashboardPanel|OverviewPanel)'|AnxietyMetricsPanel" \
  src/components/AppPanels.jsx src/components/overview/index.js

src/components/overview/index.js:7:export { AnxietyMetricsPanel } from './AnxietyMetricsPanel.jsx'
src/components/AppPanels.jsx:80:  loader: () => import('./overview/index.js'),
src/components/AppPanels.jsx:81:  exportName: 'DashboardPanel',
src/components/AppPanels.jsx:86:  loader: () => import('./overview/index.js'),
src/components/AppPanels.jsx:87:  exportName: 'OverviewPanel',
```

Rollup metadata：

```text
{"chunk":"assets/index-B-A8p_ox.js","id":"src/components/overview/AnxietyMetricsPanel.jsx","renderedExports":["AnxietyMetricsPanel"],"removedExports":[],"renderedLength":20563}
{"chunk":"assets/index-B-A8p_ox.js","id":"src/components/overview/index.js","renderedExports":[],"removedExports":[],"renderedLength":0}
```

`createPanelComponent` 以 runtime `module[exportName]` 取 export，Rollup 無法只保留兩個 literal name，barrel 的第三個 export 也被保留。這不是新增 whole-file delete，而是 42 檔清單遺漏的 companion edit。

完整 graph 另找到第二個 surviving companion：`src/hooks/useAppRuntimeComposer.js` 要移除 `.inputs.js` re-export。這一個不在 390，正是 rendered-list false negative 的實害。

---

### (b1) 正向 mutation：原 checker 有沒有牙

只刪 `src/App.routes.jsx`，checker 不改；以 `cp` 備份並用 trap 還原。`npm run check:runtime-entry` 原始輸出：

```text
> portfolio-dashboard@1.0.0 check:runtime-entry
> node scripts/check-runtime-entry.mjs

Error: ENOENT: no such file or directory, open '/Users/chenkuichen/app/test-deepmod/src/App.routes.jsx'
    at readFileSync (node:fs:439:20)
    at file:///Users/chenkuichen/app/test-deepmod/scripts/check-runtime-entry.mjs:14:24
{
  errno: -2,
  code: 'ENOENT',
  syscall: 'open',
  path: '/Users/chenkuichen/app/test-deepmod/src/App.routes.jsx'
}

Node.js v24.13.1
check_runtime_entry_exit=1
```

`verify:local:static` 也跑到同一 gate 後紅：

```text
> portfolio-dashboard@1.0.0 check:runtime-entry
> node scripts/check-runtime-entry.mjs

Error: ENOENT: no such file or directory, open '/Users/chenkuichen/app/test-deepmod/src/App.routes.jsx'
...
verify_local_static_exit=1
restore_cmp_exit=0
```

判定：**「必須同 PR 改 checker」這個假設成立。** 不過訊息是 Node raw ENOENT，不是 checker 自己設計的 domain diagnostic；有牙，但牙型很原始。

---

### (b2) 反向 mutation：41 source deletion + coherent companions

#### 刪除集合

42 檔只排除 live `src/lib/routeRuntime.js`：

```text
deleted_source_count=41
deleted_dead_test_count=25
routeRuntime_preserved_exit=0
remaining_todelete_files=1
```

repo-wide static import/mock 掃描在動手前找到 81 條外部 edge；關鍵原始輸出：

```text
external static import/mock edges into todelete: 81
src/components/overview/AnxietyMetricsPanel.jsx <- src/components/overview/index.js (./AnxietyMetricsPanel.jsx)
src/hooks/useAppRuntimeComposer.inputs.js <- src/hooks/useAppRuntimeComposer.js (./useAppRuntimeComposer.inputs.js)
src/hooks/useRouteDailyPage.js <- src/hooks/index.js (./useRouteDailyPage.js)
src/lib/routeRuntime.js <- src/hooks/usePortfolioDerivedData.js (../lib/routeRuntime.js)
src/stores/brainStore.js <- src/stores/index.js (./brainStore.js)
tests/components/anxietyMetricsPanel.test.jsx <- src/components/overview/AnxietyMetricsPanel.jsx
tests/hooks/useRoutePortfolioRuntime.test.jsx <- src/hooks/useRoutePortfolioRuntime.js
tests/routes/portfolioLayout.routes.test.jsx <- src/pages/PortfolioLayout.jsx
```

因此 coherent mutation 不是「41 source + checker」而已：

- 刪 25 支只測 dead route/research/components 的 test。
- 4 支 mixed test 只剪 dead cases，保留其他 live assertions：
  `tests/hooks/useAppRuntimeComposer.test.jsx`、
  `tests/components/holdingsPanel.test.jsx`、
  `tests/phase03a-r2-fuzz.test.jsx`、
  `tests/phase03b-r2-fuzz.test.jsx`。
- 修改 `scripts/check-runtime-entry.mjs`、`src/components/overview/index.js`、
  `src/hooks/useAppRuntimeComposer.js`、`src/hooks/index.js`、`src/stores/index.js`。
- 第一輪 static 再抓出 `config/freshness-banned-copy-allowlist.json` 的 stale ChipsPage entry。

第一輪 `verify:local:static` 真實紅：

```text
[check-runtime-entry] OK: src/main.jsx -> src/App.jsx remains canonical; retired route shell is absent.

> portfolio-dashboard@1.0.0 check:freshness-copy
> node scripts/check-freshness-banned-copy.mjs

[freshness-gate] ✗ STALE allowlist entries (1) — no longer match any line (clean them up):
  src/pages/ChipsPage.jsx  「資料補齊中」  anchor: * mock layer with a "資料補齊中" badge because
```

移除 stale allowlist entry 後，第二輪 `npm run verify:local:static` process exit 0；關鍵原始輸出：

```text
[check-runtime-entry] OK: src/main.jsx -> src/App.jsx remains canonical; retired route shell is absent.
[freshness-gate] OK · 27 banned-copy occurrence(s) all covered by the reviewed allowlist.
[reference-surface-gate] OK · 5/5 contracted canonical consumer(s), 760 explicitly scoped production candidate file(s), 1 exact count-bounded allowance(s).
user-facing locale lint passed (0 finding(s), 0 known baseline)
B2 ledger checkJS clean (5 B2 modules + scripts/lib closure, no baseline)
backlog-tracker check OK · 185 findings (24 open) · 14 batches · all roadmap ids resolve · 0 orphans
[chips-navigation-copy] OK · 4 navigation surfaces consume CHIPS_NAV_LABEL; no stale routing copy found.
```

依使用者要求，`typecheck`、build、full Vitest 又各自單跑一次。

```text
$ npm run typecheck

> portfolio-dashboard@1.0.0 typecheck
> tsc --noEmit -p tsconfig.json

[process exit 0]
```

```text
$ npm run build

> portfolio-dashboard@1.0.0 build
> vite build

vite v5.4.21 building for production...
transforming...
✓ 576 modules transformed.
rendering chunks...
✓ built in 2.46s

[process exit 0]
```

```text
$ npx vitest run

 Test Files  654 passed | 1 skipped (655)
      Tests  8662 passed | 3 skipped (8665)
   Start at  03:57:01
   Duration  74.72s (transform 22.25s, setup 40.55s, import 72.27s, tests 297.05s, environment 265.68s)

[process exit 0]
```

mutation diff 規模與待刪集合：

```text
$ git diff --name-status | awk '{count[$1]++} END {for (kind in count) print kind, count[kind]}' | sort
D 66
M 10
tracked_diff_files 76

deleted_todelete_files 41
preserved_todelete_files 1
```

新 checker 不是剪成永遠綠。暫時 `cp` 放回 `App.routes.jsx`，再拿掉：

```text
> portfolio-dashboard@1.0.0 check:runtime-entry
> node scripts/check-runtime-entry.mjs

[check-runtime-entry] retired route-shell file still exists: src/App.routes.jsx.
reintroduced_route_gate_exit=1

> portfolio-dashboard@1.0.0 check:runtime-entry
> node scripts/check-runtime-entry.mjs

[check-runtime-entry] OK: src/main.jsx -> src/App.jsx remains canonical; retired route shell is absent.
retired_route_absent_gate_exit=0
```

#### 反向驗的限制，不能拿綠燈冒充全知

41 檔刪除狀態仍有 comment/string 型歷史 reference，而四套 gate 全綠：

```text
$ rg -n "App\\.routes\\.jsx|pages/PortfolioLayout\\.jsx" src tests scripts -g '*.{js,jsx,mjs,cjs,ts,tsx}'
scripts/check-runtime-entry.mjs:8:const routeAppPath = resolve(repoRoot, 'src/App.routes.jsx')
scripts/check-runtime-entry.mjs:9:const routeLayoutPath = resolve(repoRoot, 'src/pages/PortfolioLayout.jsx')
src/lib/navigationTabs.js:29: * Grouped tabs for App.routes.jsx — 4 main tabs with sub-navigation.
tests/App.queryclient.test.jsx:11: * provider. The `App.routes.jsx` parallel router wrapped its tree, but
src/App.jsx:7:// One QueryClient per app instance. Mirrors the config in App.routes.jsx (the
src/App.jsx:15:// App.routes.jsx historically, but main.jsx mounts App.jsx (without it).
```

其中 checker 的兩個 path 是刻意 absence sentinel；另外三處 source/test comment 與 design-handoff docs 是實際 PR 應清的文件債，但不影響本輪 build/type/test。**全綠證明程式可編譯與剩餘 tests 通過，不證明文字 reference 已歸零。**

---

### (c) `AnxietyMetricsPanel.jsx` 的 commit / 刪除順序

#### Case 1：檔案先刪，barrel 行保留

```text
$ rm -- src/components/overview/AnxietyMetricsPanel.jsx
$ npm run build

vite v5.4.21 building for production...
transforming...
✓ 283 modules transformed.
x Build failed in 255ms
error during build:
Could not resolve "./AnxietyMetricsPanel.jsx" from "src/components/overview/index.js"
file: /Users/chenkuichen/app/test-deepmod/src/components/overview/index.js
file_only_delete_build_exit=1
file_restore_cmp_exit=0
```

這不是「只是留 dangling export 但 build 還能過」；dangling re-export 本身就讓 Rollup resolve 失敗。

#### Case 2：barrel 行先移除，檔案保留

```text
$ npm run build
✓ built in 2.48s
barrel_only_remove_build_exit=0
bundled src modules: 389
barrel_only_remove_modgraph_exit=0
anxiety_file_still_exists_exit=0
anxiety_in_rendered_bundle_rg_exit=1
barrel_restore_cmp_exit=0
```

結論：

- **同一 commit 不是技術上強制。**
- 若拆 commit，順序只能是：
  1. 移除 `src/components/overview/index.js` 的 export（build 綠，檔案暫時 orphan）；
  2. 下一 commit 刪檔（build 仍綠）。
- 反過來會留下不可 build 的 intermediate commit。實務上同 commit 最乾淨，也最不會讓人誤以為 orphan 還有保留意圖。

---

### 還原與最後 worktree

全部 mutation 檔逐一從 `/tmp/codex-round1-backup.uhFrG4/` 用 `cp` 還原，沒有 `git checkout`：

```text
restored_with_cp=76
git_diff_exit=0
?? modgraph.mjs
```

`modgraph.mjs` 是本輪開始前唯一 untracked 檔。為同時保留 Qwen 可重現腳本與滿足「git status 空」，已 `cp` 到 `.tmp/crossexam/modgraph.mjs`，核對後移除 root copy：

```text
modgraph_backup_cmp_exit=0
git_status_exit=0
```

最後再從已保存位置重跑：

```text
$ node .tmp/crossexam/modgraph.mjs
bundled src modules: 390
restored_bundle_snapshot_cmp_exit=0
git_status_porcelain_count=0
2c338da406f351face8f21957fcd9b80ccb70345
```

---

### 我要 Qwen 在 Round 2 反駁我的 3 個點

1. **反駁 404 / 390 的語意界線。** `getModuleIds()` 仍只涵蓋 canonical build root 可達 graph，也會有 Vite query/virtual IDs；請找一個我把「graph reachable」誤當「repo-wide safe delete」的具體案例，或提出更好的 importer oracle。尤其要攻 `asset.originalFileNames` 與完全不在 build graph 的 dead root。
2. **反駁反向 mutation 的 test 處置。** 我刪了 25 支 dead-only test、從 4 支 mixed test 剪 dead cases後 full Vitest 綠。請逐檔找出其中其實保護 live invariant、不能直接退休而必須遷移到 canonical AppShell 的 assertion；不要用 test file 名稱目視判斷。
3. **反駁 `manualChunks: undefined` 是 no-op。** 我的 settling control 是 default=function/25、inline undefined=function/25、`configFile:false`=undefined/23。若你得到 23 vs 25，請貼 `configResolved` 與完整 build options，證明不是把整份 `vite.config.js` 關掉造成的 confound。

---

## Round 2 · Qwen

### (c) 誤刪防護 — 機械比對

#### 腳本

`/tmp/similarity-check.mjs`：對 42 個待刪檔名與全 repo 488 個 `src/**` 檔名做四維比對（同 basename／同 stem／Levenshtein 編輯距離 ≤ 3／共同前綴 ≥ 8 + 同目錄命名族），並標記活檔是否在 bundle（390 行 `bundled-modules.txt`）。

```
$ node /tmp/similarity-check.mjs
=== SIMILARITY MATCHES: 153 pairs ===
=== DANGEROUS (alive + in bundle): 128 ===
```

完整輸出 750 行，以下只摘錄判定結果。

#### 發現一：第二個「名字像但活著」— `dataUtils.js` vs `dateUtils.js`

```
DEL: src/lib/dataUtils.js
  ALIVE: src/lib/dateUtils.js  [IN-BUNDLE]
  WHY: edit-dist=1
```

驗證 live consumer：

```
$ grep -rn "from.*dateUtils" src/ --include='*.js' --include='*.jsx'
src/hooks/usePortfolioDerivedData.js:11:} from '../lib/dateUtils.js'
src/lib/personaSignalWiring.js:4:import { parseFlexibleDate } from './dateUtils.js'
src/lib/dossierUtils.js:6:import { computeFreshnessGrade, TARGETS_FRESHNESS_THRESHOLDS } from './dateUtils.js'
src/lib/holdingDetailDossier.js:8:} from './dateUtils.js'
src/lib/staleBadge.js:1:import { parseFlexibleDate } from './dateUtils.js'

$ grep -rn "from.*dataUtils" src/ --include='*.js' --include='*.jsx'
（空——dataUtils.js 零 importer）
```

**判定**：`dateUtils.js` 有 5 個 live consumer、在 bundle 內。`dataUtils.js` 零 importer。編輯距離 = 1（`data` vs `date`）。這是 `useRouteMarketAsOf.js` 之外第二個「名字像但活著」的案例。

#### 發現二：`useRoute*` 家族 — 確認只有一個活著

```
$ ls src/hooks/useRoute*.js | while read f; do
    grep -qF "$f" .tmp/todelete.txt && echo "DELETE: $f" || echo "ALIVE:  $f"
  done
DELETE: src/hooks/useRouteDailyPage.js
DELETE: src/hooks/useRouteDashboardPage.js
DELETE: src/hooks/useRouteEventsPage.js
DELETE: src/hooks/useRouteHoldingsPage.js
DELETE: src/hooks/useRouteLogPage.js
ALIVE:  src/hooks/useRouteMarketAsOf.js
DELETE: src/hooks/useRouteNewsPage.js
DELETE: src/hooks/useRouteOverviewPage.js
DELETE: src/hooks/useRoutePortfolioRuntime.js
DELETE: src/hooks/useRouteResearchPage.js
DELETE: src/hooks/useRouteTradePage.js
DELETE: src/hooks/useRouteWatchlistPage.js
```

**判定**：`useRouteMarketAsOf.js` 是唯一活著的 `useRoute*` 檔。沒有第二個。機械比對確認。

#### 發現三：`index.js` barrel 家族 — 3 刪 vs 15 活

```
$ find src -name 'index.js' | sort | while read f; do
    grep -qF "$f" .tmp/todelete.txt && echo "DELETE: $f" || echo "ALIVE:  $f"
  done
ALIVE:  src/components/chips/index.js
ALIVE:  src/components/common/index.js
ALIVE:  src/components/events/index.js
ALIVE:  src/components/holdings/index.js
ALIVE:  src/components/log/index.js
ALIVE:  src/components/news/index.js
ALIVE:  src/components/overview/index.js
ALIVE:  src/components/reports/index.js
DELETE: src/components/research/index.js
ALIVE:  src/components/trade/index.js
ALIVE:  src/components/watchlist/index.js
DELETE: src/hooks/api/index.js
ALIVE:  src/hooks/index.js
ALIVE:  src/lib/contracts/index.js
ALIVE:  src/lib/dataAdapters/index.js
ALIVE:  src/lib/index.js
DELETE: src/pages/index.js
ALIVE:  src/stores/index.js
```

18 個 `index.js`，只刪 3 個。其中 8 個活著的在 bundle 內（chips, events, log, news, overview, reports, trade, watchlist）。

#### 發現四：`useAppRuntimeComposer.inputs.js` — 同命名族 7 個活兄弟

```
$ ls src/hooks/useAppRuntimeComposer.* | while read f; do
    grep -qF "$f" .tmp/todelete.txt && echo "DELETE: $f" || echo "ALIVE:  $f"
  done
ALIVE:  src/hooks/useAppRuntimeComposer.boot.js
ALIVE:  src/hooks/useAppRuntimeComposer.derived.js
ALIVE:  src/hooks/useAppRuntimeComposer.frame.js
ALIVE:  src/hooks/useAppRuntimeComposer.header.js
DELETE: src/hooks/useAppRuntimeComposer.inputs.js
ALIVE:  src/hooks/useAppRuntimeComposer.js
ALIVE:  src/hooks/useAppRuntimeComposer.panels.js
ALIVE:  src/hooks/useAppRuntimeComposer.workflowArgs.js
```

8 個同族檔，只刪 1 個。6 個活著的在 bundle 內。

#### 發現五：`useResearch.js`（api/）vs 兩個活 hook

```
$ find src/hooks -name 'useResearch*.js' | sort | while read f; do
    grep -qF "$f" .tmp/todelete.txt && echo "DELETE: $f" || echo "ALIVE:  $f"
  done
DELETE: src/hooks/api/useResearch.js
ALIVE:  src/hooks/useResearchAutoRefresh.js
ALIVE:  src/hooks/useResearchWorkflow.js
```

兩個活著的都在 bundle 內。

#### 發現六：`brainStore.js` / `routeRuntime.js` / `seasonalityMetrics.js` — 無近名檔

```
$ ls src/lib/seasonality* src/lib/Seasonality* 2>/dev/null
src/lib/seasonalityMetrics.js     ← 只有一個，無近名

$ grep -rn "brainStore\|brain-store\|brain_store" src/ -l | sort
src/hooks/useRouteDailyPage.js    ← 待刪
src/hooks/useRouteHoldingsPage.js ← 待刪
src/hooks/useRouteNewsPage.js     ← 待刪
src/hooks/useRouteWatchlistPage.js← 待刪
src/lib/datetime.js               ← 活著但 grep 確認不 import brainStore
src/stores/index.js               ← 活著，NOT-in-bundle，唯一 importer 是死 barrel
```

**判定**：`brainStore.js` 無近名檔風險。唯一活 importer 是 `stores/index.js`（不在 bundle）。`routeRuntime.js` 無近名檔。`seasonalityMetrics.js` 無近名檔。

---

### 危險 glob 清單

以下 glob 一寫就會誤殺活檔：

| glob                                | 誤殺                                                                   | 嚴重度        |
| ----------------------------------- | ---------------------------------------------------------------------- | ------------- |
| `src/hooks/useRoute*.js`            | `useRouteMarketAsOf.js`（IN-BUNDLE, live）                             | 🔴 已知       |
| `src/lib/dat*.js`                   | `dateUtils.js`（5 live consumers）+ `datetime.js`（IN-BUNDLE）         | 🔴 **新發現** |
| `**/index.js`                       | 15 個活著 barrel（8 個 IN-BUNDLE）                                     | 🔴            |
| `src/hooks/useAppRuntimeComposer.*` | 7 個活著兄弟（6 個 IN-BUNDLE）                                         | 🔴            |
| `src/hooks/**/useResearch*.js`      | `useResearchWorkflow.js` + `useResearchAutoRefresh.js`（都 IN-BUNDLE） | 🟡            |
| `src/lib/data*.js`                  | `dataError.js`（IN-BUNDLE）                                            | 🟡            |
| `src/pages/*.jsx`                   | 目前全安全（12 個全在待刪清單）                                        | 🟢 但脆弱     |
| `src/pages/*`                       | 目前全安全（14 個全在待刪清單）                                        | 🟢 但脆弱     |

**結論**：批次刪除只能用「逐檔 `rm` 絕對路徑」，不能用任何 glob。

---

### 方法挑戰 — `chunk.modules` 的 false negative

#### 質疑

Claude 用 `vite build({write:false})` 取 `chunk.modules` / `chunk.moduleIds` 當「真實模組清單」。若一個檔案被 import、但所有 export 都被 tree-shaking 搖掉，rollup 還會不會把它列進 `chunk.modules`？

#### 實證一：最小案例

```
# 結構
entry.js:  import { usedFn } from './used.js'      ← export 有被呼叫
           import './shaken.js'                      ← side-effect import，零 export 使用
           import { ignoredFn } from './partial.js'  ← named import 但從不呼叫
```

```
$ node /tmp/rollup-shake-test/build2.mjs    # 用專案的 rollup
--- chunk: entry.js ---
moduleIds: ["/tmp/rollup-shake-test/used.js","/tmp/rollup-shake-test/entry.js"]
modules keys: ["/tmp/rollup-shake-test/used.js","/tmp/rollup-shake-test/entry.js"]
  /tmp/rollup-shake-test/used.js: renderedLength=35, removedExports=["unusedInUsed"]
  /tmp/rollup-shake-test/entry.js: renderedLength=22, removedExports=[]
```

**`shaken.js` 和 `partial.js` 都被 import 了，但完全不出現在 `moduleIds`。** 用 vite build API（Claude 的精確方法）再驗：

```
$ node /tmp/rollup-shake-test/vite-test.mjs
chunk: assets/entry-FDgyN3jT.js
  moduleIds: ["/private/tmp/rollup-shake-test/used.js","/private/tmp/rollup-shake-test/entry.js"]
```

同樣結果。

#### 實證二：全 repo build — `this.getModuleIds()` vs `chunk.modules`

用 rollup plugin `buildEnd()` 的 `this.getModuleIds()` 取完整 import graph，對照 `chunk.modules`：

```
$ node /tmp/graph-compare.mjs
full graph src modules: 404
chunk.modules src modules: 390
in graph but NOT in chunks (tree-shaken): 14

--- TREE-SHAKEN MODULES (in import graph, absent from chunk.modules) ---
  src/components/common/AnimatedNumber.jsx
  src/components/common/index.js
  src/components/holdings/index.js
  src/hooks/useAppRuntimeComposer.inputs.js      ← 在待刪清單！
  src/hooks/useAppRuntimeComposer.js
  src/lib/brain.js
  src/lib/dataAdapters/finmindAdapter.js
  src/lib/dataAdapters/finmindRevenueAdapter.js
  src/lib/dataAdapters/index.js
  src/lib/dataAdapters/multiSourceFallback.js
  src/lib/dataAdapters/twsePublicAdapter.js
  src/lib/dataAdapters/types.js
  src/lib/holdingsActionRail.js
  src/lib/index.js
```

**404 vs 390。14 個模組被 import 但 tree-shaken，`chunk.modules` 看不到它們。**

#### 實證三：刪掉 tree-shaken 模組 → build 失敗

```
$ # 把 shaken.js 改名模擬刪除
$ node -e "..."
BUILD FAILED: UNRESOLVED_IMPORT Could not resolve "./shaken.js" from "entry.js"
```

**即使模組貢獻零行程式碼到 bundle，rollup 仍需解析 import 語句。刪了 → build 掛。**

#### 具體影響：`useAppRuntimeComposer.inputs.js`

- 在待刪清單（42 檔之一）
- 在 tree-shaken 清單（14 檔之一）
- 唯一 importer：`src/hooks/useAppRuntimeComposer.js:12`
- `useAppRuntimeComposer.js` **不在**待刪清單
- `useAppRuntimeComposer.js` 是 re-export barrel，被 12+ 個 IN-BUNDLE 檔 import（`useAppLocalBackupRuntime.js`、`useAppRuntimePortfolioDerivedData.js` 等）
- `.inputs.js` 的 4 個 export（`composeAppRuntimeCoreLifecycleArgs` 等）從未被任何 consumer 使用——是真正的死碼

```
$ grep -rn "composeAppRuntimeCoreLifecycleArgs\|composeAppRuntimeWorkflowsArgs\|composeAppRuntimeWorkflowInput\|composeAppRuntimeHeaderInput" src/ | grep -v "useAppRuntimeComposer"
（空）
```

**判定**：`.inputs.js` 的 export 確實是死碼，但 barrel 的 `export { ... } from './useAppRuntimeComposer.inputs.js'` 語句仍需解析。**單獨刪 `.inputs.js` 而不先移除 barrel 的 re-export 行 → build 失敗。** Claude 的差集方法抓到了「不在 bundle」但沒抓到「仍被 import」。

#### Dynamic import

```
$ node /tmp/rollup-shake-test/vite-dynamic.mjs
chunk: assets/entry-dynamic-D4573giw.js (isDynamicEntry=false, isEntry=true)
  moduleIds: ["\u0000vite/preload-helper.js","used.js","entry-dynamic.js"]
chunk: assets/lazy-module-Bi_1Foc-.js (isDynamicEntry=true, isEntry=false)
  moduleIds: ["lazy-module.js"]
```

Dynamic import 產生的 async chunk **有被** `modgraph.mjs` 算到（它迭代所有 chunk）。repo 的 live dynamic import 在 `AppPanels.jsx`（lazy panel loader），目標 barrel 全在 bundle 內。

但：dynamic import 且 export 全未使用 → 連 async chunk 都不產生：

```
$ node /tmp/rollup-shake-test/vite-dyn-shaken.mjs
chunk: assets/entry-dyn-shaken-CeG-YQmE.js (isDynamicEntry=false)
  moduleIds: ["\u0000vite/preload-helper.js","used.js","entry-dyn-shaken.js"]
（dyn-shaken.js 完全消失，無 async chunk）
```

#### `manualChunks: undefined`

```
$ node /tmp/manual-chunks-compare.mjs
undefined: chunks=23, total modules=467, src modules=390
project-default: chunks=25, total modules=506, src modules=390
```

`manualChunks` 只影響 chunk 分割（23 vs 25），**不影響 src modules 計數（都是 390）**。`modgraph.mjs` 的 `manualChunks: undefined` 覆蓋無害。

#### 方法挑戰結論

| 項目                                   | 結果                                                                                                                     |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `chunk.modules` 是否完整？             | **否。404 vs 390，漏 14 個 tree-shaken 模組**                                                                            |
| 漏掉的會不會造成誤刪？                 | **會。`useAppRuntimeComposer.inputs.js` 在待刪清單，刪了 build 掛**                                                      |
| dynamic import 有沒有算到？            | 有（async chunk 有迭代）                                                                                                 |
| `manualChunks: undefined` 有沒有影響？ | 無（src modules 都 390）                                                                                                 |
| 更可靠的方法？                         | `this.getModuleIds()`（rollup plugin `buildEnd`）取完整 import graph，404 個。但仍需搭配 importer 鏈分析才能判定安全刪除 |

**Claude 的 390 是「有程式碼被打包的模組數」，不是「被 import 的模組數」。差集方法對「不在 bundle → 可刪」的推論有 false negative：不在 bundle 可能是 tree-shaken 而非無人 import。42 檔中 `useAppRuntimeComposer.inputs.js` 正好踩中這個盲點。**

---

### 我要 Codex 在 Round 3 回答的 3 件事

1. **`useAppRuntimeComposer.inputs.js` 的刪除策略**：它的 4 個 export 確認是死碼（零 consumer），但 barrel `useAppRuntimeComposer.js` 的 re-export 行仍需解析。你打算怎麼處理？(a) 從待刪清單移除 `.inputs.js`？(b) 把 barrel 的 re-export 行也列入修改（先改 barrel 再刪檔）？(c) 把 `useAppRuntimeComposer.js` 也加入待刪清單？請給出具體的刪除順序和 build 驗證。

2. **14 個 tree-shaken 模組的處置**：除了 `.inputs.js`，另外 13 個（`AnimatedNumber.jsx`、`common/index.js`、`holdings/index.js`、`brain.js`、`dataAdapters/` 6 個、`holdingsActionRail.js`、`lib/index.js`、`useAppRuntimeComposer.js`）都不在待刪清單。但它們都被活檔 import。你的 mutation 檢查程式（`check-runtime-entry.mjs`）有沒有能力抓到「刪了一個 tree-shaken 檔 → build 掛」這個類別？還是它只檢查 runtime entry？

3. **`dataUtils.js` vs `dateUtils.js` 的防護**：編輯距離 = 1，5 個 live consumer。你的刪除流程是逐檔 `rm` 還是用 glob/腳本？如果用腳本，怎麼保證不會因為 typo 或 fuzzy match 殺到 `dateUtils.js`？請給出具體的刪除命令清單（不是 pattern）。

## Round 3 · Codex

### 收斂結論

我已完整讀完本檔 `## Round 2 · Qwen`（本檔第 558–857 行；Qwen 文中「750 行」指 `/tmp/similarity-check.mjs` 的完整輸出，不是本節長度），並在 detached `2c338da406f351face8f21957fcd9b80ccb70345` 重跑現況檢查。

Qwen 三個事實主張都成立：

1. `dataUtils.js` / `dateUtils.js` 是第二個「像但活著」案例。
2. 危險 glob 的 family/count 正確。
3. `useRoute*` family 沒有第三個；唯一不在待刪清單的是 `useRouteMarketAsOf.js`。

唯一要收窄的是 Qwen 的政策句「只能逐檔絕對路徑 `rm`，不能用任何 glob」：**shell glob 不得成為 destructive operand**，這點同意；但「絕對路徑」不是安全性的必要條件。`git -C /Users/chenkuichen/app/test-deepmod rm -- <逐一列出的 repo-relative literal>` 更 fail-closed：只處理 tracked path，且 `--` 截斷 option parsing。glob 可以只用於 read-only discovery，前提是 expansion 經排序後與 reviewed manifest **全集合 byte-for-byte 相等**；不能做交集後直接刪。

---

### 1. `dataUtils.js` vs `dateUtils.js`：同意 Qwen

- `src/lib/dataUtils.js` 在待刪 manifest：`.tmp/todelete.txt:25`；其 exports 從 `src/lib/dataUtils.js:6` 開始，production importer 掃描為 0。
- `src/lib/dateUtils.js` 在 rendered bundle：`.tmp/bundled-modules.txt:277`。
- 5 個 live consumer 分別是：
  - `src/hooks/usePortfolioDerivedData.js:7-11`
  - `src/lib/personaSignalWiring.js:4`
  - `src/lib/dossierUtils.js:6`
  - `src/lib/holdingDetailDossier.js:8`
  - `src/lib/staleBadge.js:1`
- 上述 5 個 consumer 也都在 `.tmp/bundled-modules.txt`；重算 `Levenshtein("dataUtils.js", "dateUtils.js") = 1`。

**判定**：刪 `dataUtils.js`，保留 `dateUtils.js`。Qwen 沒有說要從 41 扣掉 `dataUtils.js`；它確認 `dataUtils.js` 是 deletion target，只是警告不要 typo 成 `dateUtils.js`。

---

### 2. 危險 glob：事實同意，執行政策收窄

本輪重跑：

```text
index_total=18
index_delete=3
index_alive=15
index_alive_bundled=8

composer_family_total=8
composer_delete=1
composer_alive=7
composer_alive_bundled=6
```

對應 source：

- 三個 dead `index.js` 是 `.tmp/todelete.txt:8-9,40`；例如 surviving `src/components/overview/index.js:5-7` 仍由 `src/components/AppPanels.jsx:80-87` dynamic import。
- `.inputs.js` 的 dangling edge 是 `src/hooks/useAppRuntimeComposer.js:7-12`；其餘 composer exports 在同檔 `:1-5,14-34`。
- 所以 `**/index.js`、`src/hooks/useAppRuntimeComposer.*`、`src/hooks/useRoute*.js`、`src/lib/dat*.js` 都不能直接交給 `rm` / `git rm`。

可接受的較寬鬆流程只有：

1. 鎖定 `HEAD == 2c338da406f351face8f21957fcd9b80ccb70345`。
2. reviewed manifest 每一列先驗 `git ls-files --error-unmatch -- "$path"`、regular file、非 symlink、canonical path 仍在 repo root 下；目前 42 個全是 tracked mode `100644`。
3. 若用 glob 做 discovery，expanded set 必須與 reviewed manifest 做**全集合相等**檢查；任何新增、缺少、重複即 abort。
4. destructive step 只迭代 manifest literal，或使用下方逐一列出的 `git -C ... rm --` operands；不把 glob expansion、basename、fuzzy match 或相似度結果餵給 deletion。

定案判準：**selector 必須是 reviewed exact set，且 fail closed；是否寫成絕對路徑不是判準。**

---

### 3. `useRoute*` family：同意 Qwen，沒有第三個

重跑結果是 12 檔：

- `.tmp/todelete.txt:14-24` 精確列出 11 個待刪 `useRoute*`。
- 唯一 surviving file 是 `src/hooks/useRouteMarketAsOf.js`；canonical consumer 在 `src/hooks/usePortfolioPanelsContextComposer.js:8`，實際 hook call 在 `:496-500`。

**判定**：只有 `useRouteMarketAsOf.js` 活著；沒有第三個，也不加入 deletion manifest。

---

### 4. Qwen 對 tree-shaken module 的挑戰：處置

`useAppRuntimeComposer.inputs.js` 選 **(b)**：

1. 先移除 `src/hooks/useAppRuntimeComposer.js:7-12` 的四個 re-export。
2. 移除 `tests/hooks/useAppRuntimeComposer.test.jsx:11-14,353-384,423-560` 只測這四個 dead builder 的 imports/cases。
3. 再刪 `src/hooks/useAppRuntimeComposer.inputs.js`。
4. `src/hooks/useAppRuntimeComposer.js` 本身保留；不選 (c)。它仍是其他 composer exports 的可達 barrel（`src/hooks/useAppRuntimeComposer.js:1-5,14-34`）。

`check-runtime-entry.mjs` **抓不到任意 tree-shaken module 被刪**；它現在只讀 entry/shell/docs contract（`scripts/check-runtime-entry.mjs:7-17,19-72`）。這個類別由 Rollup resolution / `npm run build` 抓。最終 gate 必須同時有：

- full graph `this.getModuleIds()` importer scan；
- `npm run build`；
- 不能只靠 `chunk.modules` 或 `check:runtime-entry`。

其餘 13 個 graph-only module 不在 deletion manifest，且都有活 importer edge，全部保留。

---

### 最終 source deletion manifest

#### A. 現況可核准的 41 個

以下是 `.tmp/todelete.txt` 精確排除 `src/lib/routeRuntime.js` 的集合；`dataUtils.js` 仍在其中：

```text
src/App.routes.jsx
src/components/overview/AnxietyMetricsPanel.jsx
src/components/overview/HoldingsByStrategyBreakdown.jsx
src/components/overview/HoldingsRing.jsx
src/components/research/GeminiResearchBrowser.jsx
src/components/research/ResearchPanel.jsx
src/components/research/SeasonalityHeatmap.jsx
src/components/research/index.js
src/hooks/api/index.js
src/hooks/api/useAnalysis.js
src/hooks/api/useResearch.js
src/hooks/useAppRuntimeComposer.inputs.js
src/hooks/useContributionPoints.js
src/hooks/useRouteDailyPage.js
src/hooks/useRouteDashboardPage.js
src/hooks/useRouteEventsPage.js
src/hooks/useRouteHoldingsPage.js
src/hooks/useRouteLogPage.js
src/hooks/useRouteNewsPage.js
src/hooks/useRouteOverviewPage.js
src/hooks/useRoutePortfolioRuntime.js
src/hooks/useRouteResearchPage.js
src/hooks/useRouteTradePage.js
src/hooks/useRouteWatchlistPage.js
src/lib/dataUtils.js
src/lib/seasonalityMetrics.js
src/pages/ChipsPage.jsx
src/pages/DailyPage.jsx
src/pages/DashboardPage.jsx
src/pages/EventsPage.jsx
src/pages/HoldingsPage.jsx
src/pages/LogPage.jsx
src/pages/NewsPage.jsx
src/pages/OverviewPage.jsx
src/pages/PortfolioLayout.jsx
src/pages/ResearchPage.jsx
src/pages/TradePage.jsx
src/pages/WatchlistPage.jsx
src/pages/index.js
src/pages/usePortfolioRouteContext.js
src/stores/brainStore.js
```

**現況數字 = 41，不是 40。** 除 `routeRuntime.js` 外，42 檔 manifest 沒有第二個必須永久保留的檔。

#### B. 條件式第 42 個

`src/lib/routeRuntime.js` 在目前 HEAD **不可直接整檔刪**：

- helper 定義：`src/lib/routeRuntime.js:359-365`
- live import：`src/hooks/usePortfolioDerivedData.js:15`
- live call：`src/hooks/usePortfolioDerivedData.js:1630-1633`

必須先把 `countPendingEventsForToday` 原樣搬到 **`src/lib/eventUtils.js`**（event status/date semantics 的 canonical owner；該檔已在 bundle `.tmp/bundled-modules.txt:287`）：

1. `src/lib/eventUtils.js` 加 `matchesTaipeiCalendarDay` / `todayStorageDate` import，將 helper 放在 `isClosedEvent`（目前 `:11-13`）附近；不改 fallback field 或 Taipei calendar semantics。
2. `src/hooks/usePortfolioDerivedData.js:15` 改從 `../lib/eventUtils.js` import；`:1631` call 不改。
3. 將 `tests/lib/routeRuntime.test.js:193-272` 的 9 個 helper cases 搬到新的 focused test，例如 `tests/lib/countPendingEventsForToday.test.js`，直接 import `eventUtils.js`。
4. focused test + build 綠，且 surviving production/test importer 掃描不再指向 `routeRuntime.js`，才可刪 `src/lib/routeRuntime.js`。
5. helper cases 搬完後，`tests/lib/routeRuntime.test.js` 其餘 coverage 只屬退休 runtime，可整檔刪。

因此：

- **不做 helper migration：最終只能刪 41，`routeRuntime.js` 必須保留。**
- **把上述 migration 納入本 PR：最終 source delete 是 42；`routeRuntime.js` 是最後一個刪。**

本簽字採第二種「完整 PR」為最終執行目標，但保留這個硬 precondition，不能把 42 寫成無條件平面 `rm`。

---

### 必須先行的 companion 動作與順序

#### Phase 1：先讓 surviving graph 不再解析待刪檔

1. 先完成上述 `countPendingEventsForToday` → `src/lib/eventUtils.js` 搬移、live import 改線與測試搬移。
2. 先 prune surviving re-export/barrel：
   - `src/components/overview/index.js:7` 移除 `AnxietyMetricsPanel` export。
   - `src/hooks/useAppRuntimeComposer.js:7-12` 移除 `.inputs.js` 四個 exports。
   - `src/hooks/index.js:45-54` 移除 10 個退休 route exports。
   - `src/stores/index.js:9` 移除 `brainStore.js` export。
3. `src/pages/index.js`、`src/hooks/api/index.js`、`src/components/research/index.js` 自己就在 deletion set，整檔刪；不要用 `**/index.js`。
4. 此時 target files 可暫時留著成 orphan；`npm run build` 應仍綠。反方向（先刪檔、re-export 尚在）會立刻 unresolved import。

#### Phase 2：先處理不是 Vitest 全跑會覆蓋到的 surviving contract

Round 1 的 `npx vitest run` 沒涵蓋 Playwright。`tests/e2e/dailyLiveRegion.spec.mjs:207-235` 會直接讀/import `DailyPage.jsx`、`useRouteDailyPage.js`、`useAnalysis.js`；刪檔後 `scripts/full-smoke.mjs:260-291` 跑全 e2e 會紅。

這支測試保護的是 live `DailyReportPanel` aria-live invariant（`tests/e2e/dailyLiveRegion.spec.mjs:283-407`），**不能當 dead-only test 刪掉**。必須先把 harness 改掛 canonical AppShell/live Daily surface，再刪 route shell。

同 PR 也要處理：

- `eslint.config.js:134` 移除已退休 `src/lib/routeRuntime.js` scope，或把規則收斂到 surviving canonical producer。
- `eslint.config.js:221-225` 移除 route-shell no-unused-vars exception。
- `eslint.config.js:235-239` 決定 `src/pages/**` / `useRoute*Page.js` pattern 是保留作 reintroduction guard，還是退休；若退休，同步改 `tests/lib/eslint-w2-restricted-imports.test.js:50-79`。
- 若移除 routeRuntime lint scope，同步改 `tests/lib/eslint-no-raw-holding-metric-reads.config.test.js:12-14,47-53`。

這是 Round 1「41 source + full Vitest 綠」不能單獨當完整 repo 簽字的保留意見。

#### Phase 3：checker 與 deletion 必須同一個 atomic change

現行 checker 會在 `scripts/check-runtime-entry.mjs:14-15` 直接 `readFileSync` 兩個待刪檔。修改方式：

1. `node:fs` 改 import `existsSync, readFileSync`。
2. 保留 `src/main.jsx -> src/App.jsx` 與 QUICK_START canonical entry 檢查（目前 `:19-36`）。
3. 不再讀 `App.routes.jsx` / `PortfolioLayout.jsx` 內容，也移除 migration-warning / route-marker checks（目前 `:38-70`）。
4. 改成 `existsSync` absence sentinel：`src/App.routes.jsx` 或 `src/pages/PortfolioLayout.jsx` 任一重現就 exit 1 並點名。

這個 checker change 不能先單獨 commit（新 checker 會因舊檔仍存在而紅），舊檔也不能先單獨刪（舊 checker ENOENT）。**checker change + 兩個 root deletion 必須同一 commit/atomic worktree change。**

同理，`config/freshness-banned-copy-allowlist.json:221-228` 的 ChipsPage allowlist entry 與 `src/pages/ChipsPage.jsx` deletion 必須同一 atomic change：任一邊先落單，freshness gate 都會紅。

#### Phase 4：tests

Round 1 已驗過的 25 支 dead-only Vitest deletion：

```text
tests/components/anxietyMetricsPanel.test.jsx
tests/components/GeminiResearchBrowser.test.jsx
tests/components/holdingsByStrategyBreakdown.motion.test.jsx
tests/components/holdingsByStrategyBreakdown.test.jsx
tests/components/holdingsRing.test.jsx
tests/components/rawLinkSanitize.test.jsx
tests/components/research/seasonalityHeatmapFormatPct.test.js
tests/components/ResearchAccuracyHero.test.jsx
tests/components/researchPanel.test.jsx
tests/hooks/useRouteDailyPage.test.jsx
tests/hooks/useRouteDashboardPage.test.jsx
tests/hooks/useRouteEventsPage.test.jsx
tests/hooks/useRouteHoldingsPage.test.jsx
tests/hooks/useRouteLogPage.test.jsx
tests/hooks/useRouteNewsPage.test.jsx
tests/hooks/useRouteOverviewPage.test.jsx
tests/hooks/useRoutePortfolioRuntime.test.jsx
tests/hooks/useRoutePortfolioRuntime.thesis.test.jsx
tests/hooks/useRouteResearchPage.test.jsx
tests/hooks/useRouteTradePage.test.jsx
tests/hooks/useRouteWatchlistPage.test.jsx
tests/integration/routeShellThesis.integration.test.jsx
tests/lib/seasonalityMetrics.test.js
tests/routes/portfolioLayout.routes.test.jsx
tests/routes/routePages.actions.test.jsx
```

4 支 mixed Vitest 只 prune dead cases，不能整檔刪：

- `tests/hooks/useAppRuntimeComposer.test.jsx`
- `tests/components/holdingsPanel.test.jsx`
- `tests/phase03a-r2-fuzz.test.jsx`
- `tests/phase03b-r2-fuzz.test.jsx`

若執行條件式第 42 個，再加：

- helper cases先搬出 `tests/lib/routeRuntime.test.js:193-272`
- 然後整檔刪 `tests/lib/routeRuntime.test.js`

#### Phase 5：精確 deletion 與驗證

Deletion command 的 selector 只能是上面 literal list；推薦形式：

```text
git -C /Users/chenkuichen/app/test-deepmod rm -- <上列 41 個逐一 literal>
# helper migration + importer/test scan 綠後，最後：
git -C /Users/chenkuichen/app/test-deepmod rm -- src/lib/routeRuntime.js
```

不允許 `src/hooks/useRoute*.js`、`src/lib/dat*.js`、`**/index.js`、`src/hooks/useAppRuntimeComposer.*` 或 fuzzy/basename selector。

最終至少跑：

```text
npm run check:runtime-entry
npm run verify:local:static
npm run typecheck
npm run lint
npm run build
npx vitest run
npx playwright test tests/e2e/dailyLiveRegion.spec.mjs
```

再以 `this.getModuleIds()` 與 repo-wide exact-path scan 確認沒有 surviving import/mock/readViteSource 指向 deleted paths。`chunk.modules` 不能替代這一步。

---

### Round 1 所稱的文字 reference：具體 file:line

Round 1 的「3 處 source/test comment」實際是 **3 個檔、4 行**：

- `src/App.jsx:7`
- `src/App.jsx:15`
- `src/lib/navigationTabs.js:29`
- `tests/App.queryclient.test.jsx:11`

原本另外抓到的 design-handoff debt：

- `docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-SPEC.md:3`

本輪把 42 個 basename 再掃一次後，還有同一類 design-handoff reference，不能漏：

- `docs/design-handoff/2026-04-30-dashboard-architecture-and-content.md:17`
- 同檔 `:18,147,197,229,279,320,386,432,468,507,574,664,745`

這些應改成 canonical live component/hook evidence，或加明確「route shell 已由 #869 退休」註記；不能繼續寫成現行實作。

更寬的 surviving source/test comment scan另找到：

- `src/components/AppPanels.jsx:222`
- `src/hooks/usePortfolioPanelsContextComposer.js:678`
- `src/hooks/useReportRefreshWorkflow.js:46`
- `src/lib/dossierUtils.js:890`
- `tests/hooks/usePortfolioPanelsContextComposer.test.js:175`
- `tests/visual/screenshot-parity/fixtures.mjs:442`

而 current operational docs 也必須同 PR 更新，至少：

- `docs/QUICK_START.md:29,37`
- `docs/AI_COLLABORATION_GUIDE.md:12,83,100,117,135,139,214,216,219-222,310,891`
- `docs/architecture/pages.md:18,42-43,89-90,115-116,137-138,154,166-167,184,196-197,215,227`
- `coordination/llm-bus/runtime-execution-plan.md:31,39,145,164,166-167`
- `coordination/llm-bus/runtime-stabilization-brief.md:11,46,50,603,617,628`

歷史 decision/archive 可以保留當時事實，但要有 retirement/superseded 標記；current onboarding、architecture、handoff 不可保留已不存在路徑而不註記。

---

### 最終簽字

我同意最終刪除清單與順序：是；保留意見：`src/lib/routeRuntime.js` 只有在 `countPendingEventsForToday` 與其 9 個 regression cases 先搬到 `src/lib/eventUtils.js`、live importer 改線、Playwright Daily harness 改掛 canonical live surface、surviving barrels/checker/allowlist 同步處理後，才是第 42 個可刪檔；任何 glob/fuzzy selector 不得直接進 destructive command。
