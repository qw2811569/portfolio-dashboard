#!/usr/bin/env node
// @ts-check
// PD-12 (#1852): the nightly schedule run has no PR base, push.before or source_base, so the
// raw-number / finite-flow ratchets stopped with BASE_REQUIRED. Resolve one immutable base for both:
// the first parent of the exact scheduled main commit. On main that parent is the main tip the
// commit landed on (the same pair a non-reused main push would compare). It is never the head
// itself and never a floating ref. Every other event, or any missing / moved / unrelated input,
// fails closed. An ordinary dispatch is not upgraded into a recovery or a schedule here.
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const SHA = /^[0-9a-f]{40}$/u
export const NIGHTLY_REF = 'refs/heads/main'

/** @param {string} code @param {string} message */
function refuse(code, message) {
  const error = new Error(`${code}: ${message}`)
  error.name = code
  throw error
}

/** @param {string} root @returns {(args: string[]) => string} */
export function gitRunner(root) {
  return (args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
}

/**
 * @param {{ env: NodeJS.ProcessEnv, git: (args: string[]) => string }} options
 * @returns {{ event: string, head: string, base: string }}
 */
export function resolveNightlyBase({ env, git }) {
  const event = String(env.GITHUB_EVENT_NAME || '')
  if (event !== 'schedule')
    refuse(
      'NIGHTLY_BASE_EVENT',
      `only the schedule event has a trusted nightly base (got "${event}")`
    )
  if (env.GITHUB_REF !== NIGHTLY_REF)
    refuse(
      'NIGHTLY_BASE_REF',
      `schedule must run on ${NIGHTLY_REF} (got "${env.GITHUB_REF || ''}")`
    )
  const head = String(env.GITHUB_SHA || '')
  if (!SHA.test(head)) refuse('NIGHTLY_BASE_HEAD', 'GITHUB_SHA is not a full commit id')
  let checkout
  try {
    checkout = git(['rev-parse', '--verify', 'HEAD^{commit}'])
  } catch {
    refuse('NIGHTLY_BASE_HEAD', 'checkout HEAD is not a commit')
  }
  if (checkout !== head)
    refuse('NIGHTLY_BASE_HEAD', `checkout ${checkout} is not GITHUB_SHA ${head}`)
  let parents
  try {
    parents = git(['rev-list', '--parents', '-n', '1', head]).split(/\s+/u)
  } catch {
    refuse('NIGHTLY_BASE_PARENT', 'cannot read the parents of the scheduled commit')
  }
  if (parents[0] !== head || parents.length < 2 || !SHA.test(parents[1]))
    refuse('NIGHTLY_BASE_PARENT', 'scheduled commit has no first parent (shallow or root checkout)')
  const base = parents[1]
  if (base === head) refuse('NIGHTLY_BASE_SELF', 'base equals head')
  try {
    if (git(['rev-parse', '--verify', `${base}^{commit}`]) !== base) throw new Error('mismatch')
    git(['merge-base', '--is-ancestor', base, head])
  } catch {
    refuse('NIGHTLY_BASE_ANCESTRY', `${base} is not a present ancestor of ${head}`)
  }
  return { event, head, base }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = resolveNightlyBase({ env: process.env, git: gitRunner(process.cwd()) })
    if (!process.env.GITHUB_OUTPUT) refuse('NIGHTLY_BASE_OUTPUT', 'GITHUB_OUTPUT is not set')
    appendFileSync(process.env.GITHUB_OUTPUT, `base=${result.base}\n`)
    console.log(
      `[ci-nightly-ratchet-base] event=${result.event} head=${result.head} base=${result.base} (first parent)`
    )
  } catch (error) {
    console.error(`[ci-nightly-ratchet-base] ${/** @type {Error} */ (error).message}`)
    process.exitCode = 1
  }
}
