# Chips production 無 sectorFlow：mock 或 unavailable — A-minus 定案候選

- **日期**：2026-07-25
- **狀態**：ACCEPTED（2026-07-25 三方定案·Qwen D2 已明文簽字）（D1 Codex 回應已納入）
- **執行紀錄（2026-07-26）**：canonical `CHIPS-PAGE-DESIGN-LOCK.md` 與 `tests/design-fidelity/chips.test.jsx` 已依本決策更新；tier 1/2/3 assertions 待 B13b UI PR 通過 `<LOCK_SHA>` ancestor gate 後 unskip。
- **範圍**：Chips §1「錢往哪裡跑」的 production render；不在本文件修改 production code
- **前置關係**：Batch 13b 的 design lock / fidelity test / UI 實作必須採同一個決定

## 背景

Batch 13a 已建立 response-level provenance state，但現行設計契約與 Batch 13 的 production honesty 目標互相衝突：

> `docs/audits/2026-07-project-backlog/consensus-roadmap.md:156-161`
>
> ```text
> L156: - **根修 approach**：API回單一 provenance state `{status:'live'|'fallback'|'degraded'|'unavailable'|'demo',portfolioId,resolvedTradingDay,version,coverage}`；query key含 canonical portfolio/date/version，degraded採短TTL+focus refetch；baseline讀取回coverage/errors，retention不得短於baseline；live consumer只用live-derived sectorFlow/hero，production unavailable不吃具體 mock magnitude（`api/_lib/chips-snapshot-store.js:131`、`src/hooks/api/useChipsOverview.js:34-39`、`src/components/chips/ChipsPanel.jsx:127-155,293-301`）。
> L158: - **具體 failure**：切到non-primary portfolio仍 query `me`，會拿錯focus或被server scope拒絕（`src/components/AppPanels.jsx:224`、`src/components/chips/ChipsPanel.jsx:99-107`）；degraded 200被1h cache後即使cron修好仍看舊資料（`src/hooks/api/useChipsOverview.js:34-39`）；無sectorFlow仍畫硬編 magnitude/「持倉族群在流入側」（`src/components/chips/ChipsPanel.jsx:293-301`）；baseline要20日但prune只留10日（`api/cron/collect-chips.js:39`）。
> L159: - **Verification**：portfolio A/B query keys與response ids不同；non-primary未完成B1前顯示unavailable，不回退`me`；degraded staleTime≤1min且focus/reconnect重抓後version更新；0/0不渲染；`sectorFlow=[]` production DOM不含任何具體億數/4/4；20-day baseline若2日 transient error回18/20 + degraded，不默默當完整；375px每列仍有「推估」。沿用 `tests/api/chips-overview.test.js:840-1018`、`tests/components/chips/ChipsPanel.test.jsx:1`、`tests/e2e/chipsDegradedStorage.spec.mjs:1`。**要 desktop + 375px真畫面**。
> L161: - **Design blocker**：現行 Chips lock明文允許無live sectorFlow時固定mock headline/`4/4`，但要求 `示意資料` marker（`CHIPS-PAGE-DESIGN-LOCK.md:60-72`）。因此 `G-#196/#204/#235` 不能只改 JSX：要先決定「production unavailable禁止mock」並同步更新 lock + fidelity test，或保留mock但補正確 marker。未拍板前不得讓 code 與 design test互相打架。
> ```

因此這不是一個可以只改 `ChipsPanel.jsx` 的 finding。若 production 改為 unavailable，必須同步改設計 authority 與 fidelity tests；若繼續保留 mock，也必須把 disclosure 提升成可驗證的 UI 契約。

本草案使用下列名詞，避免把真實 fallback 與設計 mock 混在一起：

- **live**：本次 response 的 section-level candidate 通過
  `isVerifiedSectorFlow`，且 candidate 的 `resolvedTradingDay` 是本次
  resolved trading day、response provenance 為 `live`。
- **verified fallback / LKG**：candidate 通過同一個
  `isVerifiedSectorFlow`，但日期較舊或 response provenance 是
  `fallback` / `degraded`；它是真實歷史 rows，不是 mock。
- **degraded**：response provenance 是 `degraded`；它描述取得路徑或
  freshness，不等於資料是假的。若 candidate 仍通過
  `isVerifiedSectorFlow`，它是 tier 2 verified LKG。
- **unavailable**：完成 authority inventory 後，live 與 verified
  fallback / LKG 都沒有。若 inventory 本身讀取失敗，畫面同樣不得注入
  mock，但必須標成「暫時無法讀取」，不可宣稱「完全零歷史」。
- **design mock**：`CHIP_FLOW` / `CHIP_WEEKLY_VERDICT` 固定 fixture；不是任何交易日的市場資料。

## 證據（原文與行號）

### 0. jcv-dev sectorFlow 實測（D1 environment-faithful gate）

2026-07-25 以 **read-only SSH** 查
`chenkuichen@34.80.207.76`（host `jcv-dev`），production repo：

- 路徑：`/home/chenkuichen/app/portfolio-dashboard`
- HEAD：`3d8fa9328f616b29c8ca45160d4ea120bad42405`
- unit：`jcv-collect-chips.service`
- 排程：`jcv-collect-chips.timer`
- 計算窗：2026-06-15～2026-07-24，共 30 個實際啟動的排程日。
  2026-06-15 是 sectorFlow producer 上線後第一個排程日。

可追溯來源：

1. **逐次 cron 原始輸出**：
   `journalctl -u jcv-collect-chips.service --since 2026-06-15 --until 2026-07-25 --no-pager`。
   service 的 curl response 留有 `sectorFlowRows` /
   `sectorFlowError`；這是本次分母的 authority。
2. **失敗路徑交叉核對**：
   `/home/chenkuichen/.pm2/logs/jcv-api-out.log` 與
   `/home/chenkuichen/.pm2/logs/jcv-api-error.log`，可辨識
   `no_contributing_dates`、`budget_exhausted`、refresh 全敗與 request
   timeout。
3. **落地快照交叉核對**：
   production authority 的 logical path 是
   `gs://$GCS_BUCKET_PRIVATE/chips-snapshot/YYYY-MM-DD.json`；bucket 名不寫入
   本文件。本次實際逐檔枚舉的是 VM cache
   `/home/chenkuichen/app/portfolio-dashboard/data/chips-snapshot/*.json`，
   不把未枚舉的 GCS inventory 冒充本次計數證據。真實有 rows 的 snapshot
   中，`sectorFlow.asOf` 是 build timestamp（例如
   `2026-07-24T14:03:02.056Z`），不是 trading-day field；candidate 的
   `resolvedTradingDay` 必須由 owning snapshot key/date 正規化。
4. **corroboration only**：
   `/home/chenkuichen/app/portfolio-dashboard/.tmp/chips-correctness/YYYY-MM-DD.json`
   可證明當日 snapshot/gate 執行過，但 artifact 本身沒有
   `sectorFlow.rows`，不能單獨算成功率。
5. `last-success-collect-chips.json` 只記 job/timestamp/status/lateness；
   **不記 sectorFlow phase 結果**。因此 cron marker 綠燈不能當
   sectorFlow 成功證據。

可在 VM 原樣重跑的唯讀計數（固定 `--until`，避免日後新 run 改變分母）：

```bash
journalctl -u jcv-collect-chips.service \
  --since 2026-06-15 --until 2026-07-25 --no-pager -o cat \
  | grep -c '^Starting JCV cron'
# 30

journalctl -u jcv-collect-chips.service \
  --since 2026-06-15 --until 2026-07-25 --no-pager -o cat \
  | grep -E '^\{"date"' \
  | jq -s '[.[] | select((.sectorFlowRows // 0) > 0)] | length'
# 20
```

同一窗共有 26 筆 JSON response，其中 20 筆 `sectorFlowRows > 0`、6 筆
response 無 rows；另有 4 次 service 整體失敗。因此原始分解是
`30 started = 20 rows + 6 no-row responses + 4 failed runs`。

原始逐日判定（`rows 8` 才記為 producer 有 rows）：

```text
2026-06-15 rows 8    2026-06-16 rows 8    2026-06-17 rows 8
2026-06-18 rows 8    2026-06-19 rows 8    2026-06-22 rows 8
2026-06-23 rows 8    2026-06-24 rows 8    2026-06-25 rows 8
2026-06-26 rows 8    2026-06-29 rows 8    2026-06-30 rows 8
2026-07-01 fail      2026-07-02 rows 8    2026-07-03 rows 8
2026-07-06 rows 8    2026-07-07 rows 8    2026-07-08 fail
2026-07-09 fail      2026-07-10 fail      2026-07-13 fail
2026-07-14 fail      2026-07-15 rows 8    2026-07-16 fail
2026-07-17 fail      2026-07-20 rows 8    2026-07-21 fail
2026-07-22 fail      2026-07-23 rows 8    2026-07-24 rows 8
```

十個 fail 的原始分類：

```text
07-01 systemd curl 300s request timeout；無 response summary / sectorFlowRows
07-08 rows=0, coverage=no_contributing_dates
07-09 PM2 sectorFlowError=budget_exhausted
07-10 rows=0, coverage=no_contributing_dates
07-13 PM2 sectorFlowError=budget_exhausted
07-14 rows=0, coverage=no_contributing_dates
07-16 PM2 sectorFlowError=budget_exhausted
07-17 systemd curl 300s request timeout；PM2 未進 sector phase；VM cache 無 sectorFlow
07-21 PM2 在 27/29 stocks 達 time budget，sectorFlow skipped=budget_exhausted；VM cache 無 sectorFlow
07-22 29/29 stock refresh failed；journal 無成功 response，VM cache 無該日 object
```

