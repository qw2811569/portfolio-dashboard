// @vitest-environment jsdom
/**
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/TRADE-PAGE-DESIGN-LOCK.md
 * PR2 implements contract 2; PR3 form/source fields are not asserted here.
 * Contracts 1 and 4 are LOCK-first (#1170): the anchors at the bottom read the LOCK text itself,
 * so deleting or rewording a clause turns red. They do not prove any screen matches it (PR3a).
 */
import React, { useState } from 'react'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, cleanup } from '@testing-library/react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import { ManualUpdateForms } from '../../src/components/trade/TradePanel.jsx'
import { targetReportSource } from '../../src/lib/targetEligibility.js'
afterEach(cleanup)
function Harness({ upsert }) {
  const [tpCode, setTpCode] = useState('SYNTH')
  const [tpFirm, setTpFirm] = useState('Firm A')
  const [tpVal, setTpVal] = useState('120')
  const [fundamentalDraft, setFundamentalDraft] = useState({
    code: '',
    revenueMonth: '',
    revenueYoY: '',
    revenueMoM: '',
    quarter: '',
    eps: '',
    grossMargin: '',
    roe: '',
    source: '',
    note: '',
  })
  return (
    <ManualUpdateForms
      {...{
        tpCode,
        setTpCode,
        tpFirm,
        setTpFirm,
        tpVal,
        setTpVal,
        fundamentalDraft,
        setFundamentalDraft,
      }}
      upsertTargetReport={upsert}
      upsertFundamentalsEntry={() => false}
      createDefaultFundamentalDraft={() => ({})}
      toSlashDate={() => '2026/10/11'}
    />
  )
}
describe('TRADE LOCK contract 2: real form only clears after matching local readback', () => {
  it.each(['conflict', 'invalid'])(
    'keeps input and exposes %s without treating an object as true',
    (status) => {
      render(
        <Harness upsert={() => ({ status, committedCount: 0, persistenceStatus: 'pending' })} />
      )
      fireEvent.click(screen.getByText('新增 / 更新目標價'))
      expect(screen.getByDisplayValue('SYNTH')).toBeTruthy()
      expect(screen.getByTestId('manual-target-report-result').textContent).toContain(
        status === 'conflict' ? '同日報告數值衝突，待釐清' : '未提交'
      )
    }
  )
  it.each(['saved', 'unchanged'])(
    'holds %s pending; clears only matching receipt after readback',
    async (status) => {
      let resolve
      const persistence = new Promise((r) => {
        resolve = r
      })
      const upsert = vi.fn(() => ({
        status,
        transactionId: 'fixture-tx',
        persistedCount: 0,
        persistenceStatus: 'pending',
        persistence,
      }))
      render(<Harness upsert={upsert} />)
      fireEvent.click(screen.getByText('新增 / 更新目標價'))
      expect(upsert.mock.calls[0][0].date).toBeNull()
      expect(screen.getByDisplayValue('120')).toBeTruthy()
      expect(screen.getByTestId('manual-target-report-result').textContent).toBe(
        '已提交，保存待確認'
      )
      await act(async () =>
        resolve({
          status,
          transactionId: 'fixture-tx',
          persistedCount: 1,
          persistenceStatus: 'saved',
        })
      )
      expect(screen.queryByDisplayValue('SYNTH')).toBeNull()
      expect(screen.getByTestId('manual-target-report-result').textContent).toBe(
        status === 'unchanged' ? '資料相同，未新增' : '已保存為參考，未納入券商資料'
      )
    }
  )
  it('failed, mismatched and superseded receipts keep input', async () => {
    render(
      <Harness
        upsert={() => ({
          status: 'saved',
          transactionId: 'a',
          persistence: Promise.resolve({
            status: 'saved',
            transactionId: 'b',
            persistenceStatus: 'saved',
            persistedCount: 1,
          }),
        })}
      />
    )
    await act(async () => fireEvent.click(screen.getByText('新增 / 更新目標價')))
    expect(screen.getByDisplayValue('SYNTH')).toBeTruthy()
  })
  it('an edit A -> B -> A while pending invalidates the clear token', async () => {
    let resolve
    render(
      <Harness
        upsert={() => ({
          status: 'saved',
          transactionId: 'a',
          persistence: new Promise((r) => {
            resolve = r
          }),
        })}
      />
    )
    fireEvent.click(screen.getByText('新增 / 更新目標價'))
    fireEvent.change(screen.getByDisplayValue('120'), { target: { value: '140' } })
    fireEvent.change(screen.getByDisplayValue('140'), { target: { value: '120' } })
    await act(async () =>
      resolve({
        status: 'saved',
        transactionId: 'a',
        persistenceStatus: 'saved',
        persistedCount: 1,
      })
    )
    expect(screen.getByDisplayValue('SYNTH')).toBeTruthy()
    expect(screen.getByDisplayValue('120')).toBeTruthy()
  })
  it('readback failure preserves retry input and says save incomplete', async () => {
    render(
      <Harness
        upsert={() => ({
          status: 'saved',
          transactionId: 'a',
          persistence: Promise.resolve({
            status: 'saved',
            transactionId: 'a',
            persistedCount: 0,
            persistenceStatus: 'failed',
          }),
        })}
      />
    )
    await act(async () => fireEvent.click(screen.getByText('新增 / 更新目標價')))
    expect(screen.getByDisplayValue('SYNTH')).toBeTruthy()
    expect(screen.getByTestId('manual-target-report-result').textContent).toBe('保存未完成，請重試')
  })
})

