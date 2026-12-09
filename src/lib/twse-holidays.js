// @ts-check

// Annual stock-market schedule authority. Generated offline, never fetched at runtime.
// BEGIN GENERATED MARKET CALENDAR
export const MARKET_CALENDAR_YEARS = [2021, 2022, 2023, 2024, 2025, 2026, 2027]
export const MARKET_CALENDAR_RECORDS = [
  { date: '2021-01-01', status: 'closed', refs: ['twse-2021#row=0', 'tpex-html-2021#row=1'] },
  { date: '2021-01-04', status: 'open', refs: ['twse-2021#row=1', 'tpex-html-2021#row=2'] },
  { date: '2021-02-05', status: 'open', refs: ['twse-2021#row=2', 'tpex-html-2021#row=4'] },
  {
    date: '2021-02-08',
    status: 'settlement-only',
    refs: ['twse-2021#row=3', 'tpex-html-2021#row=4'],
  },
  {
    date: '2021-02-09',
    status: 'settlement-only',
    refs: ['twse-2021#row=4', 'tpex-html-2021#row=4'],
  },
  { date: '2021-02-10', status: 'closed', refs: ['twse-2021#row=5', 'tpex-html-2021#row=7'] },
  { date: '2021-02-11', status: 'closed', refs: ['twse-2021#row=6', 'tpex-html-2021#row=8'] },
  { date: '2021-02-12', status: 'closed', refs: ['twse-2021#row=7', 'tpex-html-2021#row=9'] },
  { date: '2021-02-13', status: 'closed', refs: ['twse-2021#row=8', 'tpex-html-2021#row=9'] },
  { date: '2021-02-14', status: 'closed', refs: ['twse-2021#row=9', 'tpex-html-2021#row=9'] },
  { date: '2021-02-15', status: 'closed', refs: ['twse-2021#row=10', 'tpex-html-2021#row=9'] },
  { date: '2021-02-16', status: 'closed', refs: ['twse-2021#row=11', 'tpex-html-2021#row=9'] },
  { date: '2021-02-17', status: 'open', refs: ['twse-2021#row=12', 'tpex-html-2021#row=10'] },
  { date: '2021-02-28', status: 'closed', refs: ['twse-2021#row=13', 'tpex-html-2021#row=11'] },
  { date: '2021-03-01', status: 'closed', refs: ['twse-2021#row=14', 'tpex-html-2021#row=11'] },
  { date: '2021-04-02', status: 'closed', refs: ['twse-2021#row=15', 'tpex-html-2021#row=12'] },
  { date: '2021-04-03', status: 'closed', refs: ['twse-2021#row=16', 'tpex-html-2021#row=12'] },
  { date: '2021-04-04', status: 'closed', refs: ['twse-2021#row=17', 'tpex-html-2021#row=12'] },
  { date: '2021-04-05', status: 'closed', refs: ['twse-2021#row=18', 'tpex-html-2021#row=12'] },
  { date: '2021-04-30', status: 'closed', refs: ['twse-2021#row=19', 'tpex-html-2021#row=13'] },
  { date: '2021-05-01', status: 'closed', refs: ['twse-2021#row=20', 'tpex-html-2021#row=13'] },
  { date: '2021-06-14', status: 'closed', refs: ['twse-2021#row=21', 'tpex-html-2021#row=14'] },
  { date: '2021-09-20', status: 'closed', refs: ['twse-2021#row=22', 'tpex-html-2021#row=15'] },
  { date: '2021-09-21', status: 'closed', refs: ['twse-2021#row=23', 'tpex-html-2021#row=15'] },
  { date: '2021-10-10', status: 'closed', refs: ['twse-2021#row=24', 'tpex-html-2021#row=16'] },
  { date: '2021-10-11', status: 'closed', refs: ['twse-2021#row=25', 'tpex-html-2021#row=16'] },
  { date: '2021-12-31', status: 'closed', refs: ['twse-2021#row=26', 'tpex-html-2021#row=17'] },
  { date: '2022-01-01', status: 'closed', refs: ['twse-2022#row=0', 'tpex-html-2022#row=1'] },
  { date: '2022-01-03', status: 'open', refs: ['twse-2022#row=1', 'tpex-html-2022#row=2'] },
  { date: '2022-01-26', status: 'open', refs: ['twse-2022#row=2', 'tpex-html-2022#row=4'] },
  {
    date: '2022-01-27',
    status: 'settlement-only',
    refs: ['twse-2022#row=3', 'tpex-html-2022#row=4'],
  },
  {
    date: '2022-01-28',
    status: 'settlement-only',
    refs: ['twse-2022#row=4', 'tpex-html-2022#row=4'],
  },
  { date: '2022-01-31', status: 'closed', refs: ['twse-2022#row=5', 'tpex-html-2022#row=7'] },
  { date: '2022-02-01', status: 'closed', refs: ['twse-2022#row=6', 'tpex-html-2022#row=8'] },
  { date: '2022-02-02', status: 'closed', refs: ['twse-2022#row=7', 'tpex-html-2022#row=8'] },
  { date: '2022-02-03', status: 'closed', refs: ['twse-2022#row=8', 'tpex-html-2022#row=8'] },
  { date: '2022-02-04', status: 'closed', refs: ['twse-2022#row=9', 'tpex-html-2022#row=8'] },
  { date: '2022-02-07', status: 'open', refs: ['twse-2022#row=10', 'tpex-html-2022#row=9'] },
  { date: '2022-02-28', status: 'closed', refs: ['twse-2022#row=11', 'tpex-html-2022#row=10'] },
  { date: '2022-04-04', status: 'closed', refs: ['twse-2022#row=12', 'tpex-html-2022#row=11'] },
  { date: '2022-04-05', status: 'closed', refs: ['twse-2022#row=13', 'tpex-html-2022#row=11'] },
  { date: '2022-05-01', status: 'closed', refs: ['twse-2022#row=14', 'tpex-html-2022#row=12'] },
  { date: '2022-05-02', status: 'closed', refs: ['twse-2022#row=15', 'tpex-html-2022#row=12'] },
  { date: '2022-06-03', status: 'closed', refs: ['twse-2022#row=16', 'tpex-html-2022#row=13'] },
  { date: '2022-09-09', status: 'closed', refs: ['twse-2022#row=17', 'tpex-html-2022#row=14'] },
  { date: '2022-09-10', status: 'closed', refs: ['twse-2022#row=18', 'tpex-html-2022#row=14'] },
  { date: '2022-10-10', status: 'closed', refs: ['twse-2022#row=19', 'tpex-html-2022#row=15'] },
  { date: '2023-01-01', status: 'closed', refs: ['twse-2023#row=0', 'tpex-html-2023#row=1'] },
  { date: '2023-01-02', status: 'closed', refs: ['twse-2023#row=1', 'tpex-html-2023#row=1'] },
  { date: '2023-01-03', status: 'open', refs: ['twse-2023#row=2', 'tpex-html-2023#row=2'] },
  { date: '2023-01-17', status: 'open', refs: ['twse-2023#row=3', 'tpex-html-2023#row=4'] },
  {
    date: '2023-01-18',
    status: 'settlement-only',
    refs: ['twse-2023#row=4', 'tpex-html-2023#row=4'],
  },
  {
    date: '2023-01-19',
    status: 'settlement-only',
    refs: ['twse-2023#row=5', 'tpex-html-2023#row=4'],
  },
  { date: '2023-01-20', status: 'closed', refs: ['twse-2023#row=6', 'tpex-html-2023#row=7'] },
  { date: '2023-01-21', status: 'closed', refs: ['twse-2023#row=7', 'tpex-html-2023#row=8'] },
  { date: '2023-01-22', status: 'closed', refs: ['twse-2023#row=8', 'tpex-html-2023#row=9'] },
  { date: '2023-01-23', status: 'closed', refs: ['twse-2023#row=9', 'tpex-html-2023#row=9'] },
  { date: '2023-01-24', status: 'closed', refs: ['twse-2023#row=10', 'tpex-html-2023#row=9'] },
  { date: '2023-01-25', status: 'closed', refs: ['twse-2023#row=11', 'tpex-html-2023#row=9'] },
  { date: '2023-01-26', status: 'closed', refs: ['twse-2023#row=12', 'tpex-html-2023#row=9'] },
  { date: '2023-01-27', status: 'closed', refs: ['twse-2023#row=13', 'tpex-html-2023#row=9'] },
  { date: '2023-01-30', status: 'open', refs: ['twse-2023#row=14', 'tpex-html-2023#row=10'] },
  { date: '2023-02-27', status: 'closed', refs: ['twse-2023#row=15', 'tpex-html-2023#row=11'] },
  { date: '2023-02-28', status: 'closed', refs: ['twse-2023#row=16', 'tpex-html-2023#row=11'] },
  { date: '2023-04-03', status: 'closed', refs: ['twse-2023#row=17', 'tpex-html-2023#row=12'] },
  { date: '2023-04-04', status: 'closed', refs: ['twse-2023#row=18', 'tpex-html-2023#row=12'] },
  { date: '2023-04-05', status: 'closed', refs: ['twse-2023#row=19', 'tpex-html-2023#row=13'] },
  { date: '2023-05-01', status: 'closed', refs: ['twse-2023#row=20', 'tpex-html-2023#row=14'] },
  { date: '2023-06-22', status: 'closed', refs: ['twse-2023#row=21', 'tpex-html-2023#row=15'] },
  { date: '2023-06-23', status: 'closed', refs: ['twse-2023#row=22', 'tpex-html-2023#row=15'] },
  { date: '2023-09-29', status: 'closed', refs: ['twse-2023#row=23', 'tpex-html-2023#row=16'] },
  { date: '2023-10-09', status: 'closed', refs: ['twse-2023#row=24', 'tpex-html-2023#row=17'] },
  { date: '2023-10-10', status: 'closed', refs: ['twse-2023#row=25', 'tpex-html-2023#row=17'] },
  { date: '2024-01-01', status: 'closed', refs: ['twse-2024#row=0', 'tpex-html-2024#row=1'] },
  { date: '2024-01-02', status: 'open', refs: ['twse-2024#row=1', 'tpex-html-2024#row=2'] },
  { date: '2024-02-05', status: 'open', refs: ['twse-2024#row=2', 'tpex-html-2024#row=4'] },
  {
    date: '2024-02-06',
    status: 'settlement-only',
    refs: ['twse-2024#row=3', 'tpex-html-2024#row=4'],
  },
  {
    date: '2024-02-07',
    status: 'settlement-only',
    refs: ['twse-2024#row=4', 'tpex-html-2024#row=4'],
  },
  { date: '2024-02-08', status: 'closed', refs: ['twse-2024#row=5', 'tpex-html-2024#row=7'] },
  { date: '2024-02-09', status: 'closed', refs: ['twse-2024#row=6', 'tpex-html-2024#row=8'] },
  { date: '2024-02-10', status: 'closed', refs: ['twse-2024#row=7', 'tpex-html-2024#row=9'] },
  { date: '2024-02-11', status: 'closed', refs: ['twse-2024#row=8', 'tpex-html-2024#row=9'] },
  { date: '2024-02-12', status: 'closed', refs: ['twse-2024#row=9', 'tpex-html-2024#row=9'] },
  { date: '2024-02-13', status: 'closed', refs: ['twse-2024#row=10', 'tpex-html-2024#row=9'] },
  { date: '2024-02-14', status: 'closed', refs: ['twse-2024#row=11', 'tpex-html-2024#row=9'] },
  { date: '2024-02-15', status: 'open', refs: ['twse-2024#row=12', 'tpex-html-2024#row=10'] },
  { date: '2024-02-28', status: 'closed', refs: ['twse-2024#row=13', 'tpex-html-2024#row=11'] },
  { date: '2024-04-04', status: 'closed', refs: ['twse-2024#row=14', 'tpex-html-2024#row=12'] },
  { date: '2024-04-05', status: 'closed', refs: ['twse-2024#row=15', 'tpex-html-2024#row=12'] },
  { date: '2024-05-01', status: 'closed', refs: ['twse-2024#row=16', 'tpex-html-2024#row=13'] },
  { date: '2024-06-10', status: 'closed', refs: ['twse-2024#row=17', 'tpex-html-2024#row=14'] },
  { date: '2024-09-17', status: 'closed', refs: ['twse-2024#row=18', 'tpex-html-2024#row=15'] },
  { date: '2024-10-10', status: 'closed', refs: ['twse-2024#row=19', 'tpex-html-2024#row=16'] },
  { date: '2025-01-01', status: 'closed', refs: ['twse-2025#row=0', 'tpex-html-2025#row=1'] },
  { date: '2025-01-02', status: 'open', refs: ['twse-2025#row=1', 'tpex-html-2025#row=2'] },
  { date: '2025-01-22', status: 'open', refs: ['twse-2025#row=2', 'tpex-html-2025#row=4'] },
  {
    date: '2025-01-23',
    status: 'settlement-only',
    refs: ['twse-2025#row=3', 'tpex-html-2025#row=4'],
  },
  {
    date: '2025-01-24',
    status: 'settlement-only',
    refs: ['twse-2025#row=4', 'tpex-html-2025#row=4'],
  },
  { date: '2025-01-27', status: 'closed', refs: ['twse-2025#row=5', 'tpex-html-2025#row=7'] },
  { date: '2025-01-28', status: 'closed', refs: ['twse-2025#row=6', 'tpex-html-2025#row=8'] },
  { date: '2025-01-29', status: 'closed', refs: ['twse-2025#row=7', 'tpex-html-2025#row=9'] },
  { date: '2025-01-30', status: 'closed', refs: ['twse-2025#row=8', 'tpex-html-2025#row=9'] },
  { date: '2025-01-31', status: 'closed', refs: ['twse-2025#row=9', 'tpex-html-2025#row=9'] },
  { date: '2025-02-03', status: 'open', refs: ['twse-2025#row=10', 'tpex-html-2025#row=10'] },
  { date: '2025-02-28', status: 'closed', refs: ['twse-2025#row=11', 'tpex-html-2025#row=11'] },
  { date: '2025-04-03', status: 'closed', refs: ['twse-2025#row=12', 'tpex-html-2025#row=12'] },
  { date: '2025-04-04', status: 'closed', refs: ['twse-2025#row=13', 'tpex-html-2025#row=12'] },
  { date: '2025-05-01', status: 'closed', refs: ['twse-2025#row=14', 'tpex-html-2025#row=13'] },
  { date: '2025-05-30', status: 'closed', refs: ['twse-2025#row=15', 'tpex-html-2025#row=14'] },
  { date: '2025-05-31', status: 'closed', refs: ['twse-2025#row=16', 'tpex-html-2025#row=14'] },
  { date: '2025-09-28', status: 'closed', refs: ['twse-2025#row=17', 'tpex-html-2025#row=15'] },
  { date: '2025-09-29', status: 'closed', refs: ['twse-2025#row=18', 'tpex-html-2025#row=15'] },
  { date: '2025-10-06', status: 'closed', refs: ['twse-2025#row=19', 'tpex-html-2025#row=16'] },
  { date: '2025-10-10', status: 'closed', refs: ['twse-2025#row=20', 'tpex-html-2025#row=17'] },
  { date: '2025-10-24', status: 'closed', refs: ['twse-2025#row=21', 'tpex-html-2025#row=18'] },
  { date: '2025-10-25', status: 'closed', refs: ['twse-2025#row=22', 'tpex-html-2025#row=18'] },
  { date: '2025-12-25', status: 'closed', refs: ['twse-2025#row=23', 'tpex-html-2025#row=19'] },
  { date: '2026-01-01', status: 'closed', refs: ['twse-2026#row=0', 'tpex-html-2026#row=1'] },
  { date: '2026-01-02', status: 'open', refs: ['twse-2026#row=1', 'tpex-html-2026#row=2'] },
  { date: '2026-02-11', status: 'open', refs: ['twse-2026#row=2', 'tpex-html-2026#row=4'] },
  {
    date: '2026-02-12',
    status: 'settlement-only',
    refs: ['twse-2026#row=3', 'tpex-html-2026#row=4'],
  },
  {
    date: '2026-02-13',
    status: 'settlement-only',
    refs: ['twse-2026#row=4', 'tpex-html-2026#row=4'],
  },
  { date: '2026-02-15', status: 'closed', refs: ['twse-2026#row=5', 'tpex-html-2026#row=7'] },
  { date: '2026-02-16', status: 'closed', refs: ['twse-2026#row=6', 'tpex-html-2026#row=7'] },
  { date: '2026-02-17', status: 'closed', refs: ['twse-2026#row=7', 'tpex-html-2026#row=7'] },
  { date: '2026-02-18', status: 'closed', refs: ['twse-2026#row=8', 'tpex-html-2026#row=7'] },
  { date: '2026-02-19', status: 'closed', refs: ['twse-2026#row=9', 'tpex-html-2026#row=7'] },
  { date: '2026-02-20', status: 'closed', refs: ['twse-2026#row=10', 'tpex-html-2026#row=7'] },
  { date: '2026-02-23', status: 'open', refs: ['twse-2026#row=11', 'tpex-html-2026#row=8'] },
  { date: '2026-02-27', status: 'closed', refs: ['twse-2026#row=12', 'tpex-html-2026#row=9'] },
  { date: '2026-02-28', status: 'closed', refs: ['twse-2026#row=13', 'tpex-html-2026#row=10'] },
  { date: '2026-04-03', status: 'closed', refs: ['twse-2026#row=14', 'tpex-html-2026#row=11'] },
  { date: '2026-04-04', status: 'closed', refs: ['twse-2026#row=15', 'tpex-html-2026#row=12'] },
  { date: '2026-04-05', status: 'closed', refs: ['twse-2026#row=16', 'tpex-html-2026#row=13'] },
  { date: '2026-04-06', status: 'closed', refs: ['twse-2026#row=17', 'tpex-html-2026#row=14'] },
  { date: '2026-05-01', status: 'closed', refs: ['twse-2026#row=18', 'tpex-html-2026#row=15'] },
  { date: '2026-06-19', status: 'closed', refs: ['twse-2026#row=19', 'tpex-html-2026#row=16'] },
  { date: '2026-09-25', status: 'closed', refs: ['twse-2026#row=20', 'tpex-html-2026#row=17'] },
  { date: '2026-09-28', status: 'closed', refs: ['twse-2026#row=21', 'tpex-html-2026#row=18'] },
  { date: '2026-10-09', status: 'closed', refs: ['twse-2026#row=22', 'tpex-html-2026#row=19'] },
  { date: '2026-10-10', status: 'closed', refs: ['twse-2026#row=23', 'tpex-html-2026#row=20'] },
  { date: '2026-10-25', status: 'closed', refs: ['twse-2026#row=24', 'tpex-html-2026#row=21'] },
  { date: '2026-10-26', status: 'closed', refs: ['twse-2026#row=25', 'tpex-html-2026#row=22'] },
  { date: '2026-12-25', status: 'closed', refs: ['twse-2026#row=26', 'tpex-html-2026#row=23'] },
  { date: '2027-01-01', status: 'closed', refs: ['twse-2027#row=0', 'tpex-html-2027#row=1'] },
  { date: '2027-01-04', status: 'open', refs: ['twse-2027#row=1', 'tpex-html-2027#row=2'] },
  { date: '2027-02-01', status: 'open', refs: ['twse-2027#row=2', 'tpex-html-2027#row=4'] },
  {
    date: '2027-02-02',
    status: 'settlement-only',
    refs: ['twse-2027#row=3', 'tpex-html-2027#row=4'],
  },
  {
    date: '2027-02-03',
    status: 'settlement-only',
    refs: ['twse-2027#row=4', 'tpex-html-2027#row=4'],
  },
  { date: '2027-02-04', status: 'closed', refs: ['twse-2027#row=5', 'tpex-html-2027#row=7'] },
  { date: '2027-02-05', status: 'closed', refs: ['twse-2027#row=6', 'tpex-html-2027#row=7'] },
  { date: '2027-02-06', status: 'closed', refs: ['twse-2027#row=7', 'tpex-html-2027#row=7'] },
  { date: '2027-02-07', status: 'closed', refs: ['twse-2027#row=8', 'tpex-html-2027#row=7'] },
  { date: '2027-02-08', status: 'closed', refs: ['twse-2027#row=9', 'tpex-html-2027#row=7'] },
  { date: '2027-02-09', status: 'closed', refs: ['twse-2027#row=10', 'tpex-html-2027#row=7'] },
  { date: '2027-02-10', status: 'closed', refs: ['twse-2027#row=11', 'tpex-html-2027#row=7'] },
  { date: '2027-02-11', status: 'open', refs: ['twse-2027#row=12', 'tpex-html-2027#row=8'] },
  { date: '2027-02-28', status: 'closed', refs: ['twse-2027#row=13', 'tpex-html-2027#row=9'] },
  { date: '2027-03-01', status: 'closed', refs: ['twse-2027#row=14', 'tpex-html-2027#row=10'] },
  { date: '2027-04-04', status: 'closed', refs: ['twse-2027#row=15', 'tpex-html-2027#row=11'] },
  { date: '2027-04-05', status: 'closed', refs: ['twse-2027#row=16', 'tpex-html-2027#row=12'] },
  { date: '2027-04-06', status: 'closed', refs: ['twse-2027#row=17', 'tpex-html-2027#row=13'] },
  { date: '2027-04-30', status: 'closed', refs: ['twse-2027#row=18', 'tpex-html-2027#row=14'] },
  { date: '2027-05-01', status: 'closed', refs: ['twse-2027#row=19', 'tpex-html-2027#row=15'] },
  { date: '2027-06-09', status: 'closed', refs: ['twse-2027#row=20', 'tpex-html-2027#row=16'] },
  { date: '2027-09-15', status: 'closed', refs: ['twse-2027#row=21', 'tpex-html-2027#row=17'] },
  { date: '2027-09-28', status: 'closed', refs: ['twse-2027#row=22', 'tpex-html-2027#row=18'] },
  { date: '2027-10-10', status: 'closed', refs: ['twse-2027#row=23', 'tpex-html-2027#row=19'] },
  { date: '2027-10-11', status: 'closed', refs: ['twse-2027#row=24', 'tpex-html-2027#row=20'] },
  { date: '2027-10-25', status: 'closed', refs: ['twse-2027#row=25', 'tpex-html-2027#row=21'] },
  { date: '2027-12-24', status: 'closed', refs: ['twse-2027#row=26', 'tpex-html-2027#row=22'] },
  { date: '2027-12-25', status: 'closed', refs: ['twse-2027#row=27', 'tpex-html-2027#row=23'] },
  { date: '2027-12-31', status: 'closed', refs: ['twse-2027#row=28', 'tpex-html-2027#row=24'] },
]
export const MARKET_CALENDAR_SOURCES = [
  {
    id: 'twse-2021',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20210101',
    sha256: 'cc048d412679032846398c796975bbbb14339e1ad657efbb4c97c252495cc876',
    acquiredAt: '2026-10-10T09:42:49.527915+00:00',
  },
  {
    id: 'tpex-html-2021',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_110.htm',
    sha256: '568becb7484d5f964b7a2cb971dfba77aecc85eef378d8392a0897cabf1633ad',
    acquiredAt: '2026-10-10T09:44:25.487437+00:00',
  },
  {
    id: 'twse-2022',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20220101',
    sha256: 'c49edf8212319a24ce1a964e4997b86409971c79cc300bb3e614749ccf7bce8d',
    acquiredAt: '2026-10-10T09:43:07.757339+00:00',
  },
  {
    id: 'tpex-html-2022',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_111.htm',
    sha256: '7bc7da269f04f5d9c2454a362e7ecec8b80fd2bce8f385de033de26e6aa479a5',
    acquiredAt: '2026-10-10T09:44:25.554121+00:00',
  },
  {
    id: 'twse-2023',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20230101',
    sha256: '57ac0ea5fdb48cc8dccdc2c691cc3e331f62909d2f63424778aa7a391ca26740',
    acquiredAt: '2026-10-10T09:43:50.255480+00:00',
  },
  {
    id: 'tpex-html-2023',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_112.htm',
    sha256: 'e94aef99bc1d3ba8d2f71cc91ed52c4b314f76b8e1ca495bf59ed0c16082f542',
    acquiredAt: '2026-10-10T09:44:25.609594+00:00',
  },
  {
    id: 'twse-2024',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20240101',
    sha256: 'af465bb1c10da0e4acfe99f9a6cc0edfdb96fa3f0d89835bed1316670a4de26d',
    acquiredAt: '2026-10-10T09:43:50.343980+00:00',
  },
  {
    id: 'tpex-html-2024',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_113.htm',
    sha256: '7d33b57379598a4baecf0e4179d7217c11b4adac3b3a5219b11517bcee8c821b',
    acquiredAt: '2026-10-10T09:44:25.671201+00:00',
  },
  {
    id: 'twse-2025',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20250101',
    sha256: '5c85396aa2c0bf45add08a257aa6343aac2d48f9d6bb54da17c7f88fefcb71f8',
    acquiredAt: '2026-10-10T09:43:50.433729+00:00',
  },
  {
    id: 'tpex-html-2025',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_114.htm',
    sha256: '549196c37f5545a9aac80c51e9993a4932981a92c82d0f157c0f0d9abf6acc6f',
    acquiredAt: '2026-10-10T09:44:25.938853+00:00',
  },
  {
    id: 'twse-2026',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20260101',
    sha256: '7fefe785ea7155a5004a2eb74486ad865ea5c4b5f02ee0cffbbdacb1ca2ea390',
    acquiredAt: '2026-10-10T09:43:50.513843+00:00',
  },
  {
    id: 'tpex-html-2026',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_115.htm',
    sha256: 'b7c0ae6990f4e14aff19decf1932243a0d867f1abbad51d5ebc28eb7c05d7432',
    acquiredAt: '2026-10-10T09:44:25.987460+00:00',
  },
  {
    id: 'twse-2027',
    url: 'https://www.twse.com.tw/holidaySchedule/holidaySchedule?response=json&date=20270101',
    sha256: '5e534be7086049d6cfaa8ea949f32265cc8c58d4745571569d734059c7d038c8',
    acquiredAt: '2026-11-24T00:25:05.149564+00:00',
  },
  {
    id: 'tpex-html-2027',
    url: 'https://www.tpex.org.tw/storage/zh-tw/web/bulletin/trading_date/trading_date_116.htm',
    sha256: '924f0e33d194d7683fe1ae32c58cbe1072ad490c9dae7c0dee9fbac97ddee864',
    acquiredAt: '2026-11-24T00:25:11.714031+00:00',
  },
]
// END GENERATED MARKET CALENDAR