原始合計：

- 全窗：`20 / 30` 個排程日有 rows，`10 / 30` 無 rows；
  換算每 5 個交易日約 `1.67` 天 producer 無 rows。
- 最近 10 個排程日：`4 / 10` 有 rows，`6 / 10` 無 rows；
  換算每週 `3.0` 天 producer 無 rows。
- 最近 5 個排程日：`3 / 5` 有 rows，`2 / 5` 無 rows；
  換算每週 `2.0` 天 producer 無 rows。
- 最長連續無 rows：5 個排程日（2026-07-08～2026-07-14）。
- 2026-07-25 當下 VM cache retained inventory 有 9 個 daily objects：
  `07-15/16/17/18/19/20/21/23/24`；其中 `07-15/20/23/24` 的
  `sectorFlow.rows.length=8`，其餘 5 個沒有 usable rows（null/absent），
  `07-22` 無 object。這個 `4/9` 含週末 opportunistic objects，所以只用來
  cross-check，不拿來取代 30 個實際 scheduled runs 的分母。

這證實 Qwen 對 producer reliability 的擔心：**只刪 mock、沒有獨立
sectorFlow LKG resolver，近期確實會有每週約 2～3 天 unavailable。**

但這不是採用 A + 四階梯後的使用者 unavailable 頻率。以相同 30 日序列
逐日模擬「先 live、失敗才取最近 verified sectorFlow snapshot」，第一日
即有 verified rows；實際 replay 的最大 LKG age 是 7 個日曆日，仍在現行
20-calendar-day retention 內：

- tier 1 live：`20 / 30`
- tier 2 verified LKG：`10 / 30`
- tier 3 unavailable：`0 / 30`
- 推估使用者每週看到 unavailable：`0.0` 天；每週約 `1.67` 天看到
  verified LKG，最近十日則約 `3.0` 天。

這個 `0 / 30` **只在 code PR 先完成 section-level、跨日、
portfolio-safe 的獨立 LKG resolver 時成立**。現行
`api/chips-overview.js` 把 sectorFlow 綁在 holdings snapshot 選擇，
client LKG key 又包含 requested date；目前不能拿它當成已完成的保證。

### 1. Design lock 到底鎖了什麼

`CHIPS-PAGE-DESIGN-LOCK.md` 是「必過的視覺契約」，不是一般設計備註。§1 FlowSpine 明確把結構與色彩列為 hard rules：

> `docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md:32-40`
>
> ```text
> L32: **Hard rules**:
> L34: 1. **單軸 NOT 雙欄** — `data-testid="chips-flow-spine"` must contain ONE chart `data-testid="chips-flow-chart"` with N rows. **PROHIBITED**: two `chips-flow-col` divs.
> L35: 2. **Sorted desc by `amt`** — biggest inflow at top, biggest outflow at bottom (per `chips.jsx:142 sort((a, b) => b.amt - a.amt)`).
> L36: 3. **Diverging bar layout per row** — each `chips-flow-row` is a flex of `chips-flow-half-left` + `chips-flow-half-right`. Inflows: `label | bar+num` (bar grows right). Outflows: `num+bar | label` (bar grows left).
> L37: 4. **Hatched stripe pattern on outflow bars** — `background-image: repeating-linear-gradient(135deg, rgba(60,60,60,0.6) 0px, rgba(60,60,60,0.6) 1.5px, transparent 1.5px, transparent 5px)`. Per `chips.jsx:112` `OUT_STRIPE`. Solid orange `var(--cta)` for inflow bars.
> L38: 5. **持倉 dot** — `held: true` rows show a 6px round orange dot BEFORE the sector label (inflow side) or AFTER bar (outflow side, on label half). Selector: `[data-flow-held="true"]`.
> L39: 6. **Bar width** — `Math.max(7, |amt|/max * 80)%` so even small bars are still visible.
> L40: 7. **Header row** — `← 資金流出` (caps `var(--iron)`) / `單位 · 億元` (caps `var(--ink)`) / `資金流入 →` (caps `var(--cta)`).
> ```

§1 hero 則鎖黑底、尺寸、兩欄結構、headline 樣式與大數字位置：

> `CHIPS-PAGE-DESIGN-LOCK.md:44-58`
>
> ```text
> L44: ### 契約 2 · §1 Ink hero with 4/4 big stat
> L48: **Spec**: black `var(--ink)` rounded box (radius 14, padding 32/36/36), 2-column grid `minmax(0,1fr) auto`:
> L50: - Left column:
> L51:   - Top row: 6px round cta dot + caps「本週判讀」(opacity 0.55 bone-soft)
> L52:   - Serif headline `clamp(32px, 3.4vw, 48px)` line-height 1.18 letter-spacing -0.025em:
> L53:     `<span color=cta>{highlight}</span>，<br/>{remainder}。`
> L54:   - Body 14px opacity 0.65: 動態敘述用戶持倉族群的流向。
> L55: - Right column (text-align right):
> L56:   - HUGE num `clamp(56px, 6vw, 96px)` line-height 1 letter-spacing -0.04em:
> L57:     `<span color=cta>{inflow}</span><span opacity=0.35>/{total}</span>`
> L58:   - Caps below: `持倉族群在流入側`
> ```

live headline/stat 不是固定文案；它必須由 `heldHero` 衍生：

> `CHIPS-PAGE-DESIGN-LOCK.md:60-69`
>
> ```text
> L60: **🔴 Headline + stat 是 CONDITIONAL TEMPLATE（W2-C · 2026-06-13 honesty fix · 像契約 6 的 §3 conditional kicker）**：headline 與 stat 不可寫死，必須隨 live `heldHero = { inflow, total }`（用戶持倉族群中在流入側的數量）衍生，否則資料若顯示多數族群在**流出**側，固定的「錢還在你的場子裡」會打臉資料（Phase 10a honesty invariant：narrative 必從 raw metric 衍生）。
> L62: | 條件                                    | highlight          | remainder                    |
> L63: | --------------------------------------- | ------------------ | ---------------------------- |
> L64: | `total === 0`（無持倉族群對應產業）     | 本週主力資金       | 攤在下方光譜上               |
> L65: | `inflow === total`（全在流入側）        | 主流還沒換邊       | 錢還在你的場子裡             |
> L66: | `inflow * 2 > total`（過半流入）        | 多數持倉仍在流入側 | 但資金開始分流               |
> L67: | `inflow * 2 <= total`（半數或以下流入） | 持倉資金出現分歧   | 部分族群的錢正在離開         |
> L68: | `meta.storage.degraded === true`        | 資料源暫時卡住     | 顯示最近一次成功快取，非即時 |
> ```

但無 live sectorFlow 時，lock 又明文要求固定 mock。這一條使用「保留」而非「例如」，且位於必過契約內，因此目前是 hard rule，不是示例：

> `CHIPS-PAGE-DESIGN-LOCK.md:70-72`
>
> ```text
> L70: - **fallback（無 live sectorFlow）**：保留 mock 固定 headline「主流還沒換邊 / 錢還在你的場子裡」+ stat `4/4`（搭配 `chips-flow-source-mock`「示意資料」）。**body 例外（G6 · 2026-07-03 honesty fix）**：fallback body **不得**沿用 demo mock body（`CHIP_WEEKLY_VERDICT.body`——對真實持倉講具名 claim「你的四大持倉都流入 / 金融、航運你都沒有部位 / 輪動跟你無關」＝ P4 mock 冒充真資料，`示意資料` provenance chip 不免責可驗真假的具名判讀），必改**中性 unavailable copy**（`CHIPS_HERO_FALLBACK_BODY`「市場級資金流串接中——接通後會顯示你的持倉族群本週落在光譜哪一側。」）。只有 live `heldHero` 才用 `buildLiveHeroBody` 衍生真實持倉敘述（呼應本契約 body 定義「動態敘述用戶持倉族群的流向」）。
> L71: - **degraded（雲端/遠端 provenance 卡住）**：優先於 live `heldHero`。stat 必須隱藏或顯示 `— / —`，不得使用 live-derived optimistic copy（例如「主流還沒換邊 / 錢還在你的場子裡」）。
> L72: - 實作：`src/components/chips/ChipsPanel.jsx` `buildLiveHeroHeadline` + `buildLiveHeroBody` + `CHIPS_HERO_FALLBACK_BODY`。test：`tests/design-fidelity/chips.test.jsx`（live `inflow<total` 時 headline **必不含**「主流還沒換邊」、含分歧/分流誠實語）+ `tests/components/chips/ChipsPanel.test.jsx`（**fallback hero body 必不含**「你的四大持倉 / 金融、航運 / 你都沒有部位 / 輪動跟你無關」具名 claim、**含中性** `CHIPS_HERO_FALLBACK_BODY`——G6 F10 honesty lock）。
> ```

判讀：

- FlowSpine 的單軸、排序、正負色、斜紋、持倉點、header 與 hero 的黑底、版面、字級，是明確 hard visual rules。
- live headline/stat 必須資料驅動，是明確 honesty rule。
- fallback 的固定 headline 與 `4/4` 也是現行 hard rule；不是設計稿中的隨手示例。
- ASCII spec 中的八個 sector / 億數並未在 Contract 1 的 numbered hard rules 中逐一寫成「production 必須是這八筆」。不過 production 目前直接引用 `CHIP_FLOW`，而 component tests 又逐筆驗 fixture，因此它已成為實作與測試上的 de facto lock。

