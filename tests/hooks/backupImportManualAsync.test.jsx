// #1387 K5 witnesses: four user-started async actions capture the screen's values at the
// click (event review, research proposal apply, trade submit, "use local over cloud").
// None of them may land those values, or claim success, after an import paused — clicked
// while paused, or answered while still paused (partial) or after the import resumed.
// Real owner, snapshot runtime, persistence, target store, backup hook, pause controller and
// the action hooks; only the network (or the injected request) is held.
import { act, cleanup, renderHook } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useEventReviewWorkflow } from '../../src/hooks/useEventReviewWorkflow.js'
import { useResearchWorkflow } from '../../src/hooks/useResearchWorkflow.js'
import { useTradeCaptureRuntime } from '../../src/hooks/useTradeCaptureRuntime.js'
import { applyTradeEntryToHoldings } from '../../src/lib/holdings.js'
import { createCleanHoldingsSyncMeta, writeHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'
import {
  HARNESS_PORTFOLIOS,
  mountRaceHarness,
  useBackupImportRaceHarness,
} from '../support/backupImportHarness.js'
import {
  backupFile,
  createFetchRecorder,
  deferred,
  faultyStorage,
  jsonResponse,
  setCrypto,
  storageDump,
} from '../support/backupImportRaceTools.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

const USER_RULE = { id: 'user-rule-1', text: '法說前先觀察量價', source: 'user', status: 'active' }
const PRE_BRAIN = { rules: [USER_RULE], lessons: [{ date: '2026/10/01', text: 'PRE-BRAIN' }] }
const IMPORTED_BRAIN = {
  rules: [USER_RULE],
  lessons: [{ date: '2026/10/02', text: 'IMPORTED-BRAIN' }],
}
// Four-row fixtures historically avoided #1526's destructive registry repair.
// #1526 removes that replacement; retain the async tests' distinct position sets.
const rows = (codes) => codes.map((code, i) => ({ code, name: code, qty: i + 1, cost: 100 + i }))
const PRE_HOLDINGS = rows(['2330', '2303', '2412', '2882'])
const IMPORTED_HOLDINGS = rows(['2454', '3008', '2603', '1301'])
const CLOUD_HOLDINGS = rows(['2317', '2002', '1216', '2891'])
const EVENT = { id: 'ev-1', title: '法說會', date: '2026/10/01', stocks: ['台積電 2330'] }
const GLOBALS = (active = 'me') => ({
  'pf-portfolios-v1': HARNESS_PORTFOLIOS,
  'pf-active-portfolio-v1': active,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
})
const IMPORT_FILE = {
  ...GLOBALS(),
  'pf-me-brain-v1': IMPORTED_BRAIN,
  'pf-me-holdings-v2': IMPORTED_HOLDINGS,
  'pf-me-log-v2': [{ id: 'imp-t1', code: '2454', action: '買進', qty: 1 }],
}
const NOTES = { 'pf-me-notes-v1': { riskProfile: '', preferences: '', customNotes: 'IMP-NOTES' } }

let flashes
let net
let held
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  setCrypto(webcrypto)
  flashes = []
  held = {}
  net = createFetchRecorder((request) => {
    const key = labelOf(request)
    if (held[key]) return held[key].gate.promise.then(() => held[key].reply)
    if (key === 'load-holdings') return jsonResponse({ holdings: CLOUD_HOLDINGS, version: 'V3' })
    if (key === 'save-holdings') return jsonResponse({ ok: true, version: 'V4' })
    return jsonResponse({ ok: true, success: true })
  })
  vi.stubGlobal('fetch', net.fetchImpl)
  const setPlain = (key, value) => localStorage.setItem(key, JSON.stringify(value))
  for (const [key, value] of Object.entries(GLOBALS())) setPlain(key, value)
  setPlain('pf-me-brain-v1', PRE_BRAIN)
  setPlain('pf-me-holdings-v2', PRE_HOLDINGS)
  setPlain('pf-me-log-v2', [])
  setPlain('pf-me-news-events-v1', [EVENT])
  setPlain('pf-b-1-news-events-v1', [EVENT])
  setPlain('pf-b-1-notes-v1', { riskProfile: '', preferences: '', customNotes: 'B' })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCrypto(webcrypto)
})