export const HOLIDAY_CALENDAR_COVERED_FROM = '2021-01-01'
export const HOLIDAY_CALENDAR_COVERED_THROUGH = `${Math.max(...MARKET_CALENDAR_YEARS)}-12-31`
export const MARKET_CALENDAR_COVERAGE = Object.freeze({
  from: HOLIDAY_CALENDAR_COVERED_FROM,
  through: HOLIDAY_CALENDAR_COVERED_THROUGH,
  kind: 'annual-stock-market-schedule',
  // Unscheduled closures require separate official announcements; no completeness claim.
  unscheduledClosuresComplete: false,
})

export const EMERGENCY_MARKET_CLOSURES = [
  {
    date: '2026-10-23',
    market: 'TWSE',
    refs: [
      'emergency/twse-press-notice-20261023-detail.body#tables.0',
      'emergency/twse-press-notice-20261023-pdf.body#page=1',
    ],
  },
  {
    date: '2026-10-23',
    market: 'TPEx',
    refs: ['emergency/tpex-press-notice-20261023-detail.body#data.content'],
  },
]

/** @param {unknown} key @returns {key is string} */
function isCalendarDateKey(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return false
  const date = new Date(`${key}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key
}

/** Annual schedule coverage only; it never proves an unlisted weekday actually traded.
 * @param {unknown} dateKey
 */
export function hasCalendarCoverage(dateKey) {
  return (
    isCalendarDateKey(dateKey) &&
    MARKET_CALENDAR_YEARS.some((year) => dateKey.startsWith(`${year}-`))
  )
}

const MARKETS = ['TWSE', 'TPEx']
const isWeekend = (key) => [0, 6].includes(new Date(`${key}T00:00:00Z`).getUTCDay())

/** Build the runtime calendar from annual records and independently verified closure rows. */
export function buildMarketCalendar({ records, closures }) {
  const recordsByDate = new Map(records.map((record) => [record.date, record]))
  const closuresByDate = new Map()
  for (const { date, market, refs } of closures) {
    if (!closuresByDate.has(date)) closuresByDate.set(date, new Map())
    closuresByDate.get(date).set(market, [...refs])
  }
  const bothClosed = (markets) => MARKETS.every((market) => markets.has(market))
  // Compatibility: settlement-only is non-trading too; weekends stay out of the Set.
  const holidays = new Set(
    records.filter((r) => r.status !== 'open' && !isWeekend(r.date)).map((r) => r.date)
  )
  for (const date of [...closuresByDate.keys()].sort()) {
    if (bothClosed(closuresByDate.get(date))) holidays.add(date)
  }

  function annualStatus(dateKey) {
    if (!hasCalendarCoverage(dateKey)) return { status: 'unknown', refs: [] }
    const record = recordsByDate.get(dateKey)
    if (record)
      return {
        status: record.status === 'open' ? 'scheduled-open' : record.status,
        refs: [...record.refs],
      }
    return { status: isWeekend(dateKey) ? 'closed' : 'scheduled-open', refs: [] }
  }

  // Unknown also covers a date with only one market's closure notice.
  function classifyMarketDate(dateKey) {
    const markets = closuresByDate.get(dateKey)
    if (!markets) return annualStatus(dateKey)
    return {
      status: bothClosed(markets) ? 'closed' : 'unknown',
      refs: MARKETS.flatMap((market) => markets.get(market) ?? []),
    }
  }

  function classifyMarketDateFor(dateKey, market) {
    if (!MARKETS.includes(market)) throw new TypeError(`Unknown market: ${String(market)}`)
    const markets = closuresByDate.get(dateKey)
    if (!markets) return annualStatus(dateKey)
    return markets.has(market)
      ? { status: 'closed', refs: [...markets.get(market)] }
      : { status: 'unknown', refs: [] }
  }

  const isMarketHoliday = (dateKey) => holidays.has(String(dateKey || '').trim())
  return { holidays, isMarketHoliday, classifyMarketDate, classifyMarketDateFor }
}

export const {
  holidays: TAIWAN_MARKET_HOLIDAYS,
  isMarketHoliday,
  classifyMarketDate,
  classifyMarketDateFor,
} = buildMarketCalendar({ records: MARKET_CALENDAR_RECORDS, closures: EMERGENCY_MARKET_CLOSURES })

const DAY_MS = 24 * 60 * 60 * 1000

/** @param {string} key YYYY-MM-DD */
function dateKeyToUtcMs(key) {
  const [year, month, day] = String(key || '')
    .trim()
    .split('-')
    .map(Number)
  if (!year || !month || !day) return NaN
  return Date.UTC(year, month - 1, day)
}

/**
 * True when `referenceDateKey` is within `warnDays` of (or past) the calendar's
 * coverage end — i.e. it's time to add the next year's TWSE holidays before
 * isMarketHoliday() starts silently returning false. Wired into server-health so
 * the alert fires ~warnDays before the bomb, not after.
 *
 * @param {string} referenceDateKey YYYY-MM-DD (e.g. today, Asia/Taipei)
 * @param {number} [warnDays=60]
 * @returns {boolean}
 */
export function isHolidayCalendarStale(referenceDateKey, warnDays = 60) {
  const refMs = dateKeyToUtcMs(referenceDateKey)
  const coveredMs = dateKeyToUtcMs(HOLIDAY_CALENDAR_COVERED_THROUGH)
  if (Number.isNaN(refMs) || Number.isNaN(coveredMs)) return false
  return refMs >= coveredMs - warnDays * DAY_MS
}
