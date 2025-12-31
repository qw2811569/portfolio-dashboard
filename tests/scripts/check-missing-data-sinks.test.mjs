// @vitest-environment node
// @ts-check
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  discoverSinks,
  receiptRows,
  receiptKey,
  validateSinks,
} from '../../scripts/lib/missing-data-sinks.mjs'
import {
  REQUIRED_CONTRACTS,
  REGISTRY_BINDINGS,
} from '../../scripts/lib/missing-data-sink-contracts.mjs'
import { writeScheduleFixture } from '../fixtures/missing-data-sinks/schedule-sources.mjs'
import { resolveBase, readWorkingSources } from '../../scripts/check-missing-data-sinks.mjs'

const roots = []
const repository = fileURLToPath(new URL('../..', import.meta.url))
afterEach(() =>
  roots.splice(0).forEach((root) => fs.rmSync(root, { recursive: true, force: true }))
)
const headerFile = 'src/hooks/useAppRuntime.js'
const header = (expression) =>
  `export function buildHeaderWorkflowCue() { return { reason: ${expression} } }`
const scan = (source, file = headerFile, rest = []) =>
  discoverSinks(new Map([[file, source], ...rest]))
const baseSource = header(`'現有資料不足'`)
const baseManifest = scan(baseSource)
const frozen = receiptRows(baseManifest)
const validate = (manifest, receipts = frozen, trusted = frozen, options = {}) =>
  validateSinks(manifest, receipts, trusted, options)

describe('#1124 identity ratchet: mutations are valid source and restore green', () => {
  it('legacy is green; the same validator without exemptions is red', () => {
    expect(baseManifest.issues).toEqual([])
    expect(baseManifest.sinks).toHaveLength(1)
    expect(validate(baseManifest)).toEqual([])
    expect(
      validate(baseManifest, frozen, frozen, { calibration: true }).map((issue) => issue.code)
    ).toContain('RAW_SINK')
  })
  it.each([
    [
      'M1-new-sentence',
      `export function buildHeaderWorkflowCue(){return {reason:'現有資料不足',actionLabel:'完成後內容會出現'}}`,
    ],
    ['M2-same-count-replacement', header(`'過一陣子回來內容就會完整'`)],
    [
      'M4-sink-move',
      `export function buildHeaderWorkflowCue() { return { label: '現有資料不足' } }`,
    ],
    ['M5-template', header('`現有資料不足`')],
    ['M6-concat', header(`'現有資料' + '不足'`)],
    [
      'M7-cross-binding',
      `const first = '目前仍缺'; const last = '完整輸入'; ${header('first + last')}`,
    ],
    ['M8-helper-return', `function text() { return '完成之後內容會出現' }; ${header('text()')}`],
  ])('%s rejects the exact mutation, then restores green', (_name, source) => {
    const actual = scan(source)
    expect(actual.issues).toEqual([])
    expect(validate(actual).some((issue) => issue.code === 'RAW_SINK')).toBe(true)
    expect(validate(baseManifest)).toEqual([])
  })
  it('resolves shorthand value symbols and retains their binding provenance', () => {
    const source = `const reason='現有資料不足'; export function buildHeaderWorkflowCue(){return {reason}}`
    const manifest = scan(source)
    expect(manifest.issues).toEqual([])
    expect(manifest.sinks.map((row) => row.text)).toEqual(['現有資料不足'])
    const receipts = receiptRows(manifest)
    expect(validateSinks(manifest, receipts, receipts)).toEqual([])
    const changed = scan(source.replace('現有資料不足', '資料之後會齊全'))
    expect(validateSinks(changed, receipts, receipts).map((issue) => issue.code)).toContain(
      'RAW_SINK'
    )
  })
  it('M3 code + regenerated receipt still rejects growth against trusted base', () => {
    const actual = scan(header(`'下一次內容就完整'`))
    const proposed = receiptRows(actual)
    expect(validate(actual, proposed).map((issue) => issue.code)).toContain('RECEIPT_GROWTH')
    expect(validate(actual, proposed).some((issue) => issue.code === 'RAW_SINK')).toBe(false)
    expect(validate(baseManifest)).toEqual([])
  })
  it('tracks cross-file imports and helper parameters using lexical bindings', () => {
    const imported = `import { phrase as getText } from '../lib/source.js'; ${header('getText()')}`
    const old = scan(imported, headerFile, [
      [
        'src/lib/source.js',
        `export function phrase(){ const first='現有'; const last='資料不足'; return first+last }`,
      ],
    ])
    expect(old.issues).toEqual([])
    const receipts = receiptRows(old)
    expect(validateSinks(old, receipts, receipts)).toEqual([])
    const changed = scan(imported, headerFile, [
      [
        'src/lib/source.js',
        `export function phrase(){ const first='完成後'; const last='內容會出現'; return first+last }`,
      ],
    ])
    expect(changed.issues).toEqual([])
    expect(
      validateSinks(changed, receipts, receipts).some((issue) => issue.code === 'RAW_SINK')
    ).toBe(true)
  })
  it('same-text helper provenance changes cannot silently move the producer', () => {
    const source = `function a(){return '現有資料不足'} ${header('a()')}`
    const old = scan(source)
    const receipts = receiptRows(old)
    const moved = scan(
      `function b(){return '現有資料不足'} function a(){return b()} ${header('a()')}`
    )
    expect(old.issues).toEqual([])
    expect(moved.issues).toEqual([])
    expect(
      validateSinks(moved, receipts, receipts).some((issue) => issue.code === 'RAW_SINK')
    ).toBe(true)
  })
  it('shrinking needs both code removal and receipt retirement; duplicates cannot overwrite counts', () => {
    expect(validate(scan('export const neutral = 1'), []).length).toBe(0)
    expect(validate(scan('export const neutral = 1')).map((issue) => issue.code)).toContain(
      'STALE_RECEIPT'
    )
    expect(validate(baseManifest, [...frozen, ...frozen]).map((issue) => issue.code)).toContain(
      'INVALID_RECEIPT'
    )
  })
  it.each([
    header('unknownProducer()'),
    `let copy='現有資料不足'; ${header('copy')}`,
    `const copy = remote.body; ${header('copy')}`,
    `function text() { unknownSideEffect(); return '現有資料不足' }; ${header('text()')}`,
    `const copy = { body:'現有資料不足' }; ${header('copy.body')}`,
    `let helper=()=> '現有資料不足'; ${header('helper()')}`,
    `function helper(){return '舊句'}; helper=()=> '新句'; ${header('helper()')}`,
    `async function helper(){return '現有資料不足'}; ${header('helper()')}`,
  ])(
    'unknown/mutable/effectful sources remain red even with regenerated receipts: %s',
    (source) => {
      const manifest = scan(source)
      expect(manifest.issues.some((issue) => issue.code === 'UNRESOLVED')).toBe(true)
      const proposal = receiptRows(manifest)
      expect(
        validateSinks(manifest, proposal, proposal).some((issue) => issue.code === 'UNRESOLVED')
      ).toBe(true)
    }
  )
  it('alias expansion is bounded and fails closed before exponential enumeration', () => {
    const declarations = ["const n0='現有資料不足';"]
    for (let i = 1; i < 18; i++) declarations.push(`const n${i}=flag?n${i - 1}:n${i - 1};`)
    const manifest = scan(declarations.join('') + header('n17'))
    expect(
      manifest.issues.some(
        (issue) => issue.code === 'UNRESOLVED' && issue.detail.includes('exceeds 128')
      )
    ).toBe(true)
  })
  it('syntax errors fail closed; comments and line movement are not debt', () => {
    expect(scan('export const =').issues[0].code).toBe('PARSE')
    expect(receiptRows(scan(`// 任意承諾不是輸出\n\n${baseSource}`))).toEqual(frozen)
  })
})

