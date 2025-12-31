// @ts-check
/**
 * Calibration for `check:news-empty-reason-copy` (#1081 / #1084; Codex R6–R16 on
 * #1112). NAME-BASED BOUNDARY MODEL: no module under `src/` other than the authority
 * (`src/lib/newsEmptyReasonCopy.js`, table + the coverage adapter) NAMES a news
 * reason — identifier, member, object key, destructuring key, JSX prop, bare string —
 * and the authority's export surface is pinned. That is all the gate proves (Codex
 * R20: the raw-bearing payload still passes through `NewsPanel`, other roads out of
 * the authority and reflection are residuals). Nothing about
 * value flow is inferred, so every laundering shape the allowed-use / value-flow
 * models were pierced with (R8 computed table, R10 `Object.entries`, R12 identity
 * helper, R14 envelope / destructure / closure / shadow, R16 member assignment /
 * class field) is red for the same reason: it has to write the name. The daily
 * report second authority (#1122) permits only exact formatter forwarding in HoldingsPanel.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AUTHORITY,
  AUTHORITY_EXPORTS,
  DAILY_AUTHORITY,
  DAILY_AUTHORITY_EXPORTS,
  SIBLING_REASON_BINDINGS,
  scanNewsEmptyReasonCopy,
  sentencesFromTable,
} from '../../scripts/check-news-empty-reason-copy.mjs'
import {
  NEWS_EMPTY_REASON_COPY,
  renderNewsEmptyReasonUnknownCopy,
} from '../../src/lib/newsEmptyReasonCopy.js'

import { DAILY_REPORT_EMPTY_REASON_COPY } from '../../src/lib/dailyReportEmptyReasonCopy.js'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const authority = {
  table: NEWS_EMPTY_REASON_COPY,
  unknownCopy: renderNewsEmptyReasonUnknownCopy,
  dailyTable: DAILY_REPORT_EMPTY_REASON_COPY,
}
/** @type {string[]} */
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const AUTHORITY_REL = AUTHORITY.replace(/^src\//u, '')
/** an authority stub with exactly the pinned export surface (the table is injected) */
const AUTHORITY_STUB =
  AUTHORITY_EXPORTS.map((name) => `export const ${name} = null`).join('\n') + '\n'
/** the composer's real binding shape: the one `const` the manifest pins */
const COMPOSER_IMPORTS =
  "import { useMemo } from 'react'\nimport { resolveRuntimeDailyReportFreshness } from '../lib/dailyReportRuntimeSelection.js'\n"
const COMPOSER_BINDING =
  'export function useCompose(dailyReport) {\n  const holdingsDailyReportFreshness = useMemo(() => resolveRuntimeDailyReportFreshness({ dailyReport }), [dailyReport])\n  return { dailyReportEmptyReason: holdingsDailyReportFreshness.emptyReason }\n}\n'
const COMPOSER = COMPOSER_IMPORTS + COMPOSER_BINDING

/** files are given relative to `src/`; the authority stub is written unless the case gives its own */
function makeRoot(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'news-empty-reason-copy-'))
  roots.push(root)
  const withAuthority = {
    [AUTHORITY_REL]: AUTHORITY_STUB,
    [DAILY_AUTHORITY.replace(/^src\//u, '')]: DAILY_AUTHORITY_EXPORTS.map(
      (name) => `export const ${name} = null`
    ).join('\n'),
    ...files,
  }
  for (const [rel, content] of Object.entries(withAuthority)) {
    if (content === null) continue
    const full = path.join(root, 'src', rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return root
}

async function scan(files) {
  const findings = await scanNewsEmptyReasonCopy(makeRoot(files), authority)
  return findings.map((f) => `${f.file}:${f.line}:${f.kind}`)
}

const TABLE =
  "const LOCAL = { 'cap-truncated': (name) => '元件自己解釋 ' + name + ' 的截斷狀態。' }\n"

describe('check:news-empty-reason-copy · a module that names a news reason is red', () => {
  it('the identifier in every position: parameter, declaration, read, and a JSX prop', async () => {
    expect(
      await scan({
        'components/news/A.jsx': 'export function copy(emptyReason) {\n  return emptyReason\n}\n',
        'components/news/B.jsx':
          'export function copy(props) {\n  const newsEmptyReason = props.x\n  return newsEmptyReason\n}\n',
        'components/news/C.jsx':
          'export function Card({ x }) {\n  return <Inner emptyReason={x} />\n}\n',
        'hooks/useThing.js':
          'export function useThing(payload) {\n  const emptyReasonByCode = payload.map\n  return emptyReasonByCode\n}\n',
      })
    ).toEqual([
      'src/components/news/A.jsx:1:raw-reason',
      'src/components/news/A.jsx:2:raw-reason',
      'src/components/news/B.jsx:2:raw-reason',
      'src/components/news/B.jsx:3:raw-reason',
      'src/components/news/C.jsx:2:raw-reason',
      'src/hooks/useThing.js:2:raw-reason',
      'src/hooks/useThing.js:3:raw-reason',
    ])
  })

  it('a member read (dot or computed string), an object-literal key, a destructuring key and a bare string', async () => {
    expect(
      await scan({
        'components/news/M.jsx':
          "export function copy(row) {\n  return row.emptyReason || row['newsEmptyReason']\n}\n",
        'components/news/K.jsx':
          'export function copy(x) {\n  const packet = { emptyReason: x }\n  const { newsEmptyReason: r } = packet\n  return r\n}\n',
        'lib/probe.js':
          "export function has(row) {\n  return Object.prototype.hasOwnProperty.call(row, 'emptyReason')\n}\n",
      })
    ).toEqual([
      'src/components/news/K.jsx:2:raw-reason',
      'src/components/news/K.jsx:3:raw-reason',
      'src/components/news/M.jsx:2:raw-reason',
      'src/lib/probe.js:2:raw-reason',
    ])
  })

  it('every laundering shape from R8 / R10 / R12 / R14 / R16 is red because it has to name the reason', async () => {
    const shapes = {
      'components/news/R8.jsx':
        TABLE +
        'export function copy(emptyReason, name) {\n  return LOCAL[emptyReason]?.(name)\n}\n',
      'components/news/R10.jsx':
        TABLE +
        'export function copy(emptyReason, name) {\n  for (const [key, render] of Object.entries(LOCAL)) if (key === emptyReason) return render(name)\n  return name\n}\n',
      'components/news/R12.jsx':
        TABLE +
        'function id(r) {\n  return r\n}\nexport function copy(emptyReason, name) {\n  return LOCAL[id(emptyReason)]?.(name)\n}\n',
      'components/news/R14a.jsx':
        TABLE +
        'export function copy(emptyReason, name) {\n  const packet = { value: emptyReason }\n  return LOCAL[packet.value]?.(name)\n}\n',
      'components/news/R14b.jsx':
        TABLE +
        'function helper({ reason }, name) {\n  return LOCAL[reason]?.(name)\n}\nexport function copy(emptyReason, name) {\n  return helper({ reason: emptyReason }, name)\n}\n',
      'components/news/R14c.jsx':
        TABLE +
        'export function copy(emptyReason, name) {\n  function take() {\n    return emptyReason\n  }\n  return LOCAL[take()]?.(name)\n}\n',
      'components/news/R16a.jsx':
        TABLE +
        'export function copy(emptyReason, name) {\n  const packet = {}\n  packet.value = emptyReason\n  return LOCAL[packet.value]?.(name)\n}\n',
      'components/news/R16b.jsx':
        TABLE +
        'class Picker {\n  constructor(emptyReason) {\n    this.value = emptyReason\n  }\n}\nexport function copy(emptyReason, name) {\n  return LOCAL[new Picker(emptyReason).value]?.(name)\n}\n',
    }
    const findings = await scan(shapes)
    for (const file of Object.keys(shapes)) {
      expect(
        findings.some((f) => f.startsWith(`src/${file}:`) && f.endsWith(':raw-reason')),
        file
      ).toBe(true)
    }
  })

  it('an authority sentence carried inline (also split), and a module espree cannot parse', async () => {
    expect(
      await scan({
        'components/news/S.jsx':
          "export const t = ['FinMind 沒有 ', name, ' 的近期新聞。'].join('')\n",
        'components/news/P.jsx': 'export const = \n',
      })
    ).toEqual([
      'src/components/news/P.jsx:1:parse-error',
      'src/components/news/S.jsx:1:inline-sentence',
    ])
  })
})

describe('check:news-empty-reason-copy · the daily-report second authority (#1122)', () => {
  it('HoldingsPanel may only forward its raw parameter to the imported formatter; the old inline branch is red', async () => {
    const panel = 'components/holdings/HoldingsPanel.jsx'
    const forwarding =
      "import { getDailyReportEmptyReasonCopy } from '../../lib/dailyReportEmptyReasonCopy.js'\nexport function Panel({ dailyReportFreshness, dailyReportEmptyReason = null }) {\n  return getDailyReportEmptyReasonCopy({ dailyReportEmptyReason, dailyReportFreshness })\n}\n"
    expect(await scan({ [panel]: forwarding })).toEqual([])
    expect(
      await scan({
        [panel]: forwarding.replace('../../lib/dailyReportEmptyReasonCopy.js', './local.js'),
      })
    ).toContain(`src/${panel}:3:raw-reason`)
    const old =
      "export function Panel({ dailyReportFreshness, dailyReportEmptyReason = null }) {\n  const r = dailyReportEmptyReason || dailyReportFreshness?.emptyReason\n  return r === 'stale-report' ? '前一交易日' : '本日'\n}\n"
    expect(await scan({ [panel]: old })).toEqual([
      `src/${panel}:2:raw-reason`,
      `src/${panel}:3:daily-reason`,
    ])
    expect(
      await scan({
        'components/holdings/Other.jsx': "export const x = row.emptyReason === 'no-report'\n",
      })
    ).toEqual([
      'src/components/holdings/Other.jsx:1:raw-reason',
      'src/components/holdings/Other.jsx:1:daily-reason',
    ])
  })

  it('rejects forwarding to another Identifier callee even when the canonical formatter is imported', async () => {
    const root = makeRoot({
      'components/holdings/HoldingsPanel.jsx':
        "import { getDailyReportEmptyReasonCopy } from '../../lib/dailyReportEmptyReasonCopy.js'\nimport { mapDaily } from './dailyMap.js'\nexport function HoldingsPanel({ dailyReportEmptyReason = null, dailyReportFreshness = null }) {\n  void getDailyReportEmptyReasonCopy\n  return mapDaily({ dailyReportEmptyReason, dailyReportFreshness })\n}\n",
      'components/holdings/dailyMap.js':
        "export const mapDaily = (o) => Object.values(o)[0] === 'stale' + '-report' ? '舊日報' : '本日'\n",
    })
    expect(await scanNewsEmptyReasonCopy(root, authority)).toEqual([
      {
        file: 'src/components/holdings/HoldingsPanel.jsx',
        line: 5,
        kind: 'raw-reason',
        match: 'daily identifier dailyReportEmptyReason',
      },
    ])
  })

  it('rejects aliased parameters, overwritten forwarding and daily raw props in other consumers', async () => {
    const panel = 'components/holdings/HoldingsPanel.jsx'
    const imports =
      "import { getDailyReportEmptyReasonCopy } from '../../lib/dailyReportEmptyReasonCopy.js'\n"
    const param =
      'export function Panel({ dailyReportFreshness, dailyReportEmptyReason = null }) {\n'
    for (const source of [
      imports + param + 'return dailyReportEmptyReason\n}\n',
      "export function Panel({ dailyReportEmptyReason: r = null }) { return r ? '本日順風' : '待估' }\n",
      imports +
        param +
        'return getDailyReportEmptyReasonCopy({ dailyReportEmptyReason, dailyReportFreshness, ...{ dailyReportEmptyReason: null, dailyReportFreshness: null } })\n}\n',
      imports +
        param +
        'return getDailyReportEmptyReasonCopy({ dailyReportEmptyReason, dailyReportFreshness, dailyReportEmptyReason: null })\n}\n',
      imports +
        param +
        "return getDailyReportEmptyReasonCopy({ dailyReportEmptyReason, dailyReportFreshness, ['extra']: 1 })\n}\n",
    ])
      expect((await scan({ [panel]: source })).some((f) => f.endsWith(':raw-reason'))).toBe(true)
    expect(
      (
        await scan({
          'components/holdings/Other.jsx':
            'export function Other({ dailyReportEmptyReason }) { return dailyReportEmptyReason ? "順風" : "待估" }\n',
        })
      ).some((f) => f.endsWith(':raw-reason'))
    ).toBe(true)
    expect(
      await scan({
        [panel]:
          imports +
          param +
          'return getDailyReportEmptyReasonCopy({ dailyReportEmptyReason: dailyReportEmptyReason, dailyReportFreshness })\n}\n',
      })
    ).toEqual([])
  })

  it('daily inline sentences and authority export drift are red; the daily authority is green', async () => {
    const rel = DAILY_AUTHORITY.replace(/^src\//u, '')
    const stub =
      DAILY_AUTHORITY_EXPORTS.map((name) => `export const ${name} = null`).join('\n') + '\n'
    expect(
      await scan({ [rel]: stub + 'export function rawDaily(x) { return x.emptyReason }\n' })
    ).toEqual([`${DAILY_AUTHORITY}:3:authority-surface`])
    expect(await scan({ [rel]: null })).toEqual([`${DAILY_AUTHORITY}:1:authority-surface`])
    expect(
      await scan({
        'components/holdings/Local.jsx': `export const text = '${DAILY_REPORT_EMPTY_REASON_COPY.unknown}'\n`,
      })
    ).toEqual(['src/components/holdings/Local.jsx:1:daily-inline-sentence'])
  })

  it('the daily producers may write the key; the composer hook may read the member off its one pinned declaration; nothing else may', async () => {
    expect(
      await scan({
        'lib/freshnessResult.js':
          'export function build(emptyReason) {\n  return { data: null, emptyReason }\n}\n',
        'lib/dailyReportRuntimeSelection.js': "export const sel = { emptyReason: 'no-report' }\n",
        'hooks/usePortfolioPanelsContextComposer.js': COMPOSER,
        'hooks/useOther.js': "export const sel = { emptyReason: 'other' }\n",
      })
    ).toEqual(['src/hooks/useOther.js:1:raw-reason'])
    // the manifest is exact files, each with a receipt
    expect([...SIBLING_REASON_BINDINGS.keys()]).toEqual([
      'src/hooks/usePortfolioPanelsContextComposer.js',
      'src/lib/freshnessResult.js',
      'src/lib/dailyReportRuntimeSelection.js',
    ])
  })

  it('the composer exemption is a binding contract, not a spelling (Codex R18): a same-file shadow, a parameter, a shadowed callee, another import source or another memo all switch it off', async () => {
    const composer = 'hooks/usePortfolioPanelsContextComposer.js'
    // Codex R18 probe (b): an ordinary exported helper shadows the name and reads a local table
    expect(
      await scan({
        [composer]:
          COMPOSER +
          "const LOCAL = { 'producer-added-later': (n) => '本地句子 ' + n }\nexport function localCopy(row, name) {\n  const holdingsDailyReportFreshness = row\n  return LOCAL[holdingsDailyReportFreshness.emptyReason]?.(name) || null\n}\n",
      })
    ).toEqual([`src/${composer}:5:raw-reason`, `src/${composer}:10:raw-reason`])
    // the name bound as a parameter (the pre-R18 fixture) is no longer the pinned declaration
    expect(
      await scan({
        [composer]:
          COMPOSER_IMPORTS +
          'export function compose(holdingsDailyReportFreshness) {\n  return { dailyReportEmptyReason: holdingsDailyReportFreshness.emptyReason }\n}\n',
      })
    ).toEqual([`src/${composer}:4:raw-reason`])
    // the callee shadowed inside another function of the file (a top-level redeclaration
    // of an import is a parse error, red by itself)
    expect(
      await scan({
        [composer]:
          COMPOSER +
          'export function other() {\n  const resolveRuntimeDailyReportFreshness = null\n  return resolveRuntimeDailyReportFreshness\n}\n',
      })
    ).toEqual([`src/${composer}:5:raw-reason`])
    // the callee imported from somewhere else
    expect(
      await scan({
        [composer]: COMPOSER.replace('../lib/dailyReportRuntimeSelection.js', '../lib/other.js'),
      })
    ).toEqual([`src/${composer}:5:raw-reason`])
    // the memo is not react's
    expect(
      await scan({
        [composer]: COMPOSER.replace("from 'react'", "from './memo.js'"),
      })
    ).toEqual([`src/${composer}:5:raw-reason`])
    // another react hook around the call (the memo NAME is part of the contract; the
    // import check alone let this through as a surviving mutant)
    expect(
      await scan({
        [composer]: COMPOSER.replace(
          'import { useMemo }',
          'import { useMemo, useCallback }'
        ).replace('= useMemo(', '= useCallback('),
      })
    ).toEqual([`src/${composer}:5:raw-reason`])
    // Codex R20: a NAMED function expression / class expression binds its name inside its
    // own body — a same-name read there resolved to the function / class object at PASS 0
    expect(
      await scan({
        [composer]:
          COMPOSER +
          "const LOCAL = { 'producer-added-later': (n) => '本地句子 ' + n }\nexport const localCopy = function holdingsDailyReportFreshness(row, name) {\n  Object.assign(holdingsDailyReportFreshness, row)\n  return LOCAL[holdingsDailyReportFreshness.emptyReason]?.(name) || null\n}\n",
      })
    ).toEqual([`src/${composer}:5:raw-reason`, `src/${composer}:10:raw-reason`])
    expect(
      await scan({
        [composer]:
          COMPOSER +
          "const LOCAL = { 'producer-added-later': (n) => '本地句子 ' + n }\nexport const LocalCopy = class holdingsDailyReportFreshness {\n  static read(row, name) {\n    Object.assign(holdingsDailyReportFreshness, row)\n    return LOCAL[holdingsDailyReportFreshness.emptyReason]?.(name) || null\n  }\n}\n",
      })
    ).toEqual([`src/${composer}:5:raw-reason`, `src/${composer}:11:raw-reason`])
    // a `let` is not the pinned shape either
    expect(
      await scan({
        [composer]: COMPOSER.replace(
          'const holdingsDailyReportFreshness',
          'let holdingsDailyReportFreshness'
        ),
      })
    ).toEqual([`src/${composer}:5:raw-reason`])
  })
})

describe('check:news-empty-reason-copy · the authority export surface is pinned (Codex R18)', () => {
  it('a neutral-name raw accessor exported by the authority, consumed by a component with its own table, is red at the authority', async () => {
    expect(
      await scan({
        [AUTHORITY_REL]:
          AUTHORITY_STUB +
          'export function newsStateForDetail(detail) {\n  return detail?.emptyReason || null\n}\n',
        'components/holdings/Pane.jsx':
          "import { newsStateForDetail } from '../../lib/newsEmptyReasonCopy.js'\nconst LOCAL = { 'producer-added-later': (n) => '本地句子 ' + n }\nexport function Pane({ detail, name }) {\n  const state = newsStateForDetail(detail)\n  return LOCAL[state]?.(name) || name\n}\n",
      })
    ).toEqual([`${AUTHORITY}:6:authority-surface`])
  })

  it('a renamed export, a default export, `export *`, a re-export, a missing module and an unparseable module are red', async () => {
    const renamed = AUTHORITY_STUB.replace(
      'export const newsEmptyCopyByCodeFromCoverage',
      'export const newsEmptyCopyByCodeFromCoverage2'
    )
    expect(await scan({ [AUTHORITY_REL]: renamed })).toEqual([
      `${AUTHORITY}:5:authority-surface`,
      `${AUTHORITY}:1:authority-surface`,
    ])
    expect(await scan({ [AUTHORITY_REL]: AUTHORITY_STUB + 'export default {}\n' })).toEqual([
      `${AUTHORITY}:6:authority-surface`,
    ])
    expect(await scan({ [AUTHORITY_REL]: AUTHORITY_STUB + "export * from './x.js'\n" })).toEqual([
      `${AUTHORITY}:6:authority-surface`,
    ])
    expect(
      await scan({ [AUTHORITY_REL]: AUTHORITY_STUB + "export { y } from './x.js'\n" })
    ).toEqual([`${AUTHORITY}:6:authority-surface`])
    expect(await scan({ [AUTHORITY_REL]: null })).toEqual([`${AUTHORITY}:1:authority-surface`])
    expect(await scan({ [AUTHORITY_REL]: 'export const = \n' })).toEqual([
      `${AUTHORITY}:1:parse-error`,
    ])
    // the pinned surface is the exact five names the real module exports today (R21: the
    // detail adapter is gone — no production dossier carries a news reason, #1128)
    expect([...AUTHORITY_EXPORTS]).toEqual([
      'NEWS_EMPTY_REASON_COPY',
      'NEWS_EMPTY_REASONS',
      'renderNewsEmptyReasonUnknownCopy',
      'getNewsEmptyReasonCopy',
      'newsEmptyCopyByCodeFromCoverage',
    ])
  })
})

describe('check:news-empty-reason-copy · green on sentences', () => {
  it('a component that receives emptyCopy / emptyCopyByCode and renders it, and the authority module itself', async () => {
    expect(
      await scan({
        'components/news/Card.jsx':
          'export function Card({ emptyCopy, name }) {\n  return <div>{emptyCopy || `近 8 天沒有 ${name} 直接相關的新聞。`}</div>\n}\n',
        'components/news/Panel.jsx':
          'export function Panel({ emptyCopyByCode, code }) {\n  return <Card emptyCopy={emptyCopyByCode?.[code] || null} />\n}\n',
        [AUTHORITY_REL]: AUTHORITY_STUB.replace(
          'export const newsEmptyCopyByCodeFromCoverage = null',
          'export function newsEmptyCopyByCodeFromCoverage(payload) {\n  return payload.coverage.byStock.x.emptyReason || null\n}'
        ),
      })
    ).toEqual([])
  })

  it('ignores comments', async () => {
    expect(
      await scan({
        'components/news/Cm.jsx': "// emptyReason === 'x' — a comment\nexport const t = 1\n",
      })
    ).toEqual([])
  })

  it('fingerprints every table sentence and the fail-closed unknown sentence', () => {
    const fps = sentencesFromTable(NEWS_EMPTY_REASON_COPY, renderNewsEmptyReasonUnknownCopy)
    expect(fps.map((f) => f.reason)).toEqual([...Object.keys(NEWS_EMPTY_REASON_COPY), '<unknown>'])
    expect(fps.every((f) => f.fingerprint.length > 0)).toBe(true)
  })
})

describe('check:news-empty-reason-copy · native Node authority loading', () => {
  it.each(['valid', 'missing', 'syntax'])(
    'reports structured diagnostics for daily authority %s',
    (state) => {
      const root = makeRoot({
        [AUTHORITY_REL]: fs.readFileSync(path.join(repoRoot, AUTHORITY), 'utf8'),
        'lib/newsItemContract.js': fs.readFileSync(
          path.join(repoRoot, 'src/lib/newsItemContract.js'),
          'utf8'
        ),
        'lib/dailyReportEmptyReasonCopy.js':
          state === 'missing'
            ? null
            : state === 'syntax'
              ? 'export const = \n'
              : fs.readFileSync(path.join(repoRoot, DAILY_AUTHORITY), 'utf8'),
      })
      fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}\n')
      const result = spawnSync(
        process.execPath,
        [path.join(repoRoot, 'scripts/check-news-empty-reason-copy.mjs'), '--root', root],
        { encoding: 'utf8' }
      )
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(state === 'valid' ? 0 : 1)
      expect(result.stdout).toContain(state === 'valid' ? 'PASS · 0 finding(s)' : DAILY_AUTHORITY)
      expect(result.stderr).not.toContain('TypeError')
    }
  )
})

describe('check:news-empty-reason-copy · real tree', () => {
  it('reports 0 findings on this branch', async () => {
    expect(await scanNewsEmptyReasonCopy(repoRoot)).toEqual([])
  })
})
