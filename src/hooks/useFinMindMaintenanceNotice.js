// @ts-check
import { useEffect, useState } from 'react'
import {
  readActiveFinMindMaintenance,
  subscribeFinMindMaintenance,
} from '../lib/finmindMaintenanceNotice.js'

/**
 * PD-8: the active FinMind-maintenance notice (from the last event-calendar response). The API's `resumeAt`
 * is an exclusive end: at `resumeAt` itself the notice is gone. Visibility is re-checked on every render
 * (so no render at or after `resumeAt` can show it), and a timer forces that render exactly at `resumeAt`
 * (re-armed if a host fires it early).
 */
export function useFinMindMaintenanceNotice() {
  const [active, setActive] = useState(() => readActiveFinMindMaintenance())
  useEffect(() => {
    const sync = () => setActive(readActiveFinMindMaintenance())
    const unsubscribe = subscribeFinMindMaintenance(sync)
    sync()
    return unsubscribe
  }, [])
  useEffect(() => {
    if (!active) return undefined
    const endsAt = Date.parse(active.resumeAt)
    let timer
    const arm = () => {
      const ms = endsAt - Date.now()
      if (ms <= 0) {
        setActive(readActiveFinMindMaintenance())
        return
      }
      timer = setTimeout(arm, ms)
    }
    arm()
    return () => clearTimeout(timer)
  }, [active])
  // re-read at render: the store applies the exclusive `now < resumeAt` rule against the current clock
  return active ? readActiveFinMindMaintenance() : null
}
