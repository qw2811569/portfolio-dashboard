// @ts-check
import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { LAUNCHER_TESTS } from '../../scripts/test-launcher-smoke.mjs'

const runner = resolve('scripts/test-launcher-smoke.mjs')

/** @param {(test: string, index: number, root: string) => string} source */
function fixture(source) {
  const root = mkdtempSync(join(tmpdir(), 'launcher-runner-test-'))
  mkdirSync(join(root, 'scripts/lib'), { recursive: true })
  writeFileSync(join(root, 'scripts/lib/shared'), 'original')
  mkdirSync(join(root, 'config'))
  writeFileSync(join(root, 'config/deny-input.json'), 'synthetic deny input')
  writeFileSync(
    join(root, 'scripts/launcher-deny-read.py'),
    "SOURCES = ['scripts/lib/shared', 'config/deny-input.json']\n"
  )
  LAUNCHER_TESTS.forEach((test, index) =>
    writeFileSync(join(root, test), source(test, index, root))
  )
  return root
}

function run(root, entry = runner) {
  const logRoot = join(root, '.tmp/launcher-smoke')
  const previous = new Set(existsSync(logRoot) ? readdirSync(logRoot) : [])
  const child = spawnSync(process.execPath, [entry], {
    cwd: root,
    env: {
      ...process.env,
      HOME: join(root, 'parent-home'),
      TMPDIR: root,
      PATH: `${root}/parent-bin:${process.env.PATH}`,
      BASH_ENV: '/must-not-be-loaded',
      LAUNCHER_POISON: 'must-not-leak',
      RUNNER_TRACKING_ID: 'synthetic-tracking-id',
    },
    encoding: 'utf8',
    timeout: 15000,
  })
  expect(readdirSync(root).filter((name) => name.startsWith('launcher-smoke-'))).toEqual([])
  const runs = readdirSync(logRoot).filter((name) => !previous.has(name))
  expect(runs).toHaveLength(1)
  const report = JSON.parse(readFileSync(join(logRoot, runs[0], 'results.json'), 'utf8'))
  return { child, report }
}

