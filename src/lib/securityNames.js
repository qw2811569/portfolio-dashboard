// @ts-check
// Code and short name of every listed, OTC and emerging company, from the official snapshot the seed
// gate already keeps (scripts/data/README-seed-security-codes.md). ETFs and warrants are not in it, so
// a missing code means "not confirmed here", never "does not exist".

import snapshot from '../../scripts/data/seed-security-names.json' with { type: 'json' }

/** @type {ReadonlyMap<string, string>} */
export const OFFICIAL_SECURITY_NAMES = new Map(
  Object.values(snapshot.sources).flatMap((source) => Object.entries(source.names))
)