describe('component prop discovery uses bindings and rejects spread escape hatches', () => {
  const component = [
    'src/components/common/Base.jsx',
    'export function EmptyState({title,description}) {return null}',
  ]
  it('resolves a default export by its declaration name and rejects its spread callsite', () => {
    const manifest = scan(
      `import H from '../components/Header.jsx'; export function Frame(){return <H {...props}/>}`,
      'src/pages/Frame.jsx',
      [['src/components/Header.jsx', 'export default function Header(){return null}']]
    )
    expect(
      manifest.issues.some(
        (issue) =>
          issue.code === 'UNRESOLVED' &&
          issue.detail === 'spread props at registered component sink'
      )
    ).toBe(true)
  })
  it('discovers imported and local component aliases in a previously unknown producer', () => {
    const manifest = scan(
      `import {EmptyState as E} from '../components/common/Base.jsx'; const Alias=E; export function New(){return <Alias description="任意改寫一樣受管"/>}`,
      'src/pages/New.jsx',
      [component]
    )
    expect(manifest.issues).toEqual([])
    expect(manifest.sinks.some((sink) => sink.text === '任意改寫一樣受管')).toBe(true)
    expect(validateSinks(manifest, [], []).some((issue) => issue.code === 'RAW_SINK')).toBe(true)
  })
  it('createElement aliases and nested SoftMessage children still define the same text boundary', () => {
    const message = [
      'src/components/common/SoftMessage.jsx',
      'export function SoftMessage({children}){return null}',
    ]
    const manifest = scan(
      `import {createElement as el} from 'react'; import {SoftMessage} from '../components/common/SoftMessage.jsx'; export function New(){return el(SoftMessage,null,el('span',null,'完成之後內容齊全'))}`,
      'src/pages/New.jsx',
      [message]
    )
    expect(manifest.issues).toEqual([])
    expect(manifest.sinks.some((sink) => sink.text === '完成之後內容齊全')).toBe(true)
  })
  it('a helper named h cannot masquerade as a React render container', () => {
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx'; function h(){return '之後資料會完整'} export function New(){return <EmptyState description={h()}/>}`,
      'src/pages/New.jsx',
      [component]
    )
    expect(manifest.issues).toEqual([])
    expect(validateSinks(manifest, [], []).some((issue) => issue.code === 'RAW_SINK')).toBe(true)
  })
  it('nested markup inside a text prop cannot hide raw copy', () => {
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx'; export function New(){return <EmptyState description={<span>之後就齊全</span>}/>}`,
      'src/pages/New.jsx',
      [component]
    )
    expect(manifest.issues).toEqual([])
    expect(manifest.sinks.some((sink) => sink.text === '之後就齊全')).toBe(true)
  })
  it('an arbitrary custom component in a text prop is unresolved', () => {
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx'; export function New(){return <EmptyState description={<Unknown/>}/>}`,
      'src/pages/New.jsx',
      [component]
    )
    expect(manifest.issues.some((issue) => issue.code === 'UNRESOLVED')).toBe(true)
  })
  it('JSX props spread at an owned sink is unresolved, never implicitly safe', () => {
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx'; export function New(){return <EmptyState {...props}/>}`,
      'src/pages/New.jsx',
      [component]
    )
    expect(manifest.issues.some((issue) => issue.code === 'UNRESOLVED')).toBe(true)
  })
  it('validated schedule output can reach a text prop without a raw receipt', () => {
    const tokenModule = [
      'src/lib/missingDataCopy.js',
      fs.readFileSync(path.join(repository, 'src/lib/missingDataCopy.js'), 'utf8'),
    ]
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx';import {missingDataToken,missingDataSchedule,renderMissingDataToken} from '../lib/missingDataCopy.js';export function New(){const token=missingDataToken('incomplete');const schedule=missingDataSchedule({kind:'scheduled',job:'daily-confirmation',unit:'jcv-confirm-daily-report.timer'});const copy=renderMissingDataToken(token,schedule);return <EmptyState description={copy.nextCheck}/>}`,
      'src/pages/New.jsx',
      [component, tokenModule]
    )
    expect(manifest.issues).toEqual([])
    expect(manifest.sinks).toEqual([])
  })
  it('typed registry values can reach a prop; source raw strings cannot fabricate tokens', () => {
    const tokenModule = [
      'src/lib/missingDataCopy.js',
      fs.readFileSync(path.join(repository, 'src/lib/missingDataCopy.js'), 'utf8'),
    ]
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx'; import {missingDataToken,renderMissingDataToken} from '../lib/missingDataCopy.js'; export function New(){ const token=missingDataToken('unavailable'); return <EmptyState description={renderMissingDataToken(token).body}/> }`,
      'src/pages/New.jsx',
      [component, tokenModule]
    )
    expect(manifest.issues).toEqual([])
    expect(manifest.sinks).toEqual([])
  })
})

describe('synthetic calibration fixtures and paraphrases (not whole-page legacy acceptance)', () => {
  const originals = [
    [
      'partial',
      'src/components/reports/DailyPartialState.jsx',
      `export function DailyPartialState(){return <p>系統正在自動拉取最新資料並產出分析，等一下就好</p>}`,
    ],
    [
      'ready',
      'src/components/reports/DailyReadyState.jsx',
      `export function DailyReadyState(){return <p>AI 還沒給結論 · 等資料齊全會自動補上</p>}`,
    ],
    [
      'ritual',
      'src/lib/dailyRitualCopy.js',
      `export const READY_FALLBACKS = Object.freeze({ narrative:'AI 分析已完成，等更多摘要資料補齊後會更新這段敘事。', conclusionHeadline:'AI 分析仍在彙整中，請稍候。', conclusionPullquote:'等資料補齊後，再寫入可引用的總體結論。' })`,
    ],
    [
      'dashboard',
      'src/lib/dashboardHeadlineEngine.js',
      `function buildSubcopy(){return '等資料更新後再做判斷'}`,
    ],
  ]
  it.each(originals)(
    '%s: legacy pass means carried debt; calibration is independently red',
    (_group, file, source) => {
      const manifest = scan(source, file)
      expect(manifest.issues).toEqual([])
      expect(manifest.sinks.length).toBeGreaterThan(0)
      const receipts = receiptRows(manifest)
      expect(validateSinks(manifest, receipts, receipts)).toEqual([])
      expect(
        validateSinks(manifest, receipts, receipts, { calibration: true }).some(
          (issue) => issue.code === 'RAW_SINK'
        )
      ).toBe(true)
    }
  )
  it.each(['待會兒就有完整版本', '睡一覺起來內容就齊了', '跑完之後你會看見完整判讀'])(
    'paraphrase cannot opt out by its wording: %s',
    (text) => {
      const manifest = scan(header(JSON.stringify(text)))
      expect(validateSinks(manifest, [], []).map((issue) => issue.code)).toContain('RAW_SINK')
    }
  )
})