同一份 Chips lock 已經對 §2 採取「production unavailable、mock 只留 demo」的先例：

> `CHIPS-PAGE-DESIGN-LOCK.md:98-106`
>
> ```text
> L98: **Honesty tightening (dogfood P1 · 2026-06-17)**: production §2 has no live
> L99: radar producer yet. Until a replay-gated live detector is wired, `ChipsPanel`
> L100: MUST render the §2 title/lead plus `chips-radar-unavailable` no-named-stock
> L101: state with「偵測演算法回測中 / 即將推出」and MUST NOT render named mock
> L102: `CHIP_RADAR` cards such as 3324 / 1519 / 2368. The full `ChipRadarCard` mock
> L103: set remains locked for demo/design review only behind explicit `isDemo` /
> L104: design mode and carries `chips-radar-source-mock`「示意資料」. This is a
> L105: sellable-grade honesty tightening; it preserves the visual mock without
> L106: shipping fake named stock signals.
> ```

這表示「保留設計 fidelity」不必然等於「把 mock 放進 production」；§2 已證明可以把完整 mock 留在 explicit demo gate。

### 2. Design-fidelity test 現在如何鎖 mock 與 marker

預設 fetch 被刻意 hang 住時，test 直接要求 production render 固定 optimistic hero 與 `4/4`：

> `tests/design-fidelity/chips.test.jsx:185-196`
>
> ```jsx
> describe('Chips · 契約 2 §1 ink hero with 4/4 big stat', () => {
>   it('renders the ink hero with headline + stat numerator/denominator + caption', () => {
>     renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
>     const hero = screen.getByTestId('chips-ink-hero')
>     expect(within(hero).getByTestId('chips-ink-hero-headline')).toBeInTheDocument()
>     expect(within(hero).getByTestId('chips-ink-hero-stat')).toBeInTheDocument()
>     expect(hero.textContent).toContain('主流還沒換邊')
>     expect(hero.textContent).toContain('錢還在你的場子裡')
>     expect(hero.textContent).toContain('4')
>     expect(hero.textContent).toContain('/4')
>     expect(hero.textContent).toContain('持倉族群在流入側')
>   })
> ```

`sectorFlow:null` 且 storage healthy 時，test 同時要求兩個 marker 與固定 headline。以下是 assertion 原文：

> `tests/design-fidelity/chips.test.jsx:225-234`
>
> ```jsx
> const hero = screen.getByTestId('chips-ink-hero')
> expect(screen.getByTestId('chips-flow-source-mock').textContent).toBe(
>   '示意資料 · 市場級資金流串接中'
> )
> expect(within(hero).getByTestId('chips-ink-hero-source-mock').textContent).toBe(
>   '示意資料 · 市場級資金流串接中'
> )
> expect(hero.textContent).toContain('主流還沒換邊')
> expect(hero.textContent).toContain('錢還在你的場子裡')
> ```

live spine 有 rows、但 `heldHero:null` 的 mixed state，test 仍要求 hero 回到 mock 並顯示 marker：

> `tests/design-fidelity/chips.test.jsx:319-322,352-355`
>
> ```jsx
> it('marks the ink hero illustrative when the spine has live sectorFlow but heldHero is null (mixed state)', async () => {
> // a live §1 spine must NOT suppress the hero's mock disclosure when the
> // hero itself has no live verdict (heldHero null). The hero stays the mock template and MUST
> // still show 示意資料 — otherwise live-spine days could present the mock hero as real.
>
> const hero = screen.getByTestId('chips-ink-hero')
> expect(within(hero).getByTestId('chips-ink-hero-source-mock').textContent).toBe(
>   '示意資料 · 市場級資金流串接中'
> )
> ```

另外，`tests/design-fidelity/chips.test.jsx:676-685` 精確鎖
`主流還沒換邊，<br/>錢還在你的場子裡。`。若選 A，這個 assertion 不能再由預設 unavailable state 驅動，必須改成 explicit live `4/4` 或 demo case。

### 3. `ChipsPanel.jsx` 現行 render path

資料判斷與 hero fallback：

> `src/components/chips/ChipsPanel.jsx:143-168`
>
> ```jsx
> const liveSectorRows = Array.isArray(live?.sectorFlow?.rows) ? live.sectorFlow.rows : []
> const hasLiveSectorFlow = liveSectorRows.length > 0
> const heldHero = hasLiveSectorFlow ? normalizeHeldHero(live?.sectorFlow?.heldHero) : null
> const isHeroMockFallback = !isResponseDegraded && !heldHero
> const heroStatNumerator = isResponseDegraded
>   ? '—'
>   : heldHero
>     ? heldHero.inflow
>     : CHIP_WEEKLY_VERDICT.statNumerator
> const heroStatDenominator = isResponseDegraded
>   ? '—'
>   : heldHero
>     ? heldHero.total
>     : CHIP_WEEKLY_VERDICT.statDenominator
> const heroBody = isResponseDegraded
>   ? '這版先當保守參考；下次盤後更新會自動補上。'
>   : heldHero
>     ? buildLiveHeroBody(heldHero)
>     : CHIPS_HERO_FALLBACK_BODY
> const heroHeadline = isResponseDegraded
>   ? isStorageDegraded
>     ? { highlight: '資料源暫時卡住', remainder: '顯示最近一次成功快取，非即時。' }
>     : { highlight: '籌碼暫時無法更新', remainder: '保留上次成功資料，非即時。' }
>   : heldHero
>     ? buildLiveHeroHeadline(heldHero)
>     : { highlight: CHIP_WEEKLY_VERDICT.highlight, remainder: CHIP_WEEKLY_VERDICT.remainder }
> ```

`showFlowMock` 只排除 `degraded`；因此 explicit `unavailable`、loading、error 或 healthy response 的 `sectorFlow:null/rows:[]` 都會走 production mock：

> `src/components/chips/ChipsPanel.jsx:247`
>
> ```jsx
> const showFlowMock = !isResponseDegraded && !hasLiveSectorFlow
> ```

> `src/components/chips/ChipsPanel.jsx:320-359`
>
> ```jsx
> showFlowMock
>   ? h(
>       'span',
>       {
>         className: 'caps',
>         'data-testid': 'chips-flow-source-mock',
>         style: { display: 'inline-block', marginTop: 16, color: 'var(--iron)' },
>       },
>       CHIPS_FLOW_MOCK_LABEL
>     )
>   : null,
> hasLiveSectorFlow || showFlowMock
>   ? h(
>       'div',
>       { style: { marginTop: 24 } },
>       h(ChipFlowSpine, { flow: hasLiveSectorFlow ? liveSectorRows : CHIP_FLOW })
>     )
>   : h(
>       'div',
>       {
>         'data-testid': 'chips-flow-degraded',
>         className: 'chips-holdings-footnote-text',
>         style: {
>           marginTop: 24,
>           padding: '18px 0',
>           borderTop: '1px solid rgba(11,18,14,0.08)',
>           color: 'var(--iron)',
>         },
>       },
>       '資金流資料暫時無法更新；上次成功內容可用時會自動顯示。'
>     ),
> h(ChipInkHero, {
>   headlineHighlight: heroHeadline.highlight,
>   headlineRemainder: heroHeadline.remainder,
>   body: heroBody,
>   statNumerator: heroStatNumerator,
>   statDenominator: heroStatDenominator,
>   statCaption: CHIP_WEEKLY_VERDICT.statCaption,
>   sourceLabel: isHeroMockFallback ? CHIPS_FLOW_MOCK_LABEL : null,
> }),
> ```

固定 flow 資料原文：

> `src/components/chips/chipsMockData.js:21-30`
>
> ```jsx
> export const CHIP_FLOW = /** @type {const} */ ([
>   { sector: '散熱', amt: 86, held: true },
>   { sector: '重電', amt: 54, held: true },
>   { sector: '記憶體', amt: 41, held: true },
>   { sector: 'CCL / PCB', amt: 28, held: true },
>   { sector: '食品', amt: -9, held: false },
>   { sector: '光學', amt: -22, held: false },
>   { sector: '航運', amt: -38, held: false },
>   { sector: '金融', amt: -47, held: false },
> ])
> ```

固定 hero 資料原文：

> `src/components/chips/chipsMockData.js:90-100`
>
> ```jsx
> export const CHIP_WEEKLY_VERDICT = /** @type {const} */ ({
>   highlight: '主流還沒換邊',
>   remainder: '，錢還在你的場子裡。',
>   // G6 (dogfood F10): DEMO/design-reference ONLY. This body makes specific, falsifiable claims
>   // about the user's real holdings, so production fallback must NOT render it (it uses the
>   // neutral CHIPS_HERO_FALLBACK_BODY instead). Only live heldHero derives a real portfolio body.
>   body: '你的四大持倉族群本週都在資金流入側。被賣最重的金融、航運你都沒有部位——這週的輪動跟你無關。',
>   statNumerator: 4,
>   statDenominator: 4,
>   statCaption: '持倉族群在流入側',
> })
> ```

### 4. 專案既有 honesty authority

盤後 freshness 契約不是「本期沒有就畫假資料」，而是先找 verified previous snapshot，再誠實標示 provenance：

