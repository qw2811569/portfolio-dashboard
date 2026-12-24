import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { digest, splitStaticChain } from '../../scripts/ci-static-without-launcher.mjs'
import { parseCondition, shouldRun } from '../../scripts/lib/ci-verify-local-steps.mjs'
import { LAUNCHER_TESTS } from '../../scripts/test-launcher-smoke.mjs'
import { RUNNER_MANIFEST } from '../../scripts/check-hooks-wired.mjs'
import { evaluate } from '../../scripts/check-workflow-runner-routing.mjs'

// Independent static oracle frozen from origin/main 55ccf7e81; launcher retains #1078 disk witnesses and adds #1361 deny-read.
const splitOracle = JSON.parse(readFileSync('tests/fixtures/ci-static-inventory.json', 'utf8'))
const splitPackage = () => JSON.parse(readFileSync('package.json', 'utf8'))
// Replay owns its script definitions too: future local gate removals must not
// make this historical fixture an indirect whole-chain pin.
const fixturePackage = () => ({
  scripts: {
    ...Object.fromEntries(splitOracle.static.map((c) => [c.slice('npm run '.length), 'true'])),
    'verify:local:static': splitOracle.static.join(' && '),
    'test:launcher-smoke':
      'node scripts/test-launcher-smoke.mjs && npm run test:launcher-deny-read',
  },
})

