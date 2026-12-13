// Mở một profile qua API cục bộ rồi điều khiển bằng Playwright.
// Cách chạy:  MPB_KEY=<api key> node examples/playwright-connect.mjs <profile-id>
import { chromium } from 'playwright-core'

const key = process.env.MPB_KEY
const port = process.env.MPB_PORT ?? 35400
const id = process.argv[2]
if (!key || !id) {
  console.error('Cần MPB_KEY và profile-id')
  process.exit(1)
}

const res = await fetch(`http://127.0.0.1:${port}/api/profiles/${id}/start`, {
  method: 'POST',
  headers: { 'x-api-key': key, 'content-type': 'application/json' },
  body: JSON.stringify({})
})
const info = await res.json()
if (!res.ok) throw new Error(info.error)

const browser = await chromium.connectOverCDP(info.wsEndpoint)
const context = browser.contexts()[0]
const page = context.pages()[0] ?? (await context.newPage())
await page.goto('https://example.com')
console.log('Tiêu đề trang:', await page.title())

// Chỉ ngắt kết nối; trình duyệt của profile vẫn mở.
await browser.close()
