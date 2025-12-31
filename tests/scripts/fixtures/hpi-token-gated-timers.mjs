// @ts-check
// W12 only: keep the real supervisor's auth callback, but start its short deadline at the
// externally observed token request. All later timers (including TERM/KILL/reap) stay real.
export function tokenGatedTimers(timers, onArmed = () => {}, authWatchdogMs = 1000) {
  let first = true
  let gate = null
  let opened = false
  const start = () => {
    if (!gate || gate.cancelled || gate.handle !== null || !opened) return
    gate.handle = timers.setTimeout(gate.callback, gate.ms)
    onArmed()
  }
  return {
    setTimeout(callback, ms) {
      if (!first) return timers.setTimeout(callback, ms)
      if (ms !== authWatchdogMs)
        throw new Error(`W12 expected first timer to be auth (${authWatchdogMs} ms), got ${ms}`)
      first = false
      gate = { callback, ms, handle: null, cancelled: false }
      start()
      return gate
    },
    clearTimeout(handle) {
      if (handle !== gate) return timers.clearTimeout(handle)
      gate.cancelled = true
      if (gate.handle !== null) timers.clearTimeout(gate.handle)
    },
    open() {
      opened = true
      start()
    },
  }
}