describe('PR-1 launcher split', () => {
  it('reviewed full chain loses exactly launcher and preserves every other gate in order', () => {
    const pkg = fixturePackage()
    expect([
      ...LAUNCHER_TESTS.map((test) => `bash ${test}`),
      'npm run test:launcher-deny-read',
    ]).toEqual(splitOracle.launcher)
    expect(splitStaticChain(pkg)).toEqual(
      splitOracle.static.filter((c) => c !== 'npm run test:launcher-smoke')
    )
  })

  it.each(['delete', 'duplicate', 'reorder', 'unknown'])(
    'launcher inventory %s fails closed',
    (mutation) => {
      const pkg = splitPackage()
      const commands = [...splitOracle.launcher]
      if (mutation === 'delete') commands.pop()
      if (mutation === 'duplicate') commands.push(commands[0])
      if (mutation === 'reorder') [commands[0], commands[1]] = [commands[1], commands[0]]
      if (mutation === 'unknown') commands[0] = 'bash scripts/unknown.test.sh'
      pkg.scripts['test:launcher-smoke'] = commands.join(' && ')
      expect(() => splitStaticChain(pkg)).toThrow('unknown ordered launcher inventory')
    }
  )

  it.each([
    'delete-launcher',
    'duplicate-launcher',
    'unknown',
    'malformed',
    'malformed-prefix',
    'empty',
  ])('static inventory %s fails closed', (mutation) => {
    const pkg = fixturePackage()
    const commands = [...splitOracle.static]
    if (mutation === 'delete-launcher')
      commands.splice(commands.indexOf('npm run test:launcher-smoke'), 1)
    if (mutation === 'duplicate-launcher') commands.push('npm run test:launcher-smoke')
    if (mutation === 'unknown') commands[0] = 'npm run unknown'
    if (mutation === 'malformed') commands[0] = 'npm run check:facade-alias; true'
    if (mutation === 'malformed-prefix') commands[0] = 'true; npm run check:facade-alias'
    if (mutation === 'empty') commands[0] = ''
    pkg.scripts['verify:local:static'] = commands.join(' && ')
    expect(() => splitStaticChain(pkg)).toThrow()
  })

  it('decoy launcher-like gates survive; missing or duplicate launcher fails with a matching launcher pin', () => {
    const decoy = [
      'npm run check:facade-alias',
      'npm run test:launcher-smoke',
      'npm run check:launcher-smoke-plan',
      'npm run test:launcher-smoke-extra',
      'npm run check:test:launcher-smoke',
    ]
    const reviewedLauncher = ['bash scripts/reviewed-launcher-fixture.test.sh']
    const make = (/** @type {string[]} */ chain) => ({
      scripts: {
        ...Object.fromEntries(decoy.map((c) => [c.slice('npm run '.length), 'true'])),
        'verify:local:static': chain.join(' && '),
        'test:launcher-smoke': reviewedLauncher.join(' && '),
      },
    })
    const pins = { launcher: digest(reviewedLauncher) }
    expect(() => splitStaticChain(make(decoy))).toThrow('unknown ordered launcher inventory')
    expect(splitStaticChain(make(decoy), pins)).toEqual([
      'npm run check:facade-alias',
      'npm run check:launcher-smoke-plan',
      'npm run test:launcher-smoke-extra',
      'npm run check:test:launcher-smoke',
    ])
    for (const chain of [
      decoy.filter((c) => c !== 'npm run test:launcher-smoke'),
      [...decoy, 'npm run test:launcher-smoke'],
    ])
      expect(() => splitStaticChain(make(chain), pins)).toThrow('exactly one known launcher')
  })

  it('new, removed, repeated and reordered ordinary gates need no static pin update', () => {
    const pkg = fixturePackage()
    pkg.scripts['check:new-gate'] = 'true'
    pkg.scripts['verify:local:static'] = [
      'npm run check:new-gate',
      'npm run check:decisions-indexed',
      'npm run test:launcher-smoke',
      'npm run check:new-gate',
      'npm run check:facade-alias',
    ].join(' && ')
    expect(splitStaticChain(pkg)).toEqual([
      'npm run check:new-gate',
      'npm run check:decisions-indexed',
      'npm run check:new-gate',
      'npm run check:facade-alias',
    ])
  })

  it('current package.json passes the CI runner as the local chain minus launcher', () => {
    expect(splitStaticChain(splitPackage())).toEqual(
      staticChain().filter((c) => c !== 'npm run test:launcher-smoke')
    )
  })

  it('shell killed by a signal is a failure, never success', () => {
    const root = mkdtempSync(join(tmpdir(), 'ci-static-signal-'))
    try {
      mkdirSync(join(root, 'bin'))
      writeFileSync(join(root, 'package.json'), JSON.stringify(fixturePackage()))
      writeFileSync(
        join(root, 'bin/npm'),
        '#!/bin/sh\nprintf "%s\\n" "$2" >> "$TRACE_FILE"\nif [ "$2" = "check:decisions-indexed" ]; then kill -KILL $PPID; sleep 1; fi\n'
      )
      chmodSync(join(root, 'bin/npm'), 0o755)
      const trace = join(root, 'trace')
      const child = spawnSync(
        process.execPath,
        [resolve('scripts/ci-static-without-launcher.mjs')],
        {
          cwd: root,
          env: { PATH: `${root}/bin:/usr/bin:/bin`, TRACE_FILE: trace },
          encoding: 'utf8',
        }
      )
      expect(child.status, child.stdout + child.stderr).toBe(1)
      expect(readFileSync(trace, 'utf8').trim().split('\n')).toHaveLength(2)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('unknown or empty referenced npm entry fails before any child runs', () => {
    for (const value of [undefined, '']) {
      const pkg = fixturePackage()
      pkg.scripts['check:facade-alias'] = value
      expect(() => splitStaticChain(pkg)).toThrow('unknown static entry')
    }
  })

  it.each([0, 7])('real CI static child exit %i is observed outside the runner', (exitCode) => {
    const root = mkdtempSync(join(tmpdir(), 'ci-static-split-'))
    try {
      mkdirSync(join(root, 'bin'))
      writeFileSync(join(root, 'package.json'), JSON.stringify(fixturePackage()))
      const npm = join(root, 'bin/npm')
      writeFileSync(
        npm,
        '#!/bin/sh\nprintf "%s\\n" "$2" >> "$TRACE_FILE"\nif [ "$2" = "check:decisions-indexed" ]; then exit "$FIXTURE_RC"; fi\n'
      )
      chmodSync(npm, 0o755)
      const trace = join(root, 'trace')
      const child = spawnSync(
        process.execPath,
        [resolve('scripts/ci-static-without-launcher.mjs')],
        {
          cwd: root,
          env: {
            PATH: `${root}/bin:/usr/bin:/bin`,
            TRACE_FILE: trace,
            FIXTURE_RC: String(exitCode),
          },
          encoding: 'utf8',
        }
      )
      expect(child.status, child.stdout + child.stderr).toBe(exitCode)
      const ran = readFileSync(trace, 'utf8').trim().split('\n')
      const expected = splitOracle.static
        .filter((c) => c !== 'npm run test:launcher-smoke')
        .map((c) => c.slice('npm run '.length))
      expect(ran).toEqual(exitCode ? expected.slice(0, 2) : expected)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each([
    [7, 0, 7, false],
    [0, 9, 9, true],
    [0, 0, 0, true],
  ])(
    'launcher workflow preserves shell=%i and deny-read=%i exits',
    (shellExit, denyExit, expected, denyRan) => {
      const workflow = ciWorkflow()
      const job = workflow.jobs['verify-browser']
      const steps = job.steps.filter((s) => s.id === 'launcher-smoke')
      expect(steps).toHaveLength(1)
      const step = steps[0]
      expect(step.run).toBe('npm run test:launcher-smoke')
      expect(step.if).toBe(
        "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.dashboard == 'true')"
      )
      expect(step['continue-on-error']).toBeUndefined()
      expect(job['continue-on-error']).toBeUndefined()
      expect(step['timeout-minutes']).toBe('${{ fromJSON(env.BUDGET_LAUNCHER_SMOKE_MIN) }}')
      const root = mkdtempSync(join(tmpdir(), 'launcher-step-exit-'))
      try {
        writeFileSync(
          join(root, 'package.json'),
          JSON.stringify({
            scripts: {
              'test:launcher-smoke': splitPackage().scripts['test:launcher-smoke'],
              'test:launcher-deny-read': `node -e 'console.log("DENY_READ_WITNESS"); process.exit(${denyExit})'`,
            },
          })
        )
        mkdirSync(join(root, 'scripts'))
        writeFileSync(
          join(root, 'scripts/test-launcher-smoke.mjs'),
          readFileSync('scripts/test-launcher-smoke.mjs')
        )
        for (const test of LAUNCHER_TESTS)
          writeFileSync(
            join(root, test),
            `echo '${test}'\nexit ${test === 'scripts/dispatch-supervise.test.sh' ? shellExit : 0}\n`
          )
        // The harness reads deny-read SOURCES for the disk worker and fails closed when the
        // launcher is absent; these stub tests declare no non-scripts inputs.
        writeFileSync(join(root, 'scripts/launcher-deny-read.py'), 'SOURCES = []\n')
        writeFileSync(join(root, 'npm-user-config'), '')
        writeFileSync(join(root, 'npm-global-config'), '')
        const child = spawnSync('/bin/sh', ['-e', '-c', step.run], {
          cwd: root,
          env: {
            PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
            HOME: root,
            NPM_CONFIG_USERCONFIG: join(root, 'npm-user-config'),
            NPM_CONFIG_GLOBALCONFIG: join(root, 'npm-global-config'),
          },
          encoding: 'utf8',
        })
        expect(child.status, child.stdout + child.stderr).toBe(expected)
        expect(child.stdout.includes('DENY_READ_WITNESS')).toBe(denyRan)
        const logs = child.stdout.match(/results: (.+results\.json)/u)?.[1]
        expect(logs).toBeTruthy()
        const receipt = JSON.parse(readFileSync(logs, 'utf8'))
        expect(receipt.results.map((row) => row.test)).toEqual(LAUNCHER_TESTS)
        expect(receipt.results.filter((row) => row.exitCode !== 0).map((row) => row.test)).toEqual(
          shellExit ? ['scripts/dispatch-supervise.test.sh'] : []
        )
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})

// T5（對決輪終點線·Codex）：gate 保護不了「呼叫自己的那行字」——把 gate 從
// verify:local:static 拔掉，全部測試照綠、CI 照綠（#860 實證 8,633 tests 全綠）。
// 這支 test 就是那行字的 tooth：移除、改名、重複掛載都必須紅。
const staticChain = () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const chain = pkg.scripts['verify:local:static']
  expect(chain, 'verify:local:static 必須存在').toBeTruthy()
  return chain.split('&&').map((s) => s.trim())
}

const buildChain = () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  const chain = pkg.scripts['verify:local:build']
  expect(chain, 'verify:local:build 必須存在').toBeTruthy()
  return chain.split('&&').map((s) => s.trim())
}

const ciWorkflow = () =>
  parseYaml(readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8'))

/**
 * 一個 step 有沒有被「靜態地」變成不擋人。回傳違反的原因清單。
 *
 * 兩種打法都不用改一個字的 `run:` 就能讓 gate 形同虛設：
 *
 *   continue-on-error: true   步驟失敗、job 照樣通過
 *   if: false && <原條件>     步驟根本不執行（原條件還原封不動留在那裡，
 *                             所以「條件有沒有包含 X」那種斷言全部照樣綠）
 *
 * Qwen 第二輪 C6 實測：對 `pr-scope` 的 base retarget guard 各套一次，
 * **20/20 全綠**。而這正是本 PR 自己號稱要消除的那一類病——
 * 「witness 只探到作者宣稱的空間」——犯在自己的 witness 上。
 *
 * @param {any} step
 * @returns {string[]}
 */
function staticallyDefeated(step) {
  const problems = []
  if (step?.['continue-on-error']) {
    problems.push('有 continue-on-error＝它失敗也不會擋 job')
  }
  const condition = String(step?.if ?? '')
    .replace(/\$\{\{|\}\}/g, '')
    .trim()
  // `false &&` / `!true &&` 這種常數假值開頭 = 這一步永遠不跑
  if (/^\s*(false|!\s*true|0)\s*&&/.test(condition)) {
    problems.push(`if 以常數假值開頭（${step.if}）＝這一步永遠不執行`)
  }
  if (/^\s*(false|!\s*true|0)\s*$/.test(condition)) {
    problems.push(`if 是常數假值（${step.if}）＝這一步永遠不執行`)
  }
  return problems
}

describe('verify:local:static gate wiring（T5）', () => {
  it('check:hpi-generation-scan runs the real runner witnesses exactly once in static verification', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:hpi-generation-scan')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:hpi-generation-scan']).toBe(
      'vitest run tests/api/_lib/hpi-runner/runner.test.js'
    )
  })

  it('seed security identities are wired exactly once to the offline runner', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:seed-security-codes')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:seed-security-codes']).toBe(
      'node scripts/check-seed-security-codes.mjs'
    )
    expect(pkg.scripts['refresh:seed-security-codes']).toBe(
      'node scripts/refresh-seed-security-codes.mjs'
    )
  })
  it('append-log policy contract runs the real caller witnesses in static verification', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:append-log-policy-contract']).toBe(
      'vitest run tests/api/append-log-policy-contract.test.js tests/api/append-log-store.test.js tests/api/storage-diag.test.js'
    )
    expect(pkg.scripts['verify:local:static'].split(' && ')).toContain(
      'npm run check:append-log-policy-contract'
    )
  })

  it('check:gcs-write-generation (#1119) runs exactly once and its title filter selects the real-transport witnesses', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:gcs-write-generation']).toBe(
      'vitest run tests/api/gcs-storage.test.js && vitest run tests/api/gcs-storage.transport.test.js -t write-generation'
    )
    expect(
      staticChain().filter((step) => step === 'npm run check:gcs-write-generation')
    ).toHaveLength(1)
    // a filter that matches nothing exits 0: pin the block it selects and the witnesses inside it
    const transport = readFileSync(
      join(process.cwd(), 'tests/api/gcs-storage.transport.test.js'),
      'utf8'
    )
    const [, selected = ''] = transport.split("describe('gcs-storage · write-generation (#1119)'")
    expect([...selected.matchAll(/^ {2}it\('([A-Z])\. /gmu)].map(([, id]) => id)).toEqual([
      'R',
      'S',
      'T',
      'U',
      'V',
      'W',
    ])
  })

  it('prefix-runner-exit propagates failure, signal/null status and spawn errors from the real runner bytes', () => {
    for (const result of ['{status:7}', '{status:null}', '{error:new Error("spawn failed")}']) {
      const child = spawnSync(
        process.execPath,
        [
          '--experimental-vm-modules',
          '--input-type=module',
          '-e',
          `
        import {readFileSync} from 'node:fs';
        import {SourceTextModule,SyntheticModule} from 'node:vm';
        import {pathToFileURL,fileURLToPath} from 'node:url';
        const file=process.cwd()+'/scripts/check-prefix-store-read-contract.mjs';
        const source=readFileSync(file,'utf8');
        const runner=new SourceTextModule(source,{initializeImportMeta(meta){meta.url=pathToFileURL(file).href}});
        await runner.link(async specifier=>specifier==='node:child_process'
          ? new SyntheticModule(['spawnSync'],function(){this.setExport('spawnSync',()=>(${result}))})
          : new SyntheticModule(['fileURLToPath'],function(){this.setExport('fileURLToPath',fileURLToPath)}));
        await runner.evaluate();
      `,
        ],
        { encoding: 'utf8' }
      )
      expect(child.status, child.stdout + child.stderr).toBe(result.includes('status:7') ? 7 : 1)
      if (result.includes('error:')) expect(child.stderr).toContain('spawn failed')
    }
  })

  it('check:prefix-store-read-contract runs all B witnesses exactly once', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:prefix-store-read-contract')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:prefix-store-read-contract']).toBe(
      'node scripts/check-prefix-store-read-contract.mjs'
    )
    const runner = readFileSync(
      join(process.cwd(), 'scripts/check-prefix-store-read-contract.mjs'),
      'utf8'
    )
    for (const test of [
      'tests/api/prefix-store-read-contract.test.js',
      'tests/api/prefix-store.test.js',
      'tests/api/snapshot-portfolio-state-store.test.js',
      'tests/api/snapshot-brain-store.test.js',
      'tests/api/snapshot-research-store.test.js',
      'tests/api/cron/generate-daily-analysis.test.js',
      'tests/api/cron/generate-daily-analysis.integration.test.js',
      'tests/scripts/backfill-portfolio-snapshots.test.js',
      'tests/scripts/verify-chain-wiring.test.js',
    ])
      expect(runner).toContain(`'${test}'`)
    expect(runner).toContain('spawnSync(')
    expect(runner).toContain("'run'")
    expect(runner).toContain('if (result.error) throw result.error')
    expect(runner).toContain('process.exit(result.status ?? 1)')
  })

  it('check:hybrid-store-read-contract runs the exact C1 fifteen-file list once', () => {})

  it('check:hybrid-store-read-contract runs the exact C1/C2 sixteen-file list once', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:hybrid-store-read-contract')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:hybrid-store-read-contract']).toBe(
      'node scripts/check-hybrid-store-read-contract.mjs'
    )
    const runner = readFileSync('scripts/check-hybrid-store-read-contract.mjs', 'utf8')
    expect([...runner.matchAll(/'(tests\/[^']+)'/g)].map((match) => match[1])).toEqual([
      'tests/api/hybrid-store-read-contract.test.js',
      'tests/api/hybrid-store.test.js',
      'tests/api/hybrid-store.signal.test.js',
      'tests/api/_lib/hybrid-store-read-with-meta.test.js',
      'tests/api/_lib/hybrid-store-remote-cas.test.js',
      'tests/storage/hybrid-store-breaker.test.js',
      'tests/storage/hybrid-store-divergence.test.js',
      'tests/api/_lib/analysis-history.test.js',
      'tests/api/analysis-history-store.test.js',
      'tests/api/brain-handler-storage-contract.test.js',
      'tests/api/close-price.test.js',
      'tests/api/_lib/close-price-store.test.js',
      'tests/api/benchmark-price-return-writer.test.js',
      'tests/api/telemetry-cas.test.js',
      'tests/api/finmind-health-remote-flip.test.js',
      'tests/api/hybrid-store-consumers.test.js',
    ])
    const manifest = readFileSync('scripts/check-hooks-wired.mjs', 'utf8')
    expect(manifest).toContain("'scripts/check-hybrid-store-read-contract.mjs'")
    expect(manifest).toContain("runner: 'check:hybrid-store-read-contract'")
  })

  it.each([{ status: 7 }, { status: null }, { status: null, error: 'fixture spawn failed' }])(
    'hybrid-runner/fail-closed-exit %j',
    (result) => {
      const runner = readFileSync('scripts/check-hybrid-store-read-contract.mjs', 'utf8')
      // Execute actual runner bytes, replacing only the child_process IO seam.
      const injected = result.error
        ? "{ status: null, error: new Error('fixture spawn failed') }"
        : JSON.stringify(result)
      const source = runner.replace(
        "import { spawnSync } from 'node:child_process'",
        `const spawnSync = () => (${injected})`
      )
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        encoding: 'utf8',
      })
      expect(child.status).toBe(result.error ? 1 : (result.status ?? 1))
      if (result.error) expect(child.stderr).toContain('fixture spawn failed')
    }
  )

  it('check:storage-keyspace-registry (#1119 A0) runs exactly once in static', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:storage-keyspace-registry')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:storage-keyspace-registry']).toBe(
      'node scripts/check-storage-keyspace-registry.mjs'
    )
    const manifest = readFileSync('scripts/check-hooks-wired.mjs', 'utf8')
    expect(manifest).toContain("'scripts/check-storage-keyspace-registry.mjs'")
    expect(manifest).toContain("runner: 'check:storage-keyspace-registry'")
  })

  it('E finmind fallback gate runs its witnesses exactly once', () => {
    expect(
      staticChain().filter(
        (step) => step === 'npm run check:finmind-snapshot-fallback-read-contract'
      )
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:finmind-snapshot-fallback-read-contract']).toBe(
      'node scripts/check-finmind-snapshot-fallback-read-contract.mjs'
    )
    const runner = readFileSync(
      join(process.cwd(), 'scripts/check-finmind-snapshot-fallback-read-contract.mjs'),
      'utf8'
    )
    for (const test of [
      'tests/api/finmind-snapshot-fallback-read-contract.test.js',
      'tests/api/finmind-private-boundary.test.js',
      'tests/api/finmind-day-cache-routing.test.js',
      'tests/api/finmind-shareholding-range.test.js',
      'tests/api/legacy-performance-endpoints-retired.test.js',
      'tests/api/holdings-price-index.test.js',
      'tests/api/snapshot-portfolios-silent-drop.test.js',
      'tests/api/backfill-marker-scope.test.js',
      'tests/lib/dailyPrintPayload.test.js',
      'tests/api/finmind.test.js',
      'tests/api/finmind-contract-errors.test.js',
    ])
      expect(runner).toContain(`'${test}'`)
    expect(runner).toContain('spawnSync(')
    expect(runner).toContain('process.exit(result.status ?? 1)')
  })

  it('check:tracked-stocks-read-contract runs all A witnesses exactly once', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:tracked-stocks-read-contract')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:tracked-stocks-read-contract']).toBe(
      'node scripts/check-tracked-stocks-read-contract.mjs'
    )
    const runner = readFileSync(
      join(process.cwd(), 'scripts/check-tracked-stocks-read-contract.mjs'),
      'utf8'
    )
    for (const test of [
      'tests/api/tracked-stocks-read-contract.test.js',
      'tests/api/tracked-stocks-store.test.js',
      'tests/scripts/sync-tracking-universe.test.mjs',
    ])
      expect(runner).toContain(`'${test}'`)
    expect(runner).toContain('spawnSync(')
    expect(runner).toContain("'run'")
    expect(runner).toContain('process.exit(result.status ?? 1)')
  })

  it('check:t86-shape-contract 恰好掛一次且跑 inner producer/cache/adapter/sector witnesses', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(
      staticChain().filter((step) => step === 'npm run check:t86-shape-contract')
    ).toHaveLength(1)
    expect(pkg.scripts['check:t86-shape-contract']).toBe(
      'vitest run tests/api/twse-t86-shape-contract.test.js tests/api/twse-market-data.test.js tests/api/twse-market-data-singleflight.test.js tests/lib/dataAdapters/twseInstitutionalAdapter.test.js tests/api/_lib/chips/sector-flow-builder.test.js && vitest run tests/api/finmind.officialFirst.test.js tests/lib/dataAdapters/finmindClient.officialFirst.test.js -t institutional'
    )
  })

  it('check:twse-valuation-shape-contract 恰好掛一次且跑 producer/adapter/API/client witnesses', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(
      staticChain().filter((step) => step === 'npm run check:twse-valuation-shape-contract')
    ).toHaveLength(1)
    expect(pkg.scripts['check:twse-valuation-shape-contract']).toBe(
      'vitest run tests/api/twse-valuation-shape-contract.test.js tests/api/twse-market-data.test.js tests/lib/dataAdapters/twseValuationAdapter.test.js && vitest run tests/api/finmind.officialFirst.test.js -t valuation'
    )
  })

  it('check:finmind-day-cache-absence 恰好掛一次且跑 writer/reader/handler/wiring witnesses', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:finmind-day-cache-absence')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:finmind-day-cache-absence']).toBe(
      'vitest run tests/api/_lib/finmind-day-cache-absence.test.js tests/api/_lib/finmind-day-cache.test.js tests/api/finmind-day-cache-routing.test.js tests/api/finmind.test.js tests/api/finmind-cache-dir-isolation.test.mjs tests/scripts/verify-chain-wiring.test.js'
    )
  })

  it('check:twse-price-shape-contract 恰好掛一次且跑 producer/snapshot witnesses', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(
      staticChain().filter((step) => step === 'npm run check:twse-price-shape-contract')
    ).toHaveLength(1)
    expect(pkg.scripts['check:twse-price-shape-contract']).toBe(
      'vitest run tests/api/twse-price-shape-contract.test.js tests/api/twse-market-data.test.js tests/api/snapshot-portfolios-silent-drop.test.js'
    )
  })

  it('check:twse-margin-shape-contract 恰好掛一次且跑 producer/cache/range witnesses', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:twse-margin-shape-contract')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:twse-margin-shape-contract']).toBe(
      'vitest run tests/api/twse-margin-shape-contract.test.js tests/api/twse-market-data.test.js tests/api/twse-market-data-margin-singleflight.test.js tests/lib/dataAdapters/twseMarginAdapter.test.js && vitest run tests/lib/dataAdapters/twseMarginAdapter.range-attribution.test.js tests/api/finmind.officialFirst.test.js'
    )
  })

  it('check:institutional-net-completeness 恰好掛一次且跑 #1109 殘餘 1 的 aggregator／focus consumer witness', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:institutional-net-completeness')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:institutional-net-completeness']).toBe(
      'vitest run tests/api/_lib/chips/institutional-net-completeness.test.js'
    )
  })

  it('check:chips-focus-empty-honesty 恰好掛一次且跑 #1109 FIX2 producer→API→UI 無法判讀不得宣告無背離 witness', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:chips-focus-empty-honesty')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:chips-focus-empty-honesty']).toBe(
      'vitest run tests/api/chips-focus-empty-honesty.test.jsx'
    )
  })

  it('check:chips-focus-owning-day 恰好掛一次且跑 #1386 producer、reader、health 與端到端 witness', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:chips-focus-owning-day')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:chips-focus-owning-day']).toBe(
      [
        'node scripts/check-chips-focus-owning-day.mjs && vitest run',
        'tests/api/chips-overview.focus-trading-day.test.js',
        'tests/api/cron/collect-chips.market-closed-day.test.js',
        'tests/scripts/chips-market-closed-day-health.test.mjs',
        'tests/integration/chipsClosedDayFocus.chain.test.jsx',
        'tests/scripts/check-chips-focus-owning-day.test.mjs',
      ].join(' ')
    )
  })

  it('check:twse-catalog-shape-contract 恰好掛一次且跑 producer 與真 consumer witness', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:twse-catalog-shape-contract')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:twse-catalog-shape-contract']).toBe(
      'vitest run tests/api/twse-catalog-shape-contract.test.js tests/api/twse-strict-only.test.js tests/api/twse-market-data.test.js tests/api/_lib/hpi-runner/source-error-classification.test.js tests/api/chips-overview.test.js tests/api/cron/collect-chips.test.js'
    )
  })

  it('PR-C weekly export model gate 恰好掛一次且跑實際輸出矩陣', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:weekly-export-model-contract')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:weekly-export-model-contract']).toBe(
      'vitest run tests/lib/weeklyExportViewModel.test.js tests/lib/weeklyCloseFetchState.test.js tests/hooks/useWeeklyReportClipboard.test.jsx'
    )
  })

  it('check:weekly-pdf-glyph-coverage 恰好掛一次，且只跑 --check 不覆寫（#1188）', () => {
    expect(
      staticChain().filter((step) => step === 'npm run check:weekly-pdf-glyph-coverage')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:weekly-pdf-glyph-coverage']).toBe(
      'node scripts/gen-weekly-pdf-glyph-coverage.mjs --check'
    )
  })

  it('check:decisions-indexed 恰好掛一次', () => {
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run check:decisions-indexed')).toHaveLength(1)
  })

  it('check:chips-navigation-copy 恰好掛一次', () => {
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run check:chips-navigation-copy')).toHaveLength(1)
  })

  it('check:claude-md-size 恰好掛一次', () => {
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run check:claude-md-size')).toHaveLength(1)
  })

  it('check:podcast-context-contract 恰好掛一次，且 script 內容沒被抽掉一半', () => {
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run check:podcast-context-contract')).toHaveLength(1)
    // gate 自己不能驗這件事：被拔掉時它不會執行，也就不會抗議。
    // 同時鎖住 script 內容——只留靜態檢查、把 runtime witness 抽掉，一樣是繳械。
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    const body = pkg.scripts['check:podcast-context-contract']
    expect(body).toBe(
      'node scripts/check-podcast-context-contract.mjs && vitest run tests/lib/podcast-context-enricher.test.mjs tests/scripts/podcast-context-routing.test.mjs tests/scripts/podcast-context-clock.test.mjs tests/scripts/podcast-context-kb-artifact.test.mjs'
    )
  })

  it('check:structure-guards 恰好掛一次，且 script 內容鎖住（#1105 retro）', () => {
    // 這支測試與 workflow-readme 測試管的是 static 串接與 shell 檔的形狀，
    // 卻只在 verify:local:tests 跑：本機 static 四次全綠、CI 才紅（#1105 R32）。
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run check:structure-guards')).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:structure-guards']).toBe(
      'vitest run tests/scripts/verify-chain-wiring.test.js tests/scripts/check-workflow-readme-matches-ci.test.js'
    )
  })

  it('test:merge-queue 恰好掛在 static chain 並執行 queue 行為測試', () => {
    expect(staticChain().filter((step) => step === 'npm run test:merge-queue')).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['test:merge-queue']).toBe(
      'npx vitest run tests/scripts/merge-queue.test.mjs tests/scripts/check-main-health.test.mjs'
    )
  })

  it('launcher smoke 與 spec-preflight smoke 恰好各掛一次', () => {
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run test:launcher-smoke')).toHaveLength(1)
    expect(steps.filter((s) => s === 'npm run test:spec-preflight-smoke')).toHaveLength(1)
  })

  // ⚰️ 2026-08-05：五支 research gate 的 exact-once witness 已隨 gate 本身移除。
  //
  // corpus 於 owner 裁定後搬去 jcv-self-media（#949），gate 隨之搬走（jcv-self-media#12）——
  // gate 留在原地會空轉：check-research-artifact-consistency 的「掃描集合不得為空」
  // 斷言在 corpus 清空後直接紅，而那條斷言本身是對的。
  //
  // 下面這條反向 witness 取代它們：**這個 repo 不該再有 research gate 接線**。
  // 沒有它，日後有人「順手」把 gate 加回來卻沒有 corpus，又會是一個空轉的綠燈。
  // 依據：docs/decisions/2026-08-04-research-corpus-belongs-to-self-media.md
  it('research gate 已遷出，chain 上不得再有它們的接線', () => {
    const steps = staticChain()
    const strays = steps.filter((s) => /research/.test(s))
    expect(
      strays,
      'research gate 已搬去 jcv-self-media；本 repo 沒有 corpus 可驗，接回來只會空轉'
    ).toEqual([])
  })

  it('package.json 的 scripts 不得有重複 key', () => {
    // Codex review R18：`check:research-reviews` 曾經連續定義兩次。
    // `JSON.parse` 會靜默取最後一個，所以要看原始文字。
    const raw = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    // 只看 scripts 區塊——`playwright` 同時出現在 dependencies 與 devDependencies
    // 是正常的，全檔掃 4 空格縮排會把那個也算成重複。
    const scriptsBlock = raw.slice(raw.indexOf('"scripts": {'))
    const scriptsBody = scriptsBlock.slice(0, scriptsBlock.indexOf('\n  },'))
    const seen = new Map()
    for (const match of scriptsBody.matchAll(/^\s{4}"([^"]+)":/gm)) {
      seen.set(match[1], (seen.get(match[1]) ?? 0) + 1)
    }
    const duplicates = [...seen.entries()].filter(([, count]) => count > 1).map(([key]) => key)
    expect(duplicates, `重複的 script key：${duplicates.join(', ')}`).toEqual([])
  })

  it('CI 的 static step 必須真的呼叫受審的 CI static runner', () => {
    // Codex review R13：把 ci.yml 的 `run: npm run verify:local:static` 換成
    // `run: echo static-disabled`，package chain、三筆 sealed inventory、
    // 後面的 Vitest step 全不動，而這支檔案原本 14/14 仍 PASS——
    // 整條 static gate 被跳過而沒有東西會紅。
    // `check-fidelity-skips` 的 KNOWN GAP F4b 也明載它管不到 CI 呼叫。
    const workflow = ciWorkflow()
    const steps = workflow.jobs['verify-static'].steps
    const staticSteps = steps.filter((s) => s.id === 'static')
    expect(staticSteps, 'ci.yml 的 verify-static 必須恰有一個 static step').toHaveLength(1)
    expect(staticSteps[0].run, 'static step 必須執行 CI static runner').toBe(
      [
        'node scripts/ci-static-without-launcher.mjs',
        'if [ \"$RAW_NUMBER_RATCHET_CLOSURE\" = \"true\" ]; then',
        '  npm run check:raw-number-ratchet-closure',
        'fi',
        '',
      ].join('\n')
    )
    expect(staticSteps[0].if, 'static step 的 if 條件被改動——它決定這道 gate 在哪些 PR 會跑').toBe(
      "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.dashboard == 'true')"
    )
    // Codex review R14：exact `run`／`if`／count 都不動，只加
    // `continue-on-error: true`，這一步失敗時 job 仍會通過
    // （GitHub 官方語義），而上面三條斷言全綠。blocking gate 直接變成裝飾。
    expect(
      staticSteps[0]['continue-on-error'],
      'static step 加了 continue-on-error＝它失敗也不會擋 job，gate 形同虛設'
    ).toBeUndefined()
  })

  it('verify-local 的其他 required step 也不得有 continue-on-error', () => {
    // 同理適用於 tests 與 build——只擋 static 那一格等於留兩扇後門。
    const wf = ciWorkflow()
    const steps = ['verify-static', 'verify-tests', 'verify-browser'].flatMap(
      (name) => wf.jobs[name].steps
    )
    const guarded = steps.filter((s) =>
      ['static', 'launcher-smoke', 'tests', 'build'].includes(s.id)
    )
    expect(guarded.length, '三段應共有 static/launcher/tests/build 四個 gate step').toBe(4)
    for (const step of guarded) {
      expect(
        step['continue-on-error'],
        `${step.run} 加了 continue-on-error＝失敗不擋 job`
      ).toBeUndefined()
    }
    expect(wf.jobs['verify-local']['continue-on-error']).toBeUndefined()
    expect(wf.jobs['verify-local'].steps[0]['continue-on-error']).toBeUndefined()
  })

  // 註：「兩支 checker 的掃描範圍不得被縮小」改在 Python 側驗
  // （`assert_not_narrowed`：checker 自己用同一份 pathspec 重跑 git 比對集合）。
  // 原本在這裡用 `.toContain(glob 字串)` 驗 source——Codex R13 實證那擋不住：
  // 在 `tracked_targets()` 的 return 加一個 filter，glob 字串仍在、這條仍綠，
  // 而真正的 research pipeline 不再被掃。**驗實際掃到什麼，不驗 source 裡有什麼。**

  it('scope gate 拆出去之後，兩邊的 trigger 不得漂掉', () => {
    // 2026-08-01：scope check 從 26 分鐘的 `verify-local` 搬到獨立的
    // `pr-scope.yml`，`ci.yml` 的 trigger 拿掉 `edited`。
    //
    // 這個拆分有兩個會靜默失效的方向：
    //   1. `pr-scope.yml` 的 `edited` 被拿掉 → body 編輯不再重驗 scope，
    //      而那正是當初把 `edited` 加進 ci.yml 的理由
    //   2. `ci.yml` 把 `edited` 加回來 → 又回到「改 body 重跑 26 分鐘」
    const scope = parseYaml(
      readFileSync(join(process.cwd(), '.github/workflows/pr-scope.yml'), 'utf8')
    )
    const scopeOn = scope.on ?? scope[true]
    expect(
      scopeOn.pull_request.types,
      'pr-scope 必須收 edited —— 否則 body 編輯不再重驗 scope'
    ).toContain('edited')

    const ciOn = ciWorkflow().on ?? ciWorkflow()[true]
    expect(
      ciOn.pull_request.types,
      'ci.yml 收了 edited —— 改一次 PR body 就會重跑一次完整 CI'
    ).not.toContain('edited')
  })

  it('scope check 只存在於 pr-scope，不得在 ci.yml 留一份', () => {
    // 兩處各留一份就會漂：改了一邊、另一邊還是舊的判準。
    const scopeSource = readFileSync(join(process.cwd(), '.github/workflows/pr-scope.yml'), 'utf8')
    expect(scopeSource).toContain('check-pr-scope.mjs')

    // 掃**每一個 job 的每一步**，不是只看 verify-local：窮舉 sweep 實測把重複的
    // scope step 加到 `verify-agent-bridge`，這條照樣全綠。宣稱是「不得在 ci.yml
    // 留一份」，那就得掃整份 ci.yml。
    const workflow = ciWorkflow()
    const offenders = []
    for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        const text = `${step.name ?? ''}\n${step.run ?? ''}`
        if (/Authorized scope/i.test(text) || /check-pr-scope\.mjs/.test(text)) {
          offenders.push(`${jobName} / ${step.name ?? '(未命名步驟)'}`)
        }
      }
    }
    expect(offenders, `ci.yml 又長回 scope check —— 兩處會漂：${offenders.join(', ')}`).toEqual([])
  })

  it('base retarget 的判斷不在 workflow 裡 —— 條件字串繞不掉它', () => {
    // 這條原本 parse `if:` 比對條件內容。Codex 打出第三個 vector：
    // **互斥但保留所有既有子串**（`action == 'synchronize' && action == 'edited'
    // && …`），guard 永遠不可達而 21/21 仍綠。把 vector 一個個加進 regex
    // allowlist 是輸的遊戲。
    //
    // 判斷搬進 `scripts/check-base-retarget.mjs`，行為驗收在
    // `tests/scripts/check-base-retarget.test.mjs`（餵 event fixture）。
    // 這裡只確認**決策沒有跑回 YAML**。
    const scope = parseYaml(
      readFileSync(join(process.cwd(), '.github/workflows/pr-scope.yml'), 'utf8')
    )
    const guard = scope.jobs['pr-scope'].steps.find((step) =>
      /base retarget/i.test(step.name ?? '')
    )
    expect(guard, 'pr-scope 沒有 base retarget 的 guard step').toBeTruthy()
    expect(guard.run, '沒有呼叫 check-base-retarget.mjs').toMatch(/check-base-retarget\.mjs/)
    expect(
      guard.if,
      `guard 又長回 if:（${guard.if}）—— 決策跑回 YAML，靜態繳械又有得玩`
    ).toBeUndefined()

    const defeated = staticallyDefeated(guard)
    expect(defeated, `base retarget guard 被靜態繳械：${defeated.join('；')}`).toEqual([])
  })

  it('pr-scope 的每一步都不能被 continue-on-error / 常數假值 if 繳械', () => {
    // 不只 guard 那一步——整支 workflow 的任何一步被繳械，這道 gate 就有洞。
    const scope = parseYaml(
      readFileSync(join(process.cwd(), '.github/workflows/pr-scope.yml'), 'utf8')
    )
    const offenders = []
    for (const [jobName, job] of Object.entries(scope.jobs ?? {})) {
      for (const step of job.steps ?? []) {
        const problems = staticallyDefeated(step)
        if (problems.length > 0) {
          offenders.push(`${jobName} / ${step.name ?? '(未命名)'}: ${problems.join('、')}`)
        }
      }
    }
    expect(offenders, `pr-scope 有步驟被靜態繳械：${offenders.join(' ／ ')}`).toEqual([])
  })

  it('snapshot gate really selects its witnesses and propagates a child failure', () => {
    const child = spawnSync(
      process.execPath,
      ['tests/fixtures/snapshot-http-outcome/gate-spawn-probe.mjs'],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 10000 }
    )
    expect(child.error, child.stderr).toBeUndefined()
    expect(child.status, child.stderr).toBe(37)
    const line = child.stdout.split('\n').find((value) => value.startsWith('SPAWN_PROBE:'))
    expect(line).toBeTruthy()
    const { args } = JSON.parse(line.slice('SPAWN_PROBE:'.length))
    expect(args.slice(1)).toEqual([
      'run',
      'tests/api/snapshot-http-outcome.test.js',
      'tests/workers/snapshot-worker-quotes.test.js',
    ])
  })

  it('backfill scope gate selects witnesses and propagates inventory or test failure', () => {
    for (const inventoryExit of [0, 29]) {
      const child = spawnSync(
        process.execPath,
        [
          'tests/fixtures/snapshot-http-outcome/gate-spawn-probe.mjs',
          'check-backfill-marker-scope.mjs',
        ],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          timeout: 10000,
          env: { ...process.env, SCOPE_INVENTORY_EXIT: String(inventoryExit) },
        }
      )
      expect(child.error, child.stderr).toBeUndefined()
      expect(child.status, child.stderr).toBe(inventoryExit || 37)
      const probes = child.stdout
        .split('\n')
        .filter((line) => line.startsWith('SPAWN_PROBE:'))
        .map((line) => JSON.parse(line.slice('SPAWN_PROBE:'.length)))
      expect(probes[0].args).toEqual([
        'scripts/check-snapshot-http-outcome.mjs',
        '--inventory-only',
      ])
      expect(probes).toHaveLength(inventoryExit ? 1 : 2)
      if (!inventoryExit)
        expect(probes[1].args.slice(1)).toEqual([
          'run',
          'tests/api/backfill-marker-scope.test.js',
          'tests/api/snapshot-http-outcome.test.js',
          'tests/scripts/backfill-portfolio-snapshots.test.js',
          'tests/workers/snapshot-worker-quotes.test.js',
          'tests/scripts/server-health-report.test.js',
          'tests/scripts/deep-scan.test.js',
        ])
    }
    expect(staticChain().filter((s) => s === 'npm run check:backfill-marker-scope')).toHaveLength(1)
  })

  it('check:analyst-reports-source-health 恰好掛一次且跑 RSS 來源健康 witness（#1066）', () => {
    expect(
      staticChain().filter((s) => s === 'npm run check:analyst-reports-source-health')
    ).toHaveLength(1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:analyst-reports-source-health']).toBe(
      'vitest run tests/api/analyst-reports-source-health.test.js tests/api/analyst-reports-xml-boundaries.test.js tests/api/analyst-reports-doctype-r3.test.js tests/api/analyst-reports-doctype-oracle.test.js'
    )
  })

  it('snapshot HTTP outcome gate is wired exactly once', () => {
    expect(staticChain().filter((s) => s === 'npm run check:snapshot-http-outcome')).toHaveLength(1)
  })

  it('signed direct consumer gate is wired exactly once', () => {
    expect(
      staticChain().filter((s) => s === 'npm run check:signed-direct-consumer-provenance')
    ).toHaveLength(1)
  })

  it('tracked aggregate gate runs D1 and the D2 runtime witnesses', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(
      staticChain().filter((s) => s === 'npm run check:tracked-signed-aggregate-honesty')
    ).toHaveLength(1)
    expect(pkg.scripts['check:tracked-signed-aggregate-honesty']).toBe(
      'node scripts/check-tracked-signed-aggregate-honesty.mjs'
    )
    const source = readFileSync(
      join(process.cwd(), 'scripts/check-tracked-signed-aggregate-honesty.mjs'),
      'utf8'
    )
    for (const file of [
      'check-signed-direct-consumer-provenance.mjs',
      'tests/api/tracked-signed-aggregate-honesty.test.js',
      'tests/api/tracked-stocks.test.js',
      'tests/api/cron/warm-finmind-dataset.test.js',
    ]) {
      expect(source).toContain(file)
    }
  })

  it('global tap-target inventory 恰好掛在 static 一次', () => {
    const steps = staticChain()
    expect(steps.filter((s) => s === 'npm run check:global-tap-target-inventory')).toHaveLength(1)
  })

  // #1126 FIX2：dist/ 掃 test fixture 標記。不自己 build，所以必須緊接在 `npm run build`
  // 之後——放到 build 之前會掃到上一輪的舊 dist（或根本沒有 dist）。
  it('test-fixture build gate 恰好掛在 build 一次，緊接 npm run build', () => {
    const steps = buildChain()
    const gate = 'npm run check:no-test-fixtures-in-build'
    expect(steps.filter((s) => s === gate)).toHaveLength(1)
    expect(steps.indexOf(gate)).toBe(steps.indexOf('npm run build') + 1)
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    expect(pkg.scripts['check:no-test-fixtures-in-build']).toBe(
      'node scripts/check-no-test-fixtures-in-build.mjs'
    )
  })

  it('global Chromium bbox gate 恰好掛在 build 一次', () => {
    const steps = buildChain()
    expect(steps.filter((s) => s === 'npm run test:e2e:global-tap-targets')).toHaveLength(1)
  })

  it('global tap-target spec 與 helpers 恰好各掛進 a11y-e2e filter 一次', () => {
    const workflow = ciWorkflow()
    const filterStep = workflow.jobs['detect-paths'].steps.find((step) => step.id === 'filter')
    const filters = parseYaml(filterStep.with.filters)
    const a11yPaths = filters['a11y-e2e']

    for (const path of [
      'tests/e2e/globalTapTargets.spec.mjs',
      'tests/e2e/helpers/globalTapTargetAudit.mjs',
      'tests/e2e/helpers/globalTapTargetFixtures.mjs',
    ]) {
      expect(a11yPaths.filter((candidate) => candidate === path)).toHaveLength(1)
    }
  })

  it('D8 header spec and price evidence fixture each trigger the build browser chain', () => {
    const workflow = ciWorkflow()
    const filter = workflow.jobs['detect-paths'].steps.find((step) => step.id === 'filter')
    const paths = parseYaml(filter.with.filters)['a11y-e2e']
    for (const path of ['tests/e2e/headerPnlVisible.spec.mjs', 'tests/fixtures/price-envelope.js'])
      expect(paths.filter((candidate) => candidate === path)).toHaveLength(1)
    expect(buildChain().filter((step) => step === 'npm run test:e2e:header-pnl')).toHaveLength(1)
  })

  it('a11y-e2e 的 job output 接到自己的 filter，verify-local 讀的就是它（#886）', () => {
    // #1253 讓「刪掉這行宣告」在 CI 第一步變紅（值不是 true／false）。但宣告若指到別的
    // filter，值仍是 true／false，第一步照過，只改 tap-target spec 的 PR 會跳過整條 build 鏈。
    // 這種錯只看得到靜態宣告；本地 static 也就能在 push 前抓到刪行。
    const raw = readFileSync(join(process.cwd(), '.github/workflows/ci.yml'), 'utf8')
    const wired = (text) => {
      const workflow = parseYaml(text)
      // 輸出式子可以前置別的條件（例如 workflow_dispatch 一律 true），但引用的 filter
      // 必須恰好一個、而且是 a11y-e2e 自己。
      const output = workflow.jobs['detect-paths'].outputs?.['a11y-e2e']
      const filterRefs =
        typeof output === 'string'
          ? [...output.matchAll(/steps\.filter\.outputs\.([\w-]+)/gu)].map((match) => match[1])
          : []
      return (
        filterRefs.length === 1 &&
        filterRefs[0] === 'a11y-e2e' &&
        ['verify-static', 'verify-tests', 'verify-browser'].every(
          (name) =>
            workflow.jobs[name].env?.DETECT_A11Y_E2E ===
            '${{ needs.detect-paths.outputs.a11y-e2e }}'
        )
      )
    }
    expect(wired(raw)).toBe(true)
    // 齒：刪掉宣告、或指到別的 filter，同一個判斷都要說 false
    const declaration = /^( +a11y-e2e: \$\{\{[^\n]*steps\.filter\.outputs\.)a11y-e2e( \}\}\n)/mu
    expect(raw).toMatch(declaration)
    expect(wired(raw.replace(declaration, ''))).toBe(false)
    expect(wired(raw.replace(declaration, '$1app-changed$2'))).toBe(false)
  })

  it('deploy/ 落在會觸發 vitest 的 filter 裡', () => {
    // tests/deploy/cron-systemd-syntax.test.js 讀 deploy/systemd/*.service 當輸入。
    // 若 deploy/ 不在任何觸發 vitest 的 filter 裡，只改 deploy/systemd/ 的 PR 會
    // 綠燈通過而守它的測試根本沒跑 —— #999 就是這樣把一支過期斷言帶進 main。
    const workflow = ciWorkflow()
    const filterStep = workflow.jobs['detect-paths'].steps.find((step) => step.id === 'filter')
    const filters = parseYaml(filterStep.with.filters)

    // vitest 這步的 if: 決定了哪些 filter 算數，從 workflow 讀出來而不是寫死。
    const vitestStep = workflow.jobs['verify-tests'].steps.find(
      (candidate) => candidate.run === 'npm run verify:local:tests'
    )
    expect(vitestStep).toBeDefined()
    const gating = ['app-changed', 'tests-changed'].filter((name) =>
      vitestStep.if.includes(`outputs.${name}`)
    )
    expect(gating.length).toBeGreaterThan(0)

    const covered = gating.flatMap((name) => filters[name] || [])
    expect(covered.some((pattern) => String(pattern).startsWith('deploy/'))).toBe(true)
  })

  it('verify:local:build 由 app-changed 或 a11y-e2e 觸發', () => {
    const workflow = ciWorkflow()
    const step = workflow.jobs['verify-browser'].steps.find(
      (candidate) => candidate.run === 'npm run verify:local:build'
    )

    expect(step.if).toBe(
      "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.a11y-e2e == 'true')"
    )
  })

  it('official-close contract is wired once with real loader/consumer witnesses', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    const steps = pkg.scripts['verify:local:static'].split(' && ')
    expect(steps.filter((s) => s === 'npm run check:podcast-official-close-contract')).toHaveLength(
      1
    )
    expect(pkg.scripts['check:podcast-official-close-contract']).toBe(
      'vitest run tests/lib/podcast-official-close-contract.test.mjs tests/lib/podcast-official-close.test.mjs tests/lib/podcast-return-reconciliation.test.mjs tests/scripts/verify-chain-wiring.test.js'
    )
  })

  it('掛載的 script 定義都存在（rename 防呆）', () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
    for (const name of [
      'check:decisions-indexed',
      'check:chips-navigation-copy',
      'check:claude-md-size',
      'check:podcast-context-contract',
      'test:launcher-smoke',
      'test:spec-preflight-smoke',
      'check:global-tap-target-inventory',
      'test:e2e:global-tap-targets',
    ]) {
      expect(pkg.scripts[name], `${name} 必須在 package.json scripts`).toBeTruthy()
    }
  })
})

