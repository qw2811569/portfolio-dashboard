import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ALLOWED,
  CANONICAL_CONSUMERS,
  JSON_SCAN_ROOTS,
  KNOWN_GAPS,
  analyzeReferenceSurface,
  scanReferenceSurfaces,
} from '../../scripts/check-reference-surface.mjs'

const temporaryRoots = []
const gateCli = join(process.cwd(), 'scripts/check-reference-surface.mjs')

function makeFixtureTree(files) {
  const root = mkdtempSync(join(tmpdir(), 'reference-surface-gate-'))
  temporaryRoots.push(root)
  for (const [file, source] of Object.entries(files)) {
    const absoluteFile = join(root, file)
    mkdirSync(dirname(absoluteFile), { recursive: true })
    writeFileSync(absoluteFile, source)
  }
  return root
}

afterEach(() => {
  while (temporaryRoots.length > 0) {
    rmSync(temporaryRoots.pop(), { recursive: true, force: true })
  }
})

function canonicalPriceConsumer(componentName, extra = '') {
  return `
    import {
      getWatchlistPriceSourceLabel,
      resolveWatchlistPriceSource,
    } from '../../lib/watchlistReference.js'

    export function ${componentName}({ row }) {
      const source = resolveWatchlistPriceSource(row)
      const canonicalLabel = getWatchlistPriceSourceLabel(source)
      ${extra}
      return <span>{canonicalLabel}</span>
    }
  `
}

function canonicalRowConsumer(extra = '') {
  return canonicalPriceConsumer('WatchlistRow', extra)
}

function canonicalFixtureFiles(overrides = {}) {
  return {
    'src/lib/watchlistReference.js': `
      export function resolveWatchlistPriceSource(row) { return row.source }
      export function getWatchlistPriceSourceLabel(source) { return String(source) }
      export function formatWatchlistReferenceSegment(row) { return String(row.price) }
      export const WATCHLIST_REFERENCE_UNAVAILABLE = 'unavailable'
    `,
    'src/components/watchlist/WatchlistRow.jsx': canonicalRowConsumer(),
    'src/components/watchlist/WatchlistFocus.jsx': canonicalPriceConsumer('WatchlistFocus'),
    'src/components/reports/MorningNoteSection.jsx': `
      import {
        formatWatchlistReferenceSegment,
        WATCHLIST_REFERENCE_UNAVAILABLE,
      } from '../../lib/watchlistReference.js'

      export function MorningNoteSection({ row }) {
        const canonicalLabel = formatWatchlistReferenceSegment(row)
        void WATCHLIST_REFERENCE_UNAVAILABLE
        return <span>{canonicalLabel}</span>
      }
    `,
    'src/lib/morningNoteBuilder.js': `
      import {
        formatWatchlistReferenceSegment,
        WATCHLIST_REFERENCE_UNAVAILABLE,
      } from './watchlistReference.js'

      export function buildMorningNote(row) {
        const canonicalLabel = formatWatchlistReferenceSegment(row)
        void WATCHLIST_REFERENCE_UNAVAILABLE
        return canonicalLabel
      }
    `,
    'src/lib/promptTemplateCatalog.js': `
      import { formatWatchlistReferenceSegment } from './watchlistReference.js'

      export function buildPrompt(row) {
        return formatWatchlistReferenceSegment(row)
      }
    `,
    'src/lib/weeklyExportViewModel.js': `
      import { formatWatchlistReferenceSegment } from './watchlistReference.js'

      export function buildWatchlistSegment(row) {
        return formatWatchlistReferenceSegment(row)
      }
    `,
    'src/components/watchlist/WatchlistEditor.jsx': `
      export const fieldLabel = '手動參考價'
    `,
    ...overrides,
  }
}

function scanFixture(overrides = {}) {
  const root = makeFixtureTree(canonicalFixtureFiles(overrides))
  return { root, result: scanReferenceSurfaces(root) }
}

