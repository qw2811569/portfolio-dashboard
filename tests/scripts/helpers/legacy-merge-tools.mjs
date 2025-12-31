// @ts-check
/** Exercise the pre-activation compatibility path using exact current tool bytes. */
import { cpSync, mkdirSync, mkdtempSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export function legacyMergeToolsRoot() {
  const root = mkdtempSync(join(tmpdir(), 'legacy-merge-tools-'))
  mkdirSync(join(root, 'scripts'))
  cpSync(resolve('scripts'), join(root, 'scripts'), { recursive: true })
  for (const path of ['config/ci-verify-local-steps.json', '.github/workflows/ci.yml']) {
    mkdirSync(join(root, path, '..'), { recursive: true })
    cpSync(resolve(path), join(root, path))
  }
  mkdirSync(join(root, '.git'))
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'))
  // No activation config: this is the supported safety-PR-before-policy-PR state.
  return root
}
