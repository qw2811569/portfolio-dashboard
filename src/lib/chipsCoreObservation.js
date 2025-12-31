// @ts-check

// A runtime-local UTC clock. Persisted stamps from another runtime abstain;
// ISO formatting alone never certifies clocks across hosts or restarts.
export const CHIPS_OBSERVATION_SCHEMA_VERSION = 1
const runtimeId = globalThis.crypto?.randomUUID?.()
export const CHIPS_OBSERVATION_CLOCK = runtimeId ? `jcv-runtime-utc-v1:${runtimeId}` : null

let lastUtc = -Infinity
let clockValid = true
function sampleClock() {
  const now = Date.now()
  if (now < lastUtc) clockValid = false
  lastUtc = now
  return {
    time: new Date(now).toISOString(),
    authority: clockValid ? CHIPS_OBSERVATION_CLOCK : null,
  }
}

export function chipsObservationCompletion() {
  const clock = sampleClock()
  return { builtCompletedAt: clock.time, clockAuthority: clock.authority }
}

/** Capture only after raw transport, parsing and shape validation succeed. */
export function captureChipsRawObservation(provider, usedDate, component) {
  const clock = sampleClock()
  return Object.freeze({
    schemaVersion: CHIPS_OBSERVATION_SCHEMA_VERSION,
    provider,
    usedDate,
    component,
    observedAt: clock.time,
    clockAuthority: clock.authority,
  })
}

/** Non-enumerable metadata preserves legacy row/array equality and JSON APIs. */
export function attachChipsRawObservation(row, observation) {
  if (observation)
    Object.defineProperty(row, 'coreObservation', {
      value: observation.stockCode
        ? observation
        : Object.freeze({
            ...observation,
            // Match the adapters' identity normalization without importing
            // twseOfficialUtils (which depends on this observation module).
            stockCode: String(row.code || row[0] || '')
              .replace(/\u3000/g, ' ')
              .trim()
              .toUpperCase(),
            value: JSON.stringify(row),
          }),
      enumerable: false,
      configurable: true,
    })
  return row
}

export function chipsRawObservations(rows) {
  return rows.map((row) => row.coreObservation).filter(Boolean)
}

/** Preserve every necessary child; never synthesize a maximum stamp. */
export function chipsUsedObservations(observations, dates) {
  if (!Array.isArray(observations)) return null
  return dates.map((usedDate) => ({
    usedDate,
    evidence: observations.filter((entry) => entry.usedDate === usedDate),
  }))
}

function utcStamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return null
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : null
}

/** No coercion, no clock guessing, and no missing-stamp default. */
export function validateChipsObservations(row, metric, dates) {
  if (!Array.isArray(dates) || !dates.length) return null
  const build = row?.coreBuild
  const completion = utcStamp(build?.builtCompletedAt)
  const clock = build?.clockAuthority
  if (
    completion === null ||
    typeof clock !== 'string' ||
    !/^jcv-runtime-utc-v1:[0-9a-f-]{36}$/.test(clock)
  )
    return null
  const entries = build?.observations?.[metric]
  if (
    !Array.isArray(entries) ||
    entries.length !== dates.length ||
    new Set(entries.map((entry) => entry?.usedDate)).size !== dates.length
  )
    return null
  const source = row.sources?.[metric]?.source
  const expected =
    row.coreBuild.market === 'listed' ? 'twse' : row.coreBuild.market === 'otc' ? 'tpex' : null
  if (
    !['twse', 'tpex', 'finmind'].includes(source) ||
    (source !== 'finmind' && source !== expected)
  )
    return null
  const components = new Map()
  for (const usedDate of dates) {
    const entry = entries.find((entry) => entry?.usedDate === usedDate)
    if (!Array.isArray(entry?.evidence) || !entry.evidence.length) return null
    const children = new Map()
    for (const child of entry.evidence) {
      const stamp = utcStamp(child?.observedAt)
      const component = `${source}:${metric}`
      // Duplicate/unpairable children abstain, rather than collapsing to max.
      if (
        child?.schemaVersion !== CHIPS_OBSERVATION_SCHEMA_VERSION ||
        child.provider !== source ||
        child.usedDate !== usedDate ||
        child.stockCode !== row.code ||
        typeof child.value !== 'string' ||
        !child.value ||
        child.component !== component ||
        children.has(component) ||
        stamp === null ||
        stamp > completion ||
        child.clockAuthority !== clock
      )
        return null
      children.set(component, child)
    }
    components.set(usedDate, children)
  }
  return components
}
