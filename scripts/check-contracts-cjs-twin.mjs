// @ts-check
/**
 * check:contracts-cjs-twin — `src/lib/contracts/index.js` (CommonJS operator surface)
 * must be byte-for-byte the fixed transform of `src/lib/contracts/index.mjs` (the
 * authority). Red when either file changed without regenerating; `--write`
 * regenerates. Usage: node scripts/check-contracts-cjs-twin.mjs [--root <dir>] [--write]
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cjsFromEsmSource } from './lib/contracts-cjs-from-esm.mjs'

export const ESM_PATH = 'src/lib/contracts/index.mjs'
export const CJS_PATH = 'src/lib/contracts/index.js'

/** The transform of the authority alone (what `--write` writes; throws on unsupported syntax). */
export function expectedContractsCjs(root) {
  return cjsFromEsmSource(readFileSync(join(root, ESM_PATH), 'utf8'))
}

/**
 * @param {string} root
 * @returns {{ ok: boolean, expected: string, actual: string | null }} `actual` is null
 *   when the generated file is missing (Codex R14: reading it first made `--write`
 *   unable to regenerate a deleted file)
 */
export function checkContractsCjsTwin(root) {
  const expected = expectedContractsCjs(root)
  const cjsPath = join(root, CJS_PATH)
  const actual = existsSync(cjsPath) ? readFileSync(cjsPath, 'utf8') : null
  return { ok: actual === expected, expected, actual }
}

function main() {
  const args = process.argv.slice(2)
  const rootIndex = args.indexOf('--root')
  const root =
    rootIndex >= 0
      ? resolve(args[rootIndex + 1])
      : resolve(dirname(fileURLToPath(import.meta.url)), '..')
  if (args.includes('--write')) {
    // reads ONLY the authority: a missing / corrupt generated file is regenerated
    let expected
    try {
      expected = expectedContractsCjs(root)
    } catch (error) {
      process.stdout.write(`[contracts-cjs-twin] FAIL · ${String(error?.message || error)}\n`)
      process.exit(1)
    }
    writeFileSync(join(root, CJS_PATH), expected)
    process.stdout.write(`[contracts-cjs-twin] wrote ${CJS_PATH} from ${ESM_PATH}\n`)
    process.exit(0)
  }
  let result
  try {
    result = checkContractsCjsTwin(root)
  } catch (error) {
    process.stdout.write(`[contracts-cjs-twin] FAIL · ${String(error?.message || error)}\n`)
    process.exit(1)
  }
  if (result.ok) {
    process.stdout.write(`[contracts-cjs-twin] PASS · ${CJS_PATH} is the transform of ${ESM_PATH}\n`)
    process.exit(0)
  }
  process.stdout.write(
    `[contracts-cjs-twin] FAIL · ${CJS_PATH} ${result.actual === null ? 'is missing' : `is not the transform of ${ESM_PATH}`}; run \`npm run check:contracts-cjs-twin -- --write\` (never edit index.js by hand)\n`
  )
  process.exit(1)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