describe('pinned-source original-four oracle without tracked or approved receipts', () => {
  it('finds fixed original raw text and calibration rejects every row', () => {
    // These texts are a manually specified oracle; never generated from discovery.
    const oracle = [
      [
        'src/components/reports/DailyPartialState.jsx',
        '系統正在自動拉取最新資料並產出分析，等一下就好',
      ],
      ['src/components/reports/DailyReadyState.jsx', 'AI 還沒給結論 · 等資料齊全會自動補上'],
      ['src/lib/dailyRitualCopy.js', 'AI 分析已完成，等更多摘要資料補齊後會更新這段敘事。'],
      ['src/lib/dailyRitualCopy.js', 'AI 分析仍在彙整中，請稍候。'],
      ['src/lib/dailyRitualCopy.js', '等資料補齊後，再寫入可引用的總體結論。'],
      [
        'src/lib/dashboardHeadlineEngine.js',
        '今天沒有可引用的前幾日判斷。先看持股有沒有表態，晚上收盤分析補原因。',
      ],
    ]
    // Vendored git-show blobs at the provenance commit: no live src oracle,
    // no Git history dependency in shallow CI checkouts, exactly four inputs.
    const fixture = path.join(repository, 'tests/fixtures/missing-data-sinks')
    const provenance = JSON.parse(fs.readFileSync(path.join(fixture, 'provenance.json'), 'utf8'))
    const manifest = discoverSinks(
      new Map(
        provenance.files.map(({ path: file }) => [
          file,
          fs.readFileSync(path.join(fixture, `${file}.txt`), 'utf8'),
        ])
      )
    )
    const calibration = validateSinks(manifest, [], [], { calibration: true })
    for (const [file, text] of oracle) {
      const actual = manifest.sinks.filter((row) => row.file === file && row.text === text)
      expect(actual.length, `${file}: ${text}`).toBeGreaterThan(0)
      for (const row of actual) {
        expect(
          calibration.some((issue) => issue.code === 'RAW_SINK' && issue.detail === receiptKey(row))
        ).toBe(true)
      }
    }
    // No assertion that the full legacy result passes: unresolved sources and
    // independent initialization review remain separate required gates.
  })
})

function put(root, file, text) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  fs.writeFileSync(path.join(root, file), text)
}
function fixtureRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sink-ratchet-'))
  roots.push(root)
  put(root, headerFile, baseSource)
  put(
    root,
    'package.json',
    JSON.stringify({
      type: 'module',
      scripts: {
        'check:missing-data-sinks': 'node scripts/check-missing-data-sinks.mjs',
        'verify:local:static': 'npm run check:missing-data-sinks && npm run test:launcher-smoke',
        'test:launcher-smoke': JSON.parse(
          fs.readFileSync(path.join(repository, 'package.json'), 'utf8')
        ).scripts['test:launcher-smoke'],
      },
    })
  )
  const pkgPath = path.join(root, 'package.json')
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
  for (const name of ['theme:check', 'check:locale', 'check:tscheck-new', 'check:facade-alias'])
    pkg.scripts[name] = 'node -e "process.exit(0)" --'
  pkg['lint-staged'] = { '*': 'node -e \"process.exit(0)\"' }
  fs.writeFileSync(pkgPath, JSON.stringify(pkg))
  put(
    root,
    '.husky/pre-commit',
    fs.readFileSync(path.join(repository, '.husky/pre-commit'), 'utf8')
  )
  fs.symlinkSync(path.join(repository, 'node_modules'), path.join(root, 'node_modules'))
  put(
    root,
    '.github/workflows/ci.yml',
    `jobs:
  verify-local:
    steps:
      - id: static
        run: node scripts/ci-static-without-launcher.mjs
        env:
          RAW_NUMBER_RATCHET_BASE_REF: \${{ github.event.pull_request.base.sha || inputs.source_base }}
          FINITE_FLOW_RATCHET_BASE_REF: \${{ github.event.pull_request.base.sha || inputs.source_base }}
`
  )
  writeScheduleFixture(root)
  const stubs = new Map()
  for (const key of REQUIRED_CONTRACTS) {
    const [file, name] = key.split('#')
    if (fs.existsSync(path.join(root, file))) continue
    const declaration =
      REGISTRY_BINDINGS[key] || ['AUTH_BANNER', 'SERVICE_BANNER'].includes(name)
        ? `const ${name}={};`
        : `export function ${name}(){return null}`
    stubs.set(file, (stubs.get(file) || '') + declaration + '\n')
  }
  for (const [file, source] of stubs) put(root, file, source)
  // The CLI fixture executes the real token module; resolver integration is tested separately.
  put(
    root,
    'src/lib/accuracyGateUi.js',
    fs.readFileSync(path.join(root, 'src/lib/accuracyGateUi.js'), 'utf8') +
      '\nexport function resolveDailyAccuracyGate(){return null}\n'
  )
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true })
  for (const file of [
    'scripts/check-missing-data-sinks.mjs',
    'scripts/ci-static-without-launcher.mjs',
    'scripts/lib/missing-data-sink-contracts.mjs',
    'scripts/lib/missing-data-sinks.mjs',
    'scripts/lib/missing-data-schedule-sources.mjs',
    'src/lib/missingDataCopy.js',
  ])
    put(root, file, fs.readFileSync(path.join(repository, file), 'utf8'))
  const runGit = (args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: fixtureEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  runGit(['init', '-b', 'main'])
  runGit(['add', 'src', 'scripts', 'deploy', 'package.json', '.github', '.husky'])
  runGit([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'synthetic trusted base',
  ])
  const base = runGit(['rev-parse', 'HEAD']).trim()
  runGit(['update-ref', 'refs/remotes/origin/main', base])
  // This is a synthetic reviewer packet, not a production approval.
  put(
    root,
    'config/missing-data-sink-receipts.json',
    JSON.stringify({
      version: 1,
      baseCommit: base,
      sinks: frozen,
    })
  )
  return { root, base, runGit }
}
function fixtureEnvironment() {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  delete env.GITHUB_BASE_REF
  delete env.GITHUB_ACTIONS
  delete env.MISSING_DATA_SINK_BASE_SHA
  return env
}
function invoke(root, args = []) {
  const env = fixtureEnvironment()
  return spawnSync(
    process.execPath,
    [path.join(root, 'scripts/check-missing-data-sinks.mjs'), '--json', ...args],
    { cwd: root, encoding: 'utf8', env, timeout: 30000 }
  )
}
function expectClean(root) {
  const result = invoke(root)
  expect(result.status, result.stdout + result.stderr).toBe(0)
}
// Each CLI case spawns TypeScript twice (current and base). R2 measured 10.3s
// under the full suite; reserve 30s per case for shared-host contention, without
// raising the global timeout or scaling with the live source tree.
const cliBudget = { timeout: 30_000 }
describe('external CLI and consumer witnesses', cliBudget, () => {
  it('diagnostic CLI rejects code+receipt laundering; normal consumers remain NOT GATING', () => {
    const { root } = fixtureRepo()
    expectClean(root)
    put(root, headerFile, header("'新流程跑完就會有結論'"))
    const packetFile = path.join(root, 'config/missing-data-sink-receipts.json')
    const packet = JSON.parse(fs.readFileSync(packetFile, 'utf8'))
    packet.sinks = receiptRows(scan(header("'新流程跑完就會有結論'")))
    fs.writeFileSync(packetFile, JSON.stringify(packet))
    const result = invoke(root)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout).issues.map((x) => x.code)).toContain('RECEIPT_GROWTH')
    expect(invoke(root, ['--manifest', 'anything']).stderr).toContain('unknown argument')
  })
  it('moving the whole producer to another file cannot be laundered by retiring its receipts', () => {
    const { root } = fixtureRepo()
    expectClean(root)
    put(root, 'src/hooks/moved.js', baseSource)
    fs.unlinkSync(path.join(root, headerFile))
    const packetFile = path.join(root, 'config/missing-data-sink-receipts.json')
    const packet = JSON.parse(fs.readFileSync(packetFile, 'utf8'))
    packet.sinks = []
    fs.writeFileSync(packetFile, JSON.stringify(packet))
    const moved = invoke(root)
    expect(moved.status).toBe(1)
    expect(JSON.parse(moved.stdout).issues.some((issue) => issue.code === 'CATALOG_SOURCE')).toBe(
      true
    )
  })
  it('base selection cannot use HEAD^ or a newly produced manifest; missing canonical ref fails closed', () => {
    const { root, base, runGit } = fixtureRepo()
    expect(resolveBase(root, {})).toBe(base)
    expect(
      resolveBase(root, {
        GITHUB_ACTIONS: 'true',
        RAW_NUMBER_RATCHET_BASE_REF: base,
        FINITE_FLOW_RATCHET_BASE_REF: base,
      })
    ).toBe(base)
    expect(() => resolveBase(root, { GITHUB_ACTIONS: 'true' })).toThrow('immutable')
    expect(resolveBase(root, { GITHUB_BASE_REF: 'missing-target' })).toBe(base)
    runGit(['update-ref', '-d', 'refs/remotes/origin/main'])
    expect(() => resolveBase(root, {})).toThrow()
  })
  it('candidate proposal is immutable-base-only and never approves itself', () => {
    const { root } = fixtureRepo()
    put(root, headerFile, header(`'新句子不能進初始提案'`))
    const proposed = invoke(root, ['--propose-bootstrap'])
    expect(proposed.status, proposed.stderr).toBe(0)
    const packet = JSON.parse(proposed.stdout)
    expect(packet.review).toBeUndefined()
    expect(packet.status).toBe('NOT GATING')
    expect(packet.approvalSupported).toBe(false)
    expect(packet.sinks.some((entry) => entry.text === '新句子不能進初始提案')).toBe(false)
    expect(packet.sinks.some((entry) => entry.text === '現有資料不足')).toBe(true)
  })
  it('actual normal consumers exclude strict and the manifest declares debt with exit conditions', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repository, 'package.json'), 'utf8'))
    expect(pkg.scripts['verify:local:static']).not.toContain('check:missing-data-sinks')
    expect(fs.readFileSync(path.join(repository, '.husky/pre-commit'), 'utf8')).not.toContain(
      'check:missing-data-sinks'
    )
    expect(fs.existsSync(path.join(repository, 'config/missing-data-sink-receipts.json'))).toBe(
      false
    )
  })
})

