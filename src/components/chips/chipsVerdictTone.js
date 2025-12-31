// @ts-check

/**
 * Verdict tone color resolver shared by production and demo rows.
 *
 * This helper deliberately lives apart from the demo fixtures, which sit under
 * `tests/fixtures/chips/` (#1126): importing a production utility must never
 * pull a demo fixture module into the production component graph.
 *
 * @param {unknown} verdict
 * @returns {'cta' | 'cta-soft' | 'negative' | 'iron'}
 */
export function getVerdictTone(verdict) {
  switch (verdict) {
    case '集中':
      return 'cta'
    case '沉澱':
      return 'cta-soft'
    case '背離':
    case '鬆動':
      return 'negative'
    case '觀察':
    default:
      return 'iron'
  }
}

export default getVerdictTone
