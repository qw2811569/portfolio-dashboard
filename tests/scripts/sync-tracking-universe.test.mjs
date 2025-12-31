// @ts-check
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile, mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '../..')
const SYNC_SCRIPT = path.join(ROOT, 'scripts/sync-tracking-universe.mjs')

function runSync(args, { cwd, env } = {}) {
  try {
    return {
      ok: true,
      out: execFileSync('node', [SYNC_SCRIPT, ...args], {
        cwd: cwd || ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(env || {}) },
      }),
      err: '',
    }
  } catch (error) {
    return {
      ok: false,
      out: error.stdout?.toString() || '',
      err: error.stderr?.toString() || error.message,
    }
  }
}

async function makeWorkspaceFixture(markdown) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sync-universe-test-'))
  await mkdir(path.join(dir, 'docs/podcast'), { recursive: true })
  await mkdir(path.join(dir, 'api/_lib'), { recursive: true })
  await mkdir(path.join(dir, 'scripts'), { recursive: true })
  await mkdir(path.join(dir, 'node_modules/yaml/dist'), { recursive: true })
  await writeFile(path.join(dir, 'docs/podcast/tracking-universe.md'), markdown, 'utf8')
  return dir
}

describe('sync-tracking-universe.mjs (dry-run / parse paths)', () => {
  it('--dry-run parses every active row of real universe.md (count derived)', async () => {
    const r = runSync(['--dry-run'])
    expect(r.ok).toBe(true)
    const result = JSON.parse(r.out)
    expect(result.mode).toBe('dry-run')
    // Derived, not hardcoded: count the active table's data rows straight from the
    // markdown so a roster add/remove doesn't turn this red for the wrong reason.
    const universeRaw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const activeRowCount = universeRaw
      .split('\n')
      .filter((l) => /^\|\s*\d+\s*\|\s*\d{4,5}\s*\|/.test(l)).length
    expect(activeRowCount).toBeGreaterThan(0)
    expect(result.stocks_count).toBe(activeRowCount)
    expect(result.universe_version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d{3}$/)
    // First entry must be 3037 欣興 per the canonical table order.
    expect(result.stocks[0]).toBe('3037 欣興 [主攻]')
  })

  it('computes deterministic content_hash from real universe.md', () => {
    const r1 = JSON.parse(runSync(['--dry-run']).out)
    const r2 = JSON.parse(runSync(['--dry-run']).out)
    expect(r1.content_hash).toBe(r2.content_hash)
    expect(r1.content_hash).toMatch(/^[0-9a-f]{64}$/)
  })
})

const FRONTMATTER = `---
universe_schema_version: 1
universe_version: 2026-09-10.001
last_updated: 2026-09-10T08:00:00+08:00
authoritative: true
content_hash: pending
portfolio_id: podcast-h2-tracking
---
`
const HEADER = `| #   | 代碼 | 名稱 | 來源 | 主導 label | 估值法 | status | event_horizon | 警戒 / 下車訊號 | 加入日 |
| --- | ---- | ---- | ---- | ---------- | ------ | ------ | ------------- | --------------- | ------ |
`
const row = (name) => `| 1 | 3037 | ${name} | 創意圖卡 | 聰明錢 | P/S | 主攻 | n/a | 法說 miss | 2026-05-23 |\n`

