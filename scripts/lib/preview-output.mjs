// @ts-check
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

function canonical(target) {
  if (existsSync(target)) return realpathSync(target)
  return path.join(canonical(path.dirname(target)), path.basename(target))
}

/** Validate before mkdir: an ignored symlink can point back into tracked docs. */
export function validatePreviewOutput(root, target) {
  const repo = realpathSync(root)
  const output = canonical(path.resolve(root, target))
  const relative = path.relative(repo, output)
  if (relative.startsWith('..') || path.isAbsolute(relative) || !relative) {
    throw new Error('Preview output must be inside this workspace and git-ignored.')
  }
  if (/^(?:docs|design-mockups|src|public|tests)(?:\/|$)/u.test(relative)) {
    throw new Error('Preview output cannot write into a tracked source tree.')
  }
  try {
    execFileSync('git', ['check-ignore', '--quiet', '--no-index', `${relative}/`], { cwd: repo })
  } catch {
    throw new Error('Preview output must be git-ignored.')
  }
  const tracked = execFileSync('git', ['ls-files', '-z', '--', relative], { cwd: repo })
  if (tracked.length) throw new Error('Preview output contains tracked files.')
  return output
}

export function previewOutputArgument(defaultDir, args = process.argv.slice(2)) {
  const index = args.indexOf('--out')
  if (index === -1) return defaultDir
  if (!args[index + 1] || args[index + 1].startsWith('--'))
    throw new Error('--out needs a directory')
  return args[index + 1]
}

export async function createPreviewRun(outputDir, root = process.cwd()) {
  const output = validatePreviewOutput(root, outputDir)
  await mkdir(output, { recursive: true })
  validatePreviewOutput(root, output)
  const runDir = await mkdtemp(path.join(output, 'run-'))
  const files = []
  return {
    runDir,
    async write(filename, bytes, metadata = {}) {
      if (path.basename(filename) !== filename)
        throw new Error('Preview filename must be a basename.')
      validatePreviewOutput(root, runDir)
      await writeFile(path.join(runDir, filename), bytes, { flag: 'wx' })
      files.push({
        filename,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        ...metadata,
      })
    },
    async finish() {
      const receipt = {
        capturedAt: new Date().toISOString(),
        outputDir: path.relative(root, runDir),
        fullPage: false,
        deviceScaleFactor: 1,
        files,
      }
      await writeFile(path.join(runDir, 'receipt.json'), `${JSON.stringify(receipt, null, 2)}\n`, {
        flag: 'wx',
      })
      return receipt
    },
  }
}
