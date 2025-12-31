// Schema transcribed from R1's official MI_MARGN 2026-06-12 body; values synthetic.
export const marginFields = [
  '代號',
  '名稱',
  '買進',
  '賣出',
  '現金償還',
  '前日餘額',
  '今日餘額',
  '次一營業日限額',
  '買進',
  '賣出',
  '現券償還',
  '前日餘額',
  '今日餘額',
  '次一營業日限額',
  '資券互抵',
  '註記',
]
export const marginGroups = [
  { title: '股票', span: 2 },
  { title: '融資', span: 6 },
  { title: '融券', span: 6 },
  { title: '', span: 1 },
  { title: '', span: 1 },
]
export const marginRow = (code = '2330') => [
  code,
  '示例',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '10',
  '11',
  '12',
  '13',
  '',
]
export const marginDetail = (data = [marginRow()]) => ({
  fields: [...marginFields],
  groups: marginGroups.map((group) => ({ ...group })),
  data,
})
export const marginPayload = (date = '20260612', data = [marginRow()]) => ({
  stat: 'OK',
  date,
  tables: [marginDetail(data)],
})
export const marginNoData = { stat: '很抱歉，沒有符合條件的資料' }
