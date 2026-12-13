import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium, type Page } from 'playwright-core'
import type { GeoInfo } from '../src/shared/types'
import { BrowserManager } from '../src/main/browserManager'
import { detectBrowsers } from '../src/main/browserPath'
import { safeStorageCipher } from '../src/main/cipher'
import { hardwareFor } from '../src/main/fingerprintScript'
import { acceptLanguage, languageForCountry, type GeoLookup } from '../src/main/geo'
import { normalizeIdentity, Store } from '../src/main/store'
import { authHttpProxy, listen } from './helpers'

describe('identity helpers', () => {
  it('maps countries to languages and builds Accept-Language', () => {
    expect(languageForCountry('VN')).toBe('vi-VN')
    expect(languageForCountry('ZZ')).toBe('en-US')
    expect(acceptLanguage('vi-VN')).toBe('vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7')
    expect(acceptLanguage('en-US')).toBe('en-US,en;q=0.9')
  })
  it('validates identity settings and assigns a seed', () => {
    const i = normalizeIdentity({ timezone: 'Asia/Tokyo', language: 'ja-JP' })
    expect(i.seed).toBeGreaterThan(0)
    expect(i.fingerprint).toEqual({ canvas: true, webgl: true, audio: true, hardware: true })
    expect(() => normalizeIdentity({ timezone: 'Mars/Base' })).toThrow(/Múi giờ/)
    expect(() => normalizeIdentity({ language: 'not a lang!' })).toThrow(/ngôn ngữ/)
    expect([4, 6, 8, 12]).toContain(hardwareFor(i.seed).cores)
  })
})

const exe = process.env.MPB_BROWSER || detectBrowsers()[0]
const d = exe ? describe : describe.skip
const extraArgs = process.getuid?.() === 0 ? ['--no-sandbox'] : []
const plainCipher = safeStorageCipher({ isEncryptionAvailable: () => false, encryptString: () => Buffer.alloc(0), decryptString: () => '' })

const PAGE = `<!doctype html><body><iframe src="/frame"></iframe><script>
window.workerTz = new Promise((r) => {
  const w = new Worker(URL.createObjectURL(new Blob(['postMessage([Intl.DateTimeFormat().resolvedOptions().timeZone, navigator.hardwareConcurrency])'])));
  w.onmessage = (e) => r(e.data);
});
</script></body>`

async function probe(page: Page) {
  return page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 220
    c.height = 40
    const ctx = c.getContext('2d')!
    ctx.fillStyle = '#f60'
    ctx.fillRect(10, 5, 100, 30)
    ctx.fillStyle = '#069'
    ctx.font = '16px Arial'
    ctx.fillText('Fingerprint 😃', 4, 25)
    const data = c.toDataURL()
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
    const gl = document.createElement('canvas').getContext('webgl')
    const frame = document.querySelector('iframe')!.contentWindow as Window & typeof globalThis
    return {
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      frameTz: frame.Intl.DateTimeFormat().resolvedOptions().timeZone,
      worker: await (window as unknown as { workerTz: Promise<[string, number]> }).workerTz,
      lang: navigator.language,
      cores: navigator.hardwareConcurrency,
      memory: (navigator as unknown as { deviceMemory?: number }).deviceMemory,
      renderer: gl ? gl.getParameter(0x9246) : null,
      canvas: [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
    }
  })
}

