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
// deploy/cd/pd-cd.mjs is added by CD-5b (deploy/cd/README.md §4); the
// registry keeps PD disabled until then.
const PENDING_SCRIPTS = new Set(['deploy/cd/pd-cd.mjs'])

/**
 * Check names of jobs in workflows that run on push to main. Job `if:`
 * conditions are not evaluated; the required checks were also confirmed on a
 * real main commit (deploy/cd/README.md §1).
 */
function mainPushJobNames() {
  const dir = path.join(repoRoot, '.github/workflows')
  const names = new Set()
  for (const file of fs.readdirSync(dir)) {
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
        if (!PENDING_SCRIPTS.has(script))
          expect(fs.existsSync(path.join(repoRoot, script))).toBe(true)
      }
    }
  })

  it('deploys the scripts it runs and gates the contract and release tooling', () => {
    for (const script of PENDING_SCRIPTS) expect(component.path_filters).toContain(script)
    for (const gate of [
      'deploy/cd.json',
      'deploy/cd/pd-cd.mjs',
      'config/launchd/**',
      'scripts/build-pd-release.mjs',
      'scripts/release/**',
    ]) {
      expect(contract.manual_gate_paths).toContain(gate)
    }
  })

  it('keeps the budget short enough to always find a start slot', () => {
    // cd-puller's hourly blackouts (:02–:08, :32–:38) leave 24-minute gaps and a
    // deploy starts only when the next window is more than budget_sec away. The
    // start slot (24 min - budget) must outlast the 15-minute launchd interval,
    // or some start offsets never deploy (deploy/cd/README.md §2).
    expect(24 * 60 - component.budget_sec).toBeGreaterThan(15 * 60)
  })
})
