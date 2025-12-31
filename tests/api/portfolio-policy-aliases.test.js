// @ts-check
import { describe, expect, it } from 'vitest'

import {
  MORNING_NOTE_PORTFOLIOS,
  resolveMorningNotePortfolioKey,
} from '../../api/_lib/morning-note.js'
import { getPortfolioPolicy, resolvePolicyPortfolioId } from '../../api/_lib/portfolio-policy.js'

/**
 * Two id spaces name the same portfolios, and only one of them authorises.
 *
 * morning-note.js distinguishes them: `aliases` are *match inputs* (a human-typed name, an owner handle),
 * while `snapshotKey` is the *emitted* identifier — resolveMorningNotePortfolioKey always returns a
 * snapshotKey, never a raw alias (morning-note.js:116-136, and :118 returns '9990' for the
 * insider-compressed view mode). So the ids that can travel onward into a request are the snapshotKeys.
 *
 * That distinction is why this file does NOT assert that every alias resolves to a policy. `xiaokui` and
 * `owner` are owner handles, `示範乙` is a display name; making them resolve to a portfolio id would merge
 * the principal and portfolio id spaces, which is the opposite of what authorisation needs.
 *
 * What must hold is narrower and load-bearing: every id morning-note can emit must authorise, and must
 * authorise as the policy morning-note itself names. `9990` broke exactly this rule until
 * resolvePolicyPortfolioId learned it.
 */
describe('portfolio identity: emitted morning-note ids vs authorisation policy', () => {
  const portfolios = Object.values(MORNING_NOTE_PORTFOLIOS)

  it('has portfolios to check', () => {
    expect(portfolios.length).toBeGreaterThan(0)
  })

  it('authorises every snapshotKey as the policy morning-note names', () => {
    const mismatches = []

    for (const portfolio of portfolios) {
      const policy = getPortfolioPolicy(portfolio.snapshotKey)
      if (!policy) {
        mismatches.push(`${portfolio.snapshotKey} -> no policy (expected ${portfolio.policyId})`)
        continue
      }
      if (policy.id !== portfolio.policyId) {
        mismatches.push(`${portfolio.snapshotKey} -> ${policy.id} (expected ${portfolio.policyId})`)
      }
    }

    expect(mismatches).toEqual([])
  })

  it('resolves every snapshotKey to its policy-space id', () => {
    for (const portfolio of portfolios) {
      expect(resolvePolicyPortfolioId(portfolio.snapshotKey)).toBe(portfolio.policyId)
    }
  })

  it('authorises whatever resolveMorningNotePortfolioKey can emit, including view-mode ids', () => {
    const emitted = new Set([
      resolveMorningNotePortfolioKey('', { viewMode: 'insider-compressed' }),
      resolveMorningNotePortfolioKey(''),
      ...portfolios.flatMap((portfolio) =>
        portfolio.aliases.map((alias) => resolveMorningNotePortfolioKey(alias))
      ),
    ])

    // Guards against the set silently collapsing to nothing if the resolver's shape changes.
    expect(emitted.size).toBeGreaterThanOrEqual(2)

    for (const id of emitted) {
      expect(getPortfolioPolicy(id), `emitted id ${id} has no authorisation policy`).not.toBeNull()
    }
  })

  it('does not turn owner handles into portfolio ids', () => {
    // The inverse guard: if someone "fixes" the alias gap by mapping every alias, this catches it.
    expect(getPortfolioPolicy('xiaokui')).toBeNull()
    expect(getPortfolioPolicy('demoinsider-chairwoman')).toBeNull()
  })
})

describe('alias lookup does not resolve inherited keys', () => {
  // A plain object literal answers `toString` / `constructor` with a Function from the prototype, so an
  // id that happens to share a name with one would normalise to that Function instead of to itself, and
  // two unrelated ids would collide on the same value.
  it('returns the input unchanged for prototype member names', async () => {
    const { resolvePolicyPortfolioId } = await import('../../api/_lib/portfolio-policy.js')

    for (const name of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
      const resolved = resolvePolicyPortfolioId(name)
      expect(typeof resolved, `${name} resolved to a ${typeof resolved}`).toBe('string')
      expect(resolved).toBe(name)
    }
  })

  it('keeps distinct prototype-named ids distinct', async () => {
    const { resolvePolicyPortfolioId } = await import('../../api/_lib/portfolio-policy.js')
    expect(resolvePolicyPortfolioId('toString')).not.toBe(resolvePolicyPortfolioId('valueOf'))
  })

  it('still resolves the real alias', async () => {
    const { resolvePolicyPortfolioId } = await import('../../api/_lib/portfolio-policy.js')
    expect(resolvePolicyPortfolioId('9990')).toBe('demoinsider')
  })
})

describe('policy lookup itself rejects inherited members', () => {
  // The alias table being null-prototype is not enough: getPortfolioPolicy indexed PORTFOLIO_POLICIES
  // with the same `map[key]` shape, and `{ ...aFunction }` is `{}` — truthy. So getPortfolioPolicy
  // answered with an object for `toString`, and requirePortfolioOrLocalDev's fallback
  // (`if (portfolio) return portfolio`) granted on it. This test targets the lookup, not the table, so
  // it stays red if only the table is hardened.
  it('returns null for prototype member names', async () => {
    const { getPortfolioPolicy } = await import('../../api/_lib/portfolio-policy.js')

    for (const name of ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__']) {
      expect(getPortfolioPolicy(name), `${name} resolved to a policy`).toBeNull()
    }
  })

  it('does not let a prototype-named id pass requirePortfolioOrLocalDev without a claim', async () => {
    const { requirePortfolioOrLocalDev, PortfolioAccessError } =
      await import('../../api/_lib/require-portfolio.js')

    // No claim + a local request is the branch that returns the policy directly.
    expect(() => requirePortfolioOrLocalDev({ headers: {} }, 'toString')).toThrowError(
      PortfolioAccessError
    )
  })

  it('still resolves a real policy', async () => {
    const { getPortfolioPolicy } = await import('../../api/_lib/portfolio-policy.js')
    expect(getPortfolioPolicy('me')?.owner).toBe('xiaokui')
    expect(getPortfolioPolicy('9990')?.id).toBe('demoinsider')
  })
})