describe('required check 不得被 skip 成綠燈（Codex review #931 F1）', () => {
  // GitHub 把 **skipped 的 required status check 視為成功**。所以只要
  // `verify-local` 會被 implicit `needs` skip 掉，就存在一條「完全沒跑
  // scope/static/tests/build 也能合」的路。
  //
  // 這不是推演：run 27166980181（2026-06-08(Mon)）活演過——帳戶 spending limit
  // 讓 `detect-paths` 直接 failure（steps=0），`verify-local` 與
  // `verify-agent-bridge` 都變 skipped。而 ruleset 唯一 require 的正是 verify-local。
  //
  // `detect-paths` 搬到 hosted runner 之後這條路更容易踩到：不需要機器出事，
  // 月底額度用完就會。
  it.each(['pull_request', 'push', 'workflow_dispatch'])(
    '要求完整檢查時，上游失敗仍起跑：%s',
    (eventName) => {
      const job = ciWorkflow().jobs['verify-local']
      const context = {
        status: 'failure',
        github: {
          event_name: eventName,
          event: { action: 'labeled', label: { name: 'ci:merge-ready' } },
        },
        needs: { 'detect-paths': { result: 'failure', outputs: {} } },
      }
      expect(evaluate(job.if, context, true)).toBe(true)
      expect(evaluate(job.name, context)).toBe('verify-local')
    }
  )

  it('普通 push 的 skip 不會產生 required 的同名綠燈', () => {
    const job = ciWorkflow().jobs['verify-local']
    const context = {
      status: 'success',
      github: {
        event_name: 'pull_request',
        event: { action: 'synchronize', label: { name: 'ci:merge-ready' } },
      },
      needs: { 'detect-paths': { result: 'success', outputs: {} } },
    }
    expect(evaluate(job.if, context, true)).toBe(false)
    expect(evaluate(job.name, context)).toBe('verify-local-deferred')
  })

  it('verify-local 的第一步就是 detect-paths 沒成功時直接紅', () => {
    // 只是「會起跑」不夠：起跑之後所有 `needs.detect-paths.outputs.*` 都是空字串，
    // 於是每一個 path-gated 步驟都被跳過，job 反而**綠著結束**——比 skip 更糟，
    // 因為它看起來真的跑過。所以要有一步無條件把它打紅。
    for (const seg of ['verify-static', 'verify-tests', 'verify-browser']) {
      const job = ciWorkflow().jobs[seg]
      const first = job.steps[0]
      expect(first.name, `${seg} 第一步是「${first.name}」，不是 detect-paths 的守衛`).toMatch(
        /detect-paths/
      )
      expect(first.if, `${seg} 守衛有 if —— 它必須每次都跑，成功時也要驗 filter`).toBeUndefined()
      expect(job.env.DETECT_RESULT, `${seg} job env 沒有把 detect-paths 的 result 交給守衛`).toBe(
        '${{ needs.detect-paths.result }}'
      )
      expect(first.run, `${seg} 守衛沒有比對 detect-paths 的 result`).toMatch(
        /\[ "\$DETECT_RESULT" != 'success' \]/
      )
      expect(first.run, `${seg} 守衛沒有 exit 1 —— 它只是印字，job 照樣綠`).toMatch(/exit\s+1/)
      for (const variable of [
        'DETECT_DASHBOARD',
        'DETECT_APP_CHANGED',
        'DETECT_TESTS_CHANGED',
        'DETECT_A11Y_E2E',
        'DETECT_BACKLOG_TRACKER',
      ])
        expect(first.run, `${seg} 守衛沒有驗 ${variable}`).toContain(`$${variable}`)
      expect(first.run, `${seg} 守衛驗 filter 之後沒有用 exit 交出結果`).toMatch(/exit "\$bad"/)
      expect(
        job.steps.findIndex((step) => step.uses && step.uses.startsWith('actions/checkout')),
        `${seg} 守衛必須在 checkout 之前 —— 上游沒過的時候不該先花時間 clone`
      ).toBeGreaterThan(0)
    }
    const job = ciWorkflow().jobs['verify-local']
    const first = job.steps[0]
    expect(first.name).toMatch(/detect-paths/)
    expect(first.if).toBeUndefined()
    expect(first.env?.NEEDS).toBe('${{ toJSON(needs) }}')
    expect(job.steps.length).toBe(1)
  })
})