> `docs/decisions/2026-06-14-post-close-data-freshness-contract.md:14-19`
>
> ```text
> L14: - **R1 退回最新完整交易日，不抓 today-exact**：date resolver 必須 resolve 到「最新一個有完整收盤快照的交易日」。今天（Asia/Taipei）沒快照（週末/假日/盤前/cron 未跑）→ **往回走到上一個完整交易日**，不抓 today exact、不回 null。
> L15: - **R2 只給盤後完整資料，不給盤中半成品**：顯示前一個完整交易日的收盤後最正確資料；不可顯示盤中/即時/cron 跑一半的半成品。
> L16: - **R3 asOf 必填**：每頁/每區塊輸出明確 `截至 X/XX`；不同頻率的 metric（法人日/大戶週）分別標。
> L17: - **R4 空狀態僅限真正零歷史**：只有「完全沒有任何歷史快照」（新使用者）才顯示空狀態。今天/本期缺資料時**禁止**顯示空白 /「資料更新中」/「尚未產出」/「資料未齊」/ null——要退回上一個完整交易日。
> L18: - **R5 交易日曆單一權威**：交易日/假日判斷有單一可 import、跨年份的來源。不可每模組各自硬編或宣告「不偵測假日」。
> L19: - **R6 fallback 誠實標示**：退回或部分命中時，response 區分「完整快照命中 / 部分 live / 無快照」+ `isFallback`，不可把舊資料假裝成今天的新鮮資料。
> ```

Debug Protocol 把本案的 pattern 直接列為已知反模式：

> `docs/decisions/2026-06-14-debug-protocol.md:30,79-85`
>
> ```text
> L30: **多少輪 code-truth 驗證都戳不破 intent-level 的錯。唯一能戳破的是撞現實**：真資料、真裝置、真產出物、把原始症狀重現。再加一個放大器——**mock / fallback 在正式 render path 冒充真資料**（華通、§1 資金光譜都是）。
> L79: ## 6. 反模式登錄（P4 逐項掃 · 持續累加）
> L81: 1. **mock/fallback 在正式 render path 冒充真資料**（華通 CHIP_FOCUS、§1 CHIP_FLOW）。lint 規則：正式 component 不得 import 具名 demo fixture（只能走 `isDemo` prop）。
> L82: 2. **合計指標貼單一標籤**（`inst`=外資+投信+自營 卻被讀成外資）。
> L83: 3. **舊資料標成新鮮**（cache 過期卻顯示「最後更新：今天」）。
> L84: 4. **只驗 code-truth**（單元測試 mirror 我們的假設，沒撞真實輸入/裝置）。
> L85: 5. **測試只是鏡射假設**（用自己挑的 happy-path 值，沒用真實使用者輸入）。
> ```

`feedback_post_market_data_freshness` 在 tracked decision 與 `claude.md` 有 literal reference。`freshness_symptoms_are_presentation_not_collection` 這個 exact identifier 在本 branch 的 tracked files 找不到；本草案不假裝引用不存在的原文，其可驗證的同義 authority 是上述 R1/R4/R6。

## 使用者實際所見

### (a) fully live：有 sectorFlow rows，也有 heldHero

以現有 component test fixture `rows = +62 / +44 / −18 億`、`heldHero = 3/4` 為例，使用者會看到：

- 光譜：`電腦及週邊設備業 +62億`、`電子零組件業 +44億`、`金融保險業 −18億`。
- hero：`多數持倉仍在流入側，但資金開始分流。`
- body：`你的 4 個持倉族群中，有 3 個本週在上市資金流入側。橘點代表你有持倉，先看它們是否集中在軸線右邊。`
- stat/caption：`3/4`、`持倉族群在流入側`。
- 不顯示 `chips-flow-source-mock` 或 `chips-ink-hero-source-mock`。

`heldHero` 的其他 live 結果會依比例切成 `主流還沒換邊`、`多數持倉仍在流入側` 或 `持倉資金出現分歧`，不是固定 optimistic copy。

### (b) degraded / 部分

目前 §1 只看 response-level `status === 'degraded'`。單一 holding row 的 `status:'partial'` 不會單獨改變 §1；若 canonical response provenance 是 degraded：

- section badge（storage degraded 且有日期時）：例如
  `雲端暫時不可用，顯示 6/12 快取（大戶資料截至 6/5）`，title/aria-label 補充 `非即時` 與 `下次盤後更新`。
- 若 degraded response 仍帶 verified cached `sectorFlow.rows`，光譜仍顯示那些 rows 與億數，且不顯示 mock marker。
- hero：`資料源暫時卡住，顯示最近一次成功快取，非即時。`
- body：`這版先當保守參考；下次盤後更新會自動補上。`
- stat：`—/—`。
- **現行 caption 仍固定是** `持倉族群在流入側`；即使 stat 已隱藏，這句仍帶方向性，13b 應一併改成 degraded-neutral caption。
- 若 degraded response 沒有任何 cached rows，光譜位置顯示：
  `資金流資料暫時無法更新；上次成功內容可用時會自動顯示。`

若是有真實 LKG 的 `fallback`（非 degraded），應顯示 LKG rows + `截至 X/XX`；它不應被當成 design mock。

### (c) production 完全沒有 sectorFlow，也沒有 verified LKG

目前使用者會看到：

- marker 1（光譜上方）：`示意資料 · 市場級資金流串接中`。
- 八筆固定光譜：
  `散熱 +86億`、`重電 +54億`、`記憶體 +41億`、`CCL / PCB +28億`、
  `食品 −9億`、`光學 −22億`、`航運 −38億`、`金融 −47億`。
- marker 2（黑色 hero 的「本週判讀」同一列）：`示意資料 · 市場級資金流串接中`。
- hero：`主流還沒換邊，錢還在你的場子裡。`
- body：`市場級資金流串接中——接通後會顯示你的持倉族群本週落在光譜哪一側。`
- stat/caption：`4/4`、`持倉族群在流入側`。

**是否會被誤認為真實資料：有實質風險。** marker 不是缺席，但具體產業、八組億數、肯定式 headline 與 `4/4` 都是可驗真假的市場／持倉 claim；而且它們在視覺階層上遠大於 disclosure。現行 lock 自己也承認 `示意資料 provenance chip 不免責可驗真假的具名判讀`，這個推論同樣適用於 headline、stat 與 sector magnitudes。

### 375px 現況量測

2026-07-25 以 Chromium 375×900、production `provenance.status='unavailable'`、`sectorFlow:null` replay 現行頁面：

- 光譜 marker 是 11px caps、單行；實際 glyph 約 194px 寬，完整落在 viewport 內。
- hero marker 是 11px caps，在 127px 左欄折成兩行；完整落在 hero bounds 內。
- 兩個 marker 都沒有 `aria-hidden`；Playwright aria snapshot 都包含完整
  `示意資料 · 市場級資金流串接中`。
- 光譜 marker `#6B7672` 對 `#FAFAFA` 約 4.51:1；hero marker 55% 白疊在 `#0B120E` 約 6.02:1。技術上可讀。
- 同畫面 headline 是 32px，stat 是 56px。marker **沒有截字，但非常次要**；「看得到」不等於足以阻止把大 headline / `4/4` 當真。
- replay 另量到 `body.scrollWidth=407`、document client width 375；外層仍有被 root `overflow-x` 隱藏的橫向溢位。兩個 marker 的 glyph 本次都未被截，但 13b 的 375px 驗收不應只測 marker 存在。
- 現有 design-fidelity test 只驗 marker DOM text；`tests/e2e/chipsDegradedStorage.spec.mjs:111-153` 的 375px test 驗的是 degraded badge，不是 mock marker。

## 選項 A：production 禁止 design mock magnitude

### 契約

production 只有在拿到可驗證的 live 或 verified fallback / LKG rows 時，才可畫 sector、方向、bar 與億數。若完全沒有可驗證的 sectorFlow：

- 不 render `CHIP_FLOW`。
- 不 render任何具體 `±N億`、固定 sector 排名／方向。
- 不 render `主流還沒換邊`、`錢還在你的場子裡`、`4/4` 或
  `持倉族群在流入側`。
- 保留 §1 title、lead 與黑色 ink hero 外框作為 editorial anchor，改成
  full-width honest unavailable state；不得保留會暗示方向或「應有統計值」
  的內部槽位。
- unavailable 時不 render `ChipFlowSpine`，因此也不 render
  `← 資金流出 / 單位 · 億元 / 資金流入 →` header row。
- 建議光譜文案：
  `市場級資金流暫無可驗證資料；接通後會顯示本週產業流入與流出。`
- 建議 hero：
  `本週資金流暫無資料，接通後再顯示持倉族群判讀。`
- 建議 hero body：
  `目前沒有可驗證的產業資金流；不以示意數字代替。`
- hero unavailable 時移除 CTA dot、「本週判讀」、橘色 directional
  highlight、右側 stat slot 與 caption；不是顯示 `—/—`。
- `isDemo === true` 才能保留完整 `CHIP_FLOW` / `CHIP_WEEKLY_VERDICT`，並帶 marker。

### 後果

優點：

- 與 Batch 13 roadmap 的 `production unavailable不吃具體 mock magnitude`、Debug Protocol P4、§2 既有 demo gate 一致。
- provenance 的 mental model 單純：看到億數就代表有可追溯資料；沒有資料就不猜。
- 一次關閉 C-#206、G-#204、G-#235，並可順便處理 G-#33 的 `0/0`。
- marker 不再被迫承擔「替八組假數字免責」的不可能任務。