it('an edit while pending retains new input and still exposes the previous save failure', async () => {
  let resolve
  render(
    <Harness
      upsert={() => ({
        status: 'saved',
        transactionId: 'a',
        persistence: new Promise((r) => {
          resolve = r
        }),
      })}
    />
  )
  fireEvent.click(screen.getByText('新增 / 更新目標價'))
  fireEvent.change(screen.getByDisplayValue('120'), { target: { value: '140' } })
  await act(async () =>
    resolve({ status: 'saved', transactionId: 'a', persistenceStatus: 'failed', persistedCount: 0 })
  )
  expect(screen.getByDisplayValue('140')).toBeTruthy()
  expect(screen.getByDisplayValue('SYNTH')).toBeTruthy()
  expect(screen.getByTestId('manual-target-report-result').textContent).toBe(
    '前次提交：保存未完成，請重試'
  )
})

it('a newer invalid request keeps its result when the older saved receipt arrives', async () => {
  let resolve
  const upsert = vi
    .fn()
    .mockImplementationOnce(() => ({
      status: 'saved',
      transactionId: 'old',
      persistence: new Promise((r) => {
        resolve = r
      }),
    }))
    .mockReturnValueOnce({ status: 'invalid', committedCount: 0 })
  render(<Harness upsert={upsert} />)
  fireEvent.click(screen.getByText('新增 / 更新目標價'))
  fireEvent.change(screen.getByDisplayValue('120'), { target: { value: '-1' } })
  fireEvent.click(screen.getByText('新增 / 更新目標價'))
  expect(upsert).toHaveBeenCalledTimes(1)
  expect(screen.getByTestId('manual-target-report-result').textContent).toBe('目標資料無效，未提交')
  await act(async () =>
    resolve({
      status: 'saved',
      transactionId: 'old',
      persistenceStatus: 'saved',
      persistedCount: 1,
    })
  )
  expect(screen.getByTestId('manual-target-report-result').textContent).toBe('目標資料無效，未提交')
  expect(screen.getByDisplayValue('SYNTH')).toBeTruthy()
  expect(screen.getByDisplayValue('-1')).toBeTruthy()
})

const TRADE_LOCK_PATH =
  'docs/design-handoff/2026-06-09設計交接檔/project/v2/TRADE-PAGE-DESIGN-LOCK.md'
// Whole-document seal: an exception sentence inserted anywhere changes it even when every anchor
// below still matches. Updating it is an explicit review event, not a semantic judgement (same
// known gap as check-chips-lock-anchor L1). Normalized: NFKC, LF, per-line trim, blank lines out.
// 2026-10-15(Thu) #1170 LOCK FIX1 (Codex R1 F1) sealed this value; resealed after public-repo persona B pseudonymization,
// PD-77 aggregate-only contract 5 (F2 M4 + C-fix-1: blocked batch total prints —), PD-93 contract 6 (A3 buy fee note), and PD-107 contract 6 (buy fee/tax summary sub note).
const TRADE_LOCK_SHA256 = 'a02989098a3335224711c57df609510294f1aaeaed2f0e57d32501eee5e4deb2'
const collapse = (text) => text.replace(/\s+/gu, ' ').trim()
const tradeLock = readFileSync(resolve(process.cwd(), TRADE_LOCK_PATH), 'utf8')
const normalizedTradeLock = tradeLock
  .normalize('NFKC')
  .replace(/\r\n?/gu, '\n')
  .split('\n')
  .map((line) => line.trim().replace(/\s+/gu, ' '))
  .filter(Boolean)
  .join('\n')

