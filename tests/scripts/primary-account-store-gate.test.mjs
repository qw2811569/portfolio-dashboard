// @ts-check
// @vitest-environment node

import { describe, expect, it } from 'vitest'

import {
  collectPrimaryAccountStoreViolations,
  readApiRouteEntries,
} from '../../scripts/check-primary-account-store.mjs'

function replaceEntry(entries, file, mutate) {
  return entries.map((entry) =>
    entry.file === file ? { ...entry, source: mutate(entry.source) } : entry
  )
}

describe('check:primary-account-store', () => {
  it('accepts the reviewed route inventory', () => {
    expect(collectPrimaryAccountStoreViolations(readApiRouteEntries())).toEqual([])
  })

  it('mutation tooth: weakening brain back to withApiAuth-only is rejected', () => {
    const mutated = replaceEntry(readApiRouteEntries(), 'api/brain.js', (source) =>
      source
        .replace(
          "import { withPrimaryAccountOwnerAuth } from './_lib/primary-account-auth.js'",
          "import { withApiAuth } from './_lib/auth-middleware.js'"
        )
        .replace(
          'export default withPrimaryAccountOwnerAuth(handler)',
          'export default withApiAuth(handler)'
        )
    )

    expect(collectPrimaryAccountStoreViolations(mutated)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('must import withPrimaryAccountOwnerAuth'),
        expect.stringContaining('default export must wrap handler'),
        expect.stringContaining(
          'withApiAuth alone authenticates but does not enforce primary ownership'
        ),
      ])
    )
  })

  // /api/report is kept, not deleted: it is the weekly podcast source material (owner intent,
  // 2026-07-30). Keeping it means the gate has to prove the boundary is on it — the earlier
  // "must stay absent" assertion could not, because an absent file carries no boundary to check.
  it('mutation tooth: downgrading /api/report to bare withApiAuth is rejected', () => {
    const entries = readApiRouteEntries().map((entry) =>
      entry.file === 'api/report.js'
        ? {
            file: entry.file,
            source:
              "import { withApiAuth } from './_lib/auth-middleware.js'\n" +
              "import { readBrainWithMeta } from './_lib/brain-store.js'\n" +
              'async function handler() { return readBrainWithMeta() }\n' +
              'export default withApiAuth(handler)\n',
          }
        : entry
    )

    expect(collectPrimaryAccountStoreViolations(entries)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'api/report.js: withApiAuth alone authenticates but does not enforce primary ownership'
        ),
      ])
    )
  })

  it('mutation tooth: deleting /api/report is rejected — the material route must stay guarded, not vanish', () => {
    const entries = readApiRouteEntries().filter((entry) => entry.file !== 'api/report.js')

    expect(collectPrimaryAccountStoreViolations(entries)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('api/report.js: guarded primary-account route is missing'),
      ])
    )
  })

  it('mutation tooth: a new unreviewed HTTP consumer of a singleton store is rejected', () => {
    const entries = [
      ...readApiRouteEntries(),
      {
        file: 'api/primary-data-leak.js',
        source:
          "import { readBrainWithMeta } from './_lib/brain-store.js'\nexport default async function handler() { return readBrainWithMeta() }\n",
      },
    ]

    expect(collectPrimaryAccountStoreViolations(entries)).toEqual(
      expect.arrayContaining([
        expect.stringContaining(
          'api/primary-data-leak.js: imports a primary-account singleton store but is not in ALLOWED_PRIMARY_STORE_ROUTES'
        ),
      ])
    )
  })
})
