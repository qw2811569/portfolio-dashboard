#!/usr/bin/env node
// @ts-check
/**
 * Backtest batch entry (was the Node heredoc inside scripts/backtest.sh; Codex R4 on
 * #1117: a shell file is not an importer the import graph can see, so the tracked
 * evidence for src/lib/backtestRuntime.js has to be a real module). The shell wrapper
 * keeps its CLI and just runs this file.
 */
import { createResearchRawFetchers } from './lib/finmind-research-cli.mjs'
import { createFinMindMethodRegistry } from '../src/lib/dataAdapters/finmindDatasetRegistry.js'
import { runBacktestBatch } from '../src/lib/backtestRuntime.js'

const research = createResearchRawFetchers(import.meta.url)
const date = process.env.BACKTEST_DATE || ''
const code = process.env.BACKTEST_CODE || 'all'
const rounds = Number(process.env.BACKTEST_ROUNDS || '10')

const report = await runBacktestBatch(
  {
    date: date || undefined,
    code,
    rounds,
  },
  {
    finmindRawMethods: createFinMindMethodRegistry(research.raw),
    fetchCustomFinMindRawDataset: research.custom,
  }
)

console.log(JSON.stringify(report, null, 2))
