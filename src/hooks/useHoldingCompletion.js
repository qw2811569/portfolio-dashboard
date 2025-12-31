// @ts-check
import { useEffect, useMemo, useState } from 'react'
import {
  buildHoldingCompletion,
  completionBook,
  readCompletionHistory,
} from '../lib/holdingCompletion.js'

/** Dataset/history reads are independent of freshness and never use seeded fallbacks. */
export function useHoldingCompletion({
  portfolioId,
  readings,
  datasetPortfolioId,
  targets,
  fundamentals,
  dossiers,
}) {
  const { scope } = completionBook(readings, portfolioId)
  // Persisted datasets are JSON records. Equal records from a recomputing caller
  // must not start an async read/setState loop just because references changed.
  const datasetRevision = useMemo(
    () => JSON.stringify([targets, fundamentals]),
    [targets, fundamentals]
  )
  const [read, setRead] = useState(null)
  useEffect(() => {
    let cancelled = false
    readCompletionHistory(portfolioId).then((history) => {
      if (!cancelled) setRead({ scope, history, datasetRevision })
    })
    return () => {
      cancelled = true
    }
  }, [portfolioId, scope, datasetRevision])
  // A render after a switch/edit cannot consume a previous effect's result.
  const current = read?.scope === scope && read.datasetRevision === datasetRevision
  return useMemo(
    () =>
      buildHoldingCompletion({
        portfolioId,
        readings,
        history: current ? read.history : null,
        live:
          current && datasetPortfolioId === portfolioId
            ? { portfolioId, scope, targets, fundamentals, dossiers }
            : null,
      }),
    [
      portfolioId,
      readings,
      current,
      read,
      datasetPortfolioId,
      scope,
      targets,
      fundamentals,
      dossiers,
    ]
  )
}