代價：

- 真正無歷史／無 LKG 時，§1 的資訊密度下降，原本 full-canvas 的 bar chart 會變成 unavailable block。
- 需要重寫 lock、fidelity test、component tests 與 visual baseline；不是只換一段 JSX。
- 若 unavailable state 只做成一行灰字，會讓頁面顯得壞掉，也會削弱 ink hero 作為視覺 anchor 的設計意圖；因此 A 必須包含完整的 unavailable design，不是刪空整段。
- 銷售／design review 想看的完整 mock 必須明確進 `isDemo`，不能再靠 production cold state 取得。

## 選項 B：保留示意版型，但強制 marker 契約

### 契約

若 production 仍要展示非資料驅動的光譜版型，至少必須同時滿足：

1. **文案不可模糊**：marker 精確寫
   `示意版型｜非市場資料｜數字與方向不代表本週行情`；
   `市場級資金流串接中` 只能當補充，不能取代「非市場資料」。
2. **位置**：marker 是每個 mock region 的第一個可見 child，位於任何 sector、bar、headline、stat 之前；flow 與 hero 各自有 disclosure，不能只放頁尾。
3. **視覺**：badge font-size ≥14px、font-weight ≥700、normal-text contrast ≥4.5:1、不用 opacity 弱化；不可只沿用 11px `.caps`。
4. **375px**：完整文字可換行但不可 ellipsis / clip；`scrollWidth <= clientWidth + 1`，文字 bounding box 必須留在 viewport 與 mock container 內。
5. **screen reader**：marker 使用 `role="note"`，有 stable `id`，且
   `aria-label` 等於完整 disclosure；mock region 以 `aria-describedby`
   指向它，aria snapshot 必須包含完整 disclosure。
6. **數字**：production mock 不得顯示可被當真的具體億數或 `4/4`。若保留數字槽，只能是 `—億` / `XX億` 與 `—/—`，且不得含任何十進位數字。
7. **方向／文案**：固定 sector 名稱、正負方向、排名以及
   `主流還沒換邊 / 錢還在你的場子裡 / 持倉族群在流入側`
   也都是 claim；必須改成 `產業 A/B`、neutral placeholder 與
   `版型示意，尚無可驗證判讀`。

### 可驗證 test 形狀

design-fidelity：

```jsx
const marker = within(mockRegion).getByRole('note')
expect(marker).toHaveTextContent('示意版型｜非市場資料｜數字與方向不代表本週行情')
expect(marker).toHaveAttribute('aria-label', '示意版型｜非市場資料｜數字與方向不代表本週行情')
expect(mockRegion.firstElementChild).toBe(marker)
expect(mockRegion).toHaveAttribute('aria-describedby', marker.id)
expect(marker.className).toContain('chips-mock-disclosure')

for (const amount of mockRegion.querySelectorAll('[data-flow-amt]')) {
  expect(amount.textContent).not.toMatch(/\d/u)
}
expect(within(hero).getByTestId('chips-ink-hero-stat')).toHaveTextContent('—/—')
expect(hero).not.toHaveTextContent('主流還沒換邊')
expect(hero).not.toHaveTextContent('錢還在你的場子裡')
expect(hero).not.toHaveTextContent('持倉族群在流入側')
```

CSS-source fidelity：

```jsx
const disclosureCss = cssRuleBody('.chips-mock-disclosure')
expect(disclosureCss).toMatch(/font-size:\s*(?:14|15|16)px/)
expect(disclosureCss).toMatch(/font-weight:\s*(?:700|800|900)/)
expect(disclosureCss).toContain('white-space: normal')
expect(disclosureCss).toContain('overflow-wrap: anywhere')
expect(disclosureCss).toContain('max-width: 100%')
```

Playwright 375px：

```js
const marker = page.getByTestId('chips-flow-source-mock')
await expect(marker).toBeVisible()
const box = await marker.evaluate((el) => {
  const rect = el.getBoundingClientRect()
  return {
    left: rect.left,
    right: rect.right,
    clientWidth: el.clientWidth,
    scrollWidth: el.scrollWidth,
  }
})
expect(box.left).toBeGreaterThanOrEqual(0)
expect(box.right).toBeLessThanOrEqual(375)
expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1)
await expect(marker).toHaveAccessibleName('示意版型｜非市場資料｜數字與方向不代表本週行情')
```

### 後果

優點：

- 保留 full-density FlowSpine 與 ink hero，在資料未接通時頁面仍接近 canonical screenshot。
- explicit demo affordance 對 design review / onboarding 較直觀。
- 若 placeholder 與 disclosure 都做到位，比現況兩個 11px marker 安全。

代價：

- production 仍展示非資料驅動的 sector、方向、相對 bar shape；即使拿掉具體數字，使用者仍可能把「散熱在右、金融在左」當成本週訊號。
- 若為了視覺 fidelity 又保留具體億數，便直接違反既有 P4 反模式；marker 只能降低風險，不能把假數字變真。
- marker contract、contrast 計算、ARIA、375px geometry 都新增維護成本。
- 為了讓 B 誠實而移除 sector／方向／數字／portfolio verdict 後，留下的其實只是 skeleton；其產品價值接近 A，卻比 A 更複雜。

## 建議 + 理由

**建議採 A-minus：A + mandatory verified-LKG resolver。觸發條件寫成
「完整 authority inventory 沒有任何 verified sectorFlow」；不能寫成
「不是本期 live 就一律 unavailable」。**

理由：

1. `CHIP_FLOW` 與固定 `4/4` 是 Debug Protocol 已點名的 production anti-pattern，不是抽象風險。
2. Chips §2 已有同頁先例：production unavailable、完整 mock 留 explicit demo。§1 採同一模型最一致。
3. marker 現況並非完全不可見；375px 也未截字。真正問題是 disclosure 無法抵銷具體億數、肯定式 headline 與巨大 `4/4` 的 truth signal。把 marker 再放大只能緩解，不能解決。
4. A 不需要破壞主要 design intent。保留 section order 與 ink hero 黑底
   外框，只把 FlowSpine、directional header、data marks、CTA highlight 與
   stat slot 換成 full-width designed unavailable copy，即可保住 editorial
   hierarchy，又不暗示方向。
5. B 若真的遵守「不能顯示像真的數字、方向與持倉判讀」，最後只剩 placeholder skeleton；此時不如直接採語意清楚、狀態較少的 A。

### 對「A」的直接反駁／限縮

我不反駁 A 的 honesty 方向；我反駁兩種過度實作：

- **不能把「無本期 live」等同「無可顯示資料」**。Freshness R1/R4 要先 walk back 到 verified previous snapshot。若 7/25 沒 live、但有 7/24 真實 rows，應顯示 7/24 + `截至 7/24` / degraded disclosure，而不是空狀態。只有 live 與 verified LKG 都沒有才 unavailable。
- **不能把 A 做成刪掉整個 §1 或一行灰字**。A 保留 section 與黑色
  hero 外框作為視覺 anchor，但 unavailable 時必須移除 FlowSpine/header、
  CTA dot/label、directional highlight 及整個 stat/caption slot；否則殼本身
  仍在暗示方向或缺了一個應存在的數值。

換言之，建議決議不是「只要 `!live` 就空」，而是：

```text
verified live rows
  → 顯示真 rows + live-derived hero
verified fallback/LKG rows
  → 顯示真歷史 rows + as-of/degraded disclosure + non-optimistic hero
沒有任何 verified rows
  → production unavailable；絕不注入 design fixture
explicit isDemo
  → 允許完整 mock + disclosure
```

## D1 定案契約：四階梯、exact predicate、R4 邊界

### 1. `isVerifiedSectorFlow` 的唯一判準

**Concede Qwen #1。** `verified` 不再是 prose judgment。code PR 必須從
`src/lib/chipsProvenance.js` export 下列 pure function，function body 是
tier 1/2 與 tier 3 的唯一 structural boundary：

```js
export function isVerifiedSectorFlow(payload) {
  const rows = payload?.rows
  const resolvedTradingDay = payload?.resolvedTradingDay

  return (
    Array.isArray(rows) && rows.length > 0 && normalizeChipsTradingDay(resolvedTradingDay) !== null
  )
}
```

輸入不是整包 response，而是 section-level normalized candidate。persisted
snapshot adapter 的 exact shape 是：

```js
{
  rows: snapshot.sectorFlow?.rows,
  resolvedTradingDay:
    snapshot.date === snapshotKeyDate ? snapshotKeyDate : null,
}
```

`resolvedTradingDay` 必須描述 **這批 rows 自己的交易日**；不得借用 request
date或另一個 holdings snapshot 的 top-level provenance date 讓 candidate
通過。`sectorFlow.asOf` 是 ISO build timestamp，不是這個欄位，也不得直接
傳給只接受 `YYYY-MM-DD` 的 `normalizeChipsTradingDay`。live build 使用
producer 的 canonical `focusDate`；inventory LKG 使用 owning object 的
`YYYY-MM-DD` key，且 key 必須與 `snapshot.date` 相等。API response 必須把
這個值帶成 section-level `sectorFlow.resolvedTradingDay`，因 sectorFlow
可能與 holdings 來自不同 snapshot。date normalization 只走 canonical
`normalizeChipsTradingDay`，不可在 caller 另寫較鬆或較嚴的 parser。

