// @ts-check
import { useMemo } from 'react'
import {
  buildTimelineEvents,
  DEFAULT_TIMELINE_WINDOW,
  getTimelineWindowMeta,
  normalizeTimelineHoldingCodeSet,
} from '../../lib/newsTimelineHelpers.js'
import { useIsMobile } from '../../hooks/useIsMobile.js'
import { TimelineLanePills } from './NewsTimelineControls.jsx'
import { InformationTimelineDesktop, InformationTimelineMobile } from './NewsTimelineViews.jsx'

function getTimelineEmptyTitle(timelineWindow) {
  if (timelineWindow === 'week') return '近 3 天～未來 7 天沒有可定位事件。'
  if (timelineWindow === 'quarter') return '近 3 天～未來 90 天沒有可定位事件。'
  if (timelineWindow === 'all') return '沒有任何可定位事件。'
  return '近 3 天～未來 30 天沒有可定位事件。'
}

/**
 * @param {{
 *   filteredEvents?: any[],
 *   newsEvents?: any[],
 *   activeLane?: string,
 *   setActiveLane?: (code: string) => void,
 *   timelineWindow?: string,
 *   promptIncludedEventIds?: Set<string>,
 *   onOpenEvent?: (event: any, trigger?: HTMLElement) => void,
 *   holdingCodes?: unknown[],
 *   activeHoldingCode?: string,
 * }} props
 */
export function InformationTimelineSection({
  filteredEvents = [],
  newsEvents = [],
  activeLane = 'all',
  setActiveLane = () => {},
  timelineWindow = DEFAULT_TIMELINE_WINDOW,
  promptIncludedEventIds = new Set(),
  onOpenEvent = () => {},
  holdingCodes = [],
  activeHoldingCode = '',
}) {
  const isMobile = useIsMobile()
  const hasHoldingScope =
    Boolean(String(activeHoldingCode || '').trim()) ||
    normalizeTimelineHoldingCodeSet(holdingCodes).size > 0
  const allEvents = useMemo(
    () =>
      hasHoldingScope
        ? buildTimelineEvents({ filteredEvents, newsEvents, holdingCodes, activeHoldingCode })
        : [],
    [filteredEvents, newsEvents, holdingCodes, activeHoldingCode, hasHoldingScope]
  )
  const timelineWindowMeta = getTimelineWindowMeta(timelineWindow)
  const timelineEvents = allEvents.filter(
    (event) =>
      timelineWindowMeta?.past == null ||
      timelineWindowMeta?.future == null ||
      (event.dayOffset >= timelineWindowMeta.past && event.dayOffset <= timelineWindowMeta.future)
  )

  if (!timelineEvents.length) {
    return (
      <section className="news-canonical-timeline-empty" data-testid="information-timeline">
        <div className="news-canonical-timeline-empty-kicker">時間軸</div>
        <div className="news-canonical-timeline-empty-title">
          {getTimelineEmptyTitle(timelineWindowMeta.key)}
        </div>
      </section>
    )
  }

  return (
    <section className="news-canonical-timeline" data-testid="information-timeline">
      <div className="news-canonical-count-badge">
        共 {timelineEvents.length} 則在 {timelineWindowMeta.label}
      </div>
      <TimelineLanePills activeLane={activeLane} onChange={setActiveLane} events={timelineEvents} />
      {isMobile ? (
        <InformationTimelineMobile
          events={timelineEvents}
          activeLane={activeLane}
          timelineWindow={timelineWindowMeta.key}
          timelineRange={timelineWindowMeta}
          promptIncludedEventIds={promptIncludedEventIds}
          onOpenEvent={onOpenEvent}
        />
      ) : (
        <InformationTimelineDesktop
          events={timelineEvents}
          activeLane={activeLane}
          timelineWindow={timelineWindowMeta.key}
          timelineRange={timelineWindowMeta}
          promptIncludedEventIds={promptIncludedEventIds}
          onOpenEvent={onOpenEvent}
        />
      )}
    </section>
  )
}
