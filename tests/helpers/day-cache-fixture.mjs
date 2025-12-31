// @ts-check
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { setTimeout as realSetTimeout, clearTimeout as realClearTimeout } from 'node:timers'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

// Vitest's timeout rejects the case without stopping its body. Own that entire
// lifetime (including handler/finally), not just the seed's filesystem promises.
export function installDayCacheFixture({
  it: registerTest,
  beforeEach,
  afterEach,
  setup = () => {},
  teardown = () => {},
  drainTimeoutMs = 5000,
  io = { mkdir, writeFile },
  onEvent = () => {},
}) {
  let current
  const wrap =
    (body) =>
    (...args) => {
      const fixture = current
      if (!fixture || fixture.failure) throw new Error('day-cache fixture is quarantined')
      if (fixture.lifetime) throw new Error('day-cache fixture requires sequential cases')
      const lifetime = Promise.resolve().then(() => body(...args))
      // Observe rejection immediately, but return the ORIGINAL promise to Vitest.
      fixture.lifetime = lifetime.then(
        () => {},
        (error) => {
          fixture.bodyError = error
        }
      )
      return lifetime
    }
  const trackedIt = (name, body, options) => registerTest(name, wrap(body), options)
  trackedIt.each = (cases) => (name, body, options) =>
    registerTest.each(cases)(name, wrap(body), options)

  beforeEach(async () => {
    // Do not change env/mocks/root after a failed drain, even if it later settles.
    if (current) throw current.failure || new Error('previous day-cache fixture still active')
    const root = path.join(os.tmpdir(), `finmind-test-${process.pid}-${randomUUID()}`)
    current = {
      root,
      originalCacheDir: process.env.FINMIND_CACHE_DIR,
      controller: new AbortController(),
      lifetime: null,
      bodyError: null,
      failure: null,
      closing: false,
    }
    process.env.FINMIND_CACHE_DIR = root
    onEvent('fixture-start', root)
    await setup()
  })

  afterEach(async () => {
    const fixture = current
    if (!fixture) return
    if (fixture.failure) throw fixture.failure
    // If the hook itself times out during rm, later hooks must not start a
    // second cleanup owner that could restore env over a subsequent case.
    if (fixture.closing) throw new Error('day-cache cleanup still in progress; root retained')
    fixture.closing = true
    fixture.controller.abort(new Error('day-cache fixture cancelled during cleanup'))
    onEvent('cleanup-start', fixture.root)
    let timer
    try {
      await Promise.race([
        fixture.lifetime || Promise.resolve(),
        new Promise((_, reject) => {
          timer = realSetTimeout(
            () =>
              reject(
                new Error(`day-cache body did not drain within ${drainTimeoutMs}ms; root retained`)
              ),
            drainTimeoutMs
          )
        }),
      ])
      // No ENOTEMPTY retry: after drain, any removal failure is evidence of an
      // unowned writer or filesystem error and must remain visible.
      await rm(fixture.root, { recursive: true, force: true })
    } catch (error) {
      fixture.failure = error
      onEvent('cleanup-failed', fixture.root)
      throw error
    } finally {
      if (timer) realClearTimeout(timer)
    }
    onEvent('afterEach-clean-done', fixture.root)
    if (fixture.originalCacheDir === undefined) delete process.env.FINMIND_CACHE_DIR
    else process.env.FINMIND_CACHE_DIR = fixture.originalCacheDir
    await teardown()
    current = undefined
    // Timeout cancellation is expected; unrelated late body errors are not.
    if (fixture.bodyError && fixture.bodyError !== fixture.controller.signal.reason) {
      throw fixture.bodyError
    }
  })

  return {
    it: trackedIt,
    get root() {
      return current.root
    },
    async seedDayCache(dataset, code, dateToRow) {
      const { root, controller } = current
      const signal = controller.signal
      for (const [date, row] of Object.entries(dateToRow)) {
        signal.throwIfAborted()
        const file = path.join(root, 'day', dataset, code, `${date}.json`)
        await io.mkdir(path.dirname(file), { recursive: true })
        signal.throwIfAborted()
        await io.writeFile(
          file,
          JSON.stringify({ ts: Date.now(), dataset, code, date, row }),
          'utf8'
        )
        signal.throwIfAborted()
      }
    },
  }
}
