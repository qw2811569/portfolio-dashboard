// @ts-check
// One signal that aborts when ANY of several does (#15, decision 2026-10-03 §3). A leaf: no imports.

/**
 * Compose `signals` (null / undefined entries skipped): the result aborts with the reason of the first one that
 * aborts. `AbortSignal.any` (Node ≥ 20.3) when the runtime has it, otherwise composed by hand — never `a || b`,
 * which keeps only one side (the FinMind governor's old fallback dropped its own timeout whenever a caller signal
 * was passed).
 * @param {Array<AbortSignal | null | undefined>} signals
 * @returns {AbortSignal | null}
 */
export function anySignal(signals) {
  const list = /** @type {AbortSignal[]} */ (signals.filter((signal) => signal != null))
  if (list.length === 0) return null
  if (list.length === 1) return list[0]
  return typeof AbortSignal.any === 'function' ? AbortSignal.any(list) : anySignalByHand(list)
}

/**
 * The by-hand composition (exported for its test): an already-aborted input wins at once; otherwise the first abort
 * is forwarded with its reason and every listener is detached.
 * @param {AbortSignal[]} list
 * @returns {AbortSignal}
 */
export function anySignalByHand(list) {
  const controller = new AbortController()
  const already = list.find((signal) => signal.aborted)
  if (already) {
    controller.abort(already.reason)
    return controller.signal
  }
  /** @type {Array<[AbortSignal, () => void]>} */
  const listeners = list.map((signal) => [
    signal,
    () => {
      for (const [source, onAbort] of listeners) source.removeEventListener('abort', onAbort)
      controller.abort(signal.reason)
    },
  ])
  for (const [signal, onAbort] of listeners)
    signal.addEventListener('abort', onAbort, { once: true })
  return controller.signal
}