function hold(key, reply) {
  held[key] = { gate: deferred(), reply }
  return held[key].gate
}
// The trade audit body carries its own `action`, so it is labelled by endpoint.
const labelOf = (request) =>
  request.url === '/api/trade-audit' ? request.url : request.action || request.url
const actions = (from = 0) =>
  net.requests
    .slice(from)
    .filter(
      (request) =>
        request.url === '/api/brain' ||
        request.url?.startsWith('/api/brain?') ||
        request.url === '/api/trade-audit'
    )
    .map(labelOf)

/** Race harness plus the three action hooks wired the way the App's workflow args wire them. */
function useManualHarness(options) {
  const harness = useBackupImportRaceHarness(options)
  const importPause = harness.pause.controller
  const review = useEventReviewWorkflow({
    newsEvents: harness.newsEvents,
    reviewForm: options.reviewForm,
    setNewsEvents: harness.setNewsEvents,
    setReviewingEvent: options.ignore,
    setReviewForm: options.ignore,
    flashSaved: options.flashSaved,
    activePortfolioId: harness.activePortfolioId,
    portfolios: harness.portfolios,
    strategyBrain: harness.strategyBrain,
    portfolioNotes: harness.portfolioNotes,
    dossierByCode: options.dossierByCode,
    setStrategyBrain: harness.setStrategyBrain,
    setBrainValidation: options.ignore,
    runReviewBrainRequest: options.runReviewBrainRequest,
    importPause,
  })
  const research = useResearchWorkflow({
    activePortfolioId: harness.activePortfolioId,
    dossierByCode: options.dossierByCode,
    strategyBrain: harness.strategyBrain,
    canUseCloud: true,
    setResearchResults: options.ignore,
    setResearchHistory: harness.setResearchHistory,
    setStrategyBrain: harness.setStrategyBrain,
    notifySaved: options.flashSaved,
    saveBrainRequest: options.saveBrainRequest,
    importPause,
  })
  const trade = useTradeCaptureRuntime({
    portfolioId: harness.activePortfolioId,
    holdings: harness.holdings,
    tradeLog: harness.tradeLog,
    setHoldings: harness.setHoldings,
    setTradeLog: harness.setTradeLog,
    upsertTargetReport: harness.dossier.upsertTargetReport,
    applyTradeEntryToHoldings,
    flashSaved: options.flashSaved,
    importPause,
  })
  return { ...harness, review, research, trade }
}

function harnessOptions(extra = {}) {
  return {
    flashSaved: (message) => flashes.push(message),
    ignore: () => {},
    dossierByCode: new Map(),
    reviewForm: { actual: 'up', actualNote: 'REVIEW-NOTE', lessons: 'REVIEW-LESSON' },
    runReviewBrainRequest: async () => ({
      content: [
        {
          text: JSON.stringify({
            rules: [USER_RULE],
            lessons: [{ date: '2026/10/16', text: 'REVIEW-BRAIN' }],
            reviewFeedback: 'ok',
          }),
        },
      ],
    }),
    saveBrainRequest: async () => ({ ok: true }),
    ...extra,
  }
}
async function mount(extra = {}, pid = 'me') {
  return mountRaceHarness(renderHook, act, useManualHarness, harnessOptions(extra), pid)
}
async function runImport(result, file) {
  await act(async () => {
    await result.current.backup.importLocalBackup({ target: { files: [file], value: 'x' } })
  })
}
async function importSuccess(result) {
  await runImport(result, backupFile(IMPORT_FILE))
  expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
}
async function importPartial(result) {
  vi.stubGlobal('localStorage', faultyStorage({ set: (key) => key === 'pf-me-notes-v1' }))
  await runImport(result, backupFile({ ...IMPORT_FILE, ...NOTES }))
  expect(flashes.at(-1)).toMatch(/^❌ 可能部分匯入/)
  expect(result.current.pause.paused).toBe(true)
}
const IMPORTS = { partial: importPartial, success: importSuccess }
const brainLessons = (result) => result.current.strategyBrain.lessons.map((row) => row.text)
const storedBrainLessons = () =>
  JSON.parse(localStorage.getItem('pf-me-brain-v1')).lessons.map((row) => row.text)
const codes = (list) => list.map((row) => row.code).sort()