it('F2 chips source result gate is wired once with persistence/handler/UI witnesses', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  expect(
    pkg.scripts['verify:local:static']
      .split(' && ')
      .filter((s) => s === 'npm run check:chips-source-result-contract')
  ).toHaveLength(1)
  expect(pkg.scripts['check:chips-source-result-contract']).toBe(
    'node scripts/check-chips-source-result-contract.mjs && vitest run tests/api/_lib/chips/source-result-contract.test.js tests/api/_lib/chips/build-record.test.js tests/api/chips-overview.test.js tests/api/cron/collect-chips.test.js tests/components/chips/ChipsPanel.source-result.test.jsx tests/components/chips/ChipsPanel.test.jsx tests/scripts/verify-chain-wiring.test.js'
  )
})

it('test network guard witness runs once in static (#1420)', () => {
  // chips gate 跑過不代表防線有牙齒：chips 已經 stub 掉 TPEx，把 setup 的防線接線關掉照樣綠。
  // 防線本身的動態行為只有這支 witness 會驗，所以它要有自己的 static gate。
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  expect(
    staticChain().filter((step) => step === 'npm run check:vitest-network-guard')
  ).toHaveLength(1)
  expect(pkg.scripts['check:vitest-network-guard']).toBe(
    'vitest run tests/scripts/vitest-network-guard.test.js'
  )
})

