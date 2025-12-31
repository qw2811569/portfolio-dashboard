// @ts-check
import { useMemo, useRef, useState } from 'react'

/** #1387 backup-import pause: the only state source. The ref answers at write/fire time;
 * the flag lets React-level gates (canPersistPortfolioData) observe the same pause.
 * A failed import after its first write never resumes; only a reload clears it.
 * Work that captured authority (a value, a request, a schedule) reads it as an epoch:
 * any pause after the capture voids it for good, even once that import resumes.
 * @param {{ current: Map<string, any> }} pendingEditsRef */
export function useBackupImportPause(pendingEditsRef) {
  const pauseRef = useRef({ paused: false, importId: 0 })
  const [paused, setPaused] = useState(false)
  const controller = useMemo(
    () => ({
      isPaused: () => pauseRef.current.paused,
      hasPendingEdit: () => pendingEditsRef.current.size > 0,
      // Authority captured while no import is paused; null while paused (never current).
      captureEpoch: () => (pauseRef.current.paused ? null : pauseRef.current.importId),
      // True only if no import has paused since the capture and none is paused now.
      /** @param {number | null} epoch */
      isEpochCurrent: (epoch) =>
        epoch !== null && !pauseRef.current.paused && pauseRef.current.importId === epoch,
      pause: () => {
        const importId = pauseRef.current.importId + 1
        pauseRef.current = { paused: true, importId }
        setPaused(true)
        return importId
      },
      /** @param {number} importId */
      resume: (importId) => {
        if (!pauseRef.current.paused || pauseRef.current.importId !== importId) return false
        pauseRef.current = { paused: false, importId }
        setPaused(false)
        return true
      },
    }),
    [pendingEditsRef]
  )
  return { paused, controller }
}

export class ImportEpochSupersededError extends Error {}

/** Pre-send gate: a request captured under `epoch` is never sent after an import paused.
 * The rejection is a transport failure to the caller; nothing fakes a response.
 * @param {{ isEpochCurrent: (epoch: number | null) => boolean } | null} controller
 * @param {number | null} epoch
 * @param {typeof fetch} [baseFetch] */
export function createImportEpochFetch(controller, epoch, baseFetch = globalThis.fetch) {
  if (!controller) return baseFetch
  /** @type {typeof fetch} */
  const gated = (input, init) =>
    controller.isEpochCurrent(epoch)
      ? baseFetch(input, init)
      : Promise.reject(new ImportEpochSupersededError('backup import superseded this request'))
  return gated
}
