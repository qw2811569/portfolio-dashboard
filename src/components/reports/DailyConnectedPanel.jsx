// @ts-check
import { createElement as h } from 'react'
import { usePortfolioPanelsData } from '../../contexts/PortfolioPanelsContext.jsx'
import { resolveLastClosedTradingDay } from '../../lib/dailyReportRuntimeSelection.js'
import { DailyReportPanel } from './DailyReportPanel.jsx'

export function DailyConnectedPanel(props) {
  const shared = usePortfolioPanelsData()
  return h(DailyReportPanel, {
    ...props,
    historyReadings: shared.dashboard?.portfolioReadings,
    historyServerToday: shared.dashboard?.marketPriceSync?.serverToday || null,
    lastClosedTradingDay: resolveLastClosedTradingDay(),
  })
}