describe('#1387 K5-a event review', () => {
  it('#1387 W-K5a1: a non-owner review clicked while paused does not write the owner brain', async () => {
    const { result } = await mount({}, 'b-1')
    await importPartial(result)
    const ownerBrain = localStorage.getItem('pf-me-brain-v1')
    let submitted
    await act(async () => {
      submitted = await result.current.review.submitReview('ev-1')
    })
    expect(submitted).toBe(true)
    await act(async () => {})
    expect(localStorage.getItem('pf-me-brain-v1')).toBe(ownerBrain)
  })

  it('#1387 W-K5a1 control: not paused, the review appends a coach lesson to the owner brain', async () => {
    const { result } = await mount({}, 'b-1')
    await act(async () => {
      await result.current.review.submitReview('ev-1')
    })
    await vi.waitFor(() =>
      expect(JSON.parse(localStorage.getItem('pf-me-brain-v1')).coachLessons?.length).toBe(1)
    )
  })

  it.each(['partial', 'success'])(
    '#1387 W-K5a2 (%s): a review answered after the import neither lands nor claims success',
    async (mode) => {
      const answer = deferred()
      const { result } = await mount({
        runReviewBrainRequest: async (body) => {
          await answer.promise
          return harnessOptions().runReviewBrainRequest(body)
        },
      })
      let review
      await act(async () => {
        review = { done: result.current.review.submitReview('ev-1') }
      })
      await IMPORTS[mode](result)
      const afterImport = storageDump()
      const expected = mode === 'success' ? ['IMPORTED-BRAIN'] : ['PRE-BRAIN']
      answer.resolve()
      await act(async () => {
        await review.done
      })
      await act(async () => {})
      expect(brainLessons(result)).toEqual(expected)
      if (mode === 'partial') expect(storageDump()).toEqual(afterImport)
      else expect(storedBrainLessons()).toEqual(['IMPORTED-BRAIN'])
      expect(flashes.some((message) => message.startsWith('🧠'))).toBe(false)
      expect(flashes.at(-1)).toBe(
        '⚠️ 匯入已更新資料，這次事件驗證的大腦更新沒有套用；請在匯入後的資料上重新驗證'
      )
    }
  )

  it('#1387 W-K5a2 control: without an import the review updates the brain', async () => {
    const { result } = await mount()
    await act(async () => {
      await result.current.review.submitReview('ev-1')
    })
    expect(brainLessons(result)).toContain('REVIEW-BRAIN')
    expect(flashes).toContain('🧠 ok')
  })
})

describe('#1387 K5-b research proposal apply', () => {
  const PROPOSAL = {
    timestamp: 11,
    brainProposal: {
      status: 'candidate',
      proposedBrain: {
        rules: [
          USER_RULE,
          {
            text: '事件後量價背離先減碼',
            when: '事件後量價背離',
            action: '先減碼 1/3',
            evidenceRefs: [{ type: 'analysis', label: '收盤分析' }],
            status: 'active',
          },
        ],
        candidateRules: [],
        lessons: [{ date: '2026/10/16', text: 'PROPOSAL-BRAIN' }],
      },
    },
  }

  it('#1387 W-K5b0: clicked while paused, nothing is sent and the brain stays', async () => {
    const saveBrainRequest = vi.fn(async () => ({ ok: true }))
    const { result } = await mount({ saveBrainRequest })
    await importPartial(result)
    let applied
    await act(async () => {
      applied = await result.current.research.applyBrainProposal(PROPOSAL)
    })
    expect(applied).toBe(false)
    expect(saveBrainRequest).not.toHaveBeenCalled()
    expect(brainLessons(result)).toEqual(['PRE-BRAIN'])
    expect(flashes.at(-1)).toBe(
      '⚠️ 備份匯入還沒完成，這個動作沒有執行；匯入完成後再操作（若提示部分匯入，請先重新整理）'
    )
  })

  it.each(['partial', 'success'])(
    '#1387 W-K5b1 (%s): a cloud save answered after the import does not apply the proposal',
    async (mode) => {
      const answer = deferred()
      const { result } = await mount({
        saveBrainRequest: async () => {
          await answer.promise
          return { ok: true }
        },
      })
      let apply
      await act(async () => {
        apply = { done: result.current.research.applyBrainProposal(PROPOSAL) }
      })
      await IMPORTS[mode](result)
      const afterImport = storageDump()
      answer.resolve()
      let applied
      await act(async () => {
        applied = await apply.done
      })
      await act(async () => {})
      expect(applied).toBe(false)
      expect(brainLessons(result)).toEqual(mode === 'success' ? ['IMPORTED-BRAIN'] : ['PRE-BRAIN'])
      if (mode === 'partial') expect(storageDump()).toEqual(afterImport)
      expect(flashes).not.toContain('✅ 候選提案已套用到正式策略大腦')
      expect(flashes.at(-1)).toBe(
        '⚠️ 提案已送到雲端，但匯入已更新本機策略大腦，本機沒有套用；請核對雲端版本後再決定'
      )
    }
  )

  it('#1387 W-K5b control: without an import the proposal is applied', async () => {
    const { result } = await mount()
    await act(async () => {
      await result.current.research.applyBrainProposal(PROPOSAL)
    })
    expect(brainLessons(result)).toEqual(['PROPOSAL-BRAIN'])
    expect(flashes).toContain('✅ 候選提案已套用到正式策略大腦')
  })
})