這個 pure function 的前置 source gate 是：candidate 只能由 validated API
response 或 authority snapshot adapter 產生。`CHIP_FLOW` /
`CHIP_WEEKLY_VERDICT` 不得進 production adapter；即使有人替 fixture 補一個
日期，也不能成為 candidate。source gate 由 import-boundary regression test
鎖住，structural boundary 則由上面的 pure function 鎖住。

### 2. 四階梯的 executable selection order

```text
0. isDemo === true
   → tier 4 demo；允許 fixture + disclosure，不進 production resolver。

1. current section candidate 通過 isVerifiedSectorFlow，
   candidate.resolvedTradingDay === response resolved trading day，
   且 response provenance.status === 'live'
   → tier 1 live。

2. 否則，從完整 authority inventory newest → oldest 獨立搜尋 sectorFlow；
   第一個通過 isVerifiedSectorFlow 的 candidate
   → tier 2 verified LKG。
   日期較舊、response status 是 fallback/degraded 都不會取消 verified。

3. inventory 成功讀完仍找不到任何通過 candidate
   → tier 3 unavailable，reason='no-verified-sector-history'。

4. inventory/read/validation error 且 server/client 也沒有已驗證 cached candidate
   → UI 仍不得注入 mock，顯示 unavailable presentation，
     但 reason='history-read-error'、historyStatus='unknown'；
     文案是「暫時無法讀取」，不可宣稱「完全沒有歷史」。
```

sectorFlow resolver 必須與 holdings snapshot walkback **分離**。不能因本日
holdings snapshot 存在但 `sectorFlow:null` 就停止，也不能用含 requested
date 的 client query key 把前一交易日 LKG 隔離。這是 A-minus 能把實測
producer failure 從 unavailable 轉成 tier 2 的 blocking condition。

### 3. 六種中間態的 unit-test 歸屬

下表除特別註明外，假設 candidate date 是本次 resolved trading day、
response provenance 是 `live`。tier 不是靠 sector 數、數值正負或 coverage
猜測，而是固定呼叫上面的 predicate。

| 中間態                                         | predicate | 階梯                | 必鎖行為                                                                                                                                                    |
| ---------------------------------------------- | --------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 只有 2 個 sector                               | `true`    | tier 1 live         | 數量少代表 partial coverage，不代表 fixture；顯示 2 rows + coverage disclosure。                                                                            |
| rows 全是 `0 億`                               | `true`    | tier 1 live         | `0` 是量測值，不是缺資料；不得把 `0` / `-0` 畫成流入或流出，也不得用 directional hero。                                                                     |
| `asOf` / owning `resolvedTradingDay` 早 3 個月 | `true`    | tier 2 verified LKG | freshness 不等於 authenticity；以 owning snapshot day 通過 predicate並清楚顯示截至日期。沒有任意 age cutoff；retention 影響「找不找得到」，不改 predicate。 |
| 部分 sector 的值是 `null`                      | `true`    | tier 1 live         | 有 rows 且日期合法即通過；null row/value 保持 unknown 或不畫，coverage 標 partial，絕不 coercion 成 `0`。                                                   |
| LKG 來自另一個 portfolio                       | `true`    | tier 2 verified LKG | market rows 可重用；必須移除舊 `held` / `heldHero`，以本次 holdings 重算。不能重算時只顯示 market rows，不顯示 held dot/stat/claim。                        |
| LKG 自身 provenance 是 `degraded`              | `true`    | tier 2 verified LKG | degraded 描述來源路徑/freshness，不等於 fabricated；顯示 degraded + as-of disclosure，hero 不做 optimistic directional claim。                              |

每列都要有正向 unit test；另加 `rows:null`、`rows:[]`、invalid/missing
`resolvedTradingDay` 三組反向 test，全部必須回 `false` 並進 tier 3
resolver path。

### 4. tier 3 不違反 freshness R4

**Concede Qwen #2 的論證缺口，但結論是「契約補齊後不衝突」。**

`docs/decisions/2026-06-14-post-close-data-freshness-contract.md:17` 的 R4
禁止的是：**資料集已有 verified 歷史，卻因今天／本期缺資料而顯示空白、
null、資料更新中，沒有退回上一交易日。**

本決策的 dataset scope 是 Chips §1 sectorFlow，不是「只要任何 holdings
snapshot 存在就算 sectorFlow 有歷史」：

- 任一 authority snapshot 有通過 predicate 的 sectorFlow → 必走 tier 2，
  不得 tier 3。
- 完整 inventory 讀完仍是零個 verified sectorFlow candidate → §1 真的沒有
  可顯示的市場資料；即使同一 snapshot 另有 holdings，也不是 sectorFlow
  歷史。
- storage/read error 不能證明零歷史，所以不得用 no-history copy；走
  `history-read-error`。

tier 3 也不是「空白」。使用者必須看到 §1 title/lead、`role="status"` 的
unavailable reason、最後嘗試時間（若有）與黑色 hero 外框內的 full-width
中性說明；不得看到 spinner 永久停住、空 DOM、`null`、FlowSpine/header、
ghost bars、方向色彩或 stat slot。

### 5. degraded-LKG 的明確答案

**Concede Qwen #4：舊草案沒回答。答案是「算 verified，落 tier 2」**，
前提仍是 source gate 合法且 exact predicate 回 `true`。理由：

- `degraded` 是取得路徑／storage／freshness provenance，不是
  `rows` 是 fixture 的宣告。
- 否定一批有真實 rows + trading day 的 degraded snapshot，會把可追溯
  歷史錯降為 tier 3，反而違反 R4。
- tier 2 的代價由 UI disclosure 承擔：顯示 as-of + degraded，不顯示
  optimistic headline/stat；不能用降級狀態替 mock 洗成 verified。

## 若選 A 的 lock + test 改動清單

### 1. Design lock 建議確切文字

將 Contract 2 標題從：

```text
契約 2 · §1 Ink hero with 4/4 big stat
```

改為：

```text
契約 2 · §1 Ink hero with provenance-gated held-sector stat
```

將 Contract 1 rule 7 改為：

```text
7. **Header row — but only when verified rows exist** —
   `ChipFlowSpine` 實際 render 至少一筆通過 provenance gate 的 row 時，
   顯示 `← 資金流出` / `單位 · 億元` / `資金流入 →`。
   production unavailable MUST NOT render `ChipFlowSpine` 或這個 header row；
   header 的文字、位置與 cta/iron 色彩都屬 directional claim。
```

並在 hard rules 後新增：

```text
8. **Production provenance gate** — `isDemo !== true` 時，
   `ChipFlowSpine` 只能接收有可驗證 provenance/as-of 的
   `sectorFlow.rows`。若 live 與 verified fallback/LKG rows 都不存在，
   MUST render `[data-testid="chips-flow-unavailable"]`，MUST NOT
   將 `CHIP_FLOW` 傳入 production `ChipFlowSpine`，且 DOM MUST NOT
   含任何具體 sector mock、`[data-flow-amt]` 或 `±N億`。
9. **Demo exception** — 完整 `CHIP_FLOW` 只允許在 explicit
   `isDemo === true` / design review mode，並顯示
   `[data-testid="chips-flow-source-mock"]`「示意資料」。
```

將現行 Contract 2 fallback / degraded bullets（原 L70-L71）替換為：

```text
- **production unavailable（沒有任何 verified sectorFlow rows）**：
  保留 §1 section order 與 ink hero 黑色外框，但不得 render
  `ChipFlowSpine` 及其 `← 資金流出 / 單位 · 億元 / 資金流入 →` header、
  `CHIP_FLOW`、具體 `±N億`、固定 sector 排名/方向、
  「主流還沒換邊 / 錢還在你的場子裡」、`4/4` 或
  「持倉族群在流入側」。Flow 區顯示
  `[data-testid="chips-flow-unavailable"]`
  「市場級資金流暫無可驗證資料；接通後會顯示本週產業流入與流出。」
  Hero 顯示「本週資金流暫無資料，接通後再顯示持倉族群判讀。」，
  body 顯示「目前沒有可驗證的產業資金流；不以示意數字代替。」，
  並改成 full-width 單欄。MUST remove CTA dot、「本週判讀」、
  橘色 directional highlight、右側 stat slot 與 caption；
  不得用 `—/—` 留下「此處應有方向統計」的暗示。
- **verified fallback/LKG**：可顯示真實歷史 rows，但必須顯示
  `截至 X/XX` 與 fallback/degraded provenance；不得改用 design fixture。
  market rows 來自另一 portfolio 時，held dot / `heldHero` 必須以本次
  holdings 重算，不能重算就移除 portfolio overlay。
- **degraded**：若 response 帶 verified cached rows，可顯示 rows；
  headline 必須是 degraded-neutral copy，移除 stat/caption slot，
  不得顯示「持倉族群在流入側」。若沒有 verified rows，
  使用 production unavailable state。
- **live rows + `heldHero == null`**：保留真實 spine，但 hero 使用
  neutral unavailable copy，移除 stat/caption slot；不得退回 mock
  headline/stat。
- **live `heldHero.total === 0`**：保留真實 spine與
  「本週主力資金 / 攤在下方光譜上」headline；移除 stat/caption
  slot，以 body 顯示「無可計算的持倉族群」，不得 render `0/0`。
- **demo**：只有 explicit `isDemo === true` 可保留固定 mock
  headline/stat/flow，並帶「示意資料」marker。
```

Contract 2 右欄 stat spec 改為：

