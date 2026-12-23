import { describe, it, expect } from 'vitest'
import {
  autoReviewEvent,
  buildEventStockOutcomes,
  eventDirectionsMatch,
  inferEventActual,
  isAutoNeutralEvent,
  normalizeEventDirectionLabel,
  normalizeEventRecord,
} from '../../src/lib/eventUtils.js'
import { feedbackToKnowledge } from '../../src/lib/backtestRuntime.js'

describe('autoReviewEvent', () => {
  const baseEvent = {
    id: 'evt-1',
    title: '台積電法說會',
    status: 'tracking',
    pred: 'up',
    stocks: ['2330|台積電'],
    priceAtEvent: { 2330: 580 },
    trackingStart: '2026/03/01',
    date: '2026/03/01',
  }

  it('returns closed event with correct=true when pred matches actual direction', () => {
    const priceAtExit = { 2330: 620 }
    const result = autoReviewEvent(baseEvent, priceAtExit, { today: '2026/04/12' })

    expect(result.status).toBe('closed')
    expect(result.actual).toBe('up')
    expect(result.correct).toBe(true)
    expect(result.exitDate).toBe('2026/04/12')
    expect(result.priceAtExit).toEqual(priceAtExit)
    expect(result.autoReviewed).toBe(true)
  })

  it('uses equal-weighted per-stock returns for multi-stock actual direction', () => {
    const event = {
      ...baseEvent,
      id: 'evt-basket',
      title: 'AI 散熱與 ASIC basket',
      stocks: ['奇鋐 3017', '創意 3443'],
      pred: 'up',
      priceAtEvent: { 3017: 600, 3443: 20 },
    }
    const priceAtExit = { 3017: 594, 3443: 22 }

    expect(inferEventActual(event.priceAtEvent, priceAtExit)).toBe('up')

    const result = autoReviewEvent(event, priceAtExit, { today: '2026/04/12' })
    expect(result.actual).toBe('up')
    expect(result.correct).toBe(true)
    expect(result.autoReviewed).toBe(true)
  })

  it('skips missing multi-stock price pairs instead of averaging unrelated prices', () => {
    const event = {
      ...baseEvent,
      id: 'evt-partial-basket',
      stocks: ['奇鋐 3017', '創意 3443'],
      pred: 'up',
      priceAtEvent: { 3017: 600, 3443: 20 },
    }

    expect(inferEventActual(event.priceAtEvent, { 3443: 22 })).toBe('up')
    expect(autoReviewEvent(event, { 9999: 100 }, { today: '2026/04/12' })).toBeNull()
  })

  it('returns closed event with correct=false when pred does not match actual', () => {
    const priceAtExit = { 2330: 540 }
    const result = autoReviewEvent(baseEvent, priceAtExit, { today: '2026/04/12' })

    expect(result.status).toBe('closed')
    expect(result.actual).toBe('down')
    expect(result.correct).toBe(false)
    expect(result.autoReviewed).toBe(true)
  })

  it('handles neutral outcome (±1%)', () => {
    const priceAtExit = { 2330: 582 } // +0.3%
    const result = autoReviewEvent(baseEvent, priceAtExit, { today: '2026/04/12' })

    expect(result.actual).toBe('neutral')
    expect(result.correct).toBe(false) // pred=up but actual=neutral
  })

  it('keeps single-stock threshold behavior', () => {
    expect(inferEventActual({ 2330: 100 }, { 2330: 99 })).toBe('neutral')
    expect(inferEventActual({ 2330: 100 }, { 2330: 98.9 })).toBe('down')
  })

  it('normalizes pred=flat with actual=neutral so true flat events are correct', () => {
    const event = { ...baseEvent, pred: 'flat', priceAtEvent: { 2330: 580 } }
    const priceAtExit = { 2330: 582 } // +0.3%
    const result = autoReviewEvent(event, priceAtExit, { today: '2026/04/12' })

    expect(result.actual).toBe('neutral')
    expect(result.correct).toBe(true)

    const outcomes = buildEventStockOutcomes(result)
    expect(outcomes[0]).toEqual(
      expect.objectContaining({
        predicted: 'neutral',
        actual: 'neutral',
        outcomeLabel: 'supported',
        thesisHeld: true,
      })
    )

    const feedback = feedbackToKnowledge([
      { correct: result.correct, matchedRules: ['event-flat-neutral'] },
    ])
    expect(feedback.adjustments).toEqual([{ ruleKey: 'event-flat-neutral', delta: 0.02 }])
  })

  it('keeps up vs down as incorrect after direction normalization', () => {
    const result = autoReviewEvent(baseEvent, { 2330: 540 }, { today: '2026/04/12' })

    expect(result.actual).toBe('down')
    expect(result.correct).toBe(false)
  })

  it('normalizes known direction aliases without broadening unknown labels', () => {
    expect(normalizeEventDirectionLabel('flat')).toBe('neutral')
    expect(normalizeEventDirectionLabel('rise')).toBe('up')
    expect(normalizeEventDirectionLabel('fall')).toBe('down')
    expect(normalizeEventDirectionLabel('sideways')).toBe('neutral')
    expect(normalizeEventDirectionLabel('mystery')).toBeNull()
    expect(eventDirectionsMatch('mystery', 'mystery')).toBe(false)
  })

  it('handles pred=down correctly', () => {
    const event = { ...baseEvent, pred: 'down' }
    const priceAtExit = { 2330: 540 }
    const result = autoReviewEvent(event, priceAtExit, { today: '2026/04/12' })

    expect(result.actual).toBe('down')
    expect(result.correct).toBe(true)
  })

  it('returns null when priceAtEvent is missing', () => {
    const event = { ...baseEvent, priceAtEvent: null }
    const result = autoReviewEvent(event, { 2330: 600 }, { today: '2026/04/12' })
    expect(result).toBeNull()
  })

  it('returns null when priceAtExit is empty', () => {
    const result = autoReviewEvent(baseEvent, {}, { today: '2026/04/12' })
    expect(result).toBeNull()
  })

  it('returns null when entry and exit stock codes have no overlap', () => {
    // P0 fix: mismatched codes would produce meaningless direction
    const result = autoReviewEvent(baseEvent, { 9999: 100 }, { today: '2026/04/12' })
    expect(result).toBeNull()
  })

  it('returns null when event has no pred', () => {
    const event = { ...baseEvent, pred: undefined }
    const result = autoReviewEvent(event, { 2330: 600 }, { today: '2026/04/12' })
    expect(result).toBeNull()
  })

  it('returns null for non-tracking events', () => {
    const event = { ...baseEvent, status: 'closed' }
    const result = autoReviewEvent(event, { 2330: 600 }, { today: '2026/04/12' })
    expect(result).toBeNull()
  })

  it('C-fix-14 item 2: never scores auto-neutral events or news, and converts stored autoReviewed neutral events while keeping pred', () => {
    const autoRev = {
      ...baseEvent,
      id: 'rev-2026-12-10',
      source: 'auto-calendar',
      recordType: 'event',
      pred: 'neutral',
      priceAtEvent: { 2330: 100 },
    }
    expect(autoReviewEvent(autoRev, { 2330: 103 }, { today: '2026/12/24' })).toBeNull()
    expect(autoReviewEvent(autoRev, { 2330: 100.5 }, { today: '2026/12/24' })).toBeNull()
    expect(
      autoReviewEvent(
        { ...baseEvent, source: 'finmind-news', recordType: 'news' },
        { 2330: 620 },
        { today: '2026/12/24' }
      )
    ).toBeNull()

    const converted = normalizeEventRecord({
      ...autoRev,
      status: 'closed',
      autoReviewed: true,
      correct: false,
      actual: 'up',
    })
    expect(converted).toMatchObject({
      status: 'closed',
      recordType: 'event',
      pred: 'neutral',
      correct: null,
      autoReviewed: false,
      autoClosed: true,
      autoClosedReason: '日期已過，沒有寫預測，不判對錯',
      verificationStatus: 'not-applicable',
    })
  })

  it('C-fix-15 item 2: classifies active tracking events without pred as events instead of news', () => {
    const tracked = normalizeEventRecord({
      id: 'partial-dated',
      title: 'synthetic',
      date: '2026-10-13',
      trackingStart: '2026/10/13',
      status: 'tracking',
      stocks: ['3443 mock'],
      priceAtEvent: { 3443: 210 },
      priceHistory: [],
    })
    expect(tracked.recordType).toBe('event')
    expect(tracked.status).toBe('tracking')
    expect(isAutoNeutralEvent(tracked)).toBe(false)

    const plainNews = normalizeEventRecord({
      id: 'plain-news',
      title: '市場快訊',
      date: '2026-10-13',
      status: 'pending',
      stocks: ['2330 台積電'],
    })
    expect(plainNews.recordType).toBe('news')

    const explicitNews = normalizeEventRecord({
      id: 'explicit-news',
      title: '新聞',
      date: '2026-10-13',
      recordType: 'news',
      status: 'tracking',
      trackingStart: '2026/10/13',
      priceAtEvent: { 2330: 100 },
    })
    expect(explicitNews.recordType).toBe('news')
  })
})
