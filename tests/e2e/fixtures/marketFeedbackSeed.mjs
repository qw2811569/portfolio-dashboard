const seed = {
  'pf-onboarding-completed-v1': 'done',
  'pf-portfolios-v1': [
    { id: 'me', name: '我', isOwner: true },
    { id: 'overlay-fixture', name: '測試組合' },
  ],
  'pf-active-portfolio-v1': 'me',
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
  'pf-me-holdings-v2': [
    { code: '3443', name: '創意', qty: 10, cost: 900, price: 950, type: '股票' },
  ],
  'pf-me-holding-dossiers-v1': [
    {
      code: '3443',
      name: '創意',
      thesis: { text: 'fixture 論述', pillars: [] },
      position: { price: 950 },
    },
  ],
  'pf-me-news-events-v1': [
    {
      id: 'overlay-event',
      title: '創意法說會',
      label: '創意法說會',
      eventDate: '2026-10-11',
      date: '2026-10-11',
      status: 'pending',
      stocks: ['3443 創意'],
      type: '法說',
    },
  ],
  'pf-me-watchlist-v1': [],
}

export default seed
