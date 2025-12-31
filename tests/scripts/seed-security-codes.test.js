// @ts-check
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  checkSeedText,
  EXCLUDED_SOURCES,
  identityAuthority,
  seedFiles,
  sourceFiles,
} from '../../scripts/check-seed-security-codes.mjs'
import {
  buildNameSnapshot,
  COMPANY_SOURCES,
  refreshNameSnapshot,
  serializeNameSnapshot,
} from '../../scripts/refresh-seed-security-codes.mjs'

const snapshot = JSON.parse(readFileSync('scripts/data/seed-security-names.json', 'utf8'))
const manifest = JSON.parse(readFileSync('scripts/data/seed-security-instruments.json', 'utf8'))
const authority = identityAuthority(snapshot, manifest)
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const temporaryRoot = () => {
  const root = mkdtempSync(join(tmpdir(), 'seed-identity-'))
  roots.push(root)
  return root
}
const inspect = (text, file = 'src/seedNew.js') => checkSeedText(text, file, authority)
const run = (root) =>
  spawnSync(process.execPath, [resolve('scripts/check-seed-security-codes.mjs')], {
    cwd: root,
    encoding: 'utf8',
  })

function isolatedSeedTree() {
  const root = temporaryRoot()
  const files = [
    ...seedFiles(),
    'src/constants.js',
    'scripts/data/seed-security-names.json',
    'scripts/data/seed-security-instruments.json',
  ]
  for (const file of files) {
    const destination = join(root, file)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, readFileSync(file))
  }
  execFileSync('git', ['init', '-q', root])
  execFileSync('git', ['add', '--', ...files], { cwd: root })
  return root
}

