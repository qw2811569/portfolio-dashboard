// @ts-check
/**
 * JSON Canonicalization Scheme (RFC 8785) as the HPI stores use it (HPI §2.1 / §2.2):
 * the hash of a record is the hash of its canonical bytes, so two producers that
 * agree on content agree on the hash — and a value that has no canonical form
 * (a lone surrogate, a non-finite number, a BigInt) terminates instead of hashing.
 */
import { describe, expect, it } from 'vitest'
import { hashRecord, jcsStringify, sha256Hex } from '../../../api/_lib/jcs.js'

describe('api/_lib/jcs · RFC 8785 vectors', () => {
  it('sorts object keys by UTF-16 code units, not by code point or locale', () => {
    // RFC 8785 §3.2.3: "€" (U+20AC) sorts before "😀" (U+1F600, surrogate D83D)
    // and after "a"; with code-point ordering the emoji would still be last, but with a
    // locale compare the euro sign could move
    expect(jcsStringify({ '😀': 2, '€': 1, a: 3, é: 4 })).toBe('{"a":3,"é":4,"€":1,"😀":2}')
    // nested objects are canonicalised recursively; arrays keep their order
    expect(jcsStringify({ b: [{ z: 1, y: 2 }, 'x'], a: { d: null, c: true } })).toBe(
      '{"a":{"c":true,"d":null},"b":[{"y":2,"z":1},"x"]}'
    )
  })

  it('RFC 8785 §3.2.3 key-order vector: UTF-16 code units put U+1F600 (D83D DE00) BEFORE U+FB33', () => {
    // the official vector; a code-point comparator (or a locale compare) puts the emoji
    // (U+1F600) after דּ (U+FB33) — the a/é/€/😀 keys above cannot tell the two apart
    const input = {
      '\u20ac': 'Euro Sign',
      '\r': 'Carriage Return',
      '\ufb33': 'Hebrew Letter Dalet With Dagesh',
      1: 'One',
      '\ud83d\ude00': 'Emoji: Grinning Face',
      '\u0080': 'Control',
      '\u00f6': 'Latin Small Letter O With Diaeresis',
    }
    expect(jcsStringify(input)).toBe(
      '{"\\r":"Carriage Return","1":"One","\u0080":"Control","\u00f6":"Latin Small Letter O With Diaeresis","\u20ac":"Euro Sign","\ud83d\ude00":"Emoji: Grinning Face","\ufb33":"Hebrew Letter Dalet With Dagesh"}'
    )
    const byCodePoint = Object.keys(input).sort(
      (a, b) => [...a][0].codePointAt(0) - [...b][0].codePointAt(0)
    )
    expect(byCodePoint.slice(-2)).toEqual(['\ufb33', '\ud83d\ude00'])
  })

  it('serialises numbers as ES Number#toString: -0 is 0, exponents and big integers verbatim', () => {
    expect(jcsStringify({ n: -0 })).toBe('{"n":0}')
    expect(jcsStringify([1e21, 1e-7, 0.1, 9007199254740992, 123456789012345680000])).toBe(
      '[1e+21,1e-7,0.1,9007199254740992,123456789012345680000]'
    )
    expect(() => jcsStringify({ n: Number.NaN })).toThrow(/non-finite/u)
    expect(() => jcsStringify({ n: Number.POSITIVE_INFINITY })).toThrow(/non-finite/u)
    expect(() => jcsStringify({ n: 10n })).toThrow(/unsupported JSON value: bigint/u)
    expect(() => jcsStringify({ f() {} })).toThrow(/unsupported JSON value: function/u)
  })

  it('terminates on a lone surrogate in a string value or an object key (RFC 8785 §3.2.2.2)', () => {
    expect(() => jcsStringify({ s: '\ud800' })).toThrow(/lone surrogate in string value/u)
    expect(() => jcsStringify({ s: 'x\udc00y' })).toThrow(/lone surrogate in string value/u)
    expect(() => jcsStringify({ '\ud800': 1 })).toThrow(/lone surrogate in object key/u)
    expect(() => jcsStringify(['ok', ['\udfff']])).toThrow(/lone surrogate/u)
    // a PAIRED surrogate is a well-formed code point and serialises verbatim
    expect(jcsStringify({ s: '😀' })).toBe('{"s":"😀"}')
  })

  it('hashRecord is SHA-256 over the UTF-8 canonical bytes: key order and whitespace never change it', () => {
    const a = hashRecord({ rows: [{ code: '2330', qty: '1' }], portfolioId: 'me' })
    const b = hashRecord({ portfolioId: 'me', rows: [{ qty: '1', code: '2330' }] })
    expect(a).toBe(b)
    expect(a).toBe(sha256Hex('{"portfolioId":"me","rows":[{"code":"2330","qty":"1"}]}'))
    // frozen oracle computed OUTSIDE the module (`printf '%s' '<canonical>' | shasum -a 256`):
    // the expected value must never come from the production hash function (鐵律 16)
    expect(a).toBe('83101a598f9f957e66bb48083174d0d3b3801eb266e7421f6886830a2e57ece9')
    expect(a).toMatch(/^[0-9a-f]{64}$/u)
    expect(hashRecord({ portfolioId: 'me', rows: [{ code: '2330', qty: '2' }] })).not.toBe(a)
    // the hash is over bytes, not code units: the same non-ASCII key hashes as its UTF-8 form
    expect(hashRecord({ 台積電: 1 })).toBe(
      '43c132acf45bdc21215f9ddc2fd406d7024a0908ada2fea5816cf8420593805b'
    )
  })
})
