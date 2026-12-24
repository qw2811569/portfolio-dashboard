import { describe, expect, it, vi } from 'vitest'
import {
  buildAccuracyGateBlockModel,
  classifyAccuracyGateReasonFromError,
  containsInsiderActionCue,
  resolveDashboardAccuracyGate,
  resolveDailyAccuracyGate,
  resolveDetailSummaryAccuracyGate,
  resolveHoldingsAccuracyGate,
  resolveResearchAccuracyGate,
  resolveTomorrowActionsAccuracyGate,
  resolveWeeklyPdfNarrativeAccuracyGate,
} from '../../src/lib/accuracyGateUi.js'

describe('lib/accuracyGateUi · B-008 brand voice register', () => {
  // B-008 (full-sweep 2026-05-25): user-facing gate labels migrated
  // from bureaucratic 機關公文式 register (`合規邊界 / 分析暫停`) to
  // investor-influencer register (`先保守看 / 分析依據不足`). Reason
  // codes (`insider-compliance` / `analysis-unavailable`) MUST stay
  // unchanged — only the user-facing labels move.
  it('B-008: insider-compliance reasonLabel renders 先保守看, not 合規邊界', () => {
    const model = buildAccuracyGateBlockModel({
      reason: 'insider-compliance',
      resource: 'thesis',
    })
    expect(model.reasonLabel).toBe('先保守看')
    expect(model.reasonLabel).not.toContain('合規邊界')
  })

  it('B-008: insider-compliance body uses softened 先保守看 phrasing', () => {
    const model = buildAccuracyGateBlockModel({
      reason: 'insider-compliance',
      resource: 'thesis',
      context: { portfolioLabel: '示範乙' },
    })
    expect(model.body).toContain('先保守看')
    expect(model.body).not.toContain('合規邊界')
    expect(model.body).toContain('只留狀態與風險')
  })

  it('B-008: analysis-unavailable reasonLabel renders 分析依據不足, not 分析暫停', () => {
    const model = buildAccuracyGateBlockModel({
      reason: 'analysis-unavailable',
      resource: 'thesis',
    })
    expect(model.reasonLabel).toBe('分析依據不足')
    expect(model.reasonLabel).not.toContain('分析暫停')
  })
})