describe('sync-tracking-universe.mjs (failure modes, fed through --universe so the REAL roster is never the subject)', () => {
  it('rejects markdown without frontmatter (the fixture, not the real file, is what fails)', async () => {
    const dir = await makeWorkspaceFixture('# no frontmatter\n\n| body |\n')
    const r = runSync(['--dry-run', '--universe', path.join(dir, 'docs/podcast/tracking-universe.md')])
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    expect(r.ok).toBe(false)
    expect(r.err).toContain('markdown missing frontmatter block')
  })

  it('Codex R20 (#1125): `--universe` is a dry-run seam only — without --dry-run, without a value, or given twice it is refused before anything is read', async () => {
    const dir = await makeWorkspaceFixture(FRONTMATTER + '\n' + HEADER + row('欣興'))
    const file = path.join(dir, 'docs/podcast/tracking-universe.md')
    const noDryRun = runSync(['--universe', file])
    expect(noDryRun.ok).toBe(false)
    expect(noDryRun.err).toContain('--universe is a read-only seam: pass --dry-run or --verify')
    const forced = runSync(['--universe', file, '--force'])
    expect(forced.ok).toBe(false)
    expect(forced.err).toContain('--universe is a read-only seam')
    const noValue = runSync(['--dry-run', '--universe'])
    expect(noValue.ok).toBe(false)
    expect(noValue.err).toContain('--universe requires a path')
    const flagAsValue = runSync(['--dry-run', '--universe', '--force'])
    expect(flagAsValue.ok).toBe(false)
    expect(flagAsValue.err).toContain('--universe requires a path')
    // Codex R22: verify is read-only, so it is the other mode the seam accepts — but it is
    // exclusive with the writing / dry-run switches
    for (const combo of [['--verify', '--update-hash'], ['--verify', '--dry-run'], ['--verify', '--force']]) {
      const r = runSync([...combo, '--universe', file])
      expect(r.ok, combo.join(' ')).toBe(false)
      expect(r.err, combo.join(' ')).toContain('--verify is read-only and exclusive')
    }
    const twice = runSync(['--dry-run', '--universe', file, '--universe', file])
    expect(twice.ok).toBe(false)
    expect(twice.err).toContain('--universe given twice')
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })

  it('Codex R22 (#1125): `--verify --universe <fixture>` reads the fixture and an ISOLATED local store, writes nothing, reports mode=verify', async () => {
    const dir = await makeWorkspaceFixture(FRONTMATTER + '\n' + HEADER + row('欣興'))
    const file = path.join(dir, 'docs/podcast/tracking-universe.md')
    const before = await readFile(file, 'utf8')
    const storeDir = path.join(dir, 'store')
    await mkdir(storeDir, { recursive: true })
    const r = runSync(['--verify', '--universe', file], {
      env: { STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS: 'local', STORAGE_LOCAL_DATA_DIR: storeDir },
    })
    // an empty store: verify reports drift (exit 1) but never writes it or the fixture
    expect(r.out).toContain('"mode": "verify"')
    expect(await readFile(file, 'utf8')).toBe(before)
    const { readdir } = await import('node:fs/promises')
    expect(await readdir(storeDir)).toEqual([])
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  })

  it('Codex R18 (#1125): a blank-name row is refused before any write — the strict reader would call the blob malformed on the next close; the same row with a name parses', async () => {
    const bad = await makeWorkspaceFixture(FRONTMATTER + '\n' + HEADER + row(''))
    const r = runSync(['--dry-run', '--universe', path.join(bad, 'docs/podcast/tracking-universe.md')])
    await rm(bad, { recursive: true, force: true }).catch(() => {})
    expect(r.ok).toBe(false)
    expect(r.err).toContain('blank name for 3037')
    const good = await makeWorkspaceFixture(FRONTMATTER + '\n' + HEADER + row('欣興'))
    const ok = runSync(['--dry-run', '--universe', path.join(good, 'docs/podcast/tracking-universe.md')])
    await rm(good, { recursive: true, force: true }).catch(() => {})
    expect(ok.ok).toBe(true)
    expect(JSON.parse(ok.out)).toMatchObject({ mode: 'dry-run', stocks_count: 1, stocks: ['3037 欣興 [主攻]'] })
  })
})

