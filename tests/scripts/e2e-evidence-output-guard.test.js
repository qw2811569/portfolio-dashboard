// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D1/D6): the evidence destination guard and `captureEvidence`, with a
// fake page that writes the bytes it is asked to. This proves the guard's DECISIONS (refused path, protected roots,
// ignored/untracked, outside the repo); that Playwright's real outputPath / --output / retries keep evidence out of
// tracked trees is the browser witness's job (scripts/e2e-evidence-witness.mjs, CI).
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  PROTECTED_EVIDENCE_ROOTS,
  captureEvidence,
  evidenceReceiptPath,
  evidenceRootVerdict,
  evidenceTarget,
  guardScreenshotOptions,
} from '../e2e/support/evidenceOutput.mjs'

let root = ''
let outside = ''
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'evidence-guard-repo-'))
  outside = mkdtempSync(path.join(os.tmpdir(), 'evidence-guard-out-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

/** git stand-ins: `.playwright-artifacts` is ignored and empty; `logs/` is ignored but holds a tracked file */
const gitLike = {
  isIgnored: (rel) =>
    rel === '.playwright-artifacts' ||
    rel.startsWith('.playwright-artifacts/') ||
    rel.startsWith('logs'),
  hasTracked: (rel) => rel.startsWith('logs'),
}
const deps = () => ({ rootDir: root, ...gitLike })
const fakeTestInfo = (outputDir, testDir = path.join(outputDir, 'my-test-chromium')) => ({
  project: { outputDir },
  outputPath: (...segments) => path.join(testDir, ...segments),
})
/** a page whose screenshot writes a marker file at `path` and remembers the options it got */
function fakePage() {
  const calls = []
  return {
    calls,
    screenshot: async (options) => {
      calls.push(options)
      writeFileSync(options.path, 'PNG')
    },
  }
}

describe('evidenceRootVerdict', () => {
  it('an ignored, untracked output directory inside the repo is allowed', () => {
    expect(evidenceRootVerdict(path.join(root, '.playwright-artifacts'), deps())).toEqual({
      ok: true,
      inRepo: true,
    })
  })

  it('a directory outside the repo (an explicit /tmp --output) is allowed without asking git', () => {
    const verdict = evidenceRootVerdict(outside, {
      rootDir: root,
      isIgnored: () => {
        throw new Error('git must not be asked about a path outside the repo')
      },
    })
    expect(verdict).toEqual({ ok: true, inRepo: false })
  })

  it.each(PROTECTED_EVIDENCE_ROOTS.map((protectedRoot) => [protectedRoot]))(
    'a directory under the protected root %s is refused even when ignored and untracked',
    (protectedRoot) => {
      const verdict = evidenceRootVerdict(path.join(root, protectedRoot, 'x'), {
        rootDir: root,
        isIgnored: () => true,
        hasTracked: () => false,
      })
      expect(verdict.ok).toBe(false)
      expect(verdict).toMatchObject({ reason: expect.stringContaining(protectedRoot) })
    }
  )

  it('a directory that is not git-ignored is refused', () => {
    expect(evidenceRootVerdict(path.join(root, 'out'), deps())).toMatchObject({
      ok: false,
      reason: expect.stringContaining('not git-ignored'),
    })
  })

  it('an ignored directory that holds tracked files is refused', () => {
    expect(evidenceRootVerdict(path.join(root, 'logs'), deps())).toMatchObject({
      ok: false,
      reason: expect.stringContaining('tracked'),
    })
  })

  it('the repository root itself is refused', () => {
    expect(evidenceRootVerdict(root, deps()).ok).toBe(false)
  })
})

describe('evidenceTarget', () => {
  it('places the file under <outputPath>/screenshots, keeping a relative grouping', () => {
    const outputDir = path.join(root, '.playwright-artifacts')
    expect(evidenceTarget(fakeTestInfo(outputDir), outputDir, 'ux-06/me.png')).toBe(
      path.join(outputDir, 'my-test-chromium', 'screenshots', 'ux-06', 'me.png')
    )
  })

  it.each([['../escape.png'], ['/abs/x.png'], ['a/../../b.png'], ['']])(
    'refuses the name %j',
    (name) => {
      const outputDir = path.join(root, '.playwright-artifacts')
      expect(() => evidenceTarget(fakeTestInfo(outputDir), outputDir, name)).toThrow(
        /relative and stay inside/u
      )
    }
  )

  it('refuses an outputPath that lands outside the project output directory', () => {
    const outputDir = path.join(root, '.playwright-artifacts')
    expect(() =>
      evidenceTarget(fakeTestInfo(outputDir, path.join(root, 'elsewhere')), outputDir, 'x.png')
    ).toThrow(/escapes the output directory/u)
  })
})

describe('captureEvidence', () => {
  it('writes where the helper decides and records exactly that file (repo-relative)', async () => {
    const outputDir = path.join(root, '.playwright-artifacts')
    const page = fakePage()
    const recorded = []
    const receipt = await captureEvidence(
      fakeTestInfo(outputDir),
      'shot.png',
      { fullPage: false },
      (target) => page.screenshot({ fullPage: true, path: target }),
      (value) => recorded.push(value),
      { rootDir: root, rootDeps: deps() }
    )
    const expected = '.playwright-artifacts/my-test-chromium/screenshots/shot.png'
    expect(receipt).toBe(expected)
    expect(recorded).toEqual([expected])
    expect(readFileSync(path.join(root, expected), 'utf8')).toBe('PNG')
  })

  it('options.path is refused — no file is written, nothing is recorded', async () => {
    const outputDir = path.join(root, '.playwright-artifacts')
    const page = fakePage()
    const recorded = []
    const call = captureEvidence(
      fakeTestInfo(outputDir),
      'shot.png',
      { path: path.join(root, 'tests', 'e2e', 'snapshots', 'chromium', 'shot.png') },
      (target) => page.screenshot({ path: target }),
      (value) => recorded.push(value),
      { rootDir: root, rootDeps: deps() }
    )
    await expect(call).rejects.toThrow(/options\.path is refused/u)
    expect(page.calls).toEqual([])
    expect(recorded).toEqual([])
  })

  it('an output directory aimed at the baseline tree is refused before any write', async () => {
    const outputDir = path.join(root, 'tests', 'e2e', 'snapshots', 'chromium')
    const page = fakePage()
    const call = captureEvidence(
      fakeTestInfo(outputDir),
      'shot.png',
      {},
      (target) => page.screenshot({ path: target }),
      () => {},
      { rootDir: root, rootDeps: { rootDir: root, isIgnored: () => true, hasTracked: () => false } }
    )
    await expect(call).rejects.toThrow(/protected root tests\/e2e\/snapshots/u)
    expect(page.calls).toEqual([])
    expect(existsSync(path.join(outputDir))).toBe(false)
  })

  it('outside the repo the receipt carries the absolute path', async () => {
    const page = fakePage()
    const receipt = await captureEvidence(
      fakeTestInfo(outside),
      'shot.png',
      {},
      (target) => page.screenshot({ path: target }),
      () => {},
      { rootDir: root, rootDeps: { rootDir: root } }
    )
    expect(path.isAbsolute(receipt)).toBe(true)
    expect(existsSync(receipt)).toBe(true)
    expect(evidenceReceiptPath(receipt, root)).toBe(receipt)
  })
})

describe('guardScreenshotOptions (direct .screenshot writers, Codex R6 F2)', () => {
  const gitTmp = {
    isIgnored: (rel) => rel === '.tmp' || rel.startsWith('.tmp/'),
    hasTracked: () => false,
  }

  it('an env override aimed at docs/ is refused before anything is written', () => {
    const target = path.join(root, 'docs', 'qa', 'r6-raw-env-override', 'shot.png')
    expect(() =>
      guardScreenshotOptions(
        { path: target, fullPage: true },
        { rootDir: root, ...gitTmp, isIgnored: () => true }
      )
    ).toThrow(/protected root docs/u)
    expect(existsSync(path.dirname(target))).toBe(false)
  })

  it('an ignored .tmp/ default is allowed: the path is resolved, the directory created, the other options kept', () => {
    const target = path.join(root, '.tmp', 'w3', 'shot.png')
    const out = guardScreenshotOptions(
      { path: target, fullPage: true },
      { rootDir: root, ...gitTmp }
    )
    expect(out).toEqual({ path: target, fullPage: true })
    expect(existsSync(path.join(root, '.tmp', 'w3'))).toBe(true)
  })

  it('a directory that is not ignored is refused', () => {
    expect(() =>
      guardScreenshotOptions(
        { path: path.join(root, 'src', 'shot.png') },
        { rootDir: root, ...gitTmp }
      )
    ).toThrow(/not git-ignored/u)
  })

  it('outside the repo is allowed', () => {
    const target = path.join(outside, 'shot.png')
    expect(guardScreenshotOptions({ path: target }, { rootDir: root }).path).toBe(target)
  })

  it.each([[{}], [{ path: '' }], [{ path: 42 }]])('no usable path (%j) is refused', (options) => {
    expect(() =>
      guardScreenshotOptions(/** @type {any} */ (options), { rootDir: root, ...gitTmp })
    ).toThrow(/needs a string path/u)
  })
})

// Codex #18 R9: the verdict used to be lexical, so a directory OUTSIDE the repo that is a symlink back into docs/ was
// "outside the repo" and a guarded call wrote a real PNG into docs. Judged on canonical paths now.
describe('symlinks are judged by where the bytes land (R9)', () => {
  const docsQa = () => {
    const dir = path.join(root, 'docs', 'qa')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'existing.md'), 'tracked doc')
    return dir
  }
  const docsFiles = () => readdirSync(path.join(root, 'docs', 'qa')).sort()

  it('an outside-the-repo symlink into docs/ is refused, and nothing is created there', () => {
    const target = docsQa()
    const link = path.join(outside, 'looks-outside')
    symlinkSync(target, link)
    expect(evidenceRootVerdict(link, deps())).toEqual({
      ok: false,
      reason: 'docs/qa is under the protected root docs',
    })
    expect(() =>
      guardScreenshotOptions({ path: path.join(link, 'new-dir', 'shot.png') }, deps())
    ).toThrow(/protected root docs/)
    expect(docsFiles()).toEqual(['existing.md'])
  })

  it('a symlink inside an ignored directory pointing into docs/ is refused', () => {
    const target = docsQa()
    mkdirSync(path.join(root, '.playwright-artifacts'), { recursive: true })
    const link = path.join(root, '.playwright-artifacts', 'alias')
    symlinkSync(target, link)
    expect(() => guardScreenshotOptions({ path: path.join(link, 'shot.png') }, deps())).toThrow(
      /protected root docs/
    )
    expect(docsFiles()).toEqual(['existing.md'])
  })

  it('a legitimate output root whose screenshots/ is a symlink into docs/ is refused before capture', async () => {
    const target = docsQa()
    const outputDir = path.join(outside, 'run')
    const testDir = path.join(outputDir, 'my-test-chromium')
    mkdirSync(testDir, { recursive: true })
    symlinkSync(target, path.join(testDir, 'screenshots'))
    const page = fakePage()
    const recorded = []
    await expect(
      captureEvidence(
        fakeTestInfo(outputDir, testDir),
        'shot.png',
        {},
        (p) => page.screenshot({ path: p }),
        (r) => recorded.push(r),
        { rootDir: root, rootDeps: deps() }
      )
    ).rejects.toThrow(/protected root docs/)
    expect(page.calls).toEqual([])
    expect(recorded).toEqual([])
    expect(docsFiles()).toEqual(['existing.md'])
  })

  it('a plain directory outside the repo (no symlink) is still allowed', () => {
    const dir = path.join(outside, 'plain', 'not-yet-created')
    expect(evidenceRootVerdict(dir, deps())).toEqual({ ok: true, inRepo: false })
    const options = guardScreenshotOptions({ path: path.join(dir, 'shot.png') }, deps())
    expect(existsSync(path.dirname(options.path))).toBe(true)
  })
})

