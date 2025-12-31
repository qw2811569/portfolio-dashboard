#!/usr/bin/env node
import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true })
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
})
const page = await ctx.newPage()
await page.goto('http://34.80.207.76/preview/dashboard-redesign-v1.html', {
  waitUntil: 'domcontentloaded',
  timeout: 60000,
})
await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
await page.waitForTimeout(1500)
await page.screenshot({ path: '/tmp/mobile-overview-1.png', fullPage: false })
await page.evaluate(() => window.scrollTo(0, 600))
await page.waitForTimeout(400)
await page.screenshot({ path: '/tmp/mobile-overview-2.png', fullPage: false })
await page.evaluate(() => window.scrollTo(0, 1200))
await page.waitForTimeout(400)
await page.screenshot({ path: '/tmp/mobile-overview-3.png', fullPage: false })
await page.evaluate(() => window.scrollTo(0, 1800))
await page.waitForTimeout(400)
await page.screenshot({ path: '/tmp/mobile-overview-4.png', fullPage: false })
await browser.close()
console.log('done')