// Copy the CLI into a disposable root. The store module invokes the REAL reader
// with an injected parser; the writing boundary records attempts in this root.
async function makeCorruptCliFixture(body, { bare = false } = {}) {
  const { copyFile, symlink } = await import('node:fs/promises')
  const dir = await makeWorkspaceFixture(FRONTMATTER + '\n' + HEADER + row('欣興'))
  await copyFile(SYNC_SCRIPT, path.join(dir, 'scripts/sync-tracking-universe.mjs'))
  await rm(path.join(dir, 'node_modules'), { recursive: true, force: true })
  await symlink(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
  await writeFile(path.join(dir, 'package.json'), '{"type":"module"}')
  await writeFile(
    path.join(dir, 'api/_lib/tracked-stocks-grammar.js'),
    `export * from ${JSON.stringify(path.join(ROOT, 'api/_lib/tracked-stocks-grammar.js'))};`
  )
  const realStore = path.join(ROOT, 'api/_lib/tracked-stocks-store.js')
  await writeFile(
    path.join(dir, 'api/_lib/tracked-stocks-store.js'),
    `
    import {readTrackedStocks as realRead} from ${JSON.stringify(realStore)};
    import {appendFileSync} from 'node:fs';
    export async function readTrackedStocks(id) {
      ${
        bare
          ? "return JSON.parse('Not Found');"
          : `return realRead(id, {storagePolicyOverride:{primary:'gcs',shadowRead:false,shadowWrite:false}, gcsBackend:{read:async()=> {
        ${body === undefined ? 'return null;' : `return {payload:JSON.parse(${JSON.stringify(body)}),versionToken:'7'};`}
      }}});`
      }
    }
    export async function writeTrackedStocksIfVersion() {
      appendFileSync(${JSON.stringify(path.join(dir, 'writes'))}, 'write\\n');
      return {versionToken:'8'};
    }
  `
  )
  return dir
}

describe('A tracked-sync-cli-corruption', () => {
  it.each([
    ['bare Not Found pre-fix SyntaxError', 'Not Found', true],
    ['typed Not Found from real reader', 'Not Found', false],
    ['stored JSON null from real reader', 'null', false],
  ])('%s aborts before store/hash/roster writes', async (_label, body, bare) => {
    const dir = await makeCorruptCliFixture(body, { bare })
    try {
      const file = path.join(dir, 'docs/podcast/tracking-universe.md')
      const before = await readFile(file, 'utf8')
      let result
      try {
        result = {
          ok: true,
          exitCode: 0,
          out: execFileSync(
            process.execPath,
            [path.join(dir, 'scripts/sync-tracking-universe.mjs'), '--update-hash'],
            {
              encoding: 'utf8',
              env: { ...process.env, PODCAST_SKIP_DOTENV: '1' },
              stdio: ['ignore', 'pipe', 'pipe'],
            }
          ),
          err: '',
        }
      } catch (error) {
        result = { ok: false, exitCode: error.status, out: String(error.stdout), err: String(error.stderr) }
      }
      expect(result.ok).toBe(false)
      expect(result.exitCode).toBe(1)
      expect(result.out).not.toContain('"mode": "write"')
      expect(result.err).toContain(bare ? 'Not Found' : 'remote body is corrupt')
      const lastStderrLine = result.err.trimEnd().split('\n').at(-1)
      expect(JSON.parse(lastStderrLine)).toMatchObject({
        error: expect.stringContaining(bare ? 'Not Found' : 'remote body is corrupt'),
        code: bare ? null : 'REMOTE_CORRUPT',
      })
      expect(result.err).toMatch(/^\s+at\s/m)
      expect(await readFile(file, 'utf8')).toBe(before)
      await expect(readFile(path.join(dir, 'writes'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('clean null alone permits bootstrap and deferred hash publication', async () => {
    const dir = await makeCorruptCliFixture(undefined)
    try {
      const out = execFileSync(
        process.execPath,
        [path.join(dir, 'scripts/sync-tracking-universe.mjs'), '--update-hash'],
        {
          encoding: 'utf8',
          env: { ...process.env, PODCAST_SKIP_DOTENV: '1' },
        }
      )
      expect(out).toContain('"mode": "write"')
      expect(await readFile(path.join(dir, 'writes'), 'utf8')).toBe('write\n')
      expect(
        await readFile(path.join(dir, 'docs/podcast/tracking-universe.md'), 'utf8')
      ).not.toContain('content_hash: pending')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