describe('#1387 K5-c trade submit', () => {
  const TRADE = {
    trades: [
      { code: 'SYNTH', name: '合成資料', action: '買進', qty: 1000, price: 100, kind: 'trade' },
    ],
    targetPriceUpdates: [{ code: 'SYNTH', firm: 'OCR reference', target: 150, date: '' }],
  }
  function prepareTrade(result) {
    act(() => result.current.trade.acknowledgeTradeDisclaimer())
    act(() => result.current.trade.setParsed(TRADE))
    act(() => result.current.trade.skipMemo())
  }
  const audits = (from = 0) => actions(from).filter((key) => key === '/api/trade-audit')

  it('#1387 W-K5c0: submitted while paused, no audit is sent and the upload stays', async () => {
    const { result } = await mount()
    await importPartial(result)
    prepareTrade(result)
    await act(async () => {
      await result.current.trade.confirmTradePreview()
    })
    expect(audits()).toEqual([])
    expect(result.current.trade.uploadCount).toBe(1)
    expect(codes(result.current.holdings)).toEqual(codes(PRE_HOLDINGS))
    expect(flashes.at(-1)).toBe(
      '⚠️ 備份匯入還沒完成，這個動作沒有執行；匯入完成後再操作（若提示部分匯入，請先重新整理）'
    )
  })

  it.each(['partial', 'success'])(
    '#1387 W-K5c1 (%s): an audit answered after the import applies nothing locally',
    async (mode) => {
      const gate = hold('/api/trade-audit', jsonResponse({ success: true }))
      const { result } = await mount()
      prepareTrade(result)
      let submit
      await act(async () => {
        submit = { done: result.current.trade.confirmTradePreview() }
      })
      await vi.waitFor(() => expect(audits()).toEqual(['/api/trade-audit']))
      await IMPORTS[mode](result)
      const afterImport = storageDump()
      gate.resolve()
      await act(async () => {
        await submit.done
      })
      await act(async () => {})
      const expected = mode === 'success' ? IMPORTED_HOLDINGS : PRE_HOLDINGS
      expect(codes(result.current.holdings)).toEqual(codes(expected))
      expect(result.current.tradeLog.map((row) => row.code)).toEqual(
        mode === 'success' ? ['2454'] : []
      )
      expect(result.current.targets?.SYNTH).toBeUndefined()
      expect(result.current.trade.uploadCount).toBe(1)
      if (mode === 'partial') expect(storageDump()).toEqual(afterImport)
      expect(flashes.some((message) => message.startsWith('✅ 已寫入'))).toBe(false)
      expect(flashes.at(-1)).toBe(
        '⚠️ 稽核紀錄已送出，但匯入已更新持倉，這筆成交沒有套用到本機；請核對持倉後再決定是否重新送出（重新送出會再留一筆稽核；重新整理後需重新上傳截圖）'
      )
    }
  )

  it('#1387 W-K5c control: without an import the trade applies and the upload clears', async () => {
    const { result } = await mount()
    prepareTrade(result)
    await act(async () => {
      await result.current.trade.confirmTradePreview()
    })
    expect(codes(result.current.holdings)).toContain('SYNTH')
    expect(result.current.trade.uploadCount).toBe(0)
  })
})