describe('lib/accuracyGateUi', () => {
  it('detects insider action cues in analysis text', () => {
    expect(containsInsiderActionCue('這裡建議先減碼，再等拉回')).toBe(true)
    expect(containsInsiderActionCue('這裡只保留風險與待驗證事項')).toBe(false)
  })

  it('keeps retry enabled when the retry window is within five minutes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-24T10:00:00.000Z'))

    const copy = buildAccuracyGateBlockModel({
      reason: 'stale-data',
      resource: 'daily',
      context: {
        date: '2026/04/24',
        pendingCodes: ['2330'],
        retryCoolingDown: true,
        nextRetryAt: Date.now() + 4 * 60 * 1000,
      },
    })

    expect(copy.retryDisabled).toBe(false)
    expect(copy.body).toContain('之後重新檢查')

    vi.useRealTimers()
  })

  it('disables retry when backoff is longer than five minutes', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-24T10:00:00.000Z'))

    const copy = buildAccuracyGateBlockModel({
      reason: 'api-timeout',
      resource: 'research',
      context: {
        nextRetryAt: Date.now() + 6 * 60 * 1000,
      },
    })

    expect(copy.retryDisabled).toBe(true)

    vi.useRealTimers()
  })

  it('resolves daily stale-data gates from preliminary reports', () => {
    const gate = resolveDailyAccuracyGate({
      report: {
        id: 'daily-1',
        date: '2026/04/24',
        analysisStage: 't0-preliminary',
        finmindConfirmation: {
          expectedMarketDate: '2026-04-24',
          pendingCodes: ['2330'],
        },
        aiInsight: '先不要把結論講滿',
      },
      staleStatus: 'fresh',
    })

    expect(gate).toMatchObject({
      reason: 'stale-data',
      resource: 'daily',
    })
    expect(gate.context.pendingCodes).toEqual(['2330'])
  })

  it('does not gate daily analysis only because events are waiting for verification', () => {
    const gate = resolveDailyAccuracyGate({
      report: {
        id: 'daily-event-verification',
        date: '2026/04/24',
        analysisStage: 't1-confirmed',
        aiInsight: '今日收盤分析已完成，事件會持續自動驗證。',
        needsReview: [{ id: 'event-1', title: '法說會結果待驗證' }],
      },
      staleStatus: 'fresh',
    })

    expect(gate).toBeNull()
  })

  it('does not treat holding-level aging as stale report data for a complete t1 report', () => {
    const report = {
      id: 'daily-t1-with-aging-holding',
      date: '2026/07/23',
      analysisStage: 't1-confirmed',
      analysisStatus: 'succeeded',
      aiInsight: '今日收盤分析與個股判讀均已完成。',
    }

    expect(
      resolveDailyAccuracyGate({
        report,
        staleStatus: 'stale',
        staleStatusScope: 'holdings',
      })
    ).toBeNull()

    expect(
      resolveDailyAccuracyGate({
        report,
        staleStatus: 'stale',
        staleStatusScope: 'report',
      })
    ).toMatchObject({
      reason: 'stale-data',
      resource: 'daily',
    })

    expect(
      resolveDailyAccuracyGate({
        report: { ...report, analysisStage: 't0-preliminary' },
        staleStatus: 'stale',
        staleStatusScope: 'holdings',
      })
    ).toMatchObject({
      reason: 'stale-data',
      resource: 'daily',
    })
  })

  it('resolves research gates from missing fundamentals rows', () => {
    const gate = resolveResearchAccuracyGate({
      results: {
        code: '2330',
        name: '台積電',
        mode: 'single',
        summary: '研究摘要',
        rounds: [{ title: '基本面', content: '先看財報' }],
      },
      dataRefreshRows: [
        {
          code: '2330',
          name: '台積電',
          fundamentalStatus: '缺失',
          targetStatus: '缺少',
        },
      ],
    })

    expect(gate).toMatchObject({
      reason: 'fundamentals-incomplete',
      resource: 'research',
    })
  })

  it('uses FinMind degraded reasons for research gates when fallback is active', () => {
    const gate = resolveResearchAccuracyGate({
      results: {
        code: '2330',
        name: '台積電',
        mode: 'single',
        summary: '研究摘要',
      },
      dataRefreshRows: [
        {
          code: '2330',
          name: '台積電',
          fundamentalStatus: 'stale',
          degradedReason: 'api-timeout',
          fallbackAgeLabel: '昨天',
        },
      ],
    })

    expect(gate).toMatchObject({
      reason: 'api-timeout',
      resource: 'research',
      context: {
        provider: 'FinMind',
        fallbackAgeLabel: '昨天',
      },
    })
  })

  it('builds softer FinMind quota copy for data-source degraded states', () => {
    const copy = buildAccuracyGateBlockModel({
      reason: 'quota-exceeded',
      resource: 'research',
      context: {
        provider: 'FinMind',
        code: '2330',
        name: '台積電',
        fallbackAgeLabel: '昨天',
      },
    })

    expect(copy.body).toContain('FinMind')
    expect(copy.body).toBe('FinMind 本輪查詢額度已用盡。本輪未取得資料。')
    expect(copy.body).not.toMatch(/前一版|昨天/)
  })

  it('maps 401-style errors to auth-required instead of api-timeout', () => {
    const gate = resolveDailyAccuracyGate({
      report: {
        id: 'daily-auth',
        date: '2026/04/24',
        aiError: 'Unauthorized (401)',
      },
    })

    expect(gate).toMatchObject({
      reason: 'auth-required',
      resource: 'daily',
    })
  })

  it('classifies structured and legacy auth analyze errors before regex fallback', () => {
    expect(
      classifyAccuracyGateReasonFromError({
        status: 401,
        code: 'missing_auth_claim',
        message: '需要重新登入後才能開始 AI 分析。',
      })
    ).toBe('auth-required')
    expect(
      classifyAccuracyGateReasonFromError({
        status: 403,
        code: 'portfolio_forbidden',
        message: '需要重新登入後才能開始 AI 分析。',
      })
    ).toBe('auth-required')
    expect(classifyAccuracyGateReasonFromError('Missing or invalid auth claim')).toBe(
      'auth-required'
    )
    expect(
      classifyAccuracyGateReasonFromError({
        status: 500,
        message: 'AI 分析暫時沒有完成，請稍後再試。',
      })
    ).toBe('analysis-unavailable')
  })

  it('builds login guidance for auth-required accuracy gates', () => {
    const copy = buildAccuracyGateBlockModel({
      reason: 'auth-required',
      resource: 'thesis',
      context: {
        provider: 'FinMind',
        fallbackAgeLabel: '昨天',
      },
    })

    expect(copy.headline).toBe('需要重新登入 · 前往登入')
    expect(copy.requiresLogin).toBe(true)
    expect(copy.body).toContain('請重新登入後再試一次。')
  })

  it.each([
    ['thesis', { provider: 'FinMind', fallbackAgeLabel: '昨天' }],
    ['daily', {}],
    ['dashboard', { provider: 'FinMind', fallbackAgeLabel: '昨天' }],
  ])('gives one concrete login action for %s without promising recovery', (resource, context) => {
    const copy = buildAccuracyGateBlockModel({ reason: 'auth-required', resource, context })
    expect(copy.body).toMatch(/請重新登入後再試一次。$/)
    expect(copy.body).not.toContain('仍需確認')
    expect(copy.body).not.toContain('自動補正')
  })

  it('does not invent a login CTA when no real login action exists', () => {
    const copy = buildAccuracyGateBlockModel({
      reason: 'auth-required',
      resource: 'daily',
      context: {
        provider: 'FinMind',
        fallbackAgeLabel: '上一版',
        loginAvailable: false,
      },
    })

    expect(copy.headline).toBe('這輪分析沒有完成 · 可以重試')
    expect(copy.reasonLabel).toBe('授權沒跟上')
    expect(copy.requiresLogin).toBe(false)
    expect(copy.body).toContain('不是你需要手動登入')
  })

  it('D-13: does not emit dashboard fundamentals-incomplete or stale-data gate when FinMind has no failure', () => {
    const blocked = resolveDashboardAccuracyGate({
      holdingDossiers: [
        { code: '2330', freshness: { fundamentals: 'missing' } },
        { code: '2454', freshness: { fundamentals: 'aging' } },
      ],
      dataRefreshRows: [{ code: '2330' }, { code: '2454' }],
    })

    const passthrough = resolveDashboardAccuracyGate({
      holdingDossiers: [
        { code: '2330', freshness: { fundamentals: 'fresh' } },
        { code: '2454', freshness: { fundamentals: 'missing' } },
      ],
      dataRefreshRows: [{ code: '2454' }],
    })

    expect(blocked).toBeNull()
    expect(passthrough).toBeNull()
  })

  it('prefers FinMind degraded reasons for dashboard blocks when all dossiers are stale', () => {
    const gate = resolveDashboardAccuracyGate({
      holdingDossiers: [
        { code: '2330', freshness: { fundamentals: 'missing' } },
        { code: '2454', freshness: { fundamentals: 'aging' } },
      ],
      dataRefreshRows: [
        { code: '2330', degradedReason: 'quota-exceeded', fallbackAgeLabel: '昨天' },
        { code: '2454', degradedReason: 'quota-exceeded', fallbackAgeLabel: '昨天' },
      ],
    })

    expect(gate).toMatchObject({
      reason: 'quota-exceeded',
      resource: 'dashboard',
      context: {
        provider: 'FinMind',
      },
    })
  })

  it('resolves holdings gates from dossier-level FinMind degraded state', () => {
    const gate = resolveHoldingsAccuracyGate({
      holdingDossiers: [
        {
          code: '2330',
          finmindDegraded: {
            reason: 'api-timeout',
            fallbackAgeLabel: '昨天',
          },
        },
      ],
    })

    expect(gate).toMatchObject({
      reason: 'api-timeout',
      resource: 'thesis',
      context: {
        provider: 'FinMind',
        fallbackAgeLabel: '昨天',
      },
    })
  })

  it('prefers auth-required for holdings gates when FinMind returns 401-style degraded state', () => {
    const gate = resolveHoldingsAccuracyGate({
      holdingDossiers: [
        {
          code: '2330',
          finmindDegraded: {
            reason: 'auth-required',
          },
        },
      ],
    })

    expect(gate).toMatchObject({
      reason: 'auth-required',
      resource: 'thesis',
    })
  })

  it('resolves detail pane AI summary gates for insider action leakage', () => {
    const gate = resolveDetailSummaryAccuracyGate({
      summary: '建議先減碼，等拉回再買進',
      viewMode: 'insider-compressed',
      context: { portfolioLabel: '示範乙' },
    })

    expect(gate).toMatchObject({
      reason: 'insider-compliance',
      resource: 'detail',
    })
  })

  it('resolves tomorrow action gates for missing generated content with errors', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: [],
      error: 'timeout',
    })

    expect(gate).toMatchObject({
      reason: 'api-timeout',
      resource: 'tomorrow',
    })
  })

  // P5 #3 (Codex R0 D3 shape bug): pre-fix the resolver mapped
  // `item?.title/body/action` over string entries → empty text → no gate
  // signal for AI content that should have been gated. Test the actual
  // `tomorrowActionCard` shape from dailyAnalysisRuntime.
  it('P5 #3: resolveTomorrowActionsAccuracyGate detects insider language in tomorrowActionCard string arrays', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: {
        title: '明日動作卡',
        summary: '聚焦回穩確認',
        immediateActions: ['建議先減碼，等拉回再買進', '盯住成交量'],
        watchlist: ['台積電'],
        notes: [],
      },
      viewMode: 'insider-compressed',
      context: { portfolioLabel: '示範乙' },
    })
    expect(gate).toMatchObject({
      reason: 'insider-compliance',
      resource: 'tomorrow',
    })
  })

  it('P5 #3: resolveTomorrowActionsAccuracyGate treats null/empty actions as no-gate when no error', () => {
    expect(resolveTomorrowActionsAccuracyGate({ actions: null, error: '' })).toBeNull()
    expect(
      resolveTomorrowActionsAccuracyGate({
        actions: { immediateActions: [], watchlist: [], notes: [] },
        error: '',
      })
    ).toBeNull()
  })

  it('P5 #3: resolveTomorrowActionsAccuracyGate handles legacy object-array shape', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: [{ title: '建議先減碼，等拉回再買進' }],
      viewMode: 'insider-compressed',
    })
    expect(gate).toMatchObject({
      reason: 'insider-compliance',
      resource: 'tomorrow',
    })
  })

  // R2 (Codex R1 P1 — error precedence) — pre-R2 a populated tomorrow
  // card silenced the timeout signal because the resolver only checked
  // error when text was empty.
  it('R2: hard error gates even when text is non-empty (precedence flipped)', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: { title: '明日動作卡', immediateActions: ['量增 30% 維持觀察'] },
      error: 'timeout',
      viewMode: 'retail',
    })
    expect(gate).toMatchObject({ reason: 'api-timeout', resource: 'tomorrow' })
  })

  it('R2: insider compliance still wins over hard error (compliance is mandatory)', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: { immediateActions: ['建議先減碼'] },
      error: 'timeout',
      viewMode: 'insider-compressed',
    })
    expect(gate).toMatchObject({ reason: 'insider-compliance' })
  })

  // R2 (Codex R1 P1 + hostile-UX P2 — object error normalization) —
  // pre-R2 `toText(error)` stripped structured fields → all classified
  // as `analysis-unavailable`.
  it('R2: object-shaped error with status 401 classifies as auth-required', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: null,
      error: { status: 401, code: 'missing_auth_claim' },
    })
    expect(gate).toMatchObject({ reason: 'auth-required' })
  })

  it('R2: object-shaped error with status 429 classifies as quota-exceeded', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: null,
      error: { status: 429, message: 'quota exceeded' },
    })
    expect(gate).toMatchObject({ reason: 'quota-exceeded' })
  })

  it('R2: object-shaped timeout error classifies as api-timeout (not analysis-unavailable)', () => {
    const gate = resolveTomorrowActionsAccuracyGate({
      actions: null,
      error: { message: 'AI 分析逾時，請稍後再試。', code: '20' },
    })
    expect(gate).toMatchObject({ reason: 'api-timeout' })
  })

  // R2 (Codex hostile-UX P1 — 布局 regex tightening) — pre-R2 standalone
  // `布局/佈局` matched neutral factual mentions like `公司 AI 伺服器布局完整`.
  it('R2: factual `布局` mention does NOT trigger insider-compliance', () => {
    expect(
      resolveDetailSummaryAccuracyGate({
        summary: '公司 AI 伺服器布局完整，營收占比提升',
        viewMode: 'insider-compressed',
      })
    ).toBeNull()
    expect(
      resolveTomorrowActionsAccuracyGate({
        actions: { summary: '觀察供應鏈布局是否延續', watchlist: ['AI 伺服器布局完整'] },
        viewMode: 'insider-compressed',
      })
    ).toBeNull()
  })

  it('R2: investor-action `布局` phrasing still triggers insider-compliance', () => {
    // `先布局 / 分批布局 / 逢低布局 / 逐步布局 / 重新布局 / 建議布局` are real
    // investor advice — must still be gated in insider-compressed mode.
    for (const phrase of ['先布局台股 AI', '分批布局看遠期', '逢低布局', '重新布局組合']) {
      const gate = resolveDetailSummaryAccuracyGate({
        summary: phrase,
        viewMode: 'insider-compressed',
      })
      expect(gate, `expected insider gate for "${phrase}"`).toMatchObject({
        reason: 'insider-compliance',
      })
    }
  })

  it('resolves weekly PDF narrative gates for insider action leakage', () => {
    const gate = resolveWeeklyPdfNarrativeAccuracyGate({
      narrative: '本週可考慮加碼並設定停損',
      viewMode: 'insider-compressed',
    })

    expect(gate).toMatchObject({
      reason: 'insider-compliance',
      resource: 'weekly',
    })
  })

  describe('Audit Phase 2A trust-layer (E3 + D1)', () => {
    it('gates daily report when accuracyDebriefAudit.complied=false (E3+F1)', () => {
      // Audit Phase 2A — `provided: true, complied: false` means a debrief
      // payload was injected into the prompt but the AI did not cite past
      // mistake markers. Previously the visible UI ignored the saved audit
      // and rendered `準確性閘門 ✓`. Now it must route to a distinct gate.
      const gate = resolveDailyAccuracyGate({
        report: {
          id: 'daily-debrief-ignored',
          date: '2026/05/14',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂。',
          accuracyDebriefAudit: {
            provided: true,
            complied: false,
            citedDates: [],
            citedTitles: [],
          },
        },
        staleStatus: 'fresh',
      })

      expect(gate).toMatchObject({
        reason: 'accuracy-debrief-ignored',
        resource: 'daily',
      })
      expect(gate.context.citedDates).toEqual([])
    })

    it('does NOT gate when accuracyDebriefAudit was not provided (no debrief required)', () => {
      const gate = resolveDailyAccuracyGate({
        report: {
          id: 'daily-no-debrief',
          date: '2026/05/14',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂。',
          accuracyDebriefAudit: { provided: false, complied: false },
        },
        staleStatus: 'fresh',
      })

      expect(gate).toBeNull()
    })

    it('does NOT gate when accuracyDebriefAudit.complied=true (AI cited past misses)', () => {
      const gate = resolveDailyAccuracyGate({
        report: {
          id: 'daily-debrief-complied',
          date: '2026/05/14',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂，並引用 [#debrief:1] 過往誤判。',
          accuracyDebriefAudit: {
            provided: true,
            complied: true,
            citedDates: ['2026-05-10'],
            citedTitles: ['昨日提到 2330 進場結果回測未跑'],
          },
        },
        staleStatus: 'fresh',
      })

      expect(gate).toBeNull()
    })

    it('gates daily report when convictionGateStatus=too-many-high-conviction (D1)', () => {
      // Audit Phase 2A — the batch runner sets this status when AI emits
      // more high-conviction rows than STOCK_SIGNAL_CONVICTION_HIGH_LIMIT.
      // Previously this was silent and the report still rendered as FULL.
      const gate = resolveDailyAccuracyGate({
        report: {
          id: 'daily-conviction-overflow',
          date: '2026/05/14',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂。',
          stockSignalMeta: {
            contractEnabled: true,
            convictionGateStatus: 'too-many-high-conviction',
            convictionHighCount: 8,
            convictionGateLimit: 5,
          },
        },
        staleStatus: 'fresh',
      })

      expect(gate).toMatchObject({
        reason: 'conviction-gate-failed',
        resource: 'daily',
      })
      expect(gate.context).toMatchObject({
        convictionHighCount: 8,
        convictionGateLimit: 5,
      })
    })

    it('does NOT gate when conviction count is under the limit', () => {
      const gate = resolveDailyAccuracyGate({
        report: {
          id: 'daily-conviction-ok',
          date: '2026/05/14',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂。',
          stockSignalMeta: {
            contractEnabled: true,
            convictionGateStatus: '',
            convictionHighCount: 3,
            convictionGateLimit: 5,
          },
        },
        staleStatus: 'fresh',
      })

      expect(gate).toBeNull()
    })

    it('gates daily report when accuracyDebriefAudit.complied is null / undefined (Codex R1 P2)', () => {
      // Audit Phase 2A R2 — the explicit-fail gate (`complied === false`
      // only) was too rigid. Future shapes with `complied: null` /
      // `undefined` / `partiallyComplied` slipped through as passing.
      // Now `provided === true` and `complied !== true` is the gate.
      const gateNull = resolveDailyAccuracyGate({
        report: {
          id: 'daily-debrief-null',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂。',
          accuracyDebriefAudit: { provided: true, complied: null },
        },
      })
      expect(gateNull).toMatchObject({ reason: 'accuracy-debrief-ignored' })

      const gateUndefined = resolveDailyAccuracyGate({
        report: {
          id: 'daily-debrief-undefined',
          analysisStage: 't1-confirmed',
          aiInsight: '今日結論已收斂。',
          accuracyDebriefAudit: { provided: true },
        },
      })
      expect(gateUndefined).toMatchObject({ reason: 'accuracy-debrief-ignored' })
    })

    it('stale-data gate takes precedence over debrief / conviction gates', () => {
      // When the report is still t0-preliminary with pending finmind
      // confirmations, the stale-data gate must fire first. Otherwise
      // the user sees a misleading "debrief ignored" message on a
      // report that is still waiting for upstream data.
      const gate = resolveDailyAccuracyGate({
        report: {
          id: 'daily-preliminary-with-debrief-fail',
          date: '2026/05/14',
          analysisStage: 't0-preliminary',
          finmindConfirmation: {
            expectedMarketDate: '2026-05-14',
            pendingCodes: ['2330'],
          },
          aiInsight: '先不要把結論講滿',
          accuracyDebriefAudit: { provided: true, complied: false },
          stockSignalMeta: { convictionGateStatus: 'too-many-high-conviction' },
        },
        staleStatus: 'fresh',
      })

      expect(gate).toMatchObject({ reason: 'stale-data', resource: 'daily' })
    })
  })
})

