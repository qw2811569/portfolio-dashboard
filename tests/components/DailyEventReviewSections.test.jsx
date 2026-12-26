// @ts-check
// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BrainAuditSection,
  EventAssessments,
} from '../../src/components/reports/DailyEventReviewSections.jsx'
import { DailyReportEvidenceSections } from '../../src/components/reports/DailyReportEvidenceSections.jsx'

function buildAssessment(confidence) {
  return {
    eventId: 'evt-1',
    title: '台積電法說評估',
    note: '持續觀察資本支出。',
    todayImpact: 'positive',
    confidence,
  }
}

describe('PD-85 item #11 · DailyEventReviewSections confidence display', () => {
  afterEach(() => {
    cleanup()
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['empty string', ''],
    ['whitespace string', '   '],
    ['em-dash', '—'],
    ['hyphen', '-'],
    ['garbage text', 'abc'],
    ['boolean true', true],
    ['divide by zero fraction', '8/0'],
    ['double percent', '80%%'],
  ])('EventAssessments hides confidence when value is %s (no 0% or NaN%)', (_label, confidence) => {
    render(
      <EventAssessments assessments={[buildAssessment(confidence)]} onNavigate={vi.fn()} />
    )

    expect(screen.getByText('台積電法說評估')).toBeInTheDocument()
    expect(screen.queryByText(/信心度/)).not.toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('NaN%')
  })

  it.each([
    ['percent string 80%', '80%', '信心度 80%'],
    ['fraction 8/10', '8/10', '信心度 80%'],
    ['numeric 80', 80, '信心度 80%'],
    ['string numeric 80', '80', '信心度 80%'],
    ['percent string 1%', '1%', '信心度 1%'],
    ['ratio 0.72', 0.72, '信心度 72%'],
    ['ratio 0.8', 0.8, '信心度 80%'],
    ['ratio 1', 1, '信心度 100%'],
    ['genuine zero 0', 0, '信心度 0%'],
  ])('EventAssessments formats %s as %s', (_label, confidence, expected) => {
    render(
      <EventAssessments assessments={[buildAssessment(confidence)]} onNavigate={vi.fn()} />
    )

    expect(screen.getByText(expected)).toBeInTheDocument()
  })

  it('DailyReportEvidenceSections (expanded) renders formatted and hides unreadable confidence', () => {
    render(
      <DailyReportEvidenceSections
        variant="partial"
        report={{
          id: 'daily-ev-conf',
          date: '2026/05/29',
          time: '18:40',
          aiInsight: '摘要',
          analysisStatus: 'succeeded',
          analysisStage: 't1-confirmed',
          finmindDataCount: 3,
          eventAssessments: [
            { ...buildAssessment('80%'), eventId: 'evt-pct', title: '事件甲' },
            { ...buildAssessment('—'), eventId: 'evt-bad', title: '事件乙' },
          ],
        }}
        acceptedRowKinds={['ai', 'fallback']}
        canShowDataSections
        canShowActions
        dailyExpanded
      />
    )

    expect(screen.getByText('事件甲')).toBeInTheDocument()
    expect(screen.getByText('信心度 80%')).toBeInTheDocument()
    expect(screen.getByText('事件乙')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('NaN%')
    expect(screen.queryByText('信心度 0%')).not.toBeInTheDocument()
  })

  it.each([
    ['numeric 80', 80, '信心度 80%'],
    ['normalized 1 stays 1%', 1, '信心度 1%'],
    ['genuine zero 0', 0, '信心度 0%'],
    ['percent string 80%', '80%', '信心度 80%'],
    ['fraction 8/10', '8/10', '信心度 80%'],
  ])('BrainAuditSection formats %s as %s', (_label, confidence, expected) => {
    render(
      <BrainAuditSection
        brainAudit={{
          validatedRules: [{ id: 'rule-1', text: '規則甲', confidence }],
        }}
      />
    )

    expect(screen.getByText(expected)).toBeInTheDocument()
  })

  it.each([
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])('BrainAuditSection hides unreadable confidence=%s', (_label, confidence) => {
    render(
      <BrainAuditSection
        brainAudit={{
          validatedRules: [{ id: 'rule-1', text: '規則甲', confidence }],
        }}
      />
    )

    expect(screen.getByText('規則甲')).toBeInTheDocument()
    expect(screen.queryByText(/信心度/)).not.toBeInTheDocument()
  })
})
