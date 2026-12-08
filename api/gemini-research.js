import { withApiAuth } from './_lib/auth-middleware.js'
// Retired static Gemini Research reader (docs/gemini-research/ frozen 2026-04-10).
// Keeps path-containment validation (403) before returning 410 Gone with zero disk reads.

import path from 'path'

const GEMINI_DIR = path.join(process.cwd(), 'docs/gemini-research')
const RETIRED_MESSAGE = 'Static docs/gemini-research/ reader has been retired'

async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' })

  const { file } = req.query

  if (file) {
    if (typeof file !== 'string' || path.isAbsolute(file) || file.includes('\0')) {
      return res.status(403).json({ error: 'Access denied' })
    }

    // SECURITY (B2b #5): compare path segments, not string prefixes. A bare
    // startsWith(GEMINI_DIR) admits a sibling such as gemini-research-evil.
    const resolvedPath = path.resolve(GEMINI_DIR, file)
    const relativePath = path.relative(GEMINI_DIR, resolvedPath)
    const escapesDirectory =
      !relativePath ||
      relativePath === '..' ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)
    if (escapesDirectory) {
      return res.status(403).json({ error: 'Access denied' })
    }

    return res.status(410).json({ retired: true, error: RETIRED_MESSAGE })
  }

  return res.status(410).json({ retired: true, error: RETIRED_MESSAGE, files: [] })
}

export default withApiAuth(handler)