describe('watchlist reference-surface gate — canonical consumer contract', () => {
  it('accepts a contracted consumer whose named canonical export reaches a JSX sink', () => {
    const result = analyzeReferenceSurface(
      'src/components/watchlist/WatchlistRow.jsx',
      canonicalRowConsumer()
    )

    expect(result.status).toBe('canonical')
    expect(result.reason).toContain('direct named imports/calls verified')
    expect(result.canonicalUsage?.sinkExports).toContain('getWatchlistPriceSourceLabel')
  })

  it('rejects a direct canonical importer until the new consumer is explicitly contracted', () => {
    const source = `
      import { formatWatchlistReferenceSegment } from '../lib/watchlistReference.js'
      export function useWatchlistReference(row) {
        return formatWatchlistReferenceSegment(row)
      }
    `
    const result = analyzeReferenceSurface('src/hooks/useWatchlistReference.js', source)

    expect(result.status).toBe('violation')
    expect(result.reason).toContain('absent from CANONICAL_CONSUMERS')
  })

  it('rejects a hook/prop extraction that removes the direct authority path from a contracted render consumer', () => {
    const source = `
      export function WatchlistRow({ label }) {
        return <span>{label}</span>
      }
    `
    const result = analyzeReferenceSurface('src/components/watchlist/WatchlistRow.jsx', source)

    expect(result.status).toBe('violation')
    expect(result.reason).toContain('does not directly import')
    expect(result.reason).toContain('no recognized same-file output sink')
  })

  it('rejects required canonical calls when their label result never reaches a recognized sink', () => {
    const source = `
      import {
        getWatchlistPriceSourceLabel,
        resolveWatchlistPriceSource,
      } from '../../lib/watchlistReference.js'
      export function WatchlistRow({ row, remoteCopy }) {
        const source = resolveWatchlistPriceSource(row)
        const unusedCanonicalLabel = getWatchlistPriceSourceLabel(source)
        void unusedCanonicalLabel
        return <span>{remoteCopy}</span>
      }
    `
    const result = analyzeReferenceSurface('src/components/watchlist/WatchlistRow.jsx', source)

    expect(result.status).toBe('violation')
    expect(result.reason).toContain(
      'no recognized same-file output sink is sourced from canonical export'
    )
  })

  it('does not accept a same-basename lookalike as the canonical authority', () => {
    const source = `
      import {
        getWatchlistPriceSourceLabel,
        resolveWatchlistPriceSource,
      } from '../../other/watchlistReference.js'
      export function WatchlistRow({ row }) {
        const source = resolveWatchlistPriceSource(row)
        const label = getWatchlistPriceSourceLabel(source)
        return <span>{label}</span>
      }
    `
    const result = analyzeReferenceSurface('src/components/watchlist/WatchlistRow.jsx', source)

    expect(result.status).toBe('violation')
    expect(result.reason).toContain('does not directly import')
  })

  it('fails the repo scan when the authority stops exporting a contracted name', () => {
    const { result } = scanFixture({
      'src/lib/watchlistReference.js': `
        export function resolveWatchlistPriceSource(row) { return row.source }
        export function getWatchlistPriceSourceLabel(source) { return source }
      `,
    })

    expect(result.authorityViolations).toHaveLength(1)
    expect(result.authorityViolations[0].reason).toContain(
      'canonical authority does not export contracted name(s)'
    )
    expect(result.authorityViolations[0].reason).toContain('formatWatchlistReferenceSegment')
  })
})