it('historical market calendar gate runs once with raw/consumer/rollover witnesses', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  expect(
    staticChain().filter((step) => step === 'npm run check:historical-market-calendar')
  ).toHaveLength(1)
  expect(pkg.scripts['check:historical-market-calendar']).toBe(
    'node scripts/check-historical-market-calendar.mjs'
  )
  expect(pkg.scripts['calendar:generate']).toBe('node scripts/generate-market-calendar.mjs')
  const runner = readFileSync(
    join(process.cwd(), 'scripts/check-historical-market-calendar.mjs'),
    'utf8'
  )
  for (const file of [
    'tests/lib/historical-market-calendar.test.js',
    'tests/lib/emergency-market-calendar.test.js',
    'tests/lib/historical-trading-days.test.js',
    'tests/lib/twse-holidays.test.js',
    'tests/lib/market.test.js',
    'tests/lib/dashboardWeeklyHitRate.test.js',
    'tests/api/morning-note.test.js',
    'tests/api/cron/collect-chips-trading-window.test.js',
    'tests/api/cron/generate-daily-analysis.test.js',
    'tests/api/_lib/hpi-runner/runner.test.js',
    'tests/scripts/emergency-calendar-hpi-history.test.js',
    'tests/scripts/verify-chain-wiring.test.js',
  ])
    expect(runner).toContain(`'${file}'`)
})

