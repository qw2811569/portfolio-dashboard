// @ts-check

// CD-5: keep deploy/cd.json in step with the repo it deploys. The full
// jcv.cd-contract/v1 schema check lives in jcv-ops (validate_contract.py);
// this test catches drift on the PD side: CI check names, build-pd-release
// flags, and paths the contract points at.

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'
import YAML from 'yaml'

import { parseArgs } from '../../scripts/build-pd-release.mjs'
import { parseArgs as parsePdCdArgs } from '../../deploy/cd/pd-cd.mjs'
import { schedule } from '../../scripts/cron/schedule.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const contract = JSON.parse(fs.readFileSync(path.join(repoRoot, 'deploy/cd.json'), 'utf8'))
const [component] = contract.components
const NODE = '/Volumes/JCV-Projects/runtime/_toolchains/node-v24.13.1/bin/node'
const SHA = 'a'.repeat(40)
const PLACEHOLDERS = {
  sha: SHA,
  prev_sha: 'b'.repeat(40),
  release_dir: `/rt/releases/${SHA}`,
  prev_release_dir: `/rt/releases/${'b'.repeat(40)}`,
  runtime_root: '/rt',
  source_dir: '/src',
  current_link: '/rt/current',
}
const render = (/** @type {string[]} */ argv) =>
  argv.map((arg) => arg.replace(/\{(\w+)\}/g, (_, key) => PLACEHOLDERS[key] ?? `{${key}}`))
// deploy/cd/pd-cd.mjs is packaged into every release and checked directly on disk.
const DEPLOYED_CD_SCRIPT = 'deploy/cd/pd-cd.mjs'

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
const WEEK = 7 * 1440
const minuteOfDay = (/** @type {string} */ time) => {
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute
}
const minuteOfWeek = (/** @type {string} */ day, /** @type {string} */ time) =>
  DAYS.indexOf(day) * 1440 + minuteOfDay(time)
/**
 * Minutes from `minute` to the next blackout window, 0 when inside one. Same rule as
 * cd-puller's evaluate_blackout: end <= start means the window ends on the next day.
 */
const minutesToWindow = (/** @type {number} */ minute) =>
  Math.min(
    ...contract.blackout_windows.flatMap((/** @type {any} */ win) => {
      const start = minuteOfDay(win.start)
      const length = (minuteOfDay(win.end) - start + 1440) % 1440
      return win.weekdays.map((/** @type {string} */ day) => {
        const since = (minute - DAYS.indexOf(day) * 1440 - start + 2 * WEEK) % WEEK
        return since < length ? 0 : WEEK - since
      })
    })
  )
const inWindow = (/** @type {number} */ minute) => minutesToWindow(minute) === 0

/**
 * Check names of jobs in workflows that run on push to main. Job `if:`
 * conditions are not evaluated; the required checks were also confirmed on a
 * real main commit (deploy/cd/README.md §1).
 */
function mainPushJobNames() {
  const dir = path.join(repoRoot, '.github/workflows')
  const names = new Set()
  for (const file of fs.readdirSync(dir)) {
    if (!/\.ya?ml$/i.test(file)) continue
    const workflow = YAML.parse(fs.readFileSync(path.join(dir, file), 'utf8'))
    const branches = workflow?.on?.push?.branches
    if (!(Array.isArray(branches) ? branches : [branches]).includes('main')) continue
    for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
      const name = typeof job?.name === 'string' ? job.name : id
      // An expression name such as `${{ (<push condition>) && 'verify-local' || '…-deferred' }}`
      // resolves to the literal after the first `) &&` on a push event.
      const pushName = name.includes('${{') ? name.match(/\)\s*&&\s*'([^']+)'/)?.[1] : name
      if (pushName) names.add(pushName)
    }
  }
  return names
}