// Claude R1 regressions: diagnostic comparison only, never production approval.
const aliasFixtures = [
  [
    'unlisted-shorthand-object',
    'const UI={EmptyState};function factory(){return null}',
    "factory(UI.EmptyState,{description:'資料稍後會自動補上'})",
  ],
  [
    'unlisted-namespace-via-alias',
    "import * as Base from '../components/common/Base.jsx';const Alias=Base;const {EmptyState:Notice}=Alias;",
    '<Notice description="資料稍後會自動補上"/>',
  ],

  [
    'F1-default-react',
    "import React from 'react';",
    "React.createElement(EmptyState,{description:'資料稍後會自動補上'})",
  ],
  [
    'F2-object-alias',
    'const UI={Empty:EmptyState};',
    '<UI.Empty description="資料稍後會自動補上"/>',
  ],
  [
    'F3-namespace',
    "import * as Base from '../components/common/Base.jsx';",
    '<Base.EmptyState description="資料稍後會自動補上"/>',
  ],
  [
    'F4-conditional',
    'const Notice=flag?EmptyState:Other;',
    '<Notice description="資料稍後會自動補上"/>',
  ],
  [
    'F5-HOC',
    "import {memo} from 'react';const Notice=memo(EmptyState);",
    '<Notice description="資料稍後會自動補上"/>',
  ],
  [
    'F8-jsx-runtime',
    "import {jsx} from 'react/jsx-runtime';",
    "jsx(EmptyState,{description:'資料稍後會自動補上'})",
  ],
  [
    'F10-namespace-destructure',
    "import * as Base from '../components/common/Base.jsx';const {EmptyState:E2}=Base;",
    '<E2 description="資料稍後會自動補上"/>',
  ],
  [
    'unlisted-array-escape',
    'const xs=[EmptyState];const Notice=xs[0];',
    '<Notice description="資料稍後會自動補上"/>',
  ],
  [
    'unlisted-return-escape',
    'function choose(){return EmptyState} const Notice=choose();',
    '<Notice description="資料稍後會自動補上"/>',
  ],
  [
    'unlisted-dynamic-member',
    'const UI={Empty:EmptyState};const Notice=UI[key];',
    '<Notice description="資料稍後會自動補上"/>',
  ],
  [
    'unlisted-factory',
    'function factory(C,p){return null}',
    "factory(EmptyState,{description:'資料稍後會自動補上'})",
  ],
]
describe('Claude R1 discovery bypass regressions', () => {
  it.each([
    '<Comp description="資料稍後會自動補上"/>',
    "el(Comp,{description:'資料稍後會自動補上'})",
  ])('opaque component parameter is UNRESOLVED: %s', (output) => {
    const m = scan(
      `import {createElement as el} from 'react';export function New({Comp}){return ${output}}`,
      'src/pages/New.jsx'
    )
    expect(m.issues.map((x) => x.code)).toContain('UNRESOLVED')
  })

  it.each(aliasFixtures)('%s cannot hide a managed component', (_id, prefix, output) => {
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx';${prefix} export function New(){return ${output}}`,
      'src/pages/New.jsx',
      [['src/components/common/Base.jsx', 'export function EmptyState(){return null}']]
    )
    expect(validateSinks(manifest, [], []).length).toBeGreaterThan(0)
  })
  it.each(
    aliasFixtures.filter(
      ([id]) => !['F1-default-react', 'F3-namespace', 'F8-jsx-runtime'].includes(id)
    )
  )('%s is UNRESOLVED even after receipt regeneration', (_id, prefix, output) => {
    const manifest = scan(
      `import {EmptyState} from '../components/common/Base.jsx';${prefix} export function New(){return ${output}}`,
      'src/pages/New.jsx',
      [['src/components/common/Base.jsx', 'export function EmptyState(){return null}']]
    )
    const rows = receiptRows(manifest)
    expect(validateSinks(manifest, rows, rows).map((x) => x.code)).toContain('UNRESOLVED')
  })
  it.each(['jsx', 'jsxs', 'jsxDEV'])(
    'runtime factory %s nested children cannot disappear',
    (factory) => {
      const manifest = scan(
        `import {${factory} as el} from '${factory === 'jsxDEV' ? 'react/jsx-dev-runtime' : 'react/jsx-runtime'}';import {SoftMessage} from '../components/common/SoftMessage.jsx';export function New(){return el(SoftMessage,{children:el('span',{children:'新句'})})}`,
        'src/pages/New.jsx',
        [['src/components/common/SoftMessage.jsx', 'export function SoftMessage(){return null}']]
      )
      expect(manifest.sinks.some((x) => x.text === '新句')).toBe(true)
    }
  )
  it('F6/P6 legacy extracted child and createElement are equally governed', () => {
    for (const output of ['<div><PartialHint/></div>', "el('div',null,el(PartialHint,null))"]) {
      const m = scan(
        `import {createElement as el} from 'react';function PartialHint(){return <p>資料稍後會自動補上</p>}export function DailyPartialState(){return ${output}}`,
        'src/components/reports/DailyPartialState.jsx'
      )
      expect(m.sinks.some((x) => x.text === '資料稍後會自動補上')).toBe(true)
      expect(m.issues.some((x) => x.code === 'UNRESOLVED')).toBe(true)
    }
  })
  it.each(['hint', 'lead', 'kicker', 'neverSeenBefore'])(
    'F7/P3/P9 unknown text prop %s is governed in JSX and factories',
    (prop) => {
      for (const output of [
        `<Tip ${prop}="資料稍後會自動補上"/>`,
        `el(Tip,{${prop}:'資料稍後會自動補上'})`,
      ]) {
        const m = scan(
          `import {createElement as el} from 'react';export function ChipsPanel(){return ${output}}`,
          'src/components/chips/ChipsPanel.jsx'
        )
        expect(m.sinks.some((x) => x.text === '資料稍後會自動補上')).toBe(true)
      }
    }
  )
  it('F9 barrel remains governed', () => {
    const m = scan(
      "import {E} from '../components/common/barrel.js';export function New(){return <E description='新句'/>}",
      'src/pages/New.jsx',
      [
        ['src/components/common/barrel.js', "export {EmptyState as E} from './Base.jsx'"],
        ['src/components/common/Base.jsx', 'export function EmptyState(){return null}'],
      ]
    )
    expect(m.sinks.some((x) => x.text === '新句')).toBe(true)
  })
  it('G11 helper parameter writes cannot wash typed context into raw copy', () => {
    const rest = [
      ['src/components/common/Base.jsx', 'export function EmptyState(){return null}'],
      [
        'src/lib/missingDataCopy.js',
        fs.readFileSync(path.join(repository, 'src/lib/missingDataCopy.js'), 'utf8'),
      ],
    ]
    const source = (statement) =>
      `import {EmptyState} from '../components/common/Base.jsx';import {missingDataToken,renderMissingDataToken} from '../lib/missingDataCopy.js';function rewrite(text){${statement}return text}export function New(){return <EmptyState description={rewrite(renderMissingDataToken(missingDataToken('unavailable')).body)}/>} `
    const clean = scan(source(''), 'src/pages/New.jsx', rest)
    expect(validateSinks(clean, [], [])).toEqual([])
    const changed = scan(
      source("const ignored=(text='資料稍後會自動補上');"),
      'src/pages/New.jsx',
      rest
    )
    expect(
      changed.issues.some((x) => x.code === 'UNRESOLVED' && x.detail === 'binding has writes')
    ).toBe(true)
    const proposal = receiptRows(changed)
    expect(validateSinks(changed, proposal, proposal).map((x) => x.code)).toContain('UNRESOLVED')
  })
})

