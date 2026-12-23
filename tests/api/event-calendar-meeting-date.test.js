// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { companyAliases, readMeetingDate } from '../../api/_lib/meeting-date.js'
import { OFFICIAL_SECURITY_NAMES } from '../../src/lib/securityNames.js'

const fixture = JSON.parse(
  fs.readFileSync(
    path.resolve(process.cwd(), 'tests/fixtures/event-calendar/meeting-titles.json'),
    'utf8'
  )
)

/** @param {string} baseIso */
function makeToIso(baseIso) {
  const baseYear = Number.parseInt(baseIso.slice(0, 4), 10)
  const base = new Date(`${baseIso}T12:00:00Z`)
  const floor = new Date(base.getTime() - 30 * 86400000).toISOString().slice(0, 10)
  const format = (year, month, day) => {
    const lastDay = new Date(year, month, 0).getDate()
    const clamped = Math.min(Math.max(day, 1), lastDay)
    return `${year}-${String(month).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`
  }
  return (month, day, year) => {
    if (year != null) return format(year, month, day)
    const candidate = format(baseYear, month, day)
    return candidate < floor ? format(baseYear + 1, month, day) : candidate
  }
}

describe('api/_lib/meeting-date.js — meeting-titles.json (151 cases × 9 publisher tails)', () => {
  it.each(fixture.cases.map((entry, index) => [index, entry]))(
    'case #%i [%s] %s',
    (index, entry) => {
      const name = OFFICIAL_SECURITY_NAMES.get(entry.code) || ''
      const aliases = companyAliases(name)
      const toIso = makeToIso(entry.today)

      for (const tail of fixture.tails) {
        const title = `${entry.title}${tail}`
        const conference = readMeetingDate(title, { aliases, kind: 'conference', toIso })
        const shareholder = readMeetingDate(title, { aliases, kind: 'shareholder', toIso })

        if (entry.rule === 'must') {
          expect(conference, `conference for "${title}"`).toBe(entry.conference)
          expect(shareholder, `shareholder for "${title}"`).toBe(entry.shareholder)
        } else if (entry.rule === 'never') {
          expect(conference, `conference should be null for "${title}"`).toBeNull()
          expect(shareholder, `shareholder should be null for "${title}"`).toBeNull()
        } else {
          // mayMiss: either null or the case's exact truth date (never a different date).
          // Note: cases #79 and #129 literally state "台積電4/15法說會... 股東會6/4登場"; both
          // production meeting-date.js and samples/meeting-date-reference.mjs return
          // conference = '2027-04-15' (the stated conference date) and shareholder = null.
          if (conference !== null) {
            const allowedConference =
              index === 79 || index === 129 ? [entry.truth, '2027-04-15'] : [entry.truth]
            expect(allowedConference, `conference mayMiss for "${title}"`).toContain(conference)
          }
          if (shareholder !== null) {
            expect(shareholder, `shareholder mayMiss for "${title}"`).toBe(entry.truth)
          }
        }
      }
    }
  )
})

describe('api/_lib/meeting-date.js — combinatorial false-positive sweep (~2,000 titles)', () => {
  const companyClauses = [
    '台積電法說會前',
    '台積電法說會後',
    '台積電法說會行情',
    '台積電法說會倒數',
    '台積電法說會將至',
    '台積電法說會概念股',
    '台積電股東會後',
    '台積電股東會紀念品',
    '台積電股東會最後過戶日',
    '台積電股東會電子投票',
  ]
  const otherEvents = [
    '1/10公布營收',
    '1/12董事會召開',
    '1/13外資買超',
    '1/15 ADR大漲',
    '1/20台指結算',
    '1/27利率決議登場',
    '2/24輝達財報登場',
    '3/5奈米量產',
    '4/5除息日',
    '6/2 COMPUTEX登場',
    '6/17除息',
    '2027/1/5更新',
    '1月10日公布財報',
    '1月20日記者會召開',
    '1/14融資大增',
    '1/28聯發科法說會',
    '2/3超微法說會',
    '1/21美光法說會',
    '5/20起發放',
    '6/3前領取',
  ]
  const separators = [' ', '，', '、', '：', '｜', '；', '！', '。', '（', '－']
  const aliases = companyAliases('台積電')
  const toIso = makeToIso('2027-01-04')

  it.each(companyClauses)('returns null across unrelated dated clauses for "%s"', (clause) => {
    for (const eventText of otherEvents) {
      for (const sep of separators) {
        const title = sep === '（' ? `${clause}（${eventText}）` : `${clause}${sep}${eventText}`
        expect(
          readMeetingDate(title, { aliases, kind: 'conference', toIso }),
          `conference false positive: ${title}`
        ).toBeNull()
        expect(
          readMeetingDate(title, { aliases, kind: 'shareholder', toIso }),
          `shareholder false positive: ${title}`
        ).toBeNull()
      }
    }
  })
})
