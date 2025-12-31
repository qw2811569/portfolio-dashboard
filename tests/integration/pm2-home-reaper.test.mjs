// @ts-check
/**
 * The orphan reaper is what makes the PM2 replay's cleanup reachable from OUTSIDE a
 * cancelled run (鐵律 16, Codex R6 on #1114). Always runs (no PM2 needed — the kill is
 * injected): a home owned by a live process is kept; one owned by a process that
 * exited normally or was SIGKILLed mid-run is killed with its exact PM2_HOME and
 * removed; an unmarked fresh home is left alone, an unmarked stale one is reaped; a
 * failing kill KEEPS the root (the socket under it is the next run's only handle to
 * retry the kill). Identity is pid + exact `ps lstart` text — best-effort: a PID
 * reused within the same second cannot be told apart.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HOME_PREFIXES,
  OWNER_MARKER,
  UNMARKED_GRACE_MS,
  createOwnedPm2Home,
  isOwnerAlive,
  isPidAlive,
  processStartedAt,
  processStartedAtRaw,
  readOwner,
  reapOrphanPm2Homes,
} from './pm2-home-reaper.mjs'

const modulePath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pm2-home-reaper.mjs')
/** @type {string[]} */
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
function makeRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'reaper-root-'))
  roots.push(root)
  return root
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

