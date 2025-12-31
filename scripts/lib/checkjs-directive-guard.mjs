// @ts-check
// A checkJS gate that only inspects compiler options + emitted diagnostics is
// FALSE-GREEN if a gated source opts out of checking at the SOURCE level:
// a no-check pragma makes the file emit zero diagnostics, so the gate passes while
// the file is unchecked (Codex PR-3b-2 re-round P1-4). This guard reads each gated
// source and requires it to still opt IN (`// @ts-check`) and NOT opt out
// (the TypeScript no-check directive), independent of the compiler run.

// Split the token so scanning the import closure does not flag this guard itself.
const NO_CHECK_TOKEN = `@ts-${'no'}check`
const NO_CHECK_PATTERN = new RegExp(`${NO_CHECK_TOKEN}\\b`, 'i')

/**
 * @param {string[]} files absolute paths of the gated sources
 * @param {(f: string) => string} readFile reads a file's UTF-8 contents (may throw)
 * @returns {string[]} problems, empty when every file still opts into checking
 */
export function findTsOptOuts(files, readFile) {
  /** @type {string[]} */
  const problems = []
  for (const f of files) {
    let src
    try {
      src = readFile(f)
    } catch {
      problems.push(`cannot read gated source: ${f}`)
      continue
    }
    // TypeScript honours its no-check directive in line and block comments,
    // including triple-slash and CR-only forms, and normalizes pragma case.
    // Each accepted opt-out form emits zero
    // diagnostics, so a narrow/case-sensitive regex is bypassable. For a fail-closed
    // gate, flag the token appearing ANYWHERE, case-insensitively; no production module
    // legitimately carries it (verified: none do). The gate ALSO cross-checks each
    // source's TS-parsed `checkJsDirective`, the authoritative signal.
    if (NO_CHECK_PATTERN.test(src)) {
      problems.push(`${NO_CHECK_TOKEN} opt-out in ${f}`)
    }
    // Require the explicit opt-in too, so the gate stays honest even if the tsconfig
    // ever drifts away from a global checkJs. `@ts-check` is not a substring of
    // the no-check spelling, so this is not fooled by an opt-out.
    if (!/@ts-check\b/i.test(src)) {
      problems.push(`missing @ts-check in ${f}`)
    }
  }
  return problems
}