// Each literal is copied from the reviewed LOCK. Ids name the clause, not the line.
const TRADE_LOCK_CLAUSES = [
  ['authority-owner-ruling', '「有日期＋附報告來源才進券商共識與距離%；留空照存、可見、不算入。」'],
  [
    'authority-not-owner',
    '不是本人裁決：依 `CLAUDE.md` 鐵律 14 由 Codex＋Claude 雙方明文簽字後採納',
  ],
  ['c1-card-title', '卡片標題逐字「手動登錄券商目標價」'],
  [
    'c1-firm-field',
    '券商 label 逐字「券商」、placeholder 逐字「如 元大投顧」（不得示範統計值或共識名稱）',
  ],
  ['c1-new-fields', '「報告發布日（可留空）」與「報告來源連結（可留空）」欄'],
  [
    'c1-date-blank-taipei-max',
    '日期預設空白、不得填今天；用原生日期輸入，`max` 為台北今天（與讀側資格同一個台北曆日時鐘）',
  ],
  ['c1-source-http-only', '本版來源只支援以 http:// 或 https:// 開頭的單一連結'],
  ['c1-no-source-document-id', '本版 writer 不寫 `sourceDocumentId`'],
  [
    'c1-source-help',
    '來源欄說明逐字「請填券商原始報告的連結；新聞或 AI 研究文不算原始報告。本人登錄由你聲明，尚未經機器核對。」',
  ],
  [
    'c1-help-necessary-only',
    '說明逐字：「填寫報告發布日與原始報告來源，並確認是這筆券商資料，才能納入券商共識與距離（過舊的報告不計入）；留空仍會保存為參考。」',
  ],
  [
    'c1-date-error',
    '日期欄有未完成或無效輸入（瀏覽器 `validity.badInput`）或晚於台北今天，結果列逐字「報告發布日需為今天或更早的完整日期，未提交」',
  ],
  [
    'c1-source-error',
    '來源欄非空但不是 http:// 或 https:// 開頭的單一連結，結果列逐字「報告來源需為 http:// 或 https:// 開頭的連結，未提交」',
  ],
  ['c1-date-error-no-fallback', '日期錯誤不得改存成今天，也不得當成留空照存'],
  ['c1-result-first-match', '**保存讀回成功後的結果列（逐字，取第一個成立的）**'],
  ['c1-result-1', '判定合格：「已保存，已納入券商資料」'],
  ['c1-result-2', '日期或來源任一留空：「已保存為參考，報告日期或來源尚未核對」'],
  ['c1-result-3', '「已保存為參考，券商名稱無法辨識，未納入券商資料」'],
  ['c1-result-4', '「已保存為參考；這家券商有同日報告數值衝突，待釐清」'],
  [
    'c1-result-5-no-fallback',
    '（結構結果沒有給出 2–4 的原因）：「已保存為參考，未納入券商資料」；不得落回第 2 句。',
  ],
  ['c1-no-self-eligibility', '合格與原因由提交結果的結構欄位決定，元件不得自算資格'],
  [
    'c1-result-1-is-eligibility-only',
    '第 1 句「已納入券商資料」只表示這筆已存成合格券商資料，不保證它計入目前共識，也不保證持倉頁出現它的距離。',
  ],
  ['c1-freshness-separate', '同券商有更新的合格報告、或報告超過門檻時都不計入'],
  ['c1-selected-target-separate', '所以持倉頁的距離不一定是這筆報告的距離'],
  ['c1-oracle-older-same-firm', '結果列仍回第 1 句，但共識貢獻仍是較新那筆'],
  [
    'c4-mount',
    '放在 hero 之後、裝著 `TradeHoldingScope` 與 `TradeWizard` 的那個 `trade-canonical-shell` 內，緊接在 `TradeWizard` 之後',
  ],
  ['c4-same-writable', '與 `TradeWizard` 同一個可寫條件（`readOnly` 時兩者都不出現'],
  ['c4-steps', '不隨 wizard 步驟（`data-trade-step` 的 upload／parse／preview／done）隱藏或移位'],
  [
    'c4-fundamentals-unmounted',
    '「手動更新財報 / 營收」卡不掛載（它的「資料日期」留空會補登錄日，屬另案）；本 LOCK 不授權任何 PR 把它接上畫面。',
  ],
  ['c4-portfolios', '「我」與示範乙都看得到，寫入當下作用中的組合'],
  ['c4-layout', '375px 單欄、每欄全寬可輸入、頁面無水平捲動'],
  ['c4-tap-target', '（`tests/e2e/globalTapTargets.spec.mjs` 的 `route.trade` 情境）'],
  [
    'c4-real-entry',
    '從首頁經導覽「上傳成交」進入（不是直接開元件；「我」與示範乙、375px 與 1280px 各一次）',
  ],
  ['c4-no-fundamentals-on-page', '頁面沒有「手動更新財報 / 營收」'],
  [
    'c4-eligible-row',
    '合格報告列的 `holding-target-date-status` 含「本人登錄」與完整西元年＋星期。',
  ],
  [
    'c4-distance-not-guaranteed',
    '距離沿用 HOLDINGS 契約 9 的同一選中目標、現價截至日與各用途 freshness 規則，不因報告合格就保證顯示。',
  ],
  ['c4-positive-isolated', '且同股票沒有其他券商報告、統計值或個人／論述目標'],
  [
    'c4-positive-broker-distance',
    '屬券商目標而不是個人目標，數值等於（該報告目標價 − 現價）÷ 現價',
  ],
  [
    'c4-stale-negative',
    '另以來源資格合格但超過用途 freshness 門檻、其餘條件相同的 fixture 驗證：該報告列仍可見、`holding-target-date-status` 仍含「本人登錄」，`holding-target-distance` 不出現。',
  ],
  ['c4-blank-date-reference', '日期留空的參考報告標「報告日期不明，已留作參考」，該報告不提供距離'],
  [
    'c4-dated-reference-deferred',
    '有日期但不合格的參考列怎麼標，照 HOLDINGS 契約 9「顯示」段，本 LOCK 不另定',
  ],
]
// Pre-fix wording that must not come back.
const TRADE_LOCK_FORBIDDEN = [
  ['c1-old-source-label', '報告來源（連結或文件）'],
  ['c1-old-source-help', '請填券商原始報告連結或文件'],
  ['c1-old-sufficient-help', '即可納入券商共識與距離'],
  ['c4-old-unconditional-distance', '現價有截至日時有 `holding-target-distance`'],
  ['c4-wrong-final-step', 'upload／parse／preview／apply'],
]