it('#1478 preserves known analysis-unavailable instead of asserting a timeout', () => {
  const dossier = {
    code: '2330',
    freshness: { fundamentals: 'stale' },
    finmindDegraded: { reason: 'analysis-unavailable' },
    finmind: { datasets: { revenue: { error: { reason: 'analysis-unavailable' } } } },
  }
  const gates = [
    resolveHoldingsAccuracyGate({ holdingDossiers: [dossier] }),
    resolveDashboardAccuracyGate({
      holdingDossiers: [dossier],
      dataRefreshRows: [{ degradedReason: 'analysis-unavailable' }],
    }),
  ]
  for (const gate of gates) {
    expect(gate.reason).toBe('analysis-unavailable')
    expect(buildAccuracyGateBlockModel(gate).body).not.toMatch(/逾時|前一版/)
  }
})

it('#1478 failure rows do not replace existing authentication guidance', () => {
  const copy = buildAccuracyGateBlockModel({
    reason: 'auth-required',
    resource: 'thesis',
    context: {
      provider: 'FinMind',
      loginAvailable: true,
      failureRows: [{ reason: 'quota-exceeded' }],
    },
  })
  expect(copy.body).toContain('重新登入')
  expect(copy.body).not.toBe('本輪資料查詢未完成，請參閱各筆來源與狀態。')
})

describe('F1-fix-1 · dashboard FinMind failure banner copy', () => {
  it.each([
    ['quota-exceeded', '查詢額度已用盡'],
    ['api-timeout', '查詢逾時'],
    ['auth-required', '需要重新登入'],
  ])('reports fundamentals gap without contradicting headline for %s', (reason, reasonLabel) => {
    const copy = buildAccuracyGateBlockModel({
      reason,
      resource: 'dashboard',
      context: { provider: 'FinMind', loginAvailable: true },
    })
    expect(copy.resourceLabel).toBe('財報／營收')
    expect(copy.headline).toBe(`財報／營收這次沒抓到（${reasonLabel}），跟大盤比不受影響。`)
    expect(copy.body).toContain('跟大盤比不受影響')
    const combined = `${copy.resourceLabel} ${copy.headline} ${copy.body}`
    expect(combined).not.toContain('首頁 headline')
    expect(combined).not.toContain('暫時不給')
    expect(combined).not.toContain('避免幻覺')
  })
})
