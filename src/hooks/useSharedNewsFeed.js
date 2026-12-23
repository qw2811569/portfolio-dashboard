// @ts-check
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getHoldingDetailDisplayName } from '../lib/holdingDetailDossier.js'
import { getRelatedStockCode } from '../lib/newsItemContract.js'
import { buildIndustryNewsItemsFromNewsEvents } from '../lib/holdingIndustryNews.js'
import {
  sharedNewsFeedIdentity,
  readSharedNewsFeed,
  getSharedNewsQualityMode,
  subscribeSharedNewsFeed,
  requestSharedNewsFeed,
  mergeSharedNewsEvents,
  sharedNewsEmptyCopy,
  sharedHoldingNewsEmptyCopy,
} from '../lib/sharedNewsFeed.js'

const EMPTY = []

export function useSharedNewsFeed({
  holdings,
  holdingDossiers,
  newsEvents,
  detailStockCode,
  portfolioId,
  qualityPolicyMode = null,
}) {
  const [observedMode, setObservedMode] = useState(getSharedNewsQualityMode)
  const effectiveMode = qualityPolicyMode || observedMode
  const codesKey = sharedNewsFeedIdentity(holdings, effectiveMode, portfolioId).codesKey
  const identity = useMemo(
    () => sharedNewsFeedIdentity(codesKey.split(','), effectiveMode, portfolioId),
    [codesKey, effectiveMode, portfolioId]
  )
  const [adopted, setAdopted] = useState(null)
  const snapshot = adopted?.identity === identity.key ? adopted : null
  const snapshotRef = useRef(snapshot)
  snapshotRef.current = snapshot
  const events = useMemo(
    () => mergeSharedNewsEvents(newsEvents || EMPTY, snapshot),
    [newsEvents, snapshot]
  )
  const load = useCallback(() => {
    // Only this consumer's new demand retires its expired snapshot; other active consumers keep theirs.
    if (!readSharedNewsFeed(identity)) setAdopted(null)
    return requestSharedNewsFeed(identity.codes, identity.mode, identity.scope).then(
      () => undefined
    )
  }, [identity])
  useEffect(
    () =>
      subscribeSharedNewsFeed(identity, (next) => {
        if (next && !next.payload.error) setObservedMode(next.payload.metadata.qualityPolicyMode)
        setAdopted(next)
      }),
    [identity]
  )
  // Evaluate cache once per demand boundary. Resolution/rerender/TTL never creates a demand.
  useEffect(() => {
    if (!detailStockCode || !identity.codesKey) return
    const holding = holdings.find((row) => getRelatedStockCode(row) === detailStockCode)
    const dossier = holdingDossiers?.find((row) => getRelatedStockCode(row) === detailStockCode)
    const items = buildIndustryNewsItemsFromNewsEvents({
      stockCode: detailStockCode,
      stockName: getHoldingDetailDisplayName({ holding, dossier, code: detailStockCode }),
      newsEvents: events,
    })
    const hasCurrentDayItem = items.some((item) => item.dayDelta >= 0)
    if (items.length === 0 || (!snapshotRef.current && !hasCurrentDayItem)) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- ticket=1128 reason=only drawer entry or request identity creates an extra demand, not event resolution or rerender
  }, [detailStockCode, identity, load])
  const displayNameByCode = useMemo(
    () =>
      Object.fromEntries(
        identity.codes.map((code) => [
          code,
          getHoldingDetailDisplayName({
            holding: holdings.find((row) => getRelatedStockCode(row) === code),
            dossier: holdingDossiers?.find((row) => getRelatedStockCode(row) === code),
            code,
          }),
        ])
      ),
    [holdings, holdingDossiers, identity]
  )
  const emptyCopyByCode = useMemo(
    () => sharedNewsEmptyCopy(snapshot, events, identity.codes, displayNameByCode),
    [snapshot, events, identity, displayNameByCode]
  )
  const holdingEmptyCopyByCode = useMemo(
    () => sharedHoldingNewsEmptyCopy(snapshot, events, identity.codes, displayNameByCode),
    [snapshot, events, identity, displayNameByCode]
  )
  return { events, emptyCopyByCode, holdingEmptyCopyByCode, load }
}