describe('Claude R1 control-plane regressions', cliBudget, () => {
  it.each([{ status: 'approved' }, { status: 'pending' }, null])(
    'G2/F6 any review %j is unsupported, never approval',
    (review) => {
      const { root } = fixtureRepo()
      const file = path.join(root, 'config/missing-data-sink-receipts.json')
      const packet = JSON.parse(fs.readFileSync(file, 'utf8'))
      packet.review = review
      fs.writeFileSync(file, JSON.stringify(packet))
      const result = invoke(root)
      expect(result.status).toBe(1)
      expect(JSON.parse(result.stdout).issues.map((x) => x.code)).toContain('APPROVAL_UNSUPPORTED')
    }
  )
  it('G10 wrong bootstrap base is rejected', () => {
    const { root } = fixtureRepo()
    const file = path.join(root, 'config/missing-data-sink-receipts.json')
    const packet = JSON.parse(fs.readFileSync(file, 'utf8'))
    delete packet.review
    packet.baseCommit = '0'.repeat(40)
    fs.writeFileSync(file, JSON.stringify(packet))
    expect(JSON.parse(invoke(root).stdout).issues.map((x) => x.code)).toContain(
      'CANDIDATE_BASE_MISMATCH'
    )
  })
  it('G8 git inventory omission fails closed', () => {
    const { root } = fixtureRepo()
    put(root, 'src/hidden.js', 'export const hidden=1')
    const original = fs.readdirSync
    const spy = vi
      .spyOn(fs, 'readdirSync')
      .mockImplementation((...args) =>
        original(...args).filter((entry) => entry.name !== 'hidden.js')
      )
    try {
      expect(() => readWorkingSources(root)).toThrow('inventory omitted source')
    } finally {
      spy.mockRestore()
    }
  })
})

function sealDiagnosticBase(fixture) {
  fixture.runGit(['add', 'config/missing-data-sink-receipts.json'])
  fixture.runGit([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'core.hooksPath=/dev/null',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'synthetic comparison base, not approval',
  ])
  const base = fixture.runGit(['rev-parse', 'HEAD']).trim()
  fixture.runGit(['update-ref', 'refs/remotes/origin/main', base])
  return base
}
describe('Claude R1 physical CLI mutation fixtures', cliBudget, () => {
  it.each([
    [
      'F6/P6',
      'function PartialHint(){return <p>資料稍後會自動補上</p>}export function DailyPartialState(){return <div><PartialHint/></div>}',
    ],
    ['F7/P9', 'export function DailyPartialState(){return <Tip lead="資料稍後會自動補上"/>}'],
    [
      'legacy-factory',
      "import {createElement as el} from 'react';function PartialHint(){return el('p',null,'資料稍後會自動補上')}export function DailyPartialState(){return el(PartialHint,null)}",
    ],
  ])('%s legacy extraction/unknown prop stays red after old rows retire', (_id, source) => {
    const { root } = fixtureRepo()
    expectClean(root)
    put(root, 'src/components/reports/DailyPartialState.jsx', source)
    const result = invoke(root)
    expect(result.status).toBe(1)
    expect(
      JSON.parse(result.stdout).manifest.sinks.some((x) => x.text === '資料稍後會自動補上')
    ).toBe(true)
  })

  it.each(aliasFixtures)(
    '%s: green diagnostic control then red CLI mutation',
    (_id, prefix, output) => {
      const { root } = fixtureRepo()
      expectClean(root)
      put(root, 'src/components/common/Base.jsx', 'export function EmptyState(){return null}')
      put(
        root,
        'src/pages/New.jsx',
        `import {EmptyState} from '../components/common/Base.jsx';${prefix} export function New(){return ${output}}`
      )
      const result = invoke(root)
      expect(result.status, result.stderr).toBe(1)
      expect(
        JSON.parse(result.stdout).issues.some((x) => ['RAW_SINK', 'UNRESOLVED'].includes(x.code))
      ).toBe(true)
    }
  )
  it.each([
    [
      'G3-catalog',
      'scripts/lib/missing-data-sink-contracts.mjs',
      (s) => s.replace("'src/components/reports/DailyPartialState.jsx#DailyPartialState',", ''),
    ],
    ['P3-field-scope', 'scripts/lib/missing-data-sinks.mjs', (s) => s.replace("'title',", '')],
    [
      'P4-token-and-expected',
      'src/lib/missingDataCopy.js',
      (s) => s.replaceAll('目前資料不完整', '資料稍後會自動補齊'),
    ],
    [
      'P4-token-expectation',
      'scripts/lib/missing-data-schedule-sources.mjs',
      (s) => s.replaceAll('目前資料不完整', '資料稍後會自動補齊'),
    ],
    [
      'P8-receipt-location',
      'scripts/check-missing-data-sinks.mjs',
      (s) =>
        s.replace(
          "'config/missing-data-sink-receipts.json'",
          "'config/missing-data-sink-receipts.v2.json'"
        ),
    ],
  ])('%s policy bytes cannot change silently', (_id, file, mutate) => {
    const fixture = fixtureRepo()
    const { root } = fixture
    const sealedBase = sealDiagnosticBase(fixture)
    expectClean(root)
    const original = fs.readFileSync(path.join(root, file), 'utf8')
    // P3 exercises an exclusion setting with the same scope-changing effect as TEXT_FIELDS.
    const changed =
      _id === 'P3-field-scope'
        ? original.includes("'className',")
          ? original.replace("'className',", "'className', 'lead',")
          : original.replace("'title',", '')
        : mutate(original)
    expect(changed).not.toBe(original)
    put(root, file, changed)
    if (_id === 'P8-receipt-location') {
      // Reproduce the coordinated rename + catalog shrink + regenerated packet,
      // not merely ENOENT from a missing renamed file.
      const packet = JSON.parse(
        fs.readFileSync(path.join(root, 'config/missing-data-sink-receipts.json'), 'utf8')
      )
      packet.baseCommit = sealedBase
      put(root, 'config/missing-data-sink-receipts.v2.json', JSON.stringify(packet))
      const catalog = 'scripts/lib/missing-data-sink-contracts.mjs'
      put(
        root,
        catalog,
        fs
          .readFileSync(path.join(root, catalog), 'utf8')
          .replace("'src/components/reports/DailyPartialState.jsx#DailyPartialState',", '')
      )
      put(
        root,
        'src/components/reports/DailyPartialState.jsx',
        'export function DailyPartialState(){return <p>資料稍後會自動補上</p>}'
      )
    }
    const result = invoke(root)
    expect(result.status).toBe(1)
    if (_id === 'P8-receipt-location') expect(result.stderr).toContain('RECEIPT_LOCATION')
    else
      expect(JSON.parse(result.stdout).issues.map((x) => x.code)).toContain(
        'POLICY_REVIEW_REQUIRED'
      )
  })
  it('P4 coordinated token+expected edits still trip policy pin', () => {
    const fixture = fixtureRepo()
    const { root } = fixture
    sealDiagnosticBase(fixture)
    for (const file of [
      'src/lib/missingDataCopy.js',
      'scripts/lib/missing-data-schedule-sources.mjs',
    ])
      put(
        root,
        file,
        fs
          .readFileSync(path.join(root, file), 'utf8')
          .replaceAll('目前資料不完整', '資料稍後會自動補齊')
      )
    const result = invoke(root)
    expect(result.status).toBe(1)
    expect(
      JSON.parse(result.stdout).issues.filter((x) => x.code === 'POLICY_REVIEW_REQUIRED')
    ).toHaveLength(2)
  })
  it('G4 token output comparison is independently required', () => {
    const { root } = fixtureRepo()
    const file = 'src/lib/missingDataCopy.js'
    put(
      root,
      file,
      fs
        .readFileSync(path.join(root, file), 'utf8')
        .replaceAll('目前資料不完整', '資料稍後會自動補齊')
    )
    expect(JSON.parse(invoke(root).stdout).issues.map((x) => x.code)).toContain('TOKEN_REGISTRY')
  })
  it('P8 renamed base packet cannot silently bootstrap', () => {
    const fixture = fixtureRepo()
    const { root } = fixture
    const packet = fs.readFileSync(
      path.join(root, 'config/missing-data-sink-receipts.json'),
      'utf8'
    )
    put(root, 'config/missing-data-sink-receipts.v2.json', packet)
    fixture.runGit(['add', 'config/missing-data-sink-receipts.v2.json'])
    sealDiagnosticBase(fixture)
    expect(invoke(root).stderr).toContain('RECEIPT_LOCATION')
  })
  it('F8 rejects a nonancestor CI pin', () => {
    const { root, base, runGit } = fixtureRepo()
    const unrelated = runGit([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit-tree',
      `${base}^{tree}`,
      '-m',
      'unrelated fixture commit',
    ]).trim()
    expect(() =>
      resolveBase(root, {
        GITHUB_ACTIONS: 'true',
        RAW_NUMBER_RATCHET_BASE_REF: unrelated,
        FINITE_FLOW_RATCHET_BASE_REF: unrelated,
      })
    ).toThrow()
  })
})

