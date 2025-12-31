// @ts-check
import { parseAsOfMonthDay } from '../../../src/lib/asOfPresentation.js'

// Expected dates are supplied by the handwritten witness cases, never this parser.
export function observe(input) {
  return { value: parseAsOfMonthDay(input), operand: input }
}
