// mac-mini launchd, Asia/Taipei. Limits are in minutes.
export const schedule = [
  { job: 'server-health', time: '02:00', days: 'daily', limitMinutes: 5 },
  { job: 'deep-scan', time: '02:30', days: 'monday', limitMinutes: 5 },
  { job: 'finmind-health', time: '07:05', days: 'daily', limitMinutes: 5 },
  { job: 'compute-valuations', time: '07:15', days: 'daily', limitMinutes: 45 },
  { job: 'collect-corporate-action-preannouncements', time: '07:30', days: 'trading', limitMinutes: 10 },
  { job: 'morning-note', time: '08:30', days: 'trading', limitMinutes: 20 },
  { job: 'collect-daily-events', time: '16:10', days: 'trading', limitMinutes: 15 },
  { job: 'collect-target-prices', time: '17:30', days: 'trading', limitMinutes: 10 },
  // FinMind publishes prices at 17:30, shareholding and margin after 21:00. An earlier run only gets yesterday.
  { job: 'warm-finmind-dataset@price', time: '17:45', days: 'trading', limitMinutes: 35 },
  { job: 'collect-news', time: '18:00', days: 'trading', limitMinutes: 20 },
  { job: 'warm-finmind-dataset@institutional', time: '18:10', days: 'trading', limitMinutes: 35 },
  { job: 'warm-finmind-dataset@valuation', time: '19:30', days: 'trading', limitMinutes: 35 },
  { job: 'warm-finmind-dataset@shareholding', time: '21:35', days: 'trading', limitMinutes: 35 },
  // The separate production launchd wrapper uses Perl alarm 1800 (seconds).
  { job: 'collect-chips', time: '22:00', days: 'trading', limitMinutes: 30, separate: true },
  { job: 'collect-close', time: '22:01', days: 'trading', limitMinutes: 10 },
  // The API does not save today's margin row before 22:00 (published at 21:00 plus 60 minutes).
  { job: 'warm-finmind-dataset@margin', time: '22:05', days: 'trading', limitMinutes: 35 },
  { job: 'daily-snapshot', time: '22:10', days: 'daily', limitMinutes: 10 },
  { job: 'holdings-price-index', time: '22:20', days: 'trading', limitMinutes: 25 },
  { job: 'chips-correctness-gate', time: '22:30', days: 'trading', limitMinutes: 15 },
  { job: 'generate-daily-analysis', time: '22:35', days: 'trading', limitMinutes: 20 },
  { job: 'confirm-daily-report', time: '22:55', days: 'trading', limitMinutes: 10 },
  { job: 'benchmark-lane-verify', time: '23:05', days: 'daily', limitMinutes: 15 },
]