```text
- verified live `heldHero.total > 0`：`{inflow}/{total}` +
  「持倉族群在流入側」
- tier 2 verified LKG / degraded / tier 3 unavailable /
  `heldHero == null` / `heldHero.total === 0`：右欄 stat/caption slot
  不 render；hero 改為 state-specific full-width 或 neutral layout。
- explicit demo：可保留 locked `4/4`，但必須帶「示意資料」。
```

### 2. `tests/design-fidelity/chips.test.jsx` 建議確切 assertions

將 L185-L195 的預設 hanging-fetch `4/4` test 替換成 explicit unavailable response：

```jsx
it('production unavailable renders no mock magnitude or portfolio verdict', async () => {
  fetchSpy.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      holdings: [],
      sectorFlow: null,
      focusSeries: null,
      provenance: {
        status: 'unavailable',
        portfolioId: 'me',
        resolvedTradingDay: null,
        version: 'unavailable-test',
        coverage: { requested: 1, resolved: 0, unavailable: 1 },
      },
      meta: { storage: { degraded: false } },
    }),
    text: async () => '',
  })

  renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

  expect(await screen.findByTestId('chips-flow-unavailable')).toHaveTextContent(
    '市場級資金流暫無可驗證資料；接通後會顯示本週產業流入與流出。'
  )
  expect(screen.queryByTestId('chips-flow-spine')).toBeNull()
  expect(screen.queryByText('← 資金流出')).toBeNull()
  expect(screen.queryByText('單位 · 億元')).toBeNull()
  expect(screen.queryByText('資金流入 →')).toBeNull()
  expect(document.querySelectorAll('[data-flow-amt]')).toHaveLength(0)
  expect(screen.queryByTestId('chips-flow-source-mock')).toBeNull()
  expect(screen.queryByTestId('chips-ink-hero-source-mock')).toBeNull()

  const hero = screen.getByTestId('chips-ink-hero')
  expect(hero).toHaveTextContent('本週資金流暫無資料，接通後再顯示持倉族群判讀。')
  expect(hero).not.toHaveTextContent('主流還沒換邊')
  expect(hero).not.toHaveTextContent('錢還在你的場子裡')
  expect(hero).not.toHaveTextContent('持倉族群在流入側')
  expect(hero).not.toHaveTextContent('本週判讀')
  expect(within(hero).queryByTestId('chips-ink-hero-stat')).toBeNull()
  expect(within(hero).queryByTestId('chips-ink-hero-stat-caption')).toBeNull()
})
```

新增 demo-only preservation test：

```jsx
it('explicit demo mode preserves the locked mock design with disclosure', () => {
  renderDemoChipsPanel()
  expect(screen.getByTestId('chips-flow-source-mock')).toHaveTextContent('示意資料')
  expect(screen.getByTestId('chips-flow-spine')).toBeInTheDocument()
  expect(document.querySelectorAll('[data-flow-amt]').length).toBeGreaterThan(0)
  expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('4/4')
})
```

將 mixed state test（現 L319-L355）改為：

```jsx
expect(screen.getByTestId('chips-flow-spine')).toHaveTextContent('電腦及週邊設備業')
expect(screen.queryByTestId('chips-flow-source-mock')).toBeNull()
expect(screen.queryByTestId('chips-ink-hero-source-mock')).toBeNull()
expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
expect(screen.getByTestId('chips-ink-hero-headline')).toHaveTextContent('持倉族群判讀暫無資料')
```

新增 `total=0` tooth：

```jsx
expect(screen.queryByTestId('chips-ink-hero-stat')).toBeNull()
expect(screen.queryByText('0/0')).toBeNull()
expect(screen.getByTestId('chips-ink-hero')).toHaveTextContent('無可計算的持倉族群')
```

將 exact optimistic headline test（現 L676-L685）改成 explicit live
`heldHero:{inflow:4,total:4}`；仍可鎖逗號與 `<br>`，但不得再用 unavailable/default render 證明。

### 3. 不能漏改的非-fidelity tests

雖然本決策 gate 指向 design-fidelity，選 A 後下列 component assertions 也會依舊把 code 拉回 mock，必須同 PR 更新：

- `src/lib/chipsProvenance.js`：新增 exact
  `isVerifiedSectorFlow(payload)` unit tests，覆蓋本文件六種中間態與
  `null` / empty rows / invalid date 反向案例；adapter 另鎖
  snapshot key/date match 才產生 `resolvedTradingDay`、key/date mismatch
  必須 reject，ISO `sectorFlow.asOf` timestamp 不得被誤當 trading day。
- `api/chips-overview.js`：新增 section-level inventory walkback tests：
  本日 holdings snapshot 有效但 `sectorFlow:null` 時仍繼續找前一個
  verified sectorFlow；連續 5 個失敗日仍取最近 verified candidate；
  read-error 不得誤報 no-history。
- `src/hooks/api/useChipsOverview.js`：證明 requested-date query key 不會
  阻止 server-resolved sectorFlow LKG；跨 portfolio cache 不可沿用舊
  `held` / `heldHero`。
- `tests/components/chips/ChipsPanel.test.jsx:96-115`：目前逐筆要求 no-live 時 render mock flow。
- `tests/components/chips/ChipsPanel.test.jsx:775-801`：目前要求
  `sectorFlow:null/rows:[]` 顯示 marker、mock sectors 與 `4/4`。
- `tests/components/chips/ChipsPanel.test.jsx:1385-1389`：目前要求 production §1 fallback marker。
- loading / rejected fetch / explicit `provenance.status='unavailable'` 都要新增「無 mock magnitude」teeth，避免只修 resolved-null case。
- 375px Playwright 要同時驗 unavailable copy 不截字、page 無新增 horizontal overflow、screen reader 可讀；不能只驗 jsdom。

### 4. `CHIP_FLOW` import 是 blocking P4 action

**Concede Qwen #7。**
`docs/decisions/2026-06-14-debug-protocol.md:79-85` 的 P4 已明列
production component import named demo fixture 是違規；
`src/components/chips/ChipsPanel.jsx:10` 現行直接 import `CHIP_FLOW`。
這不是 follow-up，而是 code PR merge blocker：

1. `ChipsPanel.jsx` 不得 import 或 reference `CHIP_FLOW`；production
   render tree 的任何 module 也不得把它當 fallback 傳入。
2. 完整 fixture 移到 explicit demo-only adapter/component；
   `isDemo === true` 才 dynamic/import 或注入。
3. `isDemo !== true` 的 loading、rejected fetch、`sectorFlow:null`、
   `rows:[]`、invalid date、history read error 與 no-history DOM：
   - 不含 `chips-flow-spine`、directional header、`[data-flow-amt]`；
   - 不含 fixture 的八個 sector/億數、`4/4`、mock marker；
   - 不含 `CHIP_WEEKLY_VERDICT` 的 fixed headline/body/stat。
4. architecture regression test 必須 fail closed：formal production
   component 若再 import named fixture，test 直接失敗。
5. merge 前的 mechanical acceptance：

```bash
! rg -n '\bCHIP_FLOW\b' src/components/chips/ChipsPanel.jsx
! rg -n 'CHIP_FLOW.*fallback|fallback.*CHIP_FLOW' src
```

第二條是輔助 guard，不能取代 AST/import-boundary test。

### 5. Design artifact / baseline

- 先在 Lock PR 更新 `CHIPS-PAGE-DESIGN-LOCK.md`；該 PR 不改 production
  JSX，也不先落會要求舊 JSX 通過新契約的 executable assertions，避免刻意
  製造一個必紅的 main。
- 若 canonical screenshot / `.tmp/chips-design-v2/untitled/project/v2/chips.jsx` 仍被當 authority，需明確註記：
  canonical mock 僅適用 demo/design mode，production unavailable 是 honesty override。
- Code PR 在已包含 Lock SHA 的 base 上，同步更新 fidelity/component/E2E
  assertions、production code 與 visual snapshots；保留 live、degraded、
  unavailable、demo 四張，不用一張 mock screenshot 同時代表四種
  provenance。

### 6. Blocking merge-order gate

**Concede Qwen #6。** 順序不是「建議先改 lock」，而是 repository gate：

1. 本決策取得 Qwen 複簽。
2. **Lock PR** 只更新 canonical `CHIPS-PAGE-DESIGN-LOCK.md` 與必要的
   design-authority annotation；不改 production JSX，不先加入會讓現行
   production 必紅的 executable test。Lock PR 必須先通過並 merge。
3. 記錄 lock merge commit 為 `<LOCK_SHA>`。
4. **Code PR 不得在第 2 步前 merge**。若已先開，只能保持 blocked；
   lock merge 後 rebase/update base，在同一個 Code PR 讓 production
   implementation、fidelity/component/E2E tests 與 visual baselines 一起
   符合已 merge 的 lock，並在 PR checklist 記錄：

```bash
git merge-base --is-ancestor <LOCK_SHA> HEAD
```

command exit 0、base branch 已包含 `<LOCK_SHA>`、code PR tests 讀到新 lock
contract，三者缺一即禁止 merge。不得把 lock 與 production JSX 混在同一個
PR 以規避順序 gate。

## D1 七點裁決

