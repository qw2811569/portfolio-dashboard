// @ts-check
// Explicit, reviewable refresh; CI checks the committed snapshot without network I/O.
import { createHash } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { format } from 'prettier'

export const SNAPSHOT_PATH = 'scripts/data/seed-security-names.json'
export const COMPANY_SOURCES = Object.freeze({
  twse_L: 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L',
  tpex_O: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_O',
  tpex_R: 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap03_R',
})

/** Normalize only the official abbreviation, preserving punctuation and suffixes. */
export function buildNameSnapshot(rawSources, fetchedAt = new Date().toISOString()) {
  if (!Number.isFinite(Date.parse(fetchedAt))) throw new Error('invalid fetchedAt')
  const sources = {}
  const seen = new Set()
  for (const [key, url] of Object.entries(COMPANY_SOURCES)) {
    const raw = rawSources[key]
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows) || rows.length === 0) throw new Error(`${key}: empty/non-array source`)
    const names = {}
    const sourceDates = new Set()
    for (const row of rows) {
      const code = key === 'twse_L' ? row?.['公司代號'] : row?.SecuritiesCompanyCode
      const name = key === 'twse_L' ? row?.['公司簡稱'] : row?.CompanyAbbreviation
      const date = key === 'twse_L' ? row?.['出表日期'] : row?.Date
      if (
        typeof code !== 'string' ||
        !/^\d{4,6}$/.test(code) ||
        typeof name !== 'string' ||
        !name.trim() ||
        typeof date !== 'string' ||
        !date.trim()
      )
        throw new Error(`${key}: invalid company identity/date`)
      if (seen.has(code)) throw new Error(`${key}: duplicate company code ${code}`)
      seen.add(code)
      names[code] = name.trim()
      sourceDates.add(date)
    }
    sources[key] = {
      url,
      rawSha256: createHash('sha256').update(raw).digest('hex'),
      rowCount: rows.length,
      sourceDates: [...sourceDates].sort(),
      names: Object.fromEntries(Object.entries(names).sort(([a], [b]) => a.localeCompare(b))),
    }
  }
  return { schemaVersion: 1, fetchedAt, sources }
}

/** Match the committed JSON bytes, so a clean regeneration survives formatting unchanged. */
export function serializeNameSnapshot(snapshot) {
  return format(JSON.stringify(snapshot), { parser: 'json', printWidth: 100, tabWidth: 2 })
}

/** All three responses validate before any write; failures leave the prior snapshot intact. */
export async function refreshNameSnapshot({
  output = resolve(SNAPSHOT_PATH),
  fetchImpl = fetch,
} = {}) {
  const entries = await Promise.all(
    Object.entries(COMPANY_SOURCES).map(async ([key, url]) => {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(60000) })
      if (!response.ok) throw new Error(`${key}: HTTP ${response.status}`)
      return [key, await response.text()]
    })
  )
  const snapshot = buildNameSnapshot(Object.fromEntries(entries))
  // Reject a suspiciously truncated replacement; require manual source investigation.
  const previous = JSON.parse(await readFile(output, 'utf8'))
  for (const key of Object.keys(COMPANY_SOURCES)) {
    if (snapshot.sources[key].rowCount < previous.sources[key].rowCount * 0.9)
      throw new Error(
        `${key}: more than 10% of prior rows disappeared; investigate before replacing`
      )
  }
  const temporary = `${output}.${process.pid}.tmp`
  await writeFile(temporary, await serializeNameSnapshot(snapshot), { flag: 'wx' })
  await rename(temporary, output)
  return snapshot
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const snapshot = await refreshNameSnapshot()
    const day = new Date(snapshot.fetchedAt).toLocaleDateString('en-CA', { timeZone: 'UTC' })
    const weekday = new Date(snapshot.fetchedAt).toLocaleDateString('en-US', {
      weekday: 'short',
      timeZone: 'UTC',
    })
    console.log(
      `refresh:seed-security-codes ${day}(${weekday}) UTC: three official sources written; review the snapshot diff`
    )
  } catch (error) {
    console.error(`refresh:seed-security-codes: ${error.message}`)
    process.exitCode = 1
  }
}