describe('#1487 parallel launcher runner', () => {
  it('copies declared non-script inputs only into the disk witness sandbox', () => {
    const root = fixture((test) =>
      test === 'scripts/launch-preflight-disk.test.sh'
        ? 'set -eu\n[ "$(cat config/deny-input.json)" = \'synthetic deny input\' ]\n[ ! -e config/unrelated.json ]\necho DENY_INPUT_WITNESSED\n'
        : 'set -eu\n[ ! -e config ]\necho SCRIPTS_ONLY_WITNESSED\n'
    )
    writeFileSync(join(root, 'config/unrelated.json'), 'must not be copied')
    try {
      const { child, report } = run(root)
      expect(child.status, child.stdout + child.stderr).toBe(0)
      expect(readFileSync(report.results.at(-1).log, 'utf8')).toContain('DENY_INPUT_WITNESSED')
      expect(
        report.results
          .slice(0, -1)
          .every((row) => readFileSync(row.log, 'utf8').includes('SCRIPTS_ONLY_WITNESSED'))
      ).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each(['missing', 'symlink', 'parent-symlink', 'traversal', 'env-file', 'invalid-sources'])(
    'fails the disk witness closed for %s input without skipping other tests',
    (mode) => {
      const root = fixture(() => 'echo done\nexit 0\n')
      if (mode === 'missing' || mode === 'symlink') rmSync(join(root, 'config/deny-input.json'))
      if (mode === 'symlink')
        symlinkSync(join(root, 'scripts/lib/shared'), join(root, 'config/deny-input.json'))
      if (mode === 'parent-symlink') {
        rmSync(join(root, 'config'), { recursive: true })
        symlinkSync(join(root, 'scripts/lib'), join(root, 'config'))
      }
      if (['traversal', 'env-file', 'invalid-sources'].includes(mode))
        writeFileSync(
          join(root, 'scripts/launcher-deny-read.py'),
          `SOURCES = ${mode === 'invalid-sources' ? '[42]' : mode === 'traversal' ? "['../outside']" : "['config/.env.test']"}\n`
        )
      try {
        const { child, report } = run(root)
        expect(child.status, child.stdout + child.stderr).not.toBe(0)
        expect(report.results).toHaveLength(LAUNCHER_TESTS.length)
        expect(report.results.at(-1).exitCode).not.toBe(0)
        expect(readFileSync(report.results.at(-1).log, 'utf8')).toMatch(
          /ENOENT|symlink deny-read source|unsafe deny-read source|SOURCES must be/u
        )
        expect(report.results.slice(0, -1).every((row) => row.exitCode === 0)).toBe(true)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it('pipeline match assertions consume the full stream, including negative leak checks', () => {
    for (const test of LAUNCHER_TESTS)
      expect(readFileSync(test, 'utf8'), test).not.toMatch(
        /\|\s*(?:command\s+)?grep\s+-[A-Za-z]*q/u
      )
  })

  it('four real shells rendezvous, keep isolated files/env, retain every log, and wait for failures', () => {
    const root = fixture(
      (test, index, base) => `
set -eu
[ -z "\${LAUNCHER_POISON:-}" ]
[ -z "\${BASH_ENV:-}" ]
[ "$RUNNER_TRACKING_ID" = 'synthetic-tracking-id' ]
[ "$HOME" = "$PWD/home" ]
[ "$TMPDIR" = "$PWD/tmp" ]
[ "$PATH" = "$PWD/bin:/usr/bin:/bin" ]
[ ! -e scripts/.env.local ]
[ ! -e scripts/lib/.env ]
[ ! -e scripts/outside-link ]
printf '${index}' > scripts/lib/shared
mkdir -p .tmp/secrets
printf 'fake-key-${index}' > .tmp/secrets/GEMINI_API_KEY.txt
echo '${test}'
echo 'stderr-${index}' >&2
${
  index < 4
    ? `touch '${base}/ready-${index}'
for attempt in $(seq 1 100); do
  count=$(find '${base}' -maxdepth 1 -name 'ready-*' | wc -l)
  [ "$count" -eq 4 ] && break
  sleep 0.02
done
[ "$count" -eq 4 ]`
    : ''
}
[ "$(cat scripts/lib/shared)" = '${index}' ]
exit ${index === 1 ? 7 : index === 9 ? 9 : 0}
`
    )
    writeFileSync(join(root, 'scripts/.env.local'), 'synthetic fixture')
    writeFileSync(join(root, 'scripts/lib/.env'), 'synthetic fixture')
    symlinkSync(join(root, 'scripts/lib/shared'), join(root, 'scripts/outside-link'))
    try {
      const { child, report } = run(root)
      expect(child.status, child.stdout + child.stderr).toBe(7)
      expect(report.exitCode).toBe(7)
      expect(report.results.map((row) => row.test)).toEqual(LAUNCHER_TESTS)
      expect(report.results.map((row) => row.exitCode)).toEqual(
        LAUNCHER_TESTS.map((_, index) => (index === 1 ? 7 : index === 9 ? 9 : 0))
      )
      expect(new Set(report.results.map((row) => row.log)).size).toBe(13)
      report.results.forEach((row, index) => {
        expect(readFileSync(row.log, 'utf8')).toBe(`${row.test}\nstderr-${index}\n`)
        expect(row.wallSeconds).toBeGreaterThan(0)
      })
      expect(readFileSync(join(root, 'scripts/lib/shared'), 'utf8')).toBe('original')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a missing shell test fails and still runs the complete inventory', () => {
    const root = fixture(() => 'echo done\nexit 0\n')
    rmSync(join(root, LAUNCHER_TESTS[0]))
    try {
      const { child, report } = run(root)
      expect(child.status).not.toBe(0)
      expect(report.results).toHaveLength(13)
      expect(report.results[0].exitCode).toBe(127)
      expect(report.results.at(-1).exitCode).toBe(0)
      expect(child.stdout).toContain(
        '::group::launcher-smoke scripts/redact-secrets-stream.test.sh'
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each(['HOME', 'TMPDIR', 'PATH', 'env-filter'])(
    'rejects a real %s isolation mutation',
    (mutation) => {
      const root = fixture(
        () => `set -eu
[ "$HOME" = "$PWD/home" ]
[ "$TMPDIR" = "$PWD/tmp" ]
[ "$PATH" = "$PWD/bin:/usr/bin:/bin" ]
[ ! -e scripts/.env.local ]
`
      )
      writeFileSync(join(root, 'scripts/.env.local'), 'synthetic fixture')
      mkdirSync(join(root, 'parent-home'))
      let source = readFileSync(runner, 'utf8')
      const before =
        mutation === 'HOME'
          ? "HOME: join(work, 'home')"
          : mutation === 'TMPDIR'
            ? "TMPDIR: join(work, 'tmp')"
            : mutation === 'PATH'
              ? "PATH: `${join(work, 'bin')}:/usr/bin:/bin`"
              : "part.startsWith('.env')"
      const after = mutation === 'env-filter' ? 'false' : `${mutation}: process.env.${mutation}`
      expect(source.split(before)).toHaveLength(2)
      source = source.replace(before, after)
      const mutant = join(root, 'mutant.mjs')
      writeFileSync(mutant, source)
      try {
        const control = run(root)
        expect(control.child.status, control.child.stdout + control.child.stderr).toBe(0)
        const { child, report } = run(root, mutant)
        expect(child.status, child.stdout + child.stderr).not.toBe(0)
        expect(report.results).toHaveLength(13)
        expect(report.results.every((row) => row.exitCode !== 0)).toBe(true)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it('large failing logs survive a slow stdout reader and preserve the test exit code', async () => {
    const root = fixture((_test, index) =>
      index === 1
        ? `node -e 'process.stdout.write("x".repeat(300000)+"FAILURE-TAIL\\n")'\nexit 7\n`
        : 'exit 0\n'
    )
    const child = spawn(process.execPath, [runner], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    child.stdout.pause()
    const closed = new Promise((done) =>
      child.once('close', (code, signal) => done({ code, signal }))
    )
    try {
      await new Promise((done) => setTimeout(done, 300))
      child.stdout.on('data', (chunk) => {
        output += chunk
      })
      child.stdout.resume()
      expect(await closed).toEqual({ code: 7, signal: null })
      expect(output).toContain('FAILURE-TAIL')
      expect(output).toContain('::endgroup::')
      const logs = join(root, '.tmp/launcher-smoke')
      const report = JSON.parse(
        readFileSync(join(logs, readdirSync(logs)[0], 'results.json'), 'utf8')
      )
      expect(report.infrastructureErrors).toEqual([])
    } finally {
      child.kill('SIGKILL')
      await closed
      rmSync(root, { recursive: true, force: true })
    }
  })

  it.each(['SIGTERM', 'SIGINT'])(
    '%s dumps logs, stops stubborn process groups and removes sandboxes',
    async (signal) => {
      const root = fixture(
        (_test, index, base) => `trap '' TERM INT
node -e 'process.stdout.write("x".repeat(131072)+"active-marker-${index}\\n")'
pwd > '${base}/cwd-${index}'
echo $$ > '${base}/pid-${index}'
sleep 300 & echo $! > '${base}/desc-${index}'
touch '${base}/ready-${index}'
while :; do sleep 0.05; done
`
      )
      const child = spawn(process.execPath, [runner], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = ''
      child.stdout.on('data', (chunk) => {
        output += chunk
      })
      child.stderr.on('data', (chunk) => {
        output += chunk
      })
      const closed = new Promise((done) =>
        child.once('close', (code, signal) => done({ code, signal }))
      )
      try {
        const deadline = Date.now() + 5000
        const allReady = () =>
          [0, 1, 2, 3].every((index) => existsSync(join(root, `ready-${index}`)))
        while (!allReady() && Date.now() < deadline)
          await new Promise((done) => setTimeout(done, 20))
        expect(allReady(), output).toBe(true)
        child.kill(signal)
        expect(await closed).toEqual({ code: null, signal })
        for (let index = 0; index < 4; index++) {
          expect(output).toContain(`interrupted ${LAUNCHER_TESTS[index]}`)
          expect(output).toContain(`active-marker-${index}`)
          const pid = Number(readFileSync(join(root, `pid-${index}`), 'utf8'))
          expect(() => process.kill(pid, 0)).toThrow(/ESRCH/u)
          const descendant = Number(readFileSync(join(root, `desc-${index}`), 'utf8'))
          const descendantExists = () => {
            try {
              process.kill(descendant, 0)
              return true
            } catch (error) {
              if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ESRCH') throw error
              return false
            }
          }
          const reapedBy = Date.now() + 2000
          while (descendantExists() && Date.now() < reapedBy)
            await new Promise((done) => setTimeout(done, 20))
          expect(descendantExists(), `descendant ${descendant} survived`).toBe(false)
          const work = readFileSync(join(root, `cwd-${index}`), 'utf8').trim()
          expect(existsSync(work)).toBe(false)
          expect(existsSync(dirname(work))).toBe(false)
        }
        expect(existsSync(join(root, 'ready-4'))).toBe(false)
      } finally {
        child.kill('SIGKILL')
        await closed
        await new Promise((done) => setTimeout(done, 100))
        for (let index = 0; index < 4; index++) {
          const descendantFile = join(root, `desc-${index}`)
          if (existsSync(descendantFile)) {
            try {
              process.kill(Number(readFileSync(descendantFile, 'utf8')), 'SIGKILL')
            } catch {}
          }
          const pidFile = join(root, `pid-${index}`)
          if (existsSync(pidFile)) {
            try {
              process.kill(-Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
            } catch {
              // Pre-fix runners did not create process groups. Keep the negative
              // replay safe too, without signalling the test harness's group.
              try {
                process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL')
              } catch {}
            }
          }
          const cwd = join(root, `cwd-${index}`)
          if (existsSync(cwd)) {
            const work = readFileSync(cwd, 'utf8').trim()
            const sandbox = work.slice(0, work.lastIndexOf('/'))
            if (/\/launcher-smoke-[^/]+$/u.test(sandbox))
              rmSync(sandbox, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
          }
        }
        rmSync(root, { recursive: true, force: true })
      }
    }
  )

  it.each([false, true])(
    'real shell signal is failure=%s; successful siblings still finish',
    (signal) => {
      const root = fixture((_test, index) =>
        index === 2 && signal ? 'kill -TERM $$\n' : 'echo done\nexit 0\n'
      )
      try {
        const { child, report } = run(root)
        expect(child.status, child.stdout + child.stderr).toBe(signal ? 1 : 0)
        expect(report.results).toHaveLength(13)
        expect(report.results[2].signal).toBe(signal ? 'SIGTERM' : null)
        expect(report.results.at(-1).exitCode).toBe(0)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }
  )
})