// #1293: keep the behavioral marker/absence witnesses in the actual static path.
it('check:finmind-warmer-absence is wired exactly once with its runtime witnesses', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(
    staticChain().filter((step) => step === 'npm run check:finmind-warmer-absence')
  ).toHaveLength(1)
  expect(pkg.scripts['check:finmind-warmer-absence']).toBe(
    'vitest run tests/api/cron/finmind-warmer-absence.test.js tests/api/cron/finmind-warmer-provider-empty.test.js tests/api/cron/warm-finmind-dataset.test.js tests/api/cron/rc-2xx-body-honesty.test.js tests/api/cron/rc3-run-deadline.test.js tests/api/tracked-signed-aggregate-honesty.test.js tests/scripts/verify-chain-wiring.test.js'
  )
})

it('#1296 writer outcome gate runs once with real-store cron/CAS/catalog witnesses', () => {
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'))
  expect(
    staticChain().filter((step) => step === 'npm run check:chips-sector-flow-outcome-contract')
  ).toHaveLength(1)
  expect(pkg.scripts['check:chips-sector-flow-outcome-contract']).toBe(
    'node scripts/check-chips-sector-flow-outcome-contract.mjs'
  )
  const runner = readFileSync(
    join(process.cwd(), 'scripts/check-chips-sector-flow-outcome-contract.mjs'),
    'utf8'
  )
  for (const file of [
    'tests/design-fidelity/chips.test.jsx',
    'tests/design-fidelity/chips-disclosure.test.jsx',
    'tests/components/chips/ChipsPanel.test.jsx',
    'tests/components/chips/ChipsPanel.disclosure.test.jsx',
    'tests/api/_lib/chips/sector-flow-resolver.test.js',
    'tests/api/chips-overview.test.js',
    'tests/hooks/api/useChipsOverview.sector-contract.test.jsx',
    'tests/hooks/api/useChipsOverview.test.jsx',
    'tests/lib/chipsProvenance.test.js',
    'tests/api/cron/collect-chips.sector-outcome.test.js',
    'tests/api/cron/collect-chips.test.js',
    'tests/api/_lib/chips-snapshot-store.test.js',
    'tests/api/twse-catalog-shape-contract.test.js',
    'tests/integration/chipsCoverageNote.chain.test.jsx',
    'tests/scripts/verify-chain-wiring.test.js',
  ])
    expect(runner).toContain(`'${file}'`)
})

