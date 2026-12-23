// @ts-check
import { useEffect, useState } from 'react'
import {
  formatFailedEventSourcesNotice,
  readEventCalendarSourceStatus,
  subscribeEventCalendarSourceStatus,
} from '../lib/eventCalendarSourceStatus.js'

/**
 * Subscribes to the latest `/api/event-calendar` source health report and exposes
 * a plain single-line notice when one or more sources failed to load.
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
    failedNotice: formatFailedEventSourcesNotice(state.sourceStatus, {
      finmindMaintenance: state.finmindMaintenance,
    }),
  }
}
