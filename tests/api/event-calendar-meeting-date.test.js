// @vitest-environment node
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  companyAliases,
  hasMeetingChangeNotice,
  readMeetingDate,
} from '../../api/_lib/meeting-date.js'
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

describe('api/_lib/meeting-date.js — meeting-titles.json (175 cases × 9 publisher tails)', () => {
  it.each(fixture.cases.map((entry, index) => [index, entry]))(
    'case #%i [%s] %s',
    (_index, entry) => {
      const name = OFFICIAL_SECURITY_NAMES.get(entry.code) || ''
      const aliases = companyAliases(name)
      const toIso = makeToIso(entry.today)

      for (const tail of fixture.tails) {
        const title = `${entry.title}${tail}`
        const conference = readMeetingDate(title, { aliases, kind: 'conference', toIso })
        const shareholder = readMeetingDate(title, { aliases, kind: 'shareholder', toIso })
        const shareholderExtraordinary = readMeetingDate(title, {
          aliases,
          kind: 'shareholder-extraordinary',
          toIso,
        })

        if (entry.rule === 'must') {
          expect(conference, `conference for "${title}"`).toBe(entry.conference)
          expect(shareholder, `shareholder for "${title}"`).toBe(entry.shareholder)
          expect(shareholderExtraordinary, `shareholderExtraordinary for "${title}"`).toBe(
            entry.shareholderExtraordinary ?? null
          )
        } else if (entry.rule === 'never') {
          expect(conference, `conference should be null for "${title}"`).toBeNull()
          expect(shareholder, `shareholder should be null for "${title}"`).toBeNull()
          expect(
            shareholderExtraordinary,
            `shareholderExtraordinary should be null for "${title}"`
          ).toBeNull()
        } else {
          // mayMiss: either null, truth, or another true meeting date listed in alsoTrue.
          const allowed = [entry.truth, ...(Array.isArray(entry.alsoTrue) ? entry.alsoTrue : [])]
          if (conference !== null) {
            expect(allowed, `conference mayMiss for "${title}"`).toContain(conference)
          }
          if (shareholder !== null) {
            expect(allowed, `shareholder mayMiss for "${title}"`).toContain(shareholder)
          }
          if (shareholderExtraordinary !== null) {
            expect(allowed, `shareholderExtraordinary mayMiss for "${title}"`).toContain(
              shareholderExtraordinary
            )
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
        expect(
          readMeetingDate(title, { aliases, kind: 'shareholder-extraordinary', toIso }),
          `shareholder-extraordinary false positive: ${title}`
        ).toBeNull()
      }
    }
  })
})

describe('api/_lib/meeting-date.js — relative time targets after move/adjust verbs', () => {
  const aliases = companyAliases('台積電')
  const verbs = ['移至', '移到', '挪至', '挪到', '調整為']
  const targets = [
    '下週',
    '下周',
    '本週',
    '本周',
    '明天',
    '後天',
    '1月底',
    '12月底',
    '上午',
    '下午',
  ]

  it('detects all 5 verbs × relative time targets including space-separated forms', () => {
    for (const verb of verbs) {
      for (const target of targets) {
        const title = `台積電1/14法說會${verb}${target}`
        expect(hasMeetingChangeNotice(title, { aliases, kind: 'conference' }), title).toBe(true)
      }
    }
    expect(
      hasMeetingChangeNotice('台積電1/14法說會移至 下周', { aliases, kind: 'conference' })
    ).toBe(true)
    expect(
      hasMeetingChangeNotice('台積電1/14法說會調整為 下午', { aliases, kind: 'conference' })
    ).toBe(true)
  })

  it('keeps non-time targets and invalid months excluded', () => {
    expect(hasMeetingChangeNotice('目標價調整為1500元', { aliases, kind: 'conference' })).toBe(
      false
    )
    expect(hasMeetingChangeNotice('產能移至美國', { aliases, kind: 'conference' })).toBe(false)
    expect(
      hasMeetingChangeNotice('台積電1/14法說會移至13月底', { aliases, kind: 'conference' })
    ).toBe(false)
    expect(
      hasMeetingChangeNotice('台積電1/14法說會移至0月底', { aliases, kind: 'conference' })
    ).toBe(false)
  })
})
