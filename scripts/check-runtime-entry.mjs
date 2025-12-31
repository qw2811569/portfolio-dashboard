// Verified 2026-05-03 by Phase H.3: no --diff-filter usage; rename detection
// not applicable to this script's logic.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const repoRoot = resolve(new URL('..', import.meta.url).pathname)
const mainPath = resolve(repoRoot, 'src/main.jsx')
const quickStartPath = resolve(repoRoot, 'docs/QUICK_START.md')
const systemAnalysisPath = resolve(repoRoot, 'docs/specs/2026-04-18-portfolio-dashboard-sa.md')
const retiredRouteShellPaths = [
  ['src/App.routes.jsx', resolve(repoRoot, 'src/App.routes.jsx')],
  ['src/pages/PortfolioLayout.jsx', resolve(repoRoot, 'src/pages/PortfolioLayout.jsx')],
]
const retiredRouteDocMarkers = [
  'PR #889',
  '`src/App.routes.jsx`',
  '`src/pages/*Page.jsx`',
  '`src/hooks/useRoute*Page.js`',
  '`src/components/research/ResearchPanel.jsx`',
]
const staleRouteDocClaims = ['route hook 可以持有 view-state', 'route shell 是 migration line']

const mainSource = readFileSync(mainPath, 'utf8')
const quickStartSource = readFileSync(quickStartPath, 'utf8')
const systemAnalysisSource = readFileSync(systemAnalysisPath, 'utf8')

if (!/import\s+App\s+from\s+['"]\.\/App\.jsx['"]/.test(mainSource)) {
  console.error('[check-runtime-entry] src/main.jsx no longer imports ./App.jsx as the app entry.')
  process.exit(1)
}

if (/App\.routes\.jsx|['"]\.\/App\.routes\.jsx['"]/.test(mainSource)) {
  console.error(
    '[check-runtime-entry] src/main.jsx points at App.routes.jsx. Route shell is still migration-only.'
  )
  process.exit(1)
}

if (!quickStartSource.includes('src/main.jsx -> src/App.jsx')) {
  console.error(
    '[check-runtime-entry] docs/QUICK_START.md drifted away from the canonical runtime entry.'
  )
  process.exit(1)
}

const reintroducedRouteShell = retiredRouteShellPaths.find(([, path]) => existsSync(path))
if (reintroducedRouteShell) {
  console.error(
    `[check-runtime-entry] retired route-shell file still exists: ${reintroducedRouteShell[0]}.`
  )
  process.exit(1)
}

const missingRouteDocMarker = retiredRouteDocMarkers.find(
  (marker) => !systemAnalysisSource.includes(marker)
)
const staleRouteDocClaim = staleRouteDocClaims.find((claim) => systemAnalysisSource.includes(claim))

if (
  !systemAnalysisSource.includes('`src/main.jsx -> src/App.jsx`') ||
  missingRouteDocMarker ||
  staleRouteDocClaim
) {
  const reason = missingRouteDocMarker
    ? `missing ${missingRouteDocMarker}`
    : staleRouteDocClaim
      ? `still claims "${staleRouteDocClaim}"`
      : 'missing the canonical runtime entry'
  console.error(
    `[check-runtime-entry] system analysis lost the #889 retired route-family contract: ${reason}.`
  )
  process.exit(1)
}

console.log(
  '[check-runtime-entry] OK: src/main.jsx -> src/App.jsx remains canonical; retired route shell is absent and documented.'
)