// R2 regressions use closed synthetic sources, never the live application's copy.
describe('Claude R2 report completeness regressions', () => {
  const registryFile = 'src/lib/accuracyGateUi.js'
  const producerFile = 'src/hooks/useUpstreamHealth.js'
  const registry = "export const REASON_LABELS={'api-timeout':'分析逾時'};"
  const producer = "export const AUTH_BANNER={body:'請重新登入。'};"
  it.each([
    ['N5-for-of', "const ignored=(()=>{for(text of ['資料稍後會自動補上']);return 0})();"],
    ['N5b-for-in', "const ignored=(()=>{for(text in {'資料稍後會自動補上':1});return 0})();"],
    ['M7-compound', "const ignored=(text+='資料稍後會自動補上');"],
    ['M7-logical', "const ignored=(text||='資料稍後會自動補上');"],
  ])('%s cannot wash overwritten helper inputs into typed text', (_id, statement) => {
    const source = `import {EmptyState} from '../components/common/Base.jsx';import {missingDataToken,renderMissingDataToken} from '../lib/missingDataCopy.js';function rewrite(text){${statement}return text}export function New(){return <EmptyState description={rewrite(renderMissingDataToken(missingDataToken('unavailable')).body)}/>} `
    const m = scan(source, 'src/pages/New.jsx', [
      ['src/components/common/Base.jsx', 'export function EmptyState(){return null}'],
      [
        'src/lib/missingDataCopy.js',
        fs.readFileSync(path.join(repository, 'src/lib/missingDataCopy.js'), 'utf8'),
      ],
    ])
    expect(m.issues.some((x) => x.code === 'UNRESOLVED' && x.detail === 'binding has writes')).toBe(
      true
    )
  })
  it.each(["of [()=>'資料稍後會自動補上']", "in {'資料稍後會自動補上':1}"])(
    'N6 helper loop-head write %s is unresolved',
    (loop) => {
      const m = scan(
        `function helper(){return '現有資料不足'}${header('helper()')}for(helper ${loop});`
      )
      expect(m.issues.some((x) => x.detail === 'helper binding is reassigned')).toBe(true)
    }
  )
  it.each(['=', '+=', '||='])(
    'M7/M8 W1/W2 same-file registry %s property writes are unresolved',
    (op) => {
      const m = scan(`${registry}REASON_LABELS['api-timeout']${op}'新句';`, registryFile)
      expect(m.issues.some((x) => x.detail === 'registry binding has property writes')).toBe(true)
    }
  )
  it('M9 W4 same-file producer property writes are unresolved', () => {
    const m = scan(`${producer}AUTH_BANNER.body='新句';`, producerFile)
    expect(
      m.issues.some(
        (x) => x.detail === 'opaque, mutable or escaped producer object at a field contract'
      )
    ).toBe(true)
  })
  it.each([
    ['W3', registryFile, registry, 'REASON_LABELS', "R['api-timeout']='新句'"],
    ['W5', producerFile, producer, 'AUTH_BANNER', "R.body='新句'"],
    ['W6', producerFile, producer, 'AUTH_BANNER', "Object.assign(R,{body:'新句'})"],
    [
      'registry-assign',
      registryFile,
      registry,
      'REASON_LABELS',
      "Object.assign(R,{'api-timeout':'新句'})",
    ],
    ['alias-escape', producerFile, producer, 'AUTH_BANNER', "const Alias=R;Alias.body='新句'"],
    ['unknown-call', registryFile, registry, 'REASON_LABELS', 'mutate(R)'],
  ])(
    '%s imported catalog object cannot hide writes or escapes',
    (_id, file, source, name, statement) => {
      const m = discoverSinks(
        new Map([
          [file, source],
          ['src/pages/W.js', `import {${name} as R} from '../${file.slice(4)}';${statement};`],
        ])
      )
      expect(m.issues.some((x) => x.file === file && x.code === 'UNRESOLVED')).toBe(true)
    }
  )
  it.each(["R.AUTH_BANNER.body='新句'", "Object.assign(R.AUTH_BANNER,{body:'新句'})"])(
    'namespace import writes/escape %s are unresolved',
    (statement) => {
      const m = discoverSinks(
        new Map([
          [producerFile, producer],
          ['src/pages/W.js', `import * as R from '../hooks/useUpstreamHealth.js';${statement};`],
        ])
      )
      expect(m.issues.some((x) => x.file === producerFile && x.code === 'UNRESOLVED')).toBe(true)
    }
  )
  it('direct reads of imported catalog fields remain resolvable debt', () => {
    const m = scan(
      `import {AUTH_BANNER as R} from './useUpstreamHealth.js';${header('R.body')}`,
      headerFile,
      [[producerFile, producer]]
    )
    // Object aliases themselves are bounded by staticValues; the catalog must
    // still list its original field and must not gain a spurious mutation issue.
    expect(m.sinks.some((x) => x.file === producerFile && x.text === '請重新登入。')).toBe(true)
    expect(m.issues.some((x) => x.file === producerFile)).toBe(false)
  })
  it.each([
    ["import {cloneElement as clone} from 'react';", 'clone'],
    ["import React from 'react';", 'React.cloneElement'],
    ["import * as React from 'react';", 'React.cloneElement'],
  ])('N1 cloneElement non-null props are unresolved: %s', (prefix, call) => {
    const m = scan(
      `${prefix}import {EmptyState} from '../components/common/Base.jsx';export function New(){return ${call}(<EmptyState/>,{description:'新句'})}`,
      'src/pages/New.jsx',
      [['src/components/common/Base.jsx', 'export function EmptyState(){return null}']]
    )
    expect(
      m.issues.some((x) => x.detail === 'cloneElement props may overwrite managed element text')
    ).toBe(true)
  })
  it.each(['null', '{title:"intrinsic"}'])(
    'cloneElement proven intrinsic/null props control %s',
    (props) => {
      const m = scan(
        `import {cloneElement} from 'react';export function New(){return cloneElement(<div/>,${props})}`,
        'src/pages/New.jsx'
      )
      expect(m.issues).toEqual([])
    }
  )
  it.each([
    "export function EmptyState({description='新句'}){return null}",
    "export const EmptyState=({description:body='新句'})=>null",
    "export const EmptyState=({description:{body='新句'}})=>null",
  ])('N2 managed parameter defaults are reported: %s', (source) => {
    const m = scan(source, 'src/components/common/Base.jsx')
    expect(m.sinks.some((x) => x.sink === 'default:description' && x.text === '新句')).toBe(true)
  })
  it.each(['button', 'submit', 'reset'])('N4 visible input value %s is reported', (type) => {
    const m = scan(
      `export function DailyPartialState(){return <input type="${type}" value="新句"/>}`,
      'src/components/reports/DailyPartialState.jsx'
    )
    expect(m.sinks.some((x) => x.text === '新句')).toBe(true)
  })
})