d('identity and fingerprint protection (real Chromium)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mpb-id-'))
  let site: http.Server
  let sitePort: number
  let store: Store
  let geoResult: GeoInfo | Error
  const lookup: GeoLookup = async () => {
    if (geoResult instanceof Error) throw geoResult
    return geoResult
  }
  let mgr: BrowserManager

  beforeAll(async () => {
    site = http.createServer((req, res) => {
      res.setHeader('content-type', 'text/html')
      res.end(req.url === '/frame' ? '<p>frame</p>' : PAGE)
    })
    sitePort = await listen(site)
    store = await Store.open(null, plainCipher)
    mgr = new BrowserManager(path.join(dir, 'profiles'), () => exe!, lookup)
  })
  afterEach(() => mgr.stopAll())
  afterAll(async () => {
    await mgr.stopAll()
    site.close()
    rmSync(dir, { recursive: true, force: true })
  })

  const openAndProbe = async (id: string, headless = true) => {
    const p = store.getProfile(id)!
    const info = await mgr.start(p, { headless, args: extraArgs })
    const browser = await chromium.connectOverCDP(info.wsEndpoint)
    const page = await browser.contexts()[0].newPage()
    await page.goto(`http://127.0.0.1:${sitePort}/`)
    await page.waitForFunction(() => document.querySelector('iframe')?.contentDocument?.readyState === 'complete')
    const r = await probe(page)
    return { r, info, browser }
  }

  it('applies fixed timezone/language and per-profile fingerprint noise to pages, frames and workers', async () => {
    const a = store.createProfile({ name: 'A', identity: { timezone: 'Asia/Tokyo', language: 'ja-JP' } })
    const b = store.createProfile({ name: 'B', identity: { timezone: 'Asia/Tokyo', language: 'ja-JP' } })
    const off = store.createProfile({
      name: 'Off',
      identity: { timezone: 'system', language: 'system', fingerprint: { canvas: false, webgl: false, audio: false, hardware: false } }
    })

    const ra = (await openAndProbe(a.id)).r
    expect(ra.tz).toBe('Asia/Tokyo')
    expect(ra.frameTz).toBe('Asia/Tokyo')
    expect(ra.worker[0]).toBe('Asia/Tokyo')
    expect(ra.lang).toBe('ja-JP')
    expect(ra.cores).toBe(hardwareFor(a.identity.seed).cores)
    expect(ra.worker[1]).toBe(ra.cores)
    if (ra.renderer !== null) expect(ra.renderer).toBe('ANGLE (Generic Renderer)')
    await mgr.stop(a.id)

    // Same profile again: identical canvas fingerprint.
    const ra2 = (await openAndProbe(a.id)).r
    expect(ra2.canvas).toBe(ra.canvas)
    await mgr.stop(a.id)

    // Another profile: different canvas fingerprint.
    const rb = (await openAndProbe(b.id)).r
    expect(rb.canvas).not.toBe(ra.canvas)
    await mgr.stop(b.id)

    // Protection off: real values, no noise.
    const ro = (await openAndProbe(off.id)).r
    expect(ro.canvas).not.toBe(ra.canvas)
    expect(ro.tz).not.toBe('Asia/Tokyo')
    expect(ro.renderer).not.toBe('ANGLE (Generic Renderer)')
  })

  it('matches timezone, language and location to the proxy exit IP', async () => {
    const up = authHttpProxy('u', 'p')
    const upPort = await listen(up.server)
    geoResult = { ip: '203.0.113.7', countryCode: 'VN', country: 'Vietnam', timezone: 'Asia/Ho_Chi_Minh', latitude: 21.03, longitude: 105.85 }
    const p = store.createProfile({ name: 'VN', proxy: { type: 'http', host: '127.0.0.1', port: upPort, username: 'u', password: 'p' } })
    const { r, info, browser } = await openAndProbe(p.id)
    expect(info.identity).toMatchObject({ exitIp: '203.0.113.7', timezone: 'Asia/Ho_Chi_Minh', language: 'vi-VN' })
    // ICU may report the older alias of the same zone.
    expect(['Asia/Ho_Chi_Minh', 'Asia/Saigon']).toContain(r.tz)
    expect(r.lang).toBe('vi-VN')
    const ctx = browser.contexts()[0]
    await ctx.grantPermissions(['geolocation'], { origin: `http://127.0.0.1:${sitePort}` })
    const page = ctx.pages().find((pg) => pg.url().includes(String(sitePort)))!
    const pos = await page.evaluate(
      () => new Promise<number[]>((res, rej) => navigator.geolocation.getCurrentPosition((g) => res([g.coords.latitude, g.coords.longitude]), rej))
    )
    expect(pos).toEqual([21.03, 105.85])
    // Accept-Language header matches too.
    const seen = new Promise<string>((res) => site.once('request', (req) => res(String(req.headers['accept-language']))))
    await page.goto(`http://127.0.0.1:${sitePort}/again`)
    expect(await seen).toMatch(/^vi-VN,vi;q=0\.9/)
    up.server.close()
  })

  it('blocks location and warns when the proxy location cannot be found', async () => {
    geoResult = new Error('boom')
    const up = authHttpProxy('u', 'p')
    const upPort = await listen(up.server)
    const p = store.createProfile({ name: 'X', proxy: { type: 'http', host: '127.0.0.1', port: upPort, username: 'u', password: 'p' } })
    const info = await mgr.start(p, { headless: true, args: extraArgs })
    expect(info.identity.geolocation).toBe('block')
    expect(info.identity.warning).toMatch(/boom/)
    up.server.close()
  })
})