describe('watchlist reference-surface gate — hostile payloads', () => {
  it('blocks a static hand-written branch even when padding puts it far beyond the old ten-line window', () => {
    const padding = Array.from({ length: 40 }, (_, index) => `const pad${index} = ${index}`).join(
      '\n'
    )
    const source = canonicalRowConsumer(`
      ${padding}
      const laundered = source === 'market' ? '收盤價' : '手動參考價'
      void laundered
    `)
    const { result } = scanFixture({
      'src/components/watchlist/WatchlistRow.jsx': source,
    })
    const mutation = result.violations.find(
      ({ file }) => file === 'src/components/watchlist/WatchlistRow.jsx'
    )

    expect(result.violations).toHaveLength(1)
    expect(mutation?.reason).toContain('canonical import cannot launder')
    expect(mutation?.relevantOccurrences.map(({ token }) => token)).toEqual(
      expect.arrayContaining(['收盤價', '手動參考價'])
    )
  })

  it('blocks a hand-written branch after priceSource is renamed to source', () => {
    const source = `
      export function useQuoteLabel(row) {
        const source = row.source
        return source === 'market'
          ? '收盤價'
          : source === 'manual'
            ? '手動參考價'
            : '報價未取得'
      }
    `
    const { result } = scanFixture({
      'src/hooks/useQuoteLabel.js': source,
    })
    const mutation = result.violations.find(({ file }) => file === 'src/hooks/useQuoteLabel.js')

    expect(result.violations).toHaveLength(1)
    expect(mutation?.relevantOccurrences.map(({ token }) => token)).toEqual(
      expect.arrayContaining(['收盤價', '手動參考價', '報價未取得'])
    )
  })

  it('blocks protected label constants moved into a repo-root helper module', () => {
    const { result } = scanFixture({
      'watchlist-label-copy.js': `
        export const labels = {
          market: '收盤價',
          manual: '手動參考價',
          missing: '報價未取得',
        }
      `,
    })
    const helper = result.violations.find(({ file }) => file === 'watchlist-label-copy.js')

    expect(result.violations).toHaveLength(1)
    expect(helper?.reason).toContain('statically constructs protected')
    expect(result.topLevelCounts.get('(repo-root)')).toBe(1)
  })

  it('blocks statically resolvable string concatenation', () => {
    const source = `
      const labelFor = (source) =>
        source === 'market'
          ? '收' + '盤價'
          : '手動' + '參考價'
    `
    const result = analyzeReferenceSurface(
      'src/components/watchlist/ConcatenatedReferenceChip.jsx',
      source
    )

    expect(result.status).toBe('violation')
    expect(result.relevantOccurrences.map(({ token }) => token)).toEqual(
      expect.arrayContaining(['收盤價', '手動參考價'])
    )
  })

  it('blocks statically resolvable template-literal construction', () => {
    const source = `
      const labelFor = (source) =>
        source === 'market'
          ? \`\${'收盤'}\${'價'}\`
          : \`\${'手動'}\${'參考價'}\`
    `
    const result = analyzeReferenceSurface(
      'src/components/watchlist/TemplateReferenceChip.jsx',
      source
    )

    expect(result.status).toBe('violation')
    expect(result.relevantOccurrences.map(({ token }) => token)).toEqual(
      expect.arrayContaining(['收盤價', '手動參考價'])
    )
  })

  it('blocks a protected i18n lookup table in a scanned production JSON root', () => {
    const { result } = scanFixture({
      'src/i18n/watchlist-reference.json': JSON.stringify({
        watchlistReference: {
          market: '收盤價',
          manual: '手動參考價',
          missing: '報價未取得',
        },
      }),
    })
    const table = result.violations.find(({ file }) => file === 'src/i18n/watchlist-reference.json')

    expect(JSON_SCAN_ROOTS).toContain('src')
    expect(result.violations).toHaveLength(1)
    expect(table?.reason).toContain('statically declares protected')
  })

  it('blocks a hook that hand-builds a label before passing it as a prop', () => {
    const source = `
      export function useReferenceChipProps(source) {
        const label =
          source === 'market'
            ? '收盤價'
            : source === 'manual'
              ? '手動參考價'
              : '報價未取得'
        return { chipProps: { label } }
      }
    `
    const result = analyzeReferenceSurface('src/hooks/useReferenceChipProps.js', source)

    expect(result.status).toBe('violation')
    expect(result.relevantOccurrences.map(({ token }) => token)).toEqual(
      expect.arrayContaining(['收盤價', '手動參考價', '報價未取得'])
    )
  })

  it('blocks a hand-written branch under agent-bridge-standalone, outside src', () => {
    const { result } = scanFixture({
      'agent-bridge-standalone/watchlist-chip.js': `
        export const labelFor = (source) =>
          source === 'market' ? '收盤價' : '手動參考價'
      `,
    })
    const external = result.violations.find(
      ({ file }) => file === 'agent-bridge-standalone/watchlist-chip.js'
    )

    expect(result.violations).toHaveLength(1)
    expect(external?.reason).toContain('statically constructs protected')
    expect(result.topLevelCounts.get('agent-bridge-standalone')).toBe(1)
  })
})