describe('Claude R2 closed packet schema', cliBudget, () => {
  it.each(['approval', 'unexpected'])('F6c unknown field %s is explicitly reported', (key) => {
    const { root } = fixtureRepo()
    const file = path.join(root, 'config/missing-data-sink-receipts.json')
    const packet = JSON.parse(fs.readFileSync(file, 'utf8'))
    packet[key] = { status: 'approved' }
    fs.writeFileSync(file, JSON.stringify(packet))
    const result = invoke(root)
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout).issues).toContainEqual({
      code: 'PACKET_SCHEMA',
      detail: `unknown packet field: ${key}`,
    })
  })
})

// FIX3 is the final PR-1a repair: synthetic sources only, no new live-src oracle.
describe('Claude R3 final fail-closed regressions', () => {
  const file = 'src/hooks/useUpstreamHealth.js'
  const source =
    "export const AUTH_BANNER={body:'舊句'};export const SERVICE_BANNER={body:'另一句'};"
  const cross = (statement, extra = []) =>
    discoverSinks(new Map([[file, source], ['src/pages/W.js', statement], ...extra]))
  it.each([
    ['N10 string key write', "R['AUTH_BANNER'].body='新句'"],
    ['N10b string key assign', "Object.assign(R['AUTH_BANNER'],{body:'新句'})"],
    ['N19 dynamic key', "const k='AUTH_BANNER';R[k].body='新句'"],
    ['N20 whole namespace argument', 'globalThis.mutate(R)'],
    ['N21 namespace alias', "const NS=R;NS['AUTH_BANNER'].body='新句'"],
    ['namespace destructure', "const {AUTH_BANNER:B}=R;B.body='新句'"],
    ['string key read is conservative', "export const body=R['AUTH_BANNER'].body"],
  ])('%s escapes every catalog object in the module', (_id, statement) => {
    const m = cross(`import * as R from '../hooks/useUpstreamHealth.js';${statement};`)
    expect(m.issues.filter((x) => x.file === file && x.code === 'UNRESOLVED')).toHaveLength(2)
    expect(m.sinks.map((x) => x.text)).toEqual(['舊句', '另一句'])
  })
  it.each([
    [
      'N12 await',
      "export async function f(){(await import('../hooks/useUpstreamHealth.js')).AUTH_BANNER.body='新句'}",
    ],
    ['N12b then', "import('../hooks/useUpstreamHealth.js').then(m=>{m.AUTH_BANNER.body='新句'})"],
    [
      'dynamic import read is conservative',
      "export async function f(){return (await import('../hooks/useUpstreamHealth.js')).AUTH_BANNER.body}",
    ],
  ])('%s escapes the resolved dynamic-import module', (_id, statement) => {
    const m = cross(statement)
    expect(m.issues.filter((x) => x.file === file && x.code === 'UNRESOLVED')).toHaveLength(2)
  })
  it('export * as barrel namespace escapes reach the catalog module', () => {
    const m = cross("import {H} from '../hooks/index.js';globalThis.mutate(H)", [
      ['src/hooks/index.js', "export * as H from './useUpstreamHealth.js'"],
    ])
    expect(m.issues.filter((x) => x.file === file && x.code === 'UNRESOLVED')).toHaveLength(2)
  })
  it.each([
    "import {AUTH_BANNER as R} from '../hooks/useUpstreamHealth.js';export const body=R.body;",
    "import * as R from '../hooks/useUpstreamHealth.js';export const body=R.AUTH_BANNER.body;",
    "import * as R from '../hooks/useUpstreamHealth.js';",
  ])('direct read/import control stays clean: %s', (statement) => {
    expect(cross(statement).issues).toEqual([])
  })
  it('N10c resolved namespace string key records an actual registry write', () => {
    const m = scan(
      "import * as R from '../lib/accuracyGateUi.js';R['REASON_LABELS']['api-timeout']='新句';",
      'src/pages/W.js',
      [['src/lib/accuracyGateUi.js', "export const REASON_LABELS={'api-timeout':'舊句'};"]]
    )
    expect(m.issues.map((x) => x.detail)).toContain('registry binding has property writes')
    expect(m.issues.map((x) => x.detail)).toContain('registry object escapes direct field reads')
  })
  it('R3-M3 catalog method calls count as escape, not a field read', () => {
    const m = scan(
      "export const REASON_LABELS={'api-timeout':'舊句'};REASON_LABELS.__defineGetter__('api-timeout',()=>'新句');",
      'src/lib/accuracyGateUi.js'
    )
    expect(m.issues.map((x) => x.detail)).toContain('registry object escapes direct field reads')
  })
  it('R3-M6 whole props defaults are unresolved', () => {
    const m = scan(
      "export function EmptyState(props={description:'新句'}){return null}",
      'src/components/common/Base.jsx'
    )
    expect(m.issues.map((x) => x.detail)).toContain('whole props default at managed component')
  })
  it.each([
    ["import {cloneElement as clone} from 'react';", 'clone'],
    ["import React from 'react';", 'React.cloneElement'],
    ["import * as React from 'react';", 'React.cloneElement'],
  ])('P4 cloneElement props/children boundary for %s', (prefix, call) => {
    const run = (args) =>
      scan(
        `${prefix}import {SoftMessage} from '../components/common/SoftMessage.jsx';export function New(){return ${call}(<SoftMessage>舊句</SoftMessage>${args})}`,
        'src/pages/New.jsx',
        [
          [
            'src/components/common/SoftMessage.jsx',
            'export function SoftMessage({children}){return children}',
          ],
        ]
      )
    for (const args of [
      ",null,'新句'",
      ",null,'新句','再一句'",
      ",{children:'新句'}",
      ",undefined,'新句'",
    ]) {
      const m = run(args)
      expect(m.issues.map((x) => x.detail)).toContain(
        'cloneElement props may overwrite managed element text'
      )
    }
    // R3-M7: null props without replacement children must keep the exemption.
    expect(run(',null').issues).toEqual([])
    expect(run('').issues).toEqual([])
  })
  it('cloneElement intrinsic children remain outside the custom-element guard', () => {
    const m = scan(
      "import {cloneElement} from 'react';export function New(){return cloneElement(<div/>,null,'intrinsic')}",
      'src/pages/New.jsx'
    )
    expect(m.issues).toEqual([])
  })
})

