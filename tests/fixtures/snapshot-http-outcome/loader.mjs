// Node 20-compatible loader, replacing only IO modules in a fresh child.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const repo = fileURLToPath(new URL('../../../', import.meta.url))
const ioUrl = new URL('./io.mjs', import.meta.url).href
const sinks = new Set([
  'api/_lib/vercel-blob-store.js', 'api/_lib/last-success-store.js',
  'api/_lib/portfolio-snapshots-store.js', 'api/_lib/close-price-store.js',
  'api/_lib/twse-market-data.js', 'scripts/notify-alert.mjs',
].map((file) => path.join(repo, file)))
export async function resolve(specifier, context, next) {
  const result = await next(specifier, context)
  if (result.url.startsWith('file:') && sinks.has(fileURLToPath(result.url))) {
    return { url: ioUrl, shortCircuit: true }
  }
  return result
}
