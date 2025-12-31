// Complete STOCK_DAY_ALL shape; synthetic values, not market observations.
export const priceFields = [
  'Date',
  'Code',
  'Name',
  'TradeVolume',
  'TradeValue',
  'OpeningPrice',
  'HighestPrice',
  'LowestPrice',
  'ClosingPrice',
  'Change',
  'Transaction',
]
export const priceRow = (overrides = {}) => ({
  Date: '1151007',
  Code: '2330',
  Name: '示例',
  TradeVolume: '1,000',
  TradeValue: '2,000',
  OpeningPrice: '10',
  HighestPrice: '12',
  LowestPrice: '9',
  ClosingPrice: '11.5',
  Change: '1.5',
  Transaction: '20',
  ...overrides,
})