describe('deploy/cd.json', () => {
  it('targets this repo on main with one pd-web component', () => {
    expect(contract.schema).toBe('jcv.cd-contract/v1')
    expect(contract.repo).toBe('qw2811569/portfolio-dashboard')
    expect(contract.release_branch).toBe('main')
    expect(contract.components.map((c) => c.id)).toEqual(['pd-web'])
    expect(component.runtime_root).toBe('/Volumes/JCV-Projects/runtime/portfolio-dashboard')
  })

  it('requires only checks that a push to main actually produces', () => {
    expect(Array.isArray(contract.required_checks)).toBe(true)
    expect(contract.required_checks.length).toBeGreaterThan(0)
    const jobs = mainPushJobNames()
    for (const check of contract.required_checks) expect(jobs).toContain(check)
  })

  it('builds with build-pd-release flags it accepts, with the private overlay on', () => {
    const builds = component.prepare_release
      .map(render)
      .filter((argv) => argv[1] === '/src/scripts/build-pd-release.mjs')
    expect(builds.length).toBeGreaterThan(0)
    for (const argv of builds) {
      const opts = parseArgs(argv.slice(2))
      expect(opts.noPrivateOverlay).toBe(false)
      expect(opts.allowNoOverlay).toBe(false)
      expect(opts.allowDirty).toBe(false)
    }
    const build = parseArgs(builds[0].slice(2))
    expect(build).toMatchObject({ source: '/src', outRoot: '/rt/releases', sha: SHA })
    expect(path.join(build.outRoot ?? '', build.sha ?? '')).toBe(PLACEHOLDERS.release_dir)
    expect(builds.at(-1)?.slice(2)).toEqual(['--verify', PLACEHOLDERS.release_dir])
  })

  it('runs every phase with the pinned node toolchain and repo scripts that exist', () => {
    const phases = ['preflight', 'prepare_release', 'activate', 'healthcheck', 'rollback']
    for (const phase of phases) {
      for (const argv of component[phase]) {
        expect(argv[0].startsWith(path.dirname(NODE) + '/')).toBe(true)
        if (argv[0] !== NODE) continue
        const script = argv[1].replace(
          /^\{(source_dir|release_dir|current_link|prev_release_dir)\}\//,
          ''
        )
        expect(script).not.toBe(argv[1])
        expect(fs.existsSync(path.join(repoRoot, script))).toBe(true)
      }
    }
  })

  it('invokes deploy/cd/pd-cd.mjs with valid subcommands and flags across phases', () => {
    for (const [phase, expectedCommand] of [
      ['preflight', 'preflight'],
      ['activate', 'activate'],
      ['healthcheck', 'healthcheck'],
      ['rollback', 'activate'],
    ]) {
      const calls = component[phase]
        .map(render)
        .filter((argv) => argv[1].endsWith('/deploy/cd/pd-cd.mjs'))
      expect(calls.length).toBe(1)
      const parsed = parsePdCdArgs(calls[0].slice(2))
      expect(parsed.command).toBe(expectedCommand)
      if (expectedCommand === 'preflight') {
        expect(parsed).toMatchObject({
          runtimeRoot: PLACEHOLDERS.runtime_root,
          currentLink: PLACEHOLDERS.current_link,
          prevSha: PLACEHOLDERS.prev_sha,
        })
      } else if (expectedCommand === 'activate') {
        const expectedTarget =
          phase === 'rollback' ? PLACEHOLDERS.prev_release_dir : PLACEHOLDERS.release_dir
        expect(parsed).toMatchObject({
          target: expectedTarget,
          link: PLACEHOLDERS.current_link,
        })
      } else if (expectedCommand === 'healthcheck') {
        expect(parsed).toMatchObject({
          release: PLACEHOLDERS.release_dir,
          sha: SHA,
          link: PLACEHOLDERS.current_link,
        })
      }
    }
  })

  it('deploys the scripts it runs and stops only for changes a person must act on', () => {
    expect(component.path_filters).toContain(DEPLOYED_CD_SCRIPT)
    // Every extra entry holds back a whole deploy, so the list is exact (deploy/cd/README.md §1).
    expect([...contract.manual_gate_paths].sort()).toEqual([
      'config/launchd/**',
      'deploy/cd.json',
      'deploy/cd/manual/**',
      'deploy/cd/pd-cd.mjs',
      'scripts/cron/schedule.mjs',
    ])
    for (const file of ['deploy/cd.json', 'deploy/cd/pd-cd.mjs', 'scripts/cron/schedule.mjs'])
      expect(fs.existsSync(path.join(repoRoot, file))).toBe(true)
  })

  it('blocks only market hours and the evening chain, for as long as a slow disk needs', () => {
    expect(
      contract.blackout_windows.map(({ reason, ...win }) => {
        expect(reason).toBeTruthy()
        return win
      })
    ).toEqual([
      { kind: 'weekly', weekdays: DAYS.slice(0, 5), start: '08:15', end: '13:45' },
      { kind: 'weekly', weekdays: DAYS, start: '21:55', end: '00:20' },
    ])
    expect(component.budget_sec).toBe(1200)
    expect(component.keep_releases).toBe(10)
  })

  it('reads a window that crosses midnight the way cd-puller does', () => {
    for (const [day, time] of [
      ['mon', '08:15'],
      ['fri', '13:44'],
      ['wed', '21:55'],
      ['sun', '00:19'],
      ['mon', '00:10'],
    ])
      expect(inWindow(minuteOfWeek(day, time)), `${day} ${time}`).toBe(true)
    for (const [day, time] of [
      ['mon', '13:45'],
      ['tue', '16:10'],
      ['wed', '21:54'],
      ['sat', '10:00'],
      ['mon', '00:20'],
    ])
      expect(inWindow(minuteOfWeek(day, time)), `${day} ${time}`).toBe(false)
  })

  it('covers every evening job in the schedule', () => {
    // The chain reads its own output, so a swap between two of its jobs would mix versions.
    const chain = schedule.filter(({ time }) => time >= '22:00')
    expect(chain.map(({ job }) => job)).toContain('holdings-price-index')
    for (const { job, time, limitMinutes } of chain)
      for (const minute of [0, limitMinutes])
        expect(inWindow(minuteOfWeek('thu', time) + minute), `${job} +${minute}`).toBe(true)
  })

  it('leaves a start slot of at least one hour every day', () => {
    // A deploy starts only when the next window is more than budget_sec away.
    for (const day of DAYS) {
      let run = 0
      let longest = 0
      for (let m = 0; m < 1440; m += 1) {
        const free = minutesToWindow(minuteOfWeek(day, '00:00') + m) * 60 > component.budget_sec
        run = free ? run + 1 : 0
        longest = Math.max(longest, run)
      }
      expect(longest, day).toBeGreaterThanOrEqual(60)
    }
  })
})
