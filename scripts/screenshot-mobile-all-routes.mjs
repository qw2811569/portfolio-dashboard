#!/usr/bin/env node
import { chromium } from 'playwright'
import fs from 'node:fs/promises'

const URL = 'http://34.80.207.76/preview/dashboard-redesign-v1.html'
const ROUTES = ['overview', 'holdings', 'log', 'daily', 'research', 'news']
const VIEWPORTS = [
  { name: 'iphone-se', width: 375, height: 667 }, // smallest common iPhone
  { name: 'iphone-15', width: 390, height: 844 }, // iPhone 15
  { name: 'pixel', width: 412, height: 915 },     // Android Pixel
]

await fs.mkdir('/tmp/preview-mobile', { recursive: true })

const browser = await chromium.launch({ headless: true })
for (const vp of VIEWPORTS) {
  const ctx = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1',
  })
  const page = await ctx.newPage()
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {})
  await page.waitForTimeout(1500)

  for (const route of ROUTES) {
    // click route tab
    await page.evaluate((r) => {
      const btn = document.querySelector(`[data-tab="${r}"]`)
      if (btn) btn.click()
    }, route)
    await page.waitForTimeout(800)
    // take screenshots at multiple scroll positions to cover full route height
    const totalH = await page.evaluate(() => document.documentElement.scrollHeight)
    const positions = [0]
    let y = 700
    while (y < totalH) { positions.push(y); y += 700 }
    for (let i = 0; i < positions.length; i++) {
      await page.evaluate((p) => window.scrollTo(0, p), positions[i])
      await page.waitForTimeout(300)
      const path = `/tmp/preview-mobile/${vp.name}-${route}-${String(i + 1).padStart(2, '0')}.png`
      await page.screenshot({ path, fullPage: false })
    }
  }
  await ctx.close()
  console.log(`[done] ${vp.name}`)
}
await browser.close()
console.log('all viewports captured')