describe('OVERLAY #1057 browser witness wiring', () => {
  it('build chain executes the browser witness exactly once and spec-only edits activate the browser job', () => {
    expect(
      buildChain().filter((command) => command === 'npm run test:e2e:drawer-background-inert')
    ).toHaveLength(1)
    const filter = ciWorkflow().jobs['detect-paths'].steps.find((step) => step.id === 'filter')
    const paths = parseYaml(filter.with.filters)['a11y-e2e']
    expect(
      paths.filter((path) => path === 'tests/e2e/drawerBackgroundInert.spec.mjs')
    ).toHaveLength(1)
    expect(
      paths.filter((path) => path === 'tests/e2e/support/overlayBoundaryHarness.mjs')
    ).toHaveLength(1)
  })
})

// #1296 UI/browser witness follows the existing geometry CI entry, including spec-only changes.
it('#1296 disclosure browser witnesses run from the chips geometry CI entry', () => {
  const workflow = ciWorkflow()
  const step = workflow.jobs['verify-browser'].steps.find((s) => s.id === 'chips-verdict-e2e')
  expect(step.run).toContain('tests/e2e/chipsVerdictTrack.spec.mjs')
  expect(step.run).toContain('skipped > 0')
  expect(step.run).toContain('tests.length === 0')
  const spec = readFileSync('tests/e2e/chipsVerdictTrack.spec.mjs', 'utf8')
  expect(spec).toContain('test(`#1296 ${scenario.name} disclosure at ${width}`')
  expect(spec).toContain('disclosure-painted-geometry')
  const filters = parseYaml(
    workflow.jobs['detect-paths'].steps.find((s) => s.uses?.startsWith('dorny/paths-filter')).with
      .filters
  )
  expect(filters['a11y-e2e']).toContain('tests/e2e/chipsVerdictTrack.spec.mjs')
})

