// @ts-check
import { describe, expect, it } from 'vitest'
import { getVerdictTone } from '../../../src/components/chips/chipsVerdictTone.js'

describe('getVerdictTone (production module)', () => {
  it.each([
    ['集中', 'cta'],
    ['沉澱', 'cta-soft'],
    ['背離', 'negative'],
    ['鬆動', 'negative'],
    ['觀察', 'iron'],
  ])('maps %s to %s', (verdict, tone) => {
    expect(getVerdictTone(verdict)).toBe(tone)
  })

  it.each([['未知'], [''], [undefined], [null]])('falls back to iron for %j', (verdict) => {
    expect(getVerdictTone(verdict)).toBe('iron')
  })
})
