// @vitest-environment node
// @ts-check
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeScheduleFixture } from '../fixtures/missing-data-sinks/schedule-sources.mjs'
import { validateScheduleSources } from '../../scripts/lib/missing-data-schedule-sources.mjs'
import {
  missingDataToken,
  isMissingDataToken,
  renderMissingDataToken,
  missingDataSchedule,
  resolveDailyMissingDataToken,
} from '../../src/lib/missingDataCopy.js'
import { resolveDailyAccuracyGate } from '../../src/lib/accuracyGateUi.js'

describe('#1124 runtime token and schedule contracts', () => {
  it('uses a runtime brand; JSDoc, clones, fabricated objects and raw text cannot mint a token', () => {
    const token = missingDataToken('unavailable')
    expect(isMissingDataToken(token)).toBe(true)
    expect(Object.isFrozen(token)).toBe(true)
    expect(renderMissingDataToken(token).body).toBe('現有資料不足以支持完整結論。')
    for (const fake of ['稍後會完整', { ...token }, Object.create(token), { id: 'unavailable' }]) {
      expect(isMissingDataToken(fake)).toBe(false)
      expect(() => renderMissingDataToken(fake)).toThrow('raw strings')
    }
    expect(() => missingDataToken('任意新文案')).toThrow('unknown missing-data token')
    expect(() => missingDataToken({ toString: () => 'unavailable' })).toThrow(
      'unknown missing-data token'
    )
  })
  it('schedule enum binds managed job/unit and action identity separately', () => {
    const token = missingDataToken('incomplete')
    const timer = missingDataSchedule({
      kind: 'scheduled',
      job: 'daily-confirmation',
      unit: 'jcv-confirm-daily-report.timer',
    })
    const action = missingDataSchedule({
      kind: 'action-triggered',
      action: 'AccuracyGateBlock.onRetry',
    })
    expect(renderMissingDataToken(token, timer).nextCheck).toBe('依排程再次檢查；以當次回應為準。')
    expect(renderMissingDataToken(token, action).nextCheck).toBe('操作後重新檢查；以當次回應為準。')
    for (const fake of [
      { kind: 'scheduled', job: 'daily-confirmation', unit: 'jcv-collect-close.timer' },
      { kind: 'scheduled', action: 'AccuracyGateBlock.onRetry' },
      {
        kind: 'scheduled',
        job: { toString: () => 'daily-confirmation' },
        unit: 'jcv-confirm-daily-report.timer',
      },
      {
        kind: 'action-triggered',
        job: 'daily-confirmation',
        unit: 'jcv-confirm-daily-report.timer',
      },
      { kind: 'action-triggered', action: 'timer' },
      { kind: '明早資料就齊' },
      {
        kind: 'scheduled',
        job: 'daily-confirmation',
        unit: 'jcv-confirm-daily-report.timer',
        text: '資料會齊',
      },
    ])
      expect(() => missingDataSchedule(fake)).toThrow()
    expect(() => renderMissingDataToken(token, { ...timer })).toThrow('unvalidated schedule')
    let reads = 0
    expect(() =>
      missingDataSchedule({
        get kind() {
          return ++reads === 1 ? 'scheduled' : 'action-triggered'
        },
        job: 'daily-confirmation',
        unit: 'jcv-confirm-daily-report.timer',
      })
    ).not.toThrow()
    expect(reads).toBe(1)
  })
  it('fixture flows through the real daily resolver with its actual context, not a Cartesian product', () => {
    const context = {
      report: {
        date: '2026/10/15',
        analysisStage: 't0-preliminary',
        finmindConfirmation: { expectedMarketDate: '2026-10-15', pendingCodes: ['2330'] },
      },
      autoConfirmState: {
        status: 'cooldown',
        nextProbeAt: Date.parse('2026-10-16T01:00:00+08:00'),
      },
    }
    const gate = resolveDailyAccuracyGate(context)
    expect(gate.reason).toBe('stale-data')
    expect(gate.context.pendingCodes).toEqual(['2330'])
    expect(gate.context.retryCoolingDown).toBe(true)
    expect(resolveDailyMissingDataToken(context).id).toBe('incomplete')
    expect(resolveDailyMissingDataToken({ report: null })).toBe(null)
    const authContext = { report: { aiError: { status: 401, message: 'unauthorized' } } }
    expect(resolveDailyAccuracyGate(authContext).reason).toBe('auth-required')
    expect(resolveDailyMissingDataToken(authContext)).toBe(null)
  })
})

// Source validator contract runs only on a private, fixed fixture; the live UI
// callback syntax and deployment source are report inputs, never a green oracle.
describe('#1124 schedule source diagnostic on fixed inputs', () => {
  it('validates source identities and reports a missing managed timer', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'schedule-source-'))
    try {
      writeScheduleFixture(root)
      expect(validateScheduleSources(root)).toEqual([])
      fs.writeFileSync(
        path.join(root, 'deploy/install-cron-systemd.sh'),
        'TIMERS=(\njcv-other\n)\n'
      )
      expect(validateScheduleSources(root).some((x) => x.code === 'SCHEDULE_SOURCE')).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