describe('TRADE LOCK contracts 1 and 4: clause anchors (LOCK-first, #1170)', () => {
  const lock = collapse(tradeLock)
  it.each(TRADE_LOCK_CLAUSES)('keeps clause %s exactly once', (_id, literal) => {
    expect(lock.split(collapse(literal)).length - 1).toBe(1)
  })
  it.each(TRADE_LOCK_FORBIDDEN)('does not bring back %s', (_id, literal) => {
    expect(lock.includes(collapse(literal))).toBe(false)
  })
  it('matches the sealed whole-document digest', () => {
    expect(createHash('sha256').update(normalizedTradeLock, 'utf8').digest('hex')).toBe(
      TRADE_LOCK_SHA256
    )
  })
  it('names the same wizard steps as TradeWizard renders into data-trade-step', () => {
    const wizard = readFileSync(
      resolve(process.cwd(), 'src/components/trade/TradeWizard.jsx'),
      'utf8'
    )
    const keys = wizard.match(/const TRADE_STEP_KEYS = \[([^\]]*)\]/u)?.[1]
    expect(keys, 'TRADE_STEP_KEYS literal not found').toBeTruthy()
    const lockSteps = lock.match(/`data-trade-step` 的 ([a-z／]+)）/u)?.[1]
    expect(lockSteps?.split('／')).toEqual([...keys.matchAll(/'([a-z]+)'/gu)].map((m) => m[1]))
  })
  it('the sourceDocumentId ban still guards a reader that accepts free text there', () => {
    const freeText = '元大 10/09 報告 p.3'
    expect(targetReportSource({ sourceDocumentId: freeText })).toBe(freeText)
    expect(targetReportSource({ sourceUrl: freeText })).toBe('')
  })
  it('the tap-target scenario the LOCK names exists', () => {
    const spec = readFileSync(resolve(process.cwd(), 'tests/e2e/globalTapTargets.spec.mjs'), 'utf8')
    expect(spec.includes("scenarioId: 'route.trade'")).toBe(true)
  })
})
