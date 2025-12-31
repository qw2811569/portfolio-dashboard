// @vitest-environment node
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  inspectFocusOwningDay,
  productionFiles,
} from '../../scripts/check-chips-focus-owning-day.mjs'

const READER = 'api/chips-overview.js'
const PRODUCER = 'api/cron/collect-chips.js'
const files = productionFiles()
const GATE_LINE = 'const closedStatus = provenClosedMarketStatus(snapshotDate)'
const COLLECT_LINE = 'const summary = await collectChipsSnapshots({'
const inspect = (mutations = {}) =>
  inspectFocusOwningDay({
    files: [...new Set([...files, ...Object.keys(mutations)])],
    read: (path) => {
      const text = path in mutations && typeof mutations[path] === 'string' ? mutations[path] : null
      if (text !== null) return text
      const source = readFileSync(path, 'utf8')
      if (!(path in mutations)) return source
      if (typeof mutations[path] === 'function') return mutations[path](source)
      const [from, to] = mutations[path]
      expect(source.split(from)).toHaveLength(2) // the mutation must really apply, once
      return source.replace(from, () => to)
    },
  })

describe('check:chips-focus-owning-day', () => {
  it('passes on the tree as it is', () => {
    expect(files).toContain(READER)
    expect(files).toContain(PRODUCER)
    expect(inspect()).toEqual([])
  })

  it.each([
    [
      'a second access path in the reader',
      READER,
      [
        'const todayFocus = selectFocusForOwningDay(usableSnapshot, date, requestPortfolioId)',
        'const todayFocus = usableSnapshot?.focusSeriesByPortfolio?.[requestPortfolioId]',
      ],
      /chips-overview\.js:\d+ reads focusSeriesByPortfolio/u,
    ],
    [
      'bracket access in a new file',
      'api/_lib/chips/another-reader.js',
      "export const read = (p) => p['focusSeriesByPortfolio']\n",
      /another-reader\.js:1 reads focusSeriesByPortfolio/u,
    ],
    [
      'a weakened closed-day condition',
      PRODUCER,
      ['if (closedStatus) {', 'if (closedStatus && options.enforce) {'],
      /no closed-day gate for every written day/u,
    ],
    [
      'the tracked-stock load moved ahead of the gate',
      PRODUCER,
      [GATE_LINE, `await loadTrackedStocksImpl({})\n        ${GATE_LINE}`],
      /loadTrackedStocksImpl runs before the closed-day gate/u,
    ],
    [
      'a prune by its real name ahead of the gate',
      PRODUCER,
      [GATE_LINE, `await pruneOldChipsSnapshots(SNAPSHOT_RETAIN_DAYS)\n        ${GATE_LINE}`],
      /pruneOldChipsSnapshots runs before the closed-day gate/u,
    ],
    [
      'the gate wrapped in another condition',
      PRODUCER,
      (source) => {
        const from = source.indexOf(GATE_LINE)
        const to = source.indexOf('const attemptId = randomUUID()')
        expect(from).toBeGreaterThan(0)
        return `${source.slice(0, from)}if (!req.query?.force) {\n${source.slice(from, to)}}\n${source.slice(to)}`
      },
      /no closed-day gate for every written day/u,
    ],
    [
      'the gate inside a conditional callback',
      PRODUCER,
      (source) => {
        const from = source.indexOf(GATE_LINE)
        const to = source.indexOf('const attemptId = randomUUID()')
        return `${source.slice(0, from)}options.check?.(async () => {\n${source.slice(from, to)}})\n${source.slice(to)}`
      },
      /no closed-day gate for every written day/u,
    ],
    [
      'a verdict that can be reassigned',
      PRODUCER,
      [
        GATE_LINE,
        `${GATE_LINE.replace('const ', 'let ')}\n        if (req.query?.force) closedStatus = null`,
      ],
      /no closed-day gate for every written day/u,
    ],
    [
      'a verdict on another day than the one written',
      PRODUCER,
      [GATE_LINE, GATE_LINE.replace('(snapshotDate)', "(req.query?.force ? '' : snapshotDate)")],
      /no closed-day gate for every written day/u,
    ],
    [
      'a written day other than the one judged',
      PRODUCER,
      [
        '          date: snapshotDate,\n          startDate',
        '          date: options.date,\n          startDate',
      ],
      /no closed-day gate for every written day/u,
    ],
    ...[
      [
        'a backfill loop on other days',
        'for (const d of options.backfillDates || []) await collectChipsSnapshots({ date: d })',
      ],
      [
        'a backfill loop that shadows the judged name',
        'for (const snapshotDate of options.days || []) await collectChipsSnapshots({ date: snapshotDate })',
      ],
      [
        'a second call whose day can be overridden',
        'await collectChipsSnapshots({ date: snapshotDate, ...options.overrides })',
      ],
      ['a second call without a literal day', 'await collectChipsSnapshots(options.backfill)'],
    ].map(([label, line]) => [
      label,
      PRODUCER,
      [COLLECT_LINE, `${line}\n        ${COLLECT_LINE}`],
      /no closed-day gate for every written day/u,
    ]),
    ...[
      'export const collectDay = collectChipsSnapshots\n',
      'export { collectChipsSnapshots as collectDay }\n',
      'export const collectDay = (o) => collectChipsSnapshots(o)\n',
    ].map((line) => [
      `the collector re-exported: ${line.trim()}`,
      PRODUCER,
      (source) => `${source}\n${line}`,
      /collectChipsSnapshots is used outside handleCollectChips/u,
    ]),
    [
      'another caller of the ungated collector',
      'scripts/backfill-chips.mjs',
      "import { collectChipsSnapshots } from '../api/cron/collect-chips.js'\nawait collectChipsSnapshots({})\n",
      /backfill-chips\.mjs:1 reaches collectChipsSnapshots/u,
    ],
    [
      'an aliased caller of the ungated collector',
      'scripts/backfill-chips.mjs',
      "import { collectChipsSnapshots as run } from '../api/cron/collect-chips.js'\nawait run({})\n",
      /backfill-chips\.mjs:1 reaches collectChipsSnapshots/u,
    ],
    [
      'a reader that stops using the single entry',
      READER,
      (source) => source.replaceAll('selectFocusForOwningDay', 'pickFocus'),
      /focus is not selected through/u,
    ],
  ])('is red on %s', (_label, path, mutation, message) => {
    expect(inspect({ [path]: mutation }).join('\n')).toMatch(message)
  })

  it.each([
    ['an explicit null check', ['if (closedStatus) {', 'if (closedStatus !== null) {']],
    [
      'a second guard of the same kind further down',
      [
        'const attemptId = randomUUID()',
        'const attemptId = randomUUID()\n        if (closedStatus) {\n          return { status: 200, body: {} }\n        }',
      ],
    ],
    [
      'the lock call returned directly',
      ['const result = await withCronLockImpl(', 'return await withCronLockImpl('],
    ],
    [
      'a plain function as the lock callback',
      [
        'withCronLockImpl(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async () => {',
        'withCronLockImpl(CRON_LOCK_NAME, { ttlMs: CRON_LOCK_TTL_MS }, async function () {',
      ],
    ],
  ])('accepts %s', (_label, mutation) => {
    expect(inspect({ [PRODUCER]: mutation })).toEqual([])
  })

  it('ignores comments and fewer selection call sites', () => {
    const note = '// collectChipsSnapshots() writes focusSeriesByPortfolio\nexport const x = 1\n'
    expect(inspect({ 'api/_lib/chips/notes.js': note })).toEqual([])
    const one = (source) => {
      let seen = 0
      return source.replace(/selectFocusForOwningDay\(/gu, (call) => (seen++ ? 'focusOn(' : call))
    }
    expect(inspect({ [READER]: one })).toEqual([])
  })
})
