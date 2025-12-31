// @ts-check
import { describe, it, expect, afterEach } from 'vitest'
import { mkdtemp, mkdir, readFile, writeFile, rm, copyFile, symlink } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const exec = promisify(execFile)
const roots = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

// Copy the relative module closure into private storage; do not edit tracked KB or artifacts.
// Stub stores only in that copy. A fresh Node process runs the real disk loader and cron.
async function copyModule(relative, root, seen = new Set()) {
  if (seen.has(relative)) return
  seen.add(relative)
  const source = await readFile(path.join(ROOT, relative), 'utf8')
  const destination = path.join(root, relative)
  await mkdir(path.dirname(destination), { recursive: true })
  await writeFile(destination, source)
  for (const match of source.matchAll(/(?:from\s*|import\s*\(\s*|import\s*)['"](\.[^'"]+)['"]/g)) {
    const dependency = path.normalize(path.join(path.dirname(relative), match[1]))
    if (dependency.startsWith('..') || path.basename(dependency).startsWith('.env')) {
      throw new Error(`fixture dependency outside allowed source: ${dependency}`)
    }
    if (/\.(?:mjs|js|json)$/.test(dependency)) await copyModule(dependency, root, seen)
  }
}

async function generateNotes(industry) {
  const fixture = await mkdtemp(path.join(tmpdir(), 'podcast-kb-artifact-'))
  roots.push(fixture)
  const root = path.join(fixture, 'source')
  await copyModule('scripts/podcast-cron.mjs', root)
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}')
  await symlink(path.join(ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir')
  const kbDir = path.join(root, 'src/lib/knowledge-base')
  await mkdir(kbDir, { recursive: true })
  for (const file of ['chip-analysis.json', 'fundamental-analysis.json', 'news-correlation.json']) {
    await copyFile(path.join(ROOT, 'src/lib/knowledge-base', file), path.join(kbDir, file))
  }
  await writeFile(path.join(kbDir, 'industry-trends.json'), JSON.stringify(industry))
  const universePath = path.join(root, 'tracking-universe.md')
  await copyFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), universePath)
  await mkdir(path.join(fixture, 'health'), { recursive: true })
  await writeFile(
    path.join(root, 'api/_lib/news-feed-store.js'),
    'export async function readNewsFeed() { return { items: [] } }'
  )
  await writeFile(
    path.join(root, 'api/_lib/target-prices-store.js'),
    'export async function readTargetPriceSnapshot() { return null }'
  )
  await writeFile(
    path.join(root, 'witness.mjs'),
    `
    import { runPodcastCron } from './scripts/podcast-cron.mjs'
    await runPodcastCron({
      now: new Date('2026-06-01T08:40:00Z'), envMode: 'V1',
      universePath: ${JSON.stringify(universePath)},
      outputRoot: ${JSON.stringify(path.join(fixture, 'output'))},
      healthPath: ${JSON.stringify(path.join(fixture, 'health/latest.json'))},
      renderDashboard: false, notify: false,
      fetchSnapshot: async () => ({
        fields: { price: 150, foreign_net_shares: 1_000_000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind', 'Shioaji'], rateLimited: [], failed: [],
      }),
    })
  `
  )
  await exec(process.execPath, [path.join(root, 'witness.mjs')], { cwd: root })
  return readFile(path.join(fixture, 'output/2026-06-01/research-notes.md'), 'utf8')
}

function stockBlock(notes, code) {
  return notes.split(`### ${code} `)[1]?.split('\n### ')[0]
}

describe('KB field whitelist reaches research-notes.md (#1076)', () => {
  it('the legal noise-only issue fixture cannot create an industry claim', async () => {
    const notes = await generateNotes({
      category: 'industry',
      name: '產業趨勢',
      items: [{ noise: '3037 bogus' }],
    })
    expect(notes).toContain('### 3037 ')
    expect(notes).not.toContain('3037 bogus')
    expect(stockBlock(notes, '3037')).toContain('脈絡(佐證·不影響決策): —')
  })

  it('keeps a real stock-bound label while added noise leaves artifact bytes unchanged', async () => {
    const item = { stocks: ['3037'], tags: ['ABF 載板'] }
    const clean = await generateNotes({ category: 'industry', name: '產業趨勢', items: [item] })
    const noisy = await generateNotes({
      category: 'industry',
      name: '產業趨勢',
      description: '3037 description bogus',
      items: [{ noise: '3037 bogus' }, { ...item, source: '3037 source bogus' }],
      metadata: { noise: '3037 metadata bogus' },
    })
    expect(stockBlock(clean, '3037')).toContain('脈絡(佐證·不影響決策): 產業: ABF 載板')
    expect(stockBlock(clean, '3711')).toContain('脈絡(佐證·不影響決策): —')
    expect(noisy).not.toContain('bogus')
    expect(noisy).toBe(clean)
  })
})
