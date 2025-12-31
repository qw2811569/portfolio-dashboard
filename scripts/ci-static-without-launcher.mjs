#!/usr/bin/env node
// @ts-check
// PR-1: preserve the current local chain, removing exactly the launcher entry.
// Only the reviewed launcher inventory is pinned; ordinary gates can evolve.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const LAUNCHER = 'npm run test:launcher-smoke'
// #1487: parallel shell inventory plus the main deny-read witness; independently tested.
const LAUNCHER_SHA256 = 'fef3f7c36b5d3c3309dff855536c5eda223affadd48310b4282efa7d697d2137'
export const digest = (/** @type {string[]} */ commands) =>
  createHash('sha256').update(commands.join(' && ')).digest('hex')

/**
 * @param {{ scripts?: Record<string, string> }} pkg
 * @param {{ launcher: string }} [pins] reviewed launcher digest; injectable for tests
 */
export function splitStaticChain(pkg, pins = { launcher: LAUNCHER_SHA256 }) {
  const scripts = pkg?.scripts
  const chain = scripts?.['verify:local:static']
  const launcher = scripts?.['test:launcher-smoke']
  if (typeof chain !== 'string' || typeof launcher !== 'string')
    throw new Error('missing static or launcher entry')
  const commands = chain.split('&&').map((s) => s.trim())
  if (commands.filter((command) => command === LAUNCHER).length !== 1)
    throw new Error('static must contain exactly one known launcher command')
  if (digest(launcher.split('&&').map((s) => s.trim())) !== pins.launcher)
    throw new Error(
      'unknown ordered launcher inventory; review the launcher entry before updating its pin'
    )
  for (const command of commands) {
    const match = /^npm run ([a-z0-9:-]+)$/.exec(command)
    if (!match || typeof scripts?.[match[1]] !== 'string' || !scripts[match[1]].trim())
      throw new Error(`unknown static entry: ${command}`)
  }
  return commands.filter((command) => command !== LAUNCHER)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const commands = splitStaticChain(JSON.parse(readFileSync('package.json', 'utf8')))
    const child = spawnSync(commands.join(' && '), { shell: true, stdio: 'inherit' })
    if (child.error) throw child.error
    process.exitCode = child.status ?? 1
  } catch (error) {
    console.error(`[ci-static-without-launcher] ${/** @type {Error} */ (error).message}`)
    process.exitCode = 1
  }
}