| #   | Codex 裁決                                         | 定案內容                                                                                                                                 |
| --- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **concede**                                        | export exact `isVerifiedSectorFlow`；六種中間態與反向 cases 已固定。                                                                     |
| 2   | **concede 論證缺口；不接受「tier 3 必然違反 R4」** | verified 歷史必走 tier 2；只有 section-level 零 verified history 才 tier 3，read-error 另標 unknown；UI 是 designed status，不是 blank。 |
| 3   | **concede 實證缺口與 reliability 風險**            | VM 實測 `20/30` 成功；近期 producer 每週失敗約 2～3 天。完成獨立 LKG 後相同序列 tier 3 為 `0/30`；未完成不得 ship A。                    |
| 4   | **concede**                                        | degraded-LKG 通過 source gate + predicate 就算 verified，落 tier 2；degraded disclosure 必顯示。                                         |
| 5   | **concede**                                        | rule 7 加 only-when-verified-rows；unavailable 移除 FlowSpine/header、CTA directional shell 與整個 stat/caption slot。                   |
| 6   | **concede**                                        | docs/design-authority Lock PR 必須先 merge；code + executable tests PR 以 `<LOCK_SHA>` ancestor check blocking。                         |
| 7   | **concede**                                        | 移除 `ChipsPanel.jsx:10` 的 `CHIP_FLOW` import 是 code merge blocker，另加 import-boundary regression test。                             |

## D1 後是否仍有 blocking 未解問題

**沒有。** 定案候選是 A-minus：

- production：live → verified LKG → designed unavailable；
- explicit `isDemo`：mock；
- unavailable 不保留 FlowSpine/directional header/stat placeholder；
- degraded verified rows 算 tier 2；
- lock merge 先於 code merge；
- code ship 前必須以實測序列證明 independent LKG selection，使本窗
  `tier3=0/30`。

能定案的下一個 implementation test 也固定如下：把本文件的 30-day
`rows/null` manifest 餵給 production resolver（保留 20-calendar-day
retention semantics），逐日斷言 `tier1=20 / tier2=10 / tier3=0`；另以
empty full inventory 斷言 tier 3 no-history、inventory read error 斷言
history unknown。再把 tier 3 response 送進 desktop + 375px component/E2E，
斷言無 FlowSpine/header/stat/mock claim。任何一項不符，A-minus 不得 ship。

Exact copy 若日後要改，lock、fidelity、accessibility assertions 必須在同一
Lock PR 同步更新；不能藉 copy review 重開已定案的 provenance、方向或
merge-order 契約。

---

## 三方簽字紀錄（2026-07-25）

- **Codex**（提案 + D1 對決輪）：主張 A + 四階梯；D1 對 Qwen 7 點全數 concede，並唯讀進 VM 取得 30 個排程交易日的真實 manifest 作為定案證據。
- **Qwen**（D1 拒簽 → D2 簽字）：D1 以 7 點保留拒簽，核心是「決策假設 unavailable 是罕見例外，但沒有 producer 成功率證據」。D2 驗算後簽字，原文：

  > 我同意 A-minus 定案（含 blocking acceptance：獨立 verified-LKG resolver 先做、tier3=0/30 replay 驗證、CHIP_FLOW 零 reference、lock 先 merge）。

- **Claude**（arbiter）：採納 A-minus。記錄仲裁理由——原本傾向直接以 arbiter 身分拍板 Codex 的 A，Qwen 拒簽逼出的 VM 實證顯示，若只移除 mock 而不先做獨立 LKG resolver，使用者近期每週會有 2～3 天看到空狀態。那不是誠實，是把 producer 的不可靠轉嫁成產品退化。因此定案把「獨立 verified-LKG resolver 先完成、replay 必須得到 tier3=0/30」列為 blocking acceptance，而非事後最佳化。

**這份決策證明了 protocol 的價值**：單一 agent（含 arbiter）的直覺方向正確，但代價估算錯誤；拒簽 + 對決輪 + environment-faithful 證據才把它修正成可交付的版本。

## #1296 Round 2 補充 · sector attempt、own-date 與 retained authority

**日期**：2026-10-10(Sat)。**狀態**：PR-L（LOCK 先行）。Codex Round 2 明文 SIGN
S1–S3 收斂與本 diff；Claude（P1 主責）Round 2 對本 diff 複驗後明文 SIGN（原文在本機
`.tmp/p1-1296/discussion.md`）。PR-W／PR-R／PR-U 尚未施工，本節不宣稱它們已完成。
本節收斂 D1 的「完整 inventory／沒有任意 age cutoff」讀取範圍與同日重跑
語意；歷史討論保留，讀取範圍以本節為準。

### 1. 三種事實不混用

- market rows 與 `sectorFlow.provenance.buildResult` 是同一建置的原子 pair。
  新 verified build 同次 CAS 提交 rows/buildResult 與 sibling `sectorFlowSource`。
  failed／empty／skipped 只更新 sibling latest attempt，保留既有 pair。
  core full replace 的專用保留路徑在每次 CAS retry 重讀同 key 最新 pair，
  不搬前一日 sector 到本日，不改 generic store 的全替換契約。
- persisted `status:'unknown', isPartial:null, failedStage:null` 只表示已驗證
  新 build 的窗口完整度未知；與 rows/buildResult 原子綁定，不是 attempt failure。
  age tier 不因它降級，既有 coverage note 顯示「本期資料完整度未確認」。
- reader 發現 latest attempt 壞／缺／讀取障礙時，回
  `latestAttempt:null, latestAttemptStatus:'unknown'` 與安全 diagnostic；
  不造 persisted attempt。Legacy 缺 metadata 不補成功 lineage。
  可用舊 pair 遇 failed／empty／skipped／unconfirmed latest update 是 tier 2
  degraded；即使同日也不得聲稱本次成功或「停在前一交易日」。
- `candidateSource` 只描述所選 rows 的 source；`latestAttempt` 描述 request
  所屬 snapshot day 的更新，不得拿失敗 B 充成功 A 的 build lineage。
  overlay 子結果固定 `{status, unresolvedCodes, mappingSource, errors}`；
  portfolio mapping 錯不降低 verified market tier，不補造 held／heldHero 的零。
- sector-only failure／outcome persistence error 不改 core marker policy。
  store 不可寫時不能保證 durable failure；core hard throw 前未跑 sector 時，
  不造 sector 失敗 snapshot。以上 writer/reader 行為由 PR-W/R 實作驗收。

### 2. LOCK-first disclosure

本次固定文案、selector、own-date 與 375px 幾何驗收的唯一 UI authority 是
`CHIPS-PAGE-DESIGN-LOCK.md` 契約 1 的「#1296 · attempt / data / overlay disclosure」。
`chips-flow-attempt-note`、既有 LKG note 與 coverage note 並存；attempt/build
時間只留 API metadata，不新增 `chips-flow-attempt-time`。sector/core 各標
自己的日期，不取代 TDCC 週日期。tier 3 的 verified-history-zero 與 read-unknown
使用不同文案；unknown 不暗示從未接通。PR-L 不修改 component／fidelity tests；
PR-U 另驗真 App 自然入口 375px／1280px，不能以本次 lock gate 冒充 UI 驗收。

### 3. 保留期是 authority inventory 邊界，不是額外 age cutoff

- 保留期＝authority inventory 邊界，不是 age cutoff。延續既有 resolver
  `retentionDays`／`CHIPS_BASELINE_CALENDAR_DAYS`：以 requested trading day
  為含首尾的 N 個 calendar dates，候選範圍為
  `[requestedDay - (N - 1) calendar days, requestedDay]`。
  不另立獨立數字或因資料舊而改 `isVerifiedSectorFlow` predicate。
- 「完整 inventory」指完整列舉上述範圍內可讀 authority 的候選，再
  newest → oldest 搜尋第一個 verified sector；本日 core 存在不能終止搜尋。
  範圍外 blob 即使物理仍存在，也不屬本次 request 的可選 inventory。
  正常候選讀取受 N 個不同日期限制；沒有因 age 再提前停止的第二道門檻。
- 共用常數不等於 prune 已證明同一集合。resolver 以 requested day 為錨，
  `pruneOldChipsSnapshots` 以 `options.now`／wall clock 的毫秒 cutoff 為錨，
  `< cutoff` 才刪；backfill、午夜及執行時刻可有邊界差異。
  本節明確採 request-relative reader 邊界，不變更 prune 的 clock 或算法，
  也不宣稱界外物件只可能是 prune failure。PR-R 保留過濾並清楚註明此界線。
- 無候選只能確認本次 retained authority 範圍內無 verified history，不能
  擴大成全部歷史從未存在。inventory/read error／未完成掃描一律 unknown；
  若另有 verified pair，可保留降級資料，不能把未知當成 zero history。
- Round 1 PR-R 的「超 20 日仍可找」oracle 與「恢復 20dayfilter」mutation
  撤回；改驗範圍首日可選、前一日排除、future 排除、界內 newest-first、
  list/read error 不假零與 core/sector 獨立選取。這是 Round 2 的替代測試計畫，
  本次沒有跑 PR-R runtime tests。

### 4. 獨立後續與停點

calendar `computeTrailingWeekdayDates` 與 LOCK 的單一交易日 calendar、coverage
selector／reason copy 的既有落差由 Claude（P1 主責）承接 triage；本次只交
issue 草稿，不開 issue，不混入 #1296 F6。落地順序仍為 PR-L → PR-W → PR-R
→ PR-U，各階段有自己的 oracle／非實作方 mutation／必要 browser acceptance。
本次 SIGN 限 Codex 設計收斂與可複驗 PR-L 候選；commit／push／merge 與候選
跨模型複驗尚未完成，不以同模型 Pi 當跨模型簽字。
