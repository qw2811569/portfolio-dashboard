// @ts-check
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkAdapters } from '../../scripts/check-agent-skill-adapters.mjs'

/**
 * Fixtures are built on disk rather than mocked: the gate's whole job is to read
 * two real files and compare them, so a mocked fs would only prove the mock.
 */

let root = ''

/** @param {string} name @param {string} description @param {string} body */
function writeCanonical(name, description, body) {
  const d = join(root, '.claude', 'skills', name)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`)
}

/** @param {string} name @param {string} description @param {string} body */
function writeAdapter(name, description, body) {
  const d = join(root, '.agents', 'skills', name)
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`)
}

const POINTER = (n) => `讀 \`.claude/skills/${n}/SKILL.md\` 全文再照做。`

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-adapters-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('check-agent-skill-adapters', () => {
  it('passes a thin adapter whose description matches its canonical', () => {
    writeCanonical('alpha', 'trigger words here', 'full SOP\n'.repeat(50))
    writeAdapter('alpha', 'trigger words here', POINTER('alpha'))
    expect(checkAdapters(root)).toEqual([])
  })

  it('is a no-op when the repo has no .agents/skills at all', () => {
    writeCanonical('alpha', 'x', 'body')
    expect(checkAdapters(root)).toEqual([])
  })

  it('does NOT require every canonical to have an adapter', () => {
    writeCanonical('alpha', 'x', 'body')
    writeCanonical('beta', 'y', 'body')
    writeAdapter('alpha', 'x', POINTER('alpha'))
    expect(checkAdapters(root)).toEqual([])
  })

  it('flags an adapter with no canonical — this is the delete-breaks-Codex case inverted', () => {
    writeAdapter('orphan', 'x', POINTER('orphan'))
    expect(checkAdapters(root).join('\n')).toMatch(/no canonical at \.claude\/skills\/orphan/)
  })

  // The tooth that matters: the description carries the trigger phrases. If the
  // canonical's triggers change and the adapter keeps the old ones, Codex stops
  // firing on the new phrasing — silently.
  it('flags a drifted description', () => {
    writeCanonical('alpha', 'NEW trigger words', 'body')
    writeAdapter('alpha', 'OLD trigger words', POINTER('alpha'))
    expect(checkAdapters(root).join('\n')).toMatch(/description drifted/)
  })

  it('flags a missing description', () => {
    writeCanonical('alpha', 'x', 'body')
    const d = join(root, '.agents', 'skills', 'alpha')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'SKILL.md'), `---\nname: alpha\n---\n\n${POINTER('alpha')}`)
    expect(checkAdapters(root).join('\n')).toMatch(/missing description/)
  })

  it('flags a name that does not match its directory', () => {
    writeCanonical('alpha', 'x', 'body')
    writeAdapter('alpha', 'x', POINTER('alpha'))
    writeFileSync(
      join(root, '.agents', 'skills', 'alpha', 'SKILL.md'),
      `---\nname: not-alpha\ndescription: x\n---\n\n${POINTER('alpha')}`
    )
    expect(checkAdapters(root).join('\n')).toMatch(/expected "alpha"/)
  })

  // A fat adapter is a second SOP being born — exactly the state this repo was
  // already in when sector-deep-dive drifted.
  it('flags an adapter body that grew into a second SOP', () => {
    writeCanonical('alpha', 'x', 'body')
    writeAdapter('alpha', 'x', POINTER('alpha') + '\n' + 'duplicated SOP line\n'.repeat(200))
    expect(checkAdapters(root).join('\n')).toMatch(/is a second SOP/)
  })

  it('flags an adapter that never points at its canonical', () => {
    writeCanonical('alpha', 'x', 'body')
    writeAdapter('alpha', 'x', 'just do whatever seems right')
    expect(checkAdapters(root).join('\n')).toMatch(/never points at/)
  })

  it('reports every violating adapter, not just the first', () => {
    writeCanonical('alpha', 'a', 'body')
    writeCanonical('beta', 'b', 'body')
    writeAdapter('alpha', 'WRONG', POINTER('alpha'))
    writeAdapter('beta', 'WRONG', POINTER('beta'))
    const problems = checkAdapters(root)
    expect(problems).toHaveLength(2)
  })
})