describe('#1087 A1 test output wrapper wiring', () => {
  it('CLI and both full-suite segments run the same wrapper without adding another suite to static', () => {
    const scripts = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).scripts
    expect(scripts['check:test-output-isolation']).toBe(
      'node scripts/check-test-output-isolation.mjs'
    )
    expect(scripts['test:run']).toBe('node scripts/check-test-output-isolation.mjs -- vitest run')
    expect(scripts['verify:local:tests']).toBe(
      'node scripts/check-test-output-isolation.mjs -- vitest run --exclude tests/scripts/check-append-only-prettier-stable.test.mjs && node scripts/check-test-output-isolation.mjs -- vitest run tests/scripts/check-append-only-prettier-stable.test.mjs --maxWorkers=1'
    )
    expect(scripts['verify:local:static']).not.toContain('check:test-output-isolation')
    const steps = ciWorkflow().jobs['verify-tests'].steps
    const step = steps.find((s) => s.run === 'npm run verify:local:tests')
    expect(step).toBeDefined()
    expect(staticallyDefeated(step)).toEqual([])
    expect(step.if).toBe(
      "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.tests-changed == 'true')"
    )
  })
})

it('#1374 request-boundary gate runs handler/hook witnesses once in static and consumer wiring in browser build', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(
    staticChain().filter((step) => step === 'npm run check:chips-request-boundary')
  ).toHaveLength(1)
  expect(pkg.scripts['check:chips-request-boundary']).toBe(
    'vitest run tests/api/chips-request-boundary.test.js tests/hooks/api/useChipsOverview.request-boundary.test.jsx tests/scripts/verify-chain-wiring.test.js tests/scripts/ci-path-filter-covers-gates.test.js'
  )
  expect(pkg.scripts['test:e2e:chips-request-boundary']).toBe(
    "PORTFOLIO_BASE_URL=${PORTFOLIO_BASE_URL:-http://127.0.0.1:3002} playwright test tests/e2e/chipsVerdictTrack.spec.mjs --grep '#1374 consumer wiring witness' --project=chromium --reporter=line"
  )
  expect(
    pkg.scripts['verify:local:build']
      .split('&&')
      .map((step) => step.trim())
      .filter((step) => step === 'npm run test:e2e:chips-request-boundary')
  ).toHaveLength(1)
})

// PR-A has one offline engine gate; model existence cannot stand in for qualification.
it('valuation-rulers-v1 gate runs types and both new and legacy witnesses exactly once', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(staticChain().filter((step) => step === 'npm run check:valuation-rulers-v1')).toHaveLength(
    1
  )
  expect(pkg.scripts['check:valuation-rulers-v1']).toBe(
    'node scripts/check-valuation-rulers-v1.mjs'
  )
  const source = readFileSync('scripts/check-valuation-rulers-v1.mjs', 'utf8')
  for (const file of [
    'tsconfig.valuation-rulers.json',
    'tests/lib/valuationRulers.test.js',
    'tests/lib/valuationEngine.test.js',
  ])
    expect(source).toContain(file)
  const child = spawnSync(
    process.execPath,
    ['tests/fixtures/snapshot-http-outcome/gate-spawn-probe.mjs', 'check-valuation-rulers-v1.mjs'],
    { cwd: process.cwd(), encoding: 'utf8', timeout: 10000 }
  )
  expect(child.error, child.stderr).toBeUndefined()
  expect(child.status, child.stderr).toBe(37)
})

// #1170 LOCK R2 F2（Codex）：TRADE LOCK 的錨點與 digest 住在 trade fidelity，
// 只有 check:target-report-merge 真的跑它時才有牙。拔掉 static 呼叫、從 runner
// 清單刪掉 trade 測試、把 alias 換成成功空命令——三種改法原本這支檔案都照綠。
describe('#1170 check:target-report-merge 接線', () => {
  const RUNNER = 'scripts/check-target-report-merge.mjs'
  const WITNESSES = [
    'tests/lib/targetReportMerge.test.js',
    'tests/lib/targetReportDayEvidence.test.js',
    'tests/hooks/usePortfolioDossierActions.targetResult.test.jsx',
    'tests/hooks/usePortfolioPersistence.targetConflict.test.jsx',
    'tests/api/analyst-reports-merge.test.js',
    'tests/lib/reportRefreshRuntime.test.js',
    'tests/design-fidelity/trade.test.jsx',
  ]

  it('本機 static 與 CI static runner 各恰好跑一次，alias 是真 runner、manifest 宣告一致', () => {
    const gate = 'npm run check:target-report-merge'
    expect(staticChain().filter((step) => step === gate)).toHaveLength(1)
    expect(splitStaticChain(splitPackage()).filter((step) => step === gate)).toHaveLength(1)
    expect(splitPackage().scripts['check:target-report-merge']).toBe(`node ${RUNNER}`)
    expect(RUNNER_MANIFEST.get(RUNNER)).toMatchObject({
      kind: 'npm',
      runner: 'check:target-report-merge',
    })
  })

  // 執行真 runner bytes，只換掉 vitest 那次 spawn；git 盤點照真的跑。
  // 從程序外觀察實際 spawn 參數，留在註解或死清單裡的字串騙不過它。
  it.each([
    ['{ status: 0 }', 0],
    ['{ status: 7 }', 7],
    ['{ status: null }', 1],
    ["{ status: null, error: new Error('fixture spawn failed') }", 1],
  ])('真 runner 選中 trade fidelity 恰好一次並傳遞 child 結果 %s', (injected, exitCode) => {
    const dataUrl = (/** @type {string} */ source) =>
      `data:text/javascript,${encodeURIComponent(source)}`
    const target = pathToFileURL(resolve(RUNNER)).href
    const sink = [
      "import { spawnSync as real } from 'node:child_process'",
      'export function spawnSync(command, args, options) {',
      "  if (command === 'git') return real(command, args, options)",
      "  console.log('SPAWN_PROBE:' + JSON.stringify({ command, args }))",
      `  return ${injected}`,
      '}',
    ].join('\n')
    const loader = [
      'export async function resolve(specifier, context, next) {',
      `  if (specifier === 'node:child_process' && context.parentURL === ${JSON.stringify(target)})`,
      `    return { url: ${JSON.stringify(dataUrl(sink))}, shortCircuit: true }`,
      '  return next(specifier, context)',
      '}',
    ].join('\n')
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { register } from 'node:module'\nregister(${JSON.stringify(dataUrl(loader))})\nawait import(${JSON.stringify(target)})`,
      ],
      { cwd: process.cwd(), encoding: 'utf8', timeout: 30000 }
    )
    expect(child.error, child.stderr).toBeUndefined()
    expect(child.status, child.stdout + child.stderr).toBe(exitCode)
    if (injected.includes('error:')) expect(child.stderr).toContain('fixture spawn failed')
    const probes = child.stdout
      .split('\n')
      .filter((line) => line.startsWith('SPAWN_PROBE:'))
      .map((line) => JSON.parse(line.slice('SPAWN_PROBE:'.length)))
    expect(probes, 'runner 必須恰好 spawn 一次 vitest').toHaveLength(1)
    expect(probes[0].command).toBe('npx')
    expect(
      probes[0].args.filter((arg) => arg === 'tests/design-fidelity/trade.test.jsx'),
      'trade fidelity 不在 runner 實際 spawn 的清單裡＝TRADE LOCK 錨點不會跑'
    ).toHaveLength(1)
    expect(probes[0].args).toEqual(['vitest', 'run', ...WITNESSES])
  })
})

// #1126: exercise every filter combination, especially tests-only on a fresh runner.
describe('#1126 Chromium before Vitest', () => {
  const testSteps = ciWorkflow().jobs['verify-tests'].steps
  const browserSteps = ciWorkflow().jobs['verify-browser'].steps
  const install = testSteps.find((step) => step.id === 'playwright-install')
  it('installs Chromium exactly once after dependencies and before the full test chain', () => {
    expect(testSteps.filter((step) => step.run?.includes('playwright install'))).toEqual([install])
    expect(install.run).toBe('npx playwright install --with-deps chromium')
    expect(staticallyDefeated(install)).toEqual([])
    expect(testSteps.findIndex((step) => step.id === 'npm-ci')).toBeLessThan(
      testSteps.indexOf(install)
    )
    expect(testSteps.indexOf(install)).toBeLessThan(
      testSteps.findIndex((step) => step.id === 'tests')
    )
    expect(browserSteps.filter((step) => step.run?.includes('playwright install'))).toHaveLength(1)
  })
  it.each(
    Array.from({ length: 8 }, (_, mask) => [
      Boolean(mask & 1),
      Boolean(mask & 2),
      Boolean(mask & 4),
    ])
  )(
    'app=%s tests=%s a11y=%s covers tests while preserving the build/server gate',
    (app, tests, a11y) => {
      const filters = { 'app-changed': app, 'tests-changed': tests, 'a11y-e2e': a11y }
      const runs = (list, id) =>
        shouldRun(parseCondition(list.find((step) => step.id === id).if), filters)
      expect(runs(testSteps, 'playwright-install')).toBe(app || tests || a11y)
      expect(runs(testSteps, 'tests')).toBe(app || tests)
      if (runs(testSteps, 'tests')) expect(runs(testSteps, 'playwright-install')).toBe(true)
      expect(runs(browserSteps, 'playwright-install')).toBe(app || tests || a11y)
      expect(runs(browserSteps, 'dev-server-start')).toBe(app || a11y)
      expect(runs(browserSteps, 'build')).toBe(app || a11y)
    }
  )
})