describe('watchlist reference-surface gate — exact allowance', () => {
  const file = 'src/components/watchlist/WatchlistEditor.jsx'

  it('allows exactly the one reviewed manual-input field label', () => {
    const result = analyzeReferenceSurface(file, `const fieldLabel = '手動參考價'`)

    expect(ALLOWED.get(file)).toContain('One form-field label')
    expect(result.status).toBe('allowed')
  })

  it('does not let the field-label allowance cover another protected label', () => {
    const result = analyzeReferenceSurface(
      file,
      `const label = source === 'market' ? '收盤價' : '手動參考價'`
    )

    expect(result.status).toBe('violation')
    expect(result.relevantOccurrences.map(({ token }) => token)).toContain('收盤價')
  })

  it('does not let the count-bounded allowance cover a second manual-label copy', () => {
    const result = analyzeReferenceSurface(
      file,
      `
        const fieldLabel = '手動參考價'
        const renderedClaim = '手動參考價'
      `
    )

    expect(result.status).toBe('violation')
    expect(result.relevantOccurrences.filter(({ token }) => token === '手動參考價')).toHaveLength(2)
  })
})

describe('watchlist reference-surface gate — explicitly locked known gaps', () => {
  it('KNOWN-GAP G1: records that runtime character decoding is not statically evaluated', () => {
    const source = `
      const codePoints = [25910, 30436, 20729]
      const runtimeLabel = String.fromCharCode(...codePoints)
      export const chip = () => <span>{runtimeLabel}</span>
    `
    const result = analyzeReferenceSurface(
      'src/components/watchlist/RuntimeDecodedChip.jsx',
      source
    )

    expect(KNOWN_GAPS.find(({ id }) => id === 'G1')?.summary).toContain('Runtime-generated labels')
    expect(result.status).toBe('clean')
  })

  it('KNOWN-GAP G2: records that one canonical sink does not prove every dynamic sink in the file', () => {
    const source = canonicalRowConsumer(`
      const competingDynamicLabel = runtimeI18n(row.labelKey)
      const secondChip = <span>{competingDynamicLabel}</span>
      void secondChip
    `)
    const result = analyzeReferenceSurface('src/components/watchlist/WatchlistRow.jsx', source)

    expect(KNOWN_GAPS.find(({ id }) => id === 'G2')?.summary).toContain(
      'existential within one file'
    )
    expect(result.status).toBe('canonical')
  })

  it('KNOWN-GAP G3: records that a new fully dynamic synonymous consumer has no discovery signal', () => {
    const source = `
      export function QuoteBadge({ remoteCopy }) {
        return <span>{remoteCopy}</span>
      }
    `
    const result = analyzeReferenceSurface('src/components/QuoteBadge.jsx', source)

    expect(KNOWN_GAPS.find(({ id }) => id === 'G3')?.summary).toContain(
      'new consumer outside reviewed paths'
    )
    expect(result.status).toBe('clean')
  })
})

// Unit tests intentionally scan only tiny, isolated trees. The real production
// tree is checked once by check:reference-surface inside verify:local:static.
describe('watchlist reference-surface gate — hermetic fixture and CLI truthfulness', () => {
  it('a clean fixture has no drift, stale consumer contract, or stale allowance', () => {
    const { result } = scanFixture()

    expect(result.scannedFiles).toBe(8)
    expect(result.authorityViolations).toEqual([])
    expect(result.violations.map(({ file, reason }) => `${file} — ${reason}`)).toEqual([])
    expect(result.staleConsumers).toEqual([])
    expect(result.staleAllowed).toEqual([])
    expect(
      result.analyses
        .filter(({ status }) => status === 'canonical')
        .map(({ file }) => file)
        .sort()
    ).toEqual([...CANONICAL_CONSUMERS.keys()].sort())
  })

  it('the CLI scans the fixture and names its exact scope and every known gap', () => {
    const root = makeFixtureTree(canonicalFixtureFiles())
    const output = execFileSync(process.execPath, [gateCli], {
      cwd: root,
      encoding: 'utf8',
    })

    expect(output).toMatch(/\[reference-surface-gate\] OK · 6\/6 contracted/u)
    expect(output).toContain('8 explicitly scoped production candidate file(s)')
    expect(output).toContain('SCOPE ·')
    expect(output).toContain('8 included code candidate file(s) across the repo')
    expect(output).toContain('JSON file(s) only under')
    for (const gap of KNOWN_GAPS) {
      expect(output).toContain(`KNOWN-GAP ${gap.id}`)
      expect(output).toContain(gap.summary)
    }
  })
})