describe('#1387 K5-d use local holdings over the cloud', () => {
  const META_KEY = 'pf-me-holdings-sync-v1'
  const superseded = '⚠️ 匯入前的持倉請求已送出；本機未套用舊結果，請核對雲端版本'

  it('#1387 W-K5d0: clicked while paused, nothing is sent', async () => {
    const { result } = await mount()
    await importPartial(result)
    const mark = net.requests.length
    await act(async () => {
      await result.current.persistence.overwriteCloudWithLocal()
    })
    expect(actions(mark)).toEqual([])
    expect(flashes.at(-1)).toBe(
      '⚠️ 備份匯入還沒完成，這個動作沒有執行；匯入完成後再操作（若提示部分匯入，請先重新整理）'
    )
  })

  it.each(['partial', 'success'])(
    '#1387 W-K5d (%s): the load answered after the import sends no forced save',
    async (mode) => {
      const gate = hold('load-holdings', jsonResponse({ holdings: CLOUD_HOLDINGS, version: 'V3' }))
      const { result } = await mount()
      let overwrite
      await act(async () => {
        overwrite = { done: result.current.persistence.overwriteCloudWithLocal() }
      })
      await vi.waitFor(() => expect(actions()).toEqual(['load-holdings']))
      await IMPORTS[mode](result)
      gate.resolve()
      await act(async () => {
        await overwrite.done
      })
      expect(actions()).toEqual(['load-holdings'])
      expect(flashes).not.toContain('已用本機持倉更新雲端')
      expect(flashes.at(-1)).toBe(superseded)
    }
  )

  it.each(['partial', 'success'])(
    '#1387 W-K5d2 (%s): the forced save answered after the import commits no meta',
    async (mode) => {
      writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('V2', PRE_HOLDINGS))
      const gate = hold('save-holdings', jsonResponse({ ok: true, version: 'V4' }))
      const { result } = await mount()
      let overwrite
      await act(async () => {
        overwrite = { done: result.current.persistence.overwriteCloudWithLocal() }
      })
      await vi.waitFor(() => expect(actions()).toEqual(['load-holdings', 'save-holdings']))
      expect(net.requests[1].body.confirmOverwrite).toBe(true)
      await IMPORTS[mode](result)
      const metaAfterImport = localStorage.getItem(META_KEY)
      gate.resolve()
      await act(async () => {
        await overwrite.done
      })
      expect(localStorage.getItem(META_KEY)).toBe(metaAfterImport)
      expect(flashes).not.toContain('已用本機持倉更新雲端')
      expect(flashes.at(-1)).toBe(superseded)
    }
  )

  it('#1387 W-K5d3: a 409 to the forced save answered after the import sends no reload', async () => {
    const gate = hold('save-holdings', jsonResponse({ error: 'version' }, 409))
    const { result } = await mount()
    let overwrite
    await act(async () => {
      overwrite = { done: result.current.persistence.overwriteCloudWithLocal() }
    })
    await vi.waitFor(() => expect(actions()).toEqual(['load-holdings', 'save-holdings']))
    await importSuccess(result)
    gate.resolve()
    await act(async () => {
      await overwrite.done
    })
    expect(actions()).toEqual(['load-holdings', 'save-holdings'])
  })

  it('#1387 W-K5d3 control: without an import the 409 reloads the cloud rows', async () => {
    hold('save-holdings', jsonResponse({ error: 'version' }, 409)).resolve()
    const { result } = await mount()
    await act(async () => {
      await result.current.persistence.overwriteCloudWithLocal()
    })
    expect(actions()).toEqual(['load-holdings', 'save-holdings', 'load-holdings'])
  })

  it('#1387 W-K5d control: without an import the local rows are saved over the cloud', async () => {
    const { result } = await mount()
    await act(async () => {
      await result.current.persistence.overwriteCloudWithLocal()
    })
    expect(actions()).toEqual(['load-holdings', 'save-holdings'])
    expect(codes(net.requests[1].body.data)).toEqual(codes(PRE_HOLDINGS))
    expect(flashes).toContain('已用本機持倉更新雲端')
  })
})