// Codex #18 R11: the directory was judged, the FILE was not — a legitimate output directory holding a final-file
// symlink or hard link into docs/ still got the docs file overwritten.
describe('the final file itself must not alias a protected file (R11)', () => {
  const plantDoc = () => {
    const dir = path.join(root, 'docs', 'qa')
    mkdirSync(dir, { recursive: true })
    const doc = path.join(dir, 'published.png')
    writeFileSync(doc, 'PUBLISHED')
    return doc
  }

  it.each([
    ['a symlink', (doc, at) => symlinkSync(doc, at), /is a symlink/],
    ['a hard link', (doc, at) => linkSync(doc, at), /2 hard links/],
  ])(
    'a final path that is %s into docs/ is refused and the docs file keeps its bytes',
    (_label, alias, reason) => {
      const doc = plantDoc()
      const dir = path.join(outside, 'legit')
      mkdirSync(dir, { recursive: true })
      const target = path.join(dir, 'shot.png')
      alias(doc, target)
      expect(() => guardScreenshotOptions({ path: target }, deps())).toThrow(reason)
      expect(readFileSync(doc, 'utf8')).toBe('PUBLISHED')
    }
  )

  it('captureEvidence refuses a final-file symlink before the capture runs', async () => {
    const doc = plantDoc()
    const outputDir = path.join(outside, 'run')
    const testDir = path.join(outputDir, 'my-test-chromium')
    mkdirSync(path.join(testDir, 'screenshots'), { recursive: true })
    symlinkSync(doc, path.join(testDir, 'screenshots', 'shot.png'))
    const page = fakePage()
    await expect(
      captureEvidence(
        fakeTestInfo(outputDir, testDir),
        'shot.png',
        {},
        (p) => page.screenshot({ path: p }),
        () => {},
        { rootDir: root, rootDeps: deps() }
      )
    ).rejects.toThrow(/is a symlink/)
    expect(page.calls).toEqual([])
    expect(readFileSync(doc, 'utf8')).toBe('PUBLISHED')
  })

  it('a plain single-link file at the final path (a rerun) may be overwritten', () => {
    const dir = path.join(outside, 'rerun')
    mkdirSync(dir, { recursive: true })
    const target = path.join(dir, 'shot.png')
    writeFileSync(target, 'OLD')
    expect(guardScreenshotOptions({ path: target }, deps()).path).toBe(target)
  })
})