// Oracle is independent of seed values: official identity and exact pre-fix expressions.
describe('tracked seed identity gate', () => {
  it('runs the real CLI in an isolated tree: green → all three original errors → green, without writes', () => {
    const root = isolatedSeedTree()
    expect(run(root).status).toBe(0)
    const mutations = [
      ['src/seedData.js', "underlyingCode: '3026'", "underlyingCode: '3115'", '富榮綱'],
      ['src/seedDataEvents.js', '禾伸堂 3026（標的）', '禾伸堂 2481（標的）', '強茂'],
      [
        'src/data/events.json',
        '"code": "3026",\n    "name": "禾伸堂"',
        '"code": "2492",\n    "name": "禾伸堂"',
        '華新科',
      ],
    ]
    const originals = new Map()
    for (const [file, fixed, broken] of mutations) {
      const source = readFileSync(join(root, file), 'utf8')
      expect(source.split(fixed)).toHaveLength(2)
      originals.set(file, source)
      writeFileSync(join(root, file), source.replace(fixed, broken))
    }
    const red = run(root)
    expect(red.status).toBe(1)
    expect(red.stderr.trim().split('\n')).toHaveLength(4)
    for (const [file, , , official] of mutations) {
      expect(red.stderr).toContain(file)
      expect(red.stderr).toContain(official)
    }
    for (const [file, fixed, broken] of mutations) {
      expect(readFileSync(join(root, file), 'utf8')).toBe(
        originals.get(file).replace(fixed, broken)
      )
      writeFileSync(join(root, file), originals.get(file))
    }
    expect(run(root).status).toBe(0)
    expect(
      JSON.parse(readFileSync(join(root, 'src/data/events.json'), 'utf8')).find(
        (event) => event.name === '禾伸堂'
      ).id
    ).toBe('gemini-2492-2026-05-25-14')
  })

  it('discovers a newly tracked seed and rejects a single wrong identity without a cross-file conflict', () => {
    const root = isolatedSeedTree()
    writeFileSync(
      join(root, 'src/seedFuture.js'),
      'export const stock = { name: "禾伸堂", code: "3115" }'
    )
    execFileSync('git', ['add', 'src/seedFuture.js'], { cwd: root })
    expect(seedFiles(root)).toContain('src/seedFuture.js')
    const red = run(root)
    expect(red.status).toBe(1)
    expect(red.stderr).toContain('src/seedFuture.js:1: 3115')
  })

  it('certifies listed, OTC and emerging pairs, reverse field order, stock text and keyed names', () => {
    for (const text of [
      '({name:"禾伸堂",code:"3026"})',
      '({underlying:"富榮綱",underlyingCode:"3115"})',
      '({name:"示範乙",code:"9990"})',
      '({stocks:["禾伸堂 3026（標的）", "示範乙 9990"]})',
      'export const STOCK_META = {3026:{name:"禾伸堂"}}',
    ])
      expect(inspect(text).errors, text).toEqual([])
  })

  it.each([
    '({name:"禾伸堂",code:"9999"})',
    '({caption:"禾伸堂 3115（標的）"})',
    '({caption:"禾伸堂 9999"})',
    '({name:"禾伸堂",code:3026})',
    '({name:"禾伸堂",code:null})',
    '({name:"禾伸堂",code:true})',
    '({name:"禾伸堂",code:["3026"]})',
    '({name:"禾伸堂",code:new Date()})',
    '({name:"禾伸堂"})',
    '({code:"3026"})',
    '({underlyingCode:"3026"})',
    '({underlying:"禾伸堂"})',
    '({name:"禾伸堂",code:unknown})',
    '({name:"禾伸堂",code:`3026`})',
    '({name:"禾伸堂",code:"30"+"26"})',
    '({name:"禾伸堂",["code"]:"3026"})',
    '({name:"禾伸堂",code:"3026",...unknown})',
    'export const INIT_HOLDINGS = [...unknown]',
    'export const NEWS_EVENTS = unknown',
    '({stocks:["禾伸堂 3026 富榮綱 3115"]})',
    '({stocks:[{name:"禾伸堂"}]})',
    '({stocks:[null]})',
    '({stocks:unknown})',
    '({stockName:"禾伸堂",stockCode:"3115"})',
    'export const STOCK_META = {bad:{name:"禾伸堂"}}',
  ])('fails closed on unprovable or malformed identity: %s', (text) => {
    expect(inspect(text).errors.length).toBeGreaterThan(0)
  })

  it('requires strict JSON, and declarations certify exact names/files but never underlying', () => {
    expect(inspect('[{code:"3026",name:"禾伸堂"}]', 'src/data/events.json').errors).not.toEqual([])
    expect(
      inspect('({code:"0050",name:"元大台灣50"})', 'src/seedDataDemoinsider.js').errors
    ).toEqual([])
    for (const [text, file] of [
      ['({code:"0050",name:"錯名"})', 'src/seedDataDemoinsider.js'],
      ['({code:"0050",name:"元大台灣50"})', 'src/seedFuture.js'],
      ['({underlyingCode:"0050",underlying:"元大台灣50"})', 'src/seedData.js'],
      ['({code:"039108",name:"任意名稱"})', 'src/seedData.js'],
      ['({code:"039108",name:"禾伸堂元富57購"})', 'src/seedData.js'],
      ['({code:"039108",name:"禾伸堂元富57購"})', 'src/lib/future.js'],
    ])
      expect(inspect(text, file).errors.length).toBeGreaterThan(0)
    const corrupted = structuredClone(manifest)
    corrupted.instruments.push({ ...corrupted.instruments[0], code: '9999' })
    expect(() => identityAuthority(snapshot, corrupted)).toThrow()
  })

  it('allows explicit ETF declarations on every scanned seed/event extension', () => {
    const extended = structuredClone(manifest)
    extended.instruments
      .find((row) => row.code === '0050')
      .files.push('src/data/eventsFuture.json', 'src/seedFuture.json')
    const extendedAuthority = identityAuthority(snapshot, extended)
    for (const file of ['src/data/eventsFuture.json', 'src/seedFuture.json']) {
      expect(
        checkSeedText('[{"code":"0050","name":"元大台灣50"}]', file, extendedAuthority).errors
      ).toEqual([])
    }
    extended.instruments[0].files.push('outside-src/other-unscanned.json')
    expect(() => identityAuthority(snapshot, extended)).toThrow()
  })

  it('discovers tracked src JS, JSX and JSON beyond seeds, including future files', () => {
    const root = isolatedSeedTree()
    for (const file of ['src/lib/future.js', 'src/components/Future.jsx', 'src/data/future.json']) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), file.endsWith('.json') ? '[]' : 'export const data = []')
      execFileSync('git', ['add', '--', file], { cwd: root })
      expect(sourceFiles(root)).toContain(file)
    }
    writeFileSync(join(root, 'src/lib/untracked.js'), '({code:"3115",name:"禾伸堂"})')
    expect(sourceFiles(root)).not.toContain('src/lib/untracked.js')
    expect(run(root).status).toBe(0)
    writeFileSync(
      join(root, 'src/components/Future.jsx'),
      'export const view = <Panel stocks={[{name:"禾伸堂",code:"3115"}]} />'
    )
    const red = run(root)
    expect(red.status).toBe(1)
    expect(red.stderr).toContain('src/components/Future.jsx:1: 3115')
  })

  it('checks only literal pairs outside seeds; descriptor, aliases and dynamic shapes are skipped', () => {
    const dynamic = `export const rows = [
      { name: "禾伸堂", code: dynamicCode },
      { code: "3115", name: dynamicName },
      { code: "3115", aliases: ["禾伸堂"] },
      { code: "3115" }, { name: "禾伸堂" },
      { stockCode: "3115", stockName: "禾伸堂" },
      { code: "E_INTERNAL", name: "禾伸堂" },
      { code: 3115, name: "禾伸堂" },
      { code: \`3026\`, name: "禾伸堂" },
      { [key]: "3115", name: "禾伸堂" },
      { stocks: ["禾伸堂2481", "禾伸堂 2481"] },
      { title: "禾伸堂 2481", ...runtimeData },
      { code: "3115", name: "禾伸堂", ...runtimeData },
      { code: "3115", name: "禾伸堂", [key]: "dynamic" },
      { code: "3026", name: "禾伸堂", code: "3115" }
    ]; export const STOCK_META = runtimeData`
    const result = inspect(dynamic, 'src/lib/future.js')
    expect(result.errors).toEqual([])
    expect(result.claims).toEqual([])
    for (const file of ['src/lib/future.js', 'src/components/Future.jsx', 'src/data/future.json']) {
      expect(
        inspect('({code:"3026",name:"禾伸堂"})'.replace(/^\((.*)\)$/u, '$1'), file).errors
      ).not.toEqual([]) // Bare JS object / unquoted JSON must not silently pass parse failure.
      const text = file.endsWith('.json')
        ? '[{"name":"禾伸堂","code":"3115"}]'
        : '({name:"禾伸堂",code:"3115"})'
      expect(inspect(text, file).errors.join('\n')).toContain('official "富榮綱"')
    }
    expect(
      inspect('({underlyingCode:"3026",underlying:"禾伸堂"})', 'src/lib/future.js').errors
    ).toEqual([])
    expect(
      inspect('({underlyingCode:"00637L",underlying:"滬深300正2"})', 'src/lib/future.js').errors
        .length
    ).toBeGreaterThan(0)
  })

  it('checks JSX literal attributes without mixing components or accepting dynamic/spread attributes', () => {
    for (const jsx of [
      '<Stock code="3026" name="禾伸堂" />',
      '<Stock name={"禾伸堂"} code={"3026"} />',
      '<Stock code="3115" name={runtimeName} />',
      '<Stock code="3115" /><Stock name="禾伸堂" />',
      '<Stock code="3115" name="禾伸堂" {...runtimeProps} />',
    ])
      expect(inspect(`const view = <>${jsx}</>`, 'src/components/Future.jsx').errors).toEqual([])
    expect(
      inspect('<Stock name="禾伸堂" code="3115" />', 'src/components/Future.jsx').errors.join('\n')
    ).toContain('official "富榮綱"')
  })

  it('keeps supplyChain.json inside the gate (no source exclusions) and rejects its wrong-code literals', () => {
    // 改這行＝重開 #1408 的排除，必須同 PR 說明。
    expect([...EXCLUDED_SOURCES]).toEqual([])
    const root = isolatedSeedTree()
    mkdirSync(join(root, 'src/data'), { recursive: true })
    for (const [pair, official] of [
      ['{"code":"3231","name":"廣達"}', '緯創'],
      ['{"code":"2015","name":"豐興鋼鐵"}', '豐興'],
    ]) {
      writeFileSync(join(root, 'src/data/supplyChain.json'), `{"x":{"upstream":[${pair}]}}`)
      execFileSync('git', ['add', '--', 'src/data/supplyChain.json'], { cwd: root })
      const red = run(root)
      expect(red.status).toBe(1)
      expect(red.stderr).toContain(`official "${official}"`)
    }
    writeFileSync(
      join(root, 'src/data/supplyChain.json'),
      '{"x":{"upstream":[{"code":null,"name":"台塑集團"},{"code":"2382","name":"廣達"}]}}'
    )
    execFileSync('git', ['add', '--', 'src/data/supplyChain.json'], { cwd: root })
    expect(run(root).status).toBe(0)
  })

  it('kills the two FIX1 mutations through the real CLI in isolated tracked src files', () => {
    const root = isolatedSeedTree()
    for (const file of ['src/lib/newsPanelHelpers.js', 'src/constants.js']) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      writeFileSync(join(root, file), readFileSync(file))
      execFileSync('git', ['add', '--', file], { cwd: root })
    }
    expect(run(root).status).toBe(0)
    const mutations = [
      [
        'src/lib/newsPanelHelpers.js',
        "code: '3131', name: '弘塑'",
        "code: '3131', name: '弘錯'",
        '3131',
      ],
      ['src/constants.js', "name: '禾伸堂元富57購'", "name: '禾伸堂元富57錯'", '039108'],
    ]
    for (const [file, fixed, broken, code] of mutations) {
      const original = readFileSync(join(root, file), 'utf8')
      expect(original.split(fixed)).toHaveLength(2)
      writeFileSync(join(root, file), original.replace(fixed, broken))
      const red = run(root)
      expect(red.status).toBe(1)
      expect(red.stderr).toContain(file)
      expect(red.stderr).toContain(code)
      writeFileSync(join(root, file), original)
      expect(run(root).status).toBe(0)
    }
  })

  it('rejects incomplete/conflicting snapshot provenance, counts and declaration class/source', () => {
    const missing = structuredClone(snapshot)
    delete missing.sources.tpex_R
    expect(() => identityAuthority(missing, manifest)).toThrow('exactly')
    const badCount = structuredClone(snapshot)
    badCount.sources.tpex_O.rowCount++
    expect(() => identityAuthority(badCount, manifest)).toThrow('count')
    const duplicate = structuredClone(snapshot)
    duplicate.sources.tpex_O.names['3026'] = '錯名'
    duplicate.sources.tpex_O.rowCount++
    expect(() => identityAuthority(duplicate, manifest)).toThrow('duplicate')
    for (const edit of [
      (row) => {
        row.instrumentType = 'skip'
      },
      (row) => {
        row.sources = []
      },
      (row) => {
        row.names = [true]
      },
    ]) {
      const bad = structuredClone(manifest)
      edit(bad.instruments[0])
      expect(() => identityAuthority(snapshot, bad)).toThrow()
    }
  })
})