describe('pm2 home reaper', () => {
  it('writes an owner marker and keeps a home whose owner is alive', () => {
    const root = makeRoot()
    const home = createOwnedPm2Home(root, HOME_PREFIXES[1])
    expect(readOwner(home)?.pid).toBe(process.pid)
    const killImpl = vi.fn()
    const result = reapOrphanPm2Homes(root, { killImpl })
    expect(result.kept).toEqual([home])
    expect(result.reaped).toEqual([])
    expect(killImpl).not.toHaveBeenCalled()
    expect(existsSync(home)).toBe(true)
  })

  it('kills and removes a home whose owner exited normally', () => {
    const root = makeRoot()
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
    expect(dead.status).toBe(0)
    expect(isPidAlive(dead.pid)).toBe(false)
    const home = createOwnedPm2Home(root, HOME_PREFIXES[0], { pid: dead.pid })
    const killImpl = vi.fn()
    const result = reapOrphanPm2Homes(root, { pm2Bin: '/pinned/pm2', killImpl })
    expect(killImpl).toHaveBeenCalledWith(home, '/pinned/pm2')
    expect(result.reaped).toEqual([{ home, ownerPid: dead.pid, killed: true }])
    expect(existsSync(home)).toBe(false)
  })

  it('hard-cancel witness: a run SIGKILLed after creating its home is reaped by the next run', async () => {
    const root = makeRoot()
    const script = `
      import { createOwnedPm2Home } from ${JSON.stringify(modulePath)}
      const home = createOwnedPm2Home(process.argv[1], ${JSON.stringify(HOME_PREFIXES[1])})
      process.stdout.write(home + '\\n')
      setInterval(() => {}, 1000)
    `
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, root], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let home = ''
    await new Promise((resolve) => {
      child.stdout.on('data', (chunk) => {
        home += String(chunk)
        if (home.includes('\n')) resolve(undefined)
      })
    })
    home = home.trim()
    expect(readOwner(home)?.pid).toBe(child.pid)
    // the run is still alive: nothing to reap
    const killImpl = vi.fn()
    expect(reapOrphanPm2Homes(root, { killImpl }).reaped).toEqual([])
    // hard cancel — no afterEach / finally will ever run in that process
    child.kill('SIGKILL')
    await new Promise((resolve) => child.once('exit', resolve))
    for (let i = 0; i < 50 && isPidAlive(child.pid); i += 1) await sleep(20)
    const result = reapOrphanPm2Homes(root, { pm2Bin: '/pinned/pm2', killImpl })
    expect(killImpl).toHaveBeenCalledWith(home, '/pinned/pm2')
    expect(result.reaped.map((r) => r.home)).toEqual([home])
    expect(existsSync(home)).toBe(false)
  }, 15_000)

  it('leaves an unmarked fresh home alone and reaps an unmarked stale one', () => {
    const root = makeRoot()
    const fresh = path.join(root, `${HOME_PREFIXES[1]}fresh`)
    const stale = path.join(root, `${HOME_PREFIXES[1]}stale`)
    mkdirSync(fresh)
    mkdirSync(stale)
    const old = (Date.now() - UNMARKED_GRACE_MS - 60_000) / 1000
    utimesSync(stale, old, old)
    const killImpl = vi.fn()
    const result = reapOrphanPm2Homes(root, { killImpl })
    expect(result.kept).toEqual([fresh])
    expect(result.reaped).toEqual([{ home: stale, ownerPid: null, killed: true }])
    expect(existsSync(fresh)).toBe(true)
    expect(existsSync(stale)).toBe(false)
  })

  it('KEEPS the home when the kill fails (retry authority for the next run), and ignores unrelated directories', () => {
    // Codex R8: a failed kill (missing / wrong binary, timeout) may leave a LIVE daemon;
    // deleting the home would unlink the only socket the next run can address it by.
    const root = makeRoot()
    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
    const home = createOwnedPm2Home(root, HOME_PREFIXES[0], { pid: dead.pid })
    const unrelated = path.join(root, 'something-else')
    mkdirSync(unrelated)
    const killImpl = vi.fn(() => {
      throw new Error('pm2 binary missing')
    })
    const result = reapOrphanPm2Homes(root, { pm2Bin: '/nonexistent/pm2', killImpl })
    expect(result.reaped).toEqual([])
    expect(result.killFailed).toEqual([{ home, ownerPid: dead.pid, error: 'pm2 binary missing' }])
    expect(existsSync(home)).toBe(true)
    expect(existsSync(path.join(home, OWNER_MARKER))).toBe(true)
    expect(existsSync(unrelated)).toBe(true)
    // the next run, with a working binary, finishes the job
    const ok = vi.fn()
    const again = reapOrphanPm2Homes(root, { killImpl: ok })
    expect(ok).toHaveBeenCalledWith(home, 'pm2')
    expect(again.reaped).toEqual([{ home, ownerPid: dead.pid, killed: true }])
    expect(existsSync(home)).toBe(false)
  })

  it('a missing root returns the same shape as an empty one (Codex R10: callers read killFailed unconditionally)', () => {
    expect(reapOrphanPm2Homes(path.join(os.tmpdir(), 'jcv-no-such-root-' + process.pid))).toEqual({
      reaped: [],
      kept: [],
      killFailed: [],
    })
    expect(reapOrphanPm2Homes(makeRoot())).toEqual({ reaped: [], kept: [], killFailed: [] })
  })

  it('a reused PID is not the owner: the marker binds pid + EXACT start time (Codex R8 / R10)', () => {
    const mine = processStartedAt(process.pid)
    const mineRaw = processStartedAtRaw(process.pid)
    expect(mine).toEqual(expect.any(Number))
    expect(mineRaw).toEqual(expect.any(String))
    expect(isOwnerAlive({ pid: process.pid, startedAt: mine, startedAtRaw: mineRaw })).toBe(true)
    expect(isOwnerAlive({ pid: process.pid, startedAt: mine })).toBe(true)
    // same PID, a process that started a minute earlier → the PID was reused
    expect(isOwnerAlive({ pid: process.pid, startedAt: mine - 60_000 })).toBe(false)
    // Codex R10: one second earlier is ALSO a different process — no ±2 s tolerance
    expect(isOwnerAlive({ pid: process.pid, startedAt: mine - 1000 })).toBe(false)
    expect(isOwnerAlive({ pid: process.pid, startedAt: mine + 1000 })).toBe(false)
    // the raw text wins over the number when both are present
    expect(isOwnerAlive({ pid: process.pid, startedAt: mine, startedAtRaw: `${mineRaw} ` })).toBe(
      false
    )
    // no start time recorded (older marker) → PID liveness alone decides
    expect(isOwnerAlive({ pid: process.pid, startedAt: null })).toBe(true)
    // `ps` cannot answer → PID liveness alone decides (documented best-effort limit)
    expect(
      isOwnerAlive(
        { pid: process.pid, startedAt: mine - 1000, startedAtRaw: mineRaw },
        { startedAt: () => null, startedAtRaw: () => null }
      )
    ).toBe(true)
    const root = makeRoot()
    // a marker written by a process that had this PID a minute earlier: both the epoch
    // and the raw `lstart` text differ from the process now behind the PID
    const reused = createOwnedPm2Home(root, HOME_PREFIXES[1], {
      pid: process.pid,
      startedAt: mine - 60_000,
      startedAtRaw: 'Mon Jan  1 00:00:00 2001',
    })
    expect(readOwner(reused)).toMatchObject({
      pid: process.pid,
      startedAt: mine - 60_000,
      startedAtRaw: 'Mon Jan  1 00:00:00 2001',
    })
    // a marker this process wrote for itself carries its own raw text and is alive
    const own = createOwnedPm2Home(root, HOME_PREFIXES[1])
    expect(readOwner(own)).toMatchObject({ pid: process.pid, startedAtRaw: mineRaw })
    expect(isOwnerAlive(readOwner(own))).toBe(true)
    const killImpl = vi.fn()
    const result = reapOrphanPm2Homes(root, { killImpl })
    expect(result.reaped.map((r) => r.home)).toEqual([reused])
    expect(result.kept).toEqual([own])
    expect(killImpl).toHaveBeenCalledWith(reused, 'pm2')
  })
})
