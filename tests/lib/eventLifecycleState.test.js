// @ts-check
import { describe, expect, it } from 'vitest'
import { calculateEventCountdown, selectEventLifecycleState } from '../../src/lib/eventCountdown.js'
import { getReviewMeta, resolveEventFeedMeta } from '../../src/lib/eventsPanelHelpers.js'

describe('event lifecycle state machine', () => {
  const fridayEvent = {
    date: '2026-07-17',
    trackingStart: '2026-07-17',
    status: 'tracking',
    correct: null,
  }

  it('uses banked closes, not elapsed trading days, for the Friday-to-Wednesday review boundary', () => {
    const monday = new Date('2026-07-20T12:00:00+08:00')
    const wednesday = new Date('2026-07-22T12:00:00+08:00')
    const mondayClose = { date: '2026/07/20', prices: { 2330: 600 } }
    const tuesdayClose = { date: '2026/07/21', prices: { 2330: 610 } }
    const wednesdayClose = { date: '2026/07/22', prices: { 2330: 620 } }
    const twoBankedCloses = {
      ...fridayEvent,
      priceHistory: [mondayClose, tuesdayClose],
    }
    const threeBankedCloses = {
      ...fridayEvent,
      priceHistory: [mondayClose, tuesdayClose, wednesdayClose],
    }

    expect(
      selectEventLifecycleState({ ...fridayEvent, priceHistory: [mondayClose] }, monday)
    ).toMatchObject({
      state: 'tracking',
      observationTradingDays: 1,
      bankedCloseDates: ['2026-07-20'],
      reviewReady: false,
    })
    expect(
      calculateEventCountdown({ ...fridayEvent, priceHistory: [mondayClose] }, monday)
    ).toMatchObject({
      daysUntil: -3,
      autoReviewReady: false,
    })
    expect(
      getReviewMeta({ ...fridayEvent, priceHistory: [mondayClose] }, { now: monday }).label
    ).toBe('追蹤中')

    expect(selectEventLifecycleState(twoBankedCloses, wednesday)).toMatchObject({
      state: 'tracking',
      observationTradingDays: 2,
      bankedCloseDates: ['2026-07-20', '2026-07-21'],
      reviewReady: false,
    })
    expect(calculateEventCountdown(twoBankedCloses, wednesday)).toMatchObject({
      daysUntil: -5,
      autoReviewReady: false,
    })
    expect(getReviewMeta(twoBankedCloses, { now: wednesday }).label).toBe('追蹤中')

    expect(selectEventLifecycleState(threeBankedCloses, wednesday)).toMatchObject({
      state: 'tracking',
      observationTradingDays: 3,
      bankedCloseDates: ['2026-07-20', '2026-07-21', '2026-07-22'],
      reviewReady: true,
    })
    expect(calculateEventCountdown(threeBankedCloses, wednesday)).toMatchObject({
      daysUntil: -5,
      autoReviewReady: true,
    })
    expect(getReviewMeta(threeBankedCloses, { now: wednesday }).label).toBe('待驗證')
  })

  it('does not bank duplicate, non-trading, future, or unusable close rows', () => {
    const lifecycle = selectEventLifecycleState(
      {
        ...fridayEvent,
        priceHistory: [
          { date: '2026/07/20', prices: { 2330: 600 } },
          { date: '2026-07-20', prices: { 2330: 601 } },
          { date: '2026/07/19', prices: { 2330: 590 } },
          { date: '2026/07/21', prices: { 2330: null } },
          { date: '2026/07/23', prices: { 2330: 630 } },
        ],
      },
      new Date('2026-07-22T12:00:00+08:00')
    )

    expect(lifecycle).toMatchObject({
      observationTradingDays: 1,
      bankedCloseDates: ['2026-07-20'],
      reviewReady: false,
    })
  })

  it('never reopens a terminal verdict just because its event date is old', () => {
    const now = new Date('2026-07-22T12:00:00+08:00')
    const verified = { ...fridayEvent, status: 'closed', correct: true }
    const unverified = { ...fridayEvent, status: 'closed', correct: null }

    expect(selectEventLifecycleState(verified, now)).toMatchObject({
      state: 'verified_hit',
      reviewReady: false,
    })
    expect(getReviewMeta(verified, { now }).label).toBe('驗證命中')
    expect(selectEventLifecycleState(unverified, now)).toMatchObject({
      state: 'unverified',
      reviewReady: false,
    })
    expect(getReviewMeta(unverified, { now }).label).toBe('未驗證')
  })

  it('projects source as-of and freshness from the same normalized state', () => {
    const event = {
      ...fridayEvent,
      sourceUpdatedAt: '2026-07-17T16:30:00.000Z',
      priceHistory: [{ date: '2026/07/20', prices: { 2330: 600 } }],
    }
    const lifecycle = selectEventLifecycleState(event, new Date('2026-07-22T12:00:00+08:00'))

    expect(lifecycle.sourceAsOf).toBe('2026-07-18')
    expect(lifecycle.observationAsOf).toBe('2026-07-20')
    expect(lifecycle.asOf).toBe('2026-07-20')
    expect(resolveEventFeedMeta([event], new Date('2026-07-22T12:00:00+08:00'))).toMatchObject({
      status: 'stale',
      resolvedTradingDay: '2026-07-18',
    })
  })
})
