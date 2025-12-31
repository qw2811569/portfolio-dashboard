export const COMPLETENESS_STATES = Object.freeze({
  PRESENT: 'present',
  ABSENT: 'absent',
  DEGRADED: 'degraded',
  FAILED: 'failed',
})

const STATE_VALUES = new Set(Object.values(COMPLETENESS_STATES))
const METADATA_KEYS = new Set([
  'source',
  'updatedAt',
  'fetchedAt',
  'collectedAt',
  'generatedAt',
  'lastUpdated',
  'coverageState',
  'status',
  'state',
  'metadata',
])

function normalizeState(value) {
  const normalized = String(value || '')
    .trim()
    .toLowerCase()
  return STATE_VALUES.has(normalized) ? normalized : ''
}

function isObjectRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function hasExplicitFailure(source) {
  if (!isObjectRecord(source)) return false
  if (source.ok === false) return true
  if (source.error || source.errorMessage || source.errorReason) return true

  const status = String(source.status || source.state || '')
    .trim()
    .toLowerCase()
  return ['failed', 'failure', 'error', 'errored'].includes(status)
}

function hasExplicitDegradation(source) {
  if (!isObjectRecord(source)) return false
  if (source.degraded === true || source.partial === true) return true
  if (source.degradedReason || source.degradationReason) return true

  const status = String(source.status || source.state || '')
    .trim()
    .toLowerCase()
  return ['degraded', 'partial', 'incomplete'].includes(status)
}

function hasExplicitAbsence(source) {
  if (!isObjectRecord(source)) return false
  const status = String(source.status || source.state || '')
    .trim()
    .toLowerCase()
  return ['absent', 'missing', 'none', 'no-data', 'empty'].includes(status)
}

function isMeaningfulScalar(value) {
  if (value == null || value === false) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value === 'boolean'
}

function combineChildStates(states, { hasScalarData = false, degraded = false } = {}) {
  const meaningful = states.filter(Boolean)
  if (meaningful.length === 0) {
    return hasScalarData
      ? degraded
        ? COMPLETENESS_STATES.DEGRADED
        : COMPLETENESS_STATES.PRESENT
      : COMPLETENESS_STATES.ABSENT
  }

  if (meaningful.every((state) => state === COMPLETENESS_STATES.FAILED)) {
    return COMPLETENESS_STATES.FAILED
  }

  if (meaningful.every((state) => state === COMPLETENESS_STATES.ABSENT) && !hasScalarData) {
    return degraded ? COMPLETENESS_STATES.DEGRADED : COMPLETENESS_STATES.ABSENT
  }

  const hasPresent = meaningful.includes(COMPLETENESS_STATES.PRESENT) || hasScalarData
  const hasProblem = meaningful.some((state) =>
    [COMPLETENESS_STATES.ABSENT, COMPLETENESS_STATES.DEGRADED, COMPLETENESS_STATES.FAILED].includes(
      state
    )
  )

  if (degraded || (hasPresent && hasProblem)) return COMPLETENESS_STATES.DEGRADED
  if (hasPresent) return COMPLETENESS_STATES.PRESENT
  return COMPLETENESS_STATES.ABSENT
}

export function assessSource(source) {
  const explicitState = normalizeState(source)
  if (explicitState) return explicitState
  if (source == null || source === false) return COMPLETENESS_STATES.ABSENT
  if (Array.isArray(source)) {
    if (source.length === 0) return COMPLETENESS_STATES.ABSENT
    const childStates = source
      .filter((item) => isObjectRecord(item) && hasExplicitFailure(item))
      .map(() => COMPLETENESS_STATES.FAILED)
    return childStates.length > 0
      ? combineChildStates([COMPLETENESS_STATES.PRESENT, ...childStates])
      : COMPLETENESS_STATES.PRESENT
  }
  if (!isObjectRecord(source)) {
    return isMeaningfulScalar(source) ? COMPLETENESS_STATES.PRESENT : COMPLETENESS_STATES.ABSENT
  }

  if (hasExplicitFailure(source)) return COMPLETENESS_STATES.FAILED
  if (hasExplicitAbsence(source)) return COMPLETENESS_STATES.ABSENT

  const degraded = hasExplicitDegradation(source)
  const dataKeys = Object.keys(source).filter((key) => !METADATA_KEYS.has(key))
  const childStates = []
  let hasScalarData = false

  for (const key of dataKeys) {
    const value = source[key]
    if (Array.isArray(value) || isObjectRecord(value)) {
      childStates.push(assessSource(value))
    } else if (isMeaningfulScalar(value)) {
      hasScalarData = true
    }
  }

  return combineChildStates(childStates, { hasScalarData, degraded })
}

export function buildDossierCompleteness(dossier) {
  return {
    finmind: assessSource(dossier?.finmind),
    targets: assessSource(dossier?.targets),
    news: assessSource(dossier?.events),
    kb: dossier?.injectedKnowledgeIds?.length ? 'present' : 'absent',
    valuation: assessSource(dossier?.finmind?.valuation),
    institutional: assessSource(dossier?.finmind?.institutional),
  }
}
