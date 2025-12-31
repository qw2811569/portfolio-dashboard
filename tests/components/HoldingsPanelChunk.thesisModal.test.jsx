// @vitest-environment jsdom
import { useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HoldingsPanelChunk from '../../src/components/holdings/HoldingsPanelChunk.jsx'

/**
 * 2026-06-03 W1-A follow-up · thesis quick form hoist (Option α)
 *
 * Before this PR the thesis quick form was owned by `HoldingsTable` and
 * only registered an opener when the LIST view was mounted. SPECTRUM /
 * AGATE drawer "編輯論述" buttons opened with `disabled=true` (or
 * silently no-op'd after #330's first pass) because the opener ref was
 * null. This test locks the post-hoist invariant:
 *   - SPECTRUM and AGATE drawers can open the thesis modal directly.
 *   - Save success closes the modal and calls `onUpsertThesis(code, payload)`.
 *   - Save failure keeps the modal open + surfaces a field error.
 *
 * The hook-level lifecycle (open/close/dirty/validation) is covered by
 * `tests/hooks/useHoldingsThesisFormState.test.js`; this file focuses on
 * the wiring layer that previously regressed in production.
 */

function buildHarnessProps({ upsertThesis, detailStockCode, detailHolding, setDetailStockCode }) {
  const holdings = [
    {
      code: '2330',
      name: '台積電',
      qty: 1,
      cost: 900,
      price: 950,
      value: 950,
      type: '股票',
      industry: '半導體',
    },
    {
      code: '2454',
      name: '聯發科',
      qty: 1,
      cost: 1200,
      price: 1100,
      value: 1100,
      type: '股票',
      industry: 'IC 設計',
    },
  ]
  const detailDossier = detailHolding
    ? {
        code: detailHolding.code,
        displayName: detailHolding.name,
        position: {
          qty: detailHolding.qty,
          cost: detailHolding.cost,
          price: detailHolding.price,
          value: detailHolding.value,
          pnl: (detailHolding.price - detailHolding.cost) * detailHolding.qty,
          pct: (detailHolding.price / detailHolding.cost - 1) * 100,
          type: detailHolding.type,
          industry: detailHolding.industry,
        },
        thesis: { text: `${detailHolding.name} thesis`, pillars: [] },
        freshness: { statuses: {} },
        recentDailyMentions: [],
      }
    : null

  return {
    panelProps: {
      activePortfolioId: 'me',
      holdings,
      holdingDossiers: [],
      newsEvents: [],
      dailyReport: null,
      reversalConditions: {},
      holdingsFilterBar: null,
      operatingContext: null,
      latestInsight: null,
      reportRefreshMeta: {},
      marketPriceSync: null,
    },
    tableProps: {
      holdings,
      dossierByCode: new Map(),
      detailStockCode,
      detailDossier,
      onOpenDetail: setDetailStockCode,
      onCloseDetail: () => setDetailStockCode(null),
      setExpandedStock: () => {},
      onUpdateTarget: () => {},
      onUpdateAlert: () => {},
      onAddHoldings: null,
      thesisWriteEnabled: true,
      onUpsertThesis: upsertThesis,
    },
  }
}

function ChunkThesisHarness({ upsertThesis }) {
  const [detailStockCode, setDetailStockCode] = useState(null)
  const holdings = [
    { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, value: 950, type: '股票', industry: '半導體' },
    { code: '2454', name: '聯發科', qty: 1, cost: 1200, price: 1100, value: 1100, type: '股票', industry: 'IC 設計' },
  ]
  const detailHolding = holdings.find((h) => h.code === detailStockCode) || null
  const props = buildHarnessProps({ upsertThesis, detailStockCode, detailHolding, setDetailStockCode })

  return <HoldingsPanelChunk {...props} />
}

function renderHarness(upsertThesis) {
  return render(
    <BrowserRouter>
      <ChunkThesisHarness upsertThesis={upsertThesis} />
    </BrowserRouter>
  )
}

describe('HoldingsPanelChunk · thesis quick form modal hoist (W1-A α)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.history.replaceState({}, '', '/portfolio/me/holdings')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it(
    'opens the thesis modal from SPECTRUM drawer (no LIST view needed)',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-spectrum')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })

      const editButton = await screen.findByTestId('holding-drawer-edit-thesis-primary')
      fireEvent.click(editButton)

      await waitFor(() => {
        expect(screen.getByTestId('holding-thesis-quick-form-2330')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(screen.queryByTestId('holding-detail-pane-overlay')).not.toBeInTheDocument()
      })
    },
    15000
  )

  it(
    'opens the thesis modal from AGATE drawer',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-agate'))
      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-agate')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('holdings-glance-agate-row-2454'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '聯發科' })).toBeInTheDocument()
      })

      const editButton = await screen.findByTestId('holding-drawer-edit-thesis-primary')
      fireEvent.click(editButton)

      await waitFor(() => {
        expect(screen.getByTestId('holding-thesis-quick-form-2454')).toBeInTheDocument()
      })
      await waitFor(() => {
        expect(screen.queryByTestId('holding-detail-pane-overlay')).not.toBeInTheDocument()
      })
    },
    15000
  )

  it(
    'save success calls onUpsertThesis with code + payload, then closes modal',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-agate'))
      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-agate')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('holdings-glance-agate-row-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })

      const editButton = await screen.findByTestId('holding-drawer-edit-thesis-primary')
      fireEvent.click(editButton)

      const modal = await screen.findByTestId('holding-thesis-quick-form-2330')
      const textboxes = modal.querySelectorAll('textarea, input[type="text"]')
      expect(textboxes.length).toBeGreaterThanOrEqual(3)
      fireEvent.change(textboxes[0], { target: { value: 'AI 需求延續' } })
      fireEvent.change(textboxes[1], { target: { value: '先進封裝產能滿載' } })
      fireEvent.change(textboxes[2], { target: { value: 'CoWoS 訂單轉弱' } })

      const saveButton = await screen.findByRole('button', { name: '存為投資理由' })
      await act(async () => {
        fireEvent.click(saveButton)
      })

      expect(upsertThesis).toHaveBeenCalledTimes(1)
      expect(upsertThesis).toHaveBeenCalledWith('2330', {
        reason: 'AI 需求延續',
        expectation: '先進封裝產能滿載',
        invalidation: 'CoWoS 訂單轉弱',
      })
      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
    },
    15000
  )

  it(
    'save failure keeps modal open + shows retry copy',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: false }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-view-switcher-agate'))
      await waitFor(() => {
        expect(screen.getByTestId('holdings-glance-agate')).toBeInTheDocument()
      })

      fireEvent.click(screen.getByTestId('holdings-glance-agate-row-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })

      const editButton = await screen.findByTestId('holding-drawer-edit-thesis-primary')
      fireEvent.click(editButton)

      const modal = await screen.findByTestId('holding-thesis-quick-form-2330')
      const textboxes = modal.querySelectorAll('textarea, input[type="text"]')
      fireEvent.change(textboxes[0], { target: { value: 'AI 需求延續' } })
      fireEvent.change(textboxes[1], { target: { value: '先進封裝產能滿載' } })
      fireEvent.change(textboxes[2], { target: { value: 'CoWoS 訂單轉弱' } })

      const saveButton = await screen.findByRole('button', { name: '存為投資理由' })
      await act(async () => {
        fireEvent.click(saveButton)
      })

      expect(screen.getByTestId('holding-thesis-quick-form-2330')).toBeInTheDocument()
      await waitFor(() => {
        expect(screen.getByText(/沒有存進去/)).toBeInTheDocument()
      })
    },
    15000
  )

  // 2026-06-03 W1-A R2 (Codex hostile review §B1/B2/C1/C2/C3):
  // add DOM-level coverage for Escape + backdrop close + validation +
  // capability/portfolio guard + focus return target. Pre-R2 these
  // lived only in hook-level tests (`useHoldingsThesisFormState.test.js`)
  // which never exercised the modal DOM handlers.

  it(
    'closes the modal on Escape (real keydown handler)',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      await screen.findByTestId('holding-thesis-quick-form-2330')

      fireEvent.keyDown(document, { key: 'Escape', bubbles: true })

      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
    },
    15000
  )

  it(
    'closes the modal on backdrop mousedown',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      await screen.findByTestId('holding-thesis-quick-form-2330')

      const backdrop = screen.getByTestId('holding-thesis-quick-form-modal-backdrop')
      fireEvent.mouseDown(backdrop)

      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
    },
    15000
  )

  it(
    'validation failure keeps modal open and surfaces both required errors',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      const modal = await screen.findByTestId('holding-thesis-quick-form-2330')

      // The drawer-edit path opens the modal with the dossier's thesis text
      // as the initial draft. Clear all 3 fields so the validator sees empty
      // payload and returns the required-field errors from
      // `validateThesisForm` (`reason`, `invalidation`).
      const textboxes = modal.querySelectorAll('textarea, input[type="text"]')
      textboxes.forEach((box) => {
        fireEvent.change(box, { target: { value: '' } })
      })

      const saveButton = await screen.findByRole('button', { name: '存為投資理由' })
      await act(async () => {
        fireEvent.click(saveButton)
      })

      expect(upsertThesis).not.toHaveBeenCalled()
      expect(screen.getByTestId('holding-thesis-quick-form-2330')).toBeInTheDocument()
      // Both required-field copy strings come from validateThesisForm
      // in useThesisTracking.js.
      expect(screen.getByText(/請填寫進場理由/)).toBeInTheDocument()
      expect(screen.getByText(/請填寫破壞條件/)).toBeInTheDocument()
    },
    15000
  )

  it(
    'closes the modal when thesisWriteEnabled flips to false (route-shell read-only transition)',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))

      function GuardHarness() {
        const [thesisWriteEnabled, setThesisWriteEnabled] = useState(true)
        const [detailStockCode, setDetailStockCode] = useState(null)
        const holdings = [
          { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, value: 950, type: '股票', industry: '半導體' },
        ]
        const detailHolding = holdings.find((h) => h.code === detailStockCode) || null
        const props = buildHarnessProps({ upsertThesis, detailStockCode, detailHolding, setDetailStockCode })
        return (
          <>
            <button
              type="button"
              data-testid="test-flip-thesis-write-enabled"
              onClick={() => setThesisWriteEnabled(false)}
            >
              flip
            </button>
            <HoldingsPanelChunk
              {...props}
              tableProps={{ ...props.tableProps, thesisWriteEnabled, holdings }}
            />
          </>
        )
      }

      render(
        <BrowserRouter>
          <GuardHarness />
        </BrowserRouter>
      )

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      await screen.findByTestId('holding-thesis-quick-form-2330')

      // Flip capability mid-flight. The guard effect must close the modal
      // synchronously without surfacing a dirty-confirm prompt.
      await act(async () => {
        fireEvent.click(screen.getByTestId('test-flip-thesis-write-enabled'))
      })

      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
    },
    15000
  )

  // 2026-06-03 W1-A R3 (Codex re-review §C1 in-flight save invalidation):
  // Capability flip while save is in flight must force-close the modal
  // once the save resolves (success or failure). Without the
  // pendingInvalidateRef bridge in the hook, the guard effect would
  // call close() while thesisSaving===true · close() returns false ·
  // modal stays live in the now-invalid context.
  it(
    'closes modal when capability flips during in-flight save and save fails',
    async () => {
      // Save mock that hangs until we resolve it manually.
      let resolveUpsert = (/** @type {{ success: boolean } | boolean} */ _result) => {}
      const upsertThesis = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveUpsert = resolve
          })
      )

      function InFlightHarness() {
        const [thesisWriteEnabled, setThesisWriteEnabled] = useState(true)
        const [detailStockCode, setDetailStockCode] = useState(null)
        const holdings = [
          { code: '2330', name: '台積電', qty: 1, cost: 900, price: 950, value: 950, type: '股票', industry: '半導體' },
        ]
        const detailHolding = holdings.find((h) => h.code === detailStockCode) || null
        const props = buildHarnessProps({ upsertThesis, detailStockCode, detailHolding, setDetailStockCode })
        return (
          <>
            <button
              type="button"
              data-testid="test-flip-thesis-write-enabled"
              onClick={() => setThesisWriteEnabled(false)}
            >
              flip
            </button>
            <HoldingsPanelChunk
              {...props}
              tableProps={{ ...props.tableProps, thesisWriteEnabled, holdings }}
            />
          </>
        )
      }

      render(
        <BrowserRouter>
          <InFlightHarness />
        </BrowserRouter>
      )

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      const modal = await screen.findByTestId('holding-thesis-quick-form-2330')

      // Fill all 3 fields so validation passes and save is triggered.
      const textboxes = modal.querySelectorAll('textarea, input[type="text"]')
      fireEvent.change(textboxes[0], { target: { value: 'AI 需求延續' } })
      fireEvent.change(textboxes[1], { target: { value: '先進封裝產能滿載' } })
      fireEvent.change(textboxes[2], { target: { value: 'CoWoS 訂單轉弱' } })

      // Click save · upsertThesis hangs (await pending).
      const saveButton = await screen.findByRole('button', { name: '存為投資理由' })
      fireEvent.click(saveButton)
      // Save is in flight. Flip capability now — guard effect calls
      // close({confirmDirtyIfNeeded: false}), which sees thesisSaving=true
      // and parks pendingInvalidateRef.
      await act(async () => {
        fireEvent.click(screen.getByTestId('test-flip-thesis-write-enabled'))
      })
      // Modal must still be open at this point (save in flight).
      expect(screen.getByTestId('holding-thesis-quick-form-2330')).toBeInTheDocument()

      // Resolve the upsert as a failure — modal must NOT stay live in the
      // now-read-only context. The hook's finally block force-closes via
      // pendingInvalidateRef.
      await act(async () => {
        resolveUpsert({ success: false })
      })
      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
    },
    15000
  )

  // 2026-06-03 W1-A R3 (Codex re-review §A3 dirty DOM close): R2 added
  // Escape / backdrop tests for CLEAN modal, but not for dirty modal
  // (user edited a field then tried to close). The real handler
  // surfaces a window.confirm(); these tests spy that and assert both
  // cancel (modal stays) and accept (modal closes) branches.
  it(
    'dirty Escape close prompts window.confirm and respects cancel',
    async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      const modal = await screen.findByTestId('holding-thesis-quick-form-2330')

      // Edit a field to mark the draft as dirty.
      const textboxes = modal.querySelectorAll('textarea, input[type="text"]')
      fireEvent.change(textboxes[0], { target: { value: 'dirty change' } })

      // Cancel branch: confirm returns false → modal stays.
      fireEvent.keyDown(document, { key: 'Escape', bubbles: true })
      expect(confirmSpy).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('holding-thesis-quick-form-2330')).toBeInTheDocument()

      // Accept branch: confirm returns true → modal closes.
      confirmSpy.mockReturnValue(true)
      fireEvent.keyDown(document, { key: 'Escape', bubbles: true })
      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
      expect(confirmSpy).toHaveBeenCalledTimes(2)
    },
    15000
  )

  it(
    'dirty backdrop close prompts window.confirm and respects cancel',
    async () => {
      const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      fireEvent.click(screen.getByTestId('holdings-glance-spectrum-bar-2330'))
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      const modal = await screen.findByTestId('holding-thesis-quick-form-2330')
      const textboxes = modal.querySelectorAll('textarea, input[type="text"]')
      fireEvent.change(textboxes[0], { target: { value: 'dirty change' } })

      const backdrop = screen.getByTestId('holding-thesis-quick-form-modal-backdrop')
      fireEvent.mouseDown(backdrop)
      expect(confirmSpy).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('holding-thesis-quick-form-2330')).toBeInTheDocument()

      confirmSpy.mockReturnValue(true)
      fireEvent.mouseDown(backdrop)
      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
      expect(confirmSpy).toHaveBeenCalledTimes(2)
    },
    15000
  )

  it(
    'returns focus to the original SPECTRUM row trigger after modal close (drawer-edit path)',
    async () => {
      const upsertThesis = vi.fn(async () => ({ success: true }))
      renderHarness(upsertThesis)

      const spectrumRow = screen.getByTestId('holdings-glance-spectrum-bar-2330')
      fireEvent.click(spectrumRow)
      await waitFor(() => {
        expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
      })
      fireEvent.click(await screen.findByTestId('holding-drawer-edit-thesis-primary'))
      await screen.findByTestId('holding-thesis-quick-form-2330')

      // Close via Escape (no save).
      fireEvent.keyDown(document, { key: 'Escape', bubbles: true })

      await waitFor(() => {
        expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
      })
      // Focus return target must be the original SPECTRUM row, NOT the
      // unmounted drawer edit button. Pre-fix this would have fallen to
      // body because `getActiveFocusableElement()` captured the drawer
      // button which was removed by `handleCloseDetail()`.
      await waitFor(() => {
        expect(document.activeElement).toBe(spectrumRow)
      })
    },
    15000
  )
})
