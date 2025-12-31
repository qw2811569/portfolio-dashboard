#!/usr/bin/env node
// @ts-check
// Offline only: regenerates the inline authority from reviewed raw official sources.
import { readFileSync, writeFileSync } from 'node:fs'
import { BEGIN, END, renderEvidenceRegion } from './lib/market-calendar-source.mjs'
const file = 'src/lib/twse-holidays.js'
const source = readFileSync(file, 'utf8')
const start = source.indexOf(BEGIN)
const end = source.indexOf(END)
if (
  start < 0 ||
  end < start ||
  source.indexOf(BEGIN, start + 1) >= 0 ||
  source.indexOf(END, end + 1) >= 0
)
  throw new Error('calendar generation markers missing/duplicated')
writeFileSync(
  file,
  source.slice(0, start) + (await renderEvidenceRegion()) + source.slice(end + END.length)
)
console.log('market calendar regenerated offline')