const rawSources = () =>
  Object.fromEntries(
    Object.keys(COMPANY_SOURCES).map((key, index) => [
      key,
      JSON.stringify([
        key === 'twse_L'
          ? { 公司代號: '3026', 公司簡稱: '禾伸堂', 出表日期: '1151013' }
          : {
              SecuritiesCompanyCode: index === 1 ? '3115' : '9990',
              CompanyAbbreviation: index === 1 ? '富榮綱' : '示範乙',
              Date: '1151013',
            },
      ]),
    ])
  )

describe('explicit snapshot refresh', () => {
  it('serializes the committed capture in stable repository formatting', async () => {
    expect(await serializeNameSnapshot(snapshot)).toBe(
      readFileSync('scripts/data/seed-security-names.json', 'utf8')
    )
  })
  it('validates every source and rejects duplicate membership instead of last-write-wins', () => {
    expect(buildNameSnapshot(rawSources()).sources.twse_L.names['3026']).toBe('禾伸堂')
    const empty = rawSources()
    empty.tpex_R = '[]'
    expect(() => buildNameSnapshot(empty)).toThrow('empty')
    const duplicate = rawSources()
    duplicate.tpex_O = duplicate.tpex_O.replace('3115', '3026')
    expect(() => buildNameSnapshot(duplicate)).toThrow('duplicate')
  })

  it('refresh failure preserves prior bytes; a valid refresh replaces only its requested fixture', async () => {
    const root = temporaryRoot(),
      output = join(root, 'snapshot.json')
    const initial = JSON.stringify(buildNameSnapshot(rawSources(), '2026-10-13T00:00:00Z'))
    writeFileSync(output, initial)
    const failureFetch = async (url) => ({
      ok: url !== COMPANY_SOURCES.tpex_R,
      status: 503,
      text: async () =>
        rawSources()[Object.keys(COMPANY_SOURCES).find((key) => COMPANY_SOURCES[key] === url)],
    })
    await expect(refreshNameSnapshot({ output, fetchImpl: failureFetch })).rejects.toThrow(
      'HTTP 503'
    )
    expect(readFileSync(output, 'utf8')).toBe(initial)
    const successFetch = async (url) => ({
      ok: true,
      text: async () =>
        rawSources()[Object.keys(COMPANY_SOURCES).find((key) => COMPANY_SOURCES[key] === url)],
    })
    await refreshNameSnapshot({ output, fetchImpl: successFetch })
    expect(JSON.parse(readFileSync(output, 'utf8')).sources.tpex_R.names['9990']).toBe('示範乙')
  })
})
