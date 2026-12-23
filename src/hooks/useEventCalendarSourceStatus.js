// @ts-check
import { useEffect, useState } from 'react'
import {
  buildEventCalendarNotices,
  formatFailedEventSourcesNotice,
  readEventCalendarSourceStatus,
  subscribeEventCalendarSourceStatus,
} from '../lib/eventCalendarSourceStatus.js'

/**
 * Subscribes to the latest `/api/event-calendar` source health report and exposes
 * plain notices when snapshots are missing/stale, sources failed, or MOPS was unchecked.
 */
export function useEventCalendarSourceStatus() {
  const [state, setState] = useState(() => readEventCalendarSourceStatus())

  useEffect(() => {
    const sync = () => setState(readEventCalendarSourceStatus())
    const unsubscribe = subscribeEventCalendarSourceStatus(sync)
    sync()
    return unsubscribe
  }, [])

  return {
    sourceStatus: state.sourceStatus,
    finmindMaintenance: state.finmindMaintenance,
    dailySnapshot: state.dailySnapshot,
    asOfDate: state.asOfDate,
    uncoveredHolidayYears: state.uncoveredHolidayYears,
    loading: state.loading,
    hasFetched: state.hasFetched,
    notices: buildEventCalendarNotices(state),
    failedNotice: formatFailedEventSourcesNotice(state.sourceStatus, {
      finmindMaintenance: state.finmindMaintenance,
      dailySnapshot: state.dailySnapshot,
      asOfDate: state.asOfDate,
      uncoveredHolidayYears: state.uncoveredHolidayYears,
    }),
  }
}
