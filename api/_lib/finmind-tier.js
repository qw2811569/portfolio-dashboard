// @ts-check

/**
 * Paid FinMind tiers considered healthy (not degraded).
 * Shared by the writer (`api/cron/finmind-health.js`) and reader (`scripts/prod-check.mjs`).
 */
export const HEALTHY_FINMIND_TIERS = Object.freeze(['Backer', 'Sponsor', 'SponsorYear'])

const HEALTHY_TIER_SET = new Set(HEALTHY_FINMIND_TIERS)

/**
 * @param {unknown} tier
 * @returns {boolean}
 */
export function isHealthyFinMindTier(tier) {
  return typeof tier === 'string' && HEALTHY_TIER_SET.has(tier.trim())
}
