import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// setup.js owns and reclaims the per-file os.tmpdir(), including failed tests.
export function makePodcastTestRoot() {
  return mkdtempSync(path.join(tmpdir(), 'podcast-consumer-'))
}

export function podcastTestPaths(outputRoot) {
  if (!outputRoot) throw new Error('podcastTestPaths requires an isolated outputRoot')
  return {
    healthPath: path.join(outputRoot, 'server-health/podcast-cron-latest.json'),
    dashboardOutputPath: path.join(outputRoot, 'dashboard/index.html'),
  }
}
