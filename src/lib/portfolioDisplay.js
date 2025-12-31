const PORTFOLIO_LABEL_BY_ALIAS = new Map([
  ['demoinsider', '示範乙組合'],
  ['示範乙', '示範乙組合'],
  ['示範乙組合', '示範乙組合'],
  ['me', '小奎主要投資'],
  ['ajoe734', '小奎主要投資'],
  ['我', '小奎主要投資'],
  ['主組合', '小奎主要投資'],
  ['小奎主要投資', '小奎主要投資'],
])

function normalizeCandidate(value) {
  return String(value || '').trim()
}

function normalizeAliasKey(value) {
  return normalizeCandidate(value).toLowerCase()
}

function resolveKnownPortfolioLabel(value) {
  const normalized = normalizeCandidate(value)
  if (!normalized) return ''
  return PORTFOLIO_LABEL_BY_ALIAS.get(normalizeAliasKey(normalized)) || ''
}

export function displayPortfolioName(portfolio) {
  const source =
    portfolio && typeof portfolio === 'object'
      ? portfolio
      : portfolio != null
        ? { id: portfolio }
        : {}

  const displayName = resolveKnownPortfolioLabel(source.displayName)
  if (displayName) return displayName

  const name = normalizeCandidate(source.name)
  const knownName = resolveKnownPortfolioLabel(name)
  if (knownName) return knownName
  // SWEEP-15 (#19): only reject the user-facing name when it IS a leaked raw internal id, not when free
  // text merely CONTAINS an id-shaped substring. The old isInternalPortfolioToken regex (e.g. /\bP-[A-Z0-9]+\b/i)
  // matched legitimate names like "P-2330 觀察" / "PF-tech" and silently collapsed them to "投組". Compare
  // against the actual id fields instead — the name shows unless it exactly equals a raw id. Comparison is
  // case-insensitive to preserve the old regex's /i behaviour (a case-variant of the id is still the id).
  // (A real portfolio object only carries `id`/`name` per normalizePortfolios; portfolioId/pid/slug are a
  // harmless defensive superset for other callers.)
  const internalIdSet = new Set(
    [source.id, source.portfolioId, source.pid, source.slug]
      .map((value) => normalizeCandidate(value).toLowerCase())
      .filter(Boolean)
  )
  if (name && !internalIdSet.has(name.toLowerCase())) return name

  const idCandidates = [source.id, source.portfolioId, source.pid, source.slug, source.alias]
  for (const candidate of idCandidates) {
    const knownLabel = resolveKnownPortfolioLabel(candidate)
    if (knownLabel) return knownLabel
  }

  return '投組'
}
