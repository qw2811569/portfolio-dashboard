#!/usr/bin/env node
// @ts-check
// Cheap feedback on every push; the full static chain remains a merge-time requirement.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

/** @param {string} base @param {string} head */
export function quickCheck(base, head) {
  for (const ref of [base, head])
    if (!/^[a-f0-9]{40}$/u.test(ref)) throw new Error('quick checks require exact base/head SHAs')
  const git = (args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  git(['diff', '--check', `${base}...${head}`])
  const files = git([
    'diff',
    '--name-only',
    '--no-renames',
    '--diff-filter=AM',
    '-z',
    `${base}...${head}`,
  ])
    .split('\0')
    .filter((file) => /^scripts\/.*\.[cm]js$/u.test(file))
  for (const file of files) {
    // Parse committed bytes through stdin, without executing PR code or resolving imports.
    const source = git(['show', `${head}:${file}`])
    const args = file.endsWith('.mjs') ? ['--input-type=module', '--check'] : ['--check']
    execFileSync(process.execPath, args, { input: source, stdio: ['pipe', 'pipe', 'pipe'] })
  }
  return { checkedScripts: files.length, diff: 'clean' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(quickCheck(process.env.QUICK_BASE_SHA, process.env.QUICK_HEAD_SHA)))
  } catch (error) {
    console.error(`[ci-quick-check] ${error.message}`)
    process.exitCode = 1
  }
}