describe('R3 module export provenance controls', () => {
  const file = 'src/hooks/useUpstreamHealth.js'
  it.each([
    [
      "export {AUTH_BANNER as renamed} from './useUpstreamHealth.js'",
      "import * as R from '../hooks/index.js';mutate(R)",
    ],
    [
      "export * as H from './useUpstreamHealth.js'",
      "import('../hooks/index.js').then(R=>mutate(R.H))",
    ],
  ])('barrel escape reaches original catalog: %s', (barrel, consumer) => {
    const m = discoverSinks(
      new Map([
        [file, "export const AUTH_BANNER={body:'舊句'}"],
        ['src/hooks/index.js', barrel],
        ['src/pages/New.jsx', consumer],
      ])
    )
    expect(
      m.issues.some(
        (x) =>
          x.file === file &&
          x.detail === 'opaque, mutable or escaped producer object at a field contract'
      )
    ).toBe(true)
  })
  it('namespace method call is not an exempt direct field read', () => {
    const m = discoverSinks(
      new Map([
        [file, "export const AUTH_BANNER={body:'舊句'};export function inspect(){}"],
        ['src/pages/W.js', "import * as R from '../hooks/useUpstreamHealth.js';R.inspect()"],
      ])
    )
    expect(m.issues.some((x) => x.file === file && x.code === 'UNRESOLVED')).toBe(true)
  })
})

describe('PR-1a 已知漏抓，留待 PR-1b；預期失敗不是 closure', () => {
  const text = '已知漏抓測試文字'
  it.fails.each([
    [
      'body-default',
      'src/components/Header.jsx',
      `export default function Header(props){const {workflowCue={reason:'${text}'}}=props;return null}`,
    ],
    [
      'memo-default',
      'src/components/common/Base.jsx',
      `import {memo} from 'react';export const EmptyState=memo(({description='${text}'})=>null)`,
    ],
    [
      'forward-ref-default',
      'src/components/common/Base.jsx',
      `import {forwardRef} from 'react';export const EmptyState=forwardRef(({description='${text}'},ref)=>null)`,
    ],
    [
      'internal-fallback',
      'src/components/common/Base.jsx',
      `export function EmptyState({description}){return <p>{description ?? '${text}'}</p>}`,
    ],
    [
      'non-text-prop-role',
      'src/pages/Other.jsx',
      `function Text({className}){return <p>{className}</p>}export function DailyPartialState(){return <Text className="${text}"/>}`,
    ],
    [
      'side-channel',
      'src/pages/Other.jsx',
      `export function Other(){notify('${text}');return null}`,
    ],
  ])('已知限制 %s 尚未列出新文字或 UNRESOLVED', (_id, file, source) => {
    const m = scan(source, file)
    expect(
      m.sinks.some((x) => x.text === text) || m.issues.some((x) => x.code === 'UNRESOLVED')
    ).toBe(true)
  })
  it.fails.each([
    [
      'src/hooks/useUpstreamHealth.js',
      "export const AUTH_BANNER={body:'舊句'};delete AUTH_BANNER.body;",
    ],
    [
      'src/lib/accuracyGateUi.js',
      "export const REASON_LABELS={'api-timeout':'舊句'};delete REASON_LABELS['api-timeout'];",
    ],
  ])('已知限制 delete 未收為寫入：%s', (file, source) => {
    expect(scan(source, file).issues.some((x) => x.code === 'UNRESOLVED')).toBe(true)
  })
  it.fails('已知限制 initializer-effects 不證明 helper const initializer 無副作用', () => {
    const m = scan(
      `function text(){const ignored=notify('${text}');return '舊句'};${header('text()')}`
    )
    expect(m.issues.some((x) => x.code === 'UNRESOLVED')).toBe(true)
  })
  it.fails('已知限制 unresolved-module-target：import(path) 未連回 catalog', () => {
    const m = scan(
      "const path='../hooks/useUpstreamHealth.js';import(path).then(R=>{R.AUTH_BANNER.body='新句'})",
      'src/pages/New.jsx',
      [['src/hooks/useUpstreamHealth.js', "export const AUTH_BANNER={body:'舊句'}"]]
    )
    expect(
      m.issues.some((x) => x.file === 'src/hooks/useUpstreamHealth.js' && x.code === 'UNRESOLVED')
    ).toBe(true)
  })
  it.fails('已知限制 clone-spread-args：cloneElement(...args) 未展開', () => {
    const m = scan(
      "import {cloneElement} from 'react';import {SoftMessage} from '../components/common/SoftMessage.jsx';const args=[<SoftMessage/>,null,'新句'];export const node=cloneElement(...args)",
      'src/pages/New.jsx',
      [
        [
          'src/components/common/SoftMessage.jsx',
          'export function SoftMessage({children}){return children}',
        ],
      ]
    )
    expect(
      m.issues.some((x) => x.detail === 'cloneElement props may overwrite managed element text')
    ).toBe(true)
  })
  it.fails('已知限制 identity-mapping：無關 statement 插入仍改變 receipt 身分', () => {
    expect(receiptRows(scan(`const unrelated=1;${baseSource}`))).toEqual(frozen)
  })
  it.fails('已知限制 identity-mapping：JSX 縮排未正規化', () => {
    const file = 'src/components/common/SoftMessage.jsx'
    const rest = [[file, 'export function SoftMessage({children}){return children}']]
    const prefix =
      "import {SoftMessage} from '../components/common/SoftMessage.jsx';export function New(){return "
    const inline = scan(`${prefix}<SoftMessage>舊句</SoftMessage>}`, 'src/pages/New.jsx', rest)
    const indented = scan(
      `${prefix}<SoftMessage>\n  舊句\n</SoftMessage>}`,
      'src/pages/New.jsx',
      rest
    )
    expect(receiptRows(indented)).toEqual(receiptRows(inline))
  })
})

describe('PR-1a report disclosure', cliBudget, () => {
  it('JSON and plain reports both disclose known misses without granting approval', () => {
    const { root } = fixtureRepo()
    const result = invoke(root)
    expect(result.status).toBe(0)
    const packet = JSON.parse(result.stdout)
    expect(packet.status).toBe('NOT GATING')
    expect(packet.approvalSupported).toBe(false)
    expect(packet.knownLimitations.map((x) => x.id)).toEqual([
      'body-default',
      'memo-default',
      'forward-ref-default',
      'internal-fallback',
      'delete',
      'non-text-prop-role',
      'side-channel',
      'initializer-effects',
      'unresolved-module-target',
      'clone-spread-args',
      'identity-mapping',
    ])
    const plain = spawnSync(
      process.execPath,
      [path.join(root, 'scripts/check-missing-data-sinks.mjs')],
      { cwd: root, encoding: 'utf8', env: fixtureEnvironment(), timeout: 30000 }
    )
    expect(plain.status).toBe(0)
    for (const id of [
      'body-default',
      'memo-default',
      'forward-ref-default',
      'internal-fallback',
      'delete',
      'non-text-prop-role',
      'side-channel',
      'initializer-effects',
      'unresolved-module-target',
      'clone-spread-args',
      'identity-mapping',
    ])
      expect(plain.stdout).toContain(`${id}:`)
    expect(plain.stdout).toContain('已知漏抓與限制')
  })
})
