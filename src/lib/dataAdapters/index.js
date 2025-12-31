export {
  getCompanyData,
  getSupplyChain,
  getThemes,
  getThemesForStock,
  getStocksInTheme,
  getCompanyDescription,
  getCompanyWikilinks,
} from './coverageAdapter.js'

export {
  createEmptyCompanyData,
  createEmptySupplyChain,
  createEmptyTheme,
  mergeCompanyData,
} from './types.js'

export {
  fetchQuotes,
  fetchInstitutional,
  fetchMonthlyRevenue,
  fetchAnnouncements,
  fetchCompanyData,
} from './twsePublicAdapter.js'

export { fetchShareholdingFromOfficial } from './twseShareholdingAdapter.js'
export {
  fetchShareholdingFromOfficialSourceResult,
  twseShareholdingSourceAdapter,
  tpexShareholdingSourceAdapter,
} from './twseShareholdingAdapter.js'

export {
  fetchRiskFromOfficial,
  fetchRiskFromOfficialSourceResult,
  twseRiskSourceAdapter,
  tpexRiskSourceAdapter,
} from './twseRiskAdapter.js'

export {
  SOURCE_PROVENANCE_SOURCES,
  SOURCE_FRESHNESS_STATES,
  attachSourceProvenance,
  createSourceResult,
  createStockDataSource,
  isSourceProvenance,
  normalizeFallbackReason,
  normalizeSourceFreshness,
  normalizeSourceName,
  normalizeSourceProvenance,
  readSourceProvenance,
  fetchMonthlyRevenueMultiSource,
} from './sourceAdapter.js'

export { tryMultiSource } from './multiSourceFallback.js'
export { fetchFinMindRevenueRow } from './finmindRevenueAdapter.js'

export {
  fetchInstitutionalChip,
  fetchMarginTrading,
  fetchAdjustedPriceHistory,
  fetchValuationHistory,
  fetchFinancialStatements,
  fetchBalanceSheet,
  fetchCashFlowStatements,
  fetchDividendHistory,
  fetchDividendResults,
  fetchRevenueHistory,
  fetchShareholdingHistory,
  fetchStockNews,
  fetchStockDossierData,
  fetchStockDossierDataState,
  fetchFinMindDatasetSourceResult,
  createFinMindSourceAdapter,
  finmindSourceAdapterRegistry,
  fetchFinMindDataset,
  fetchFinMindDatasetState,
  fetchFinMindRawDataset,
  fetchCustomFinMindRawDataset,
  FINMIND_DATASET_REGISTRY,
  FINMIND_DATASET_KEYS,
  FINMIND_DOSSIER_DATASET_PLAN,
  createFinMindMethodRegistry,
} from './finmindAdapter.js'
