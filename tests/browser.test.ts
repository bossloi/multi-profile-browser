import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import type http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { createApi } from '../src/main/api'
import { BrowserManager } from '../src/main/browserManager'
import { detectBrowsers } from '../src/main/browserPath'
import { safeStorageCipher } from '../src/main/cipher'
import { exportSession, importSession } from '../src/main/sessionVault'
import { Store } from '../src/main/store'
import { authHttpProxy, listen, targetServer } from './helpers'

const exe = process.env.MPB_BROWSER || detectBrowsers()[0]
const d = exe ? describe : describe.skip
// Containers run as root, where Chromium needs --no-sandbox.
const extraArgs = process.getuid?.() === 0 ? ['--no-sandbox'] : []

const plainCipher = safeStorageCipher({
  isEncryptionAvailable: () => false,
  encryptString: () => Buffer.alloc(0),
  decryptString: () => ''
})

d('BrowserManager (real Chromium)', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mpb-browser-'))
  let target: http.Server
  let targetPort: number
  let store: Store
  let mgr: BrowserManager

  beforeAll(async () => {
    target = targetServer()
    targetPort = await listen(target)
    store = await Store.open(null, plainCipher)
    // No internet in CI sandboxes: location lookup fails fast and falls back.
    mgr = new BrowserManager(path.join(dir, 'profiles'), () => exe!, async () => {
      throw new Error('offline')
    })
  })
  afterEach(() => mgr.stopAll())
  afterAll(async () => {
    await mgr.stopAll()
    target.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('gives each profile its own data dir and routes traffic through its proxy', async () => {
    const up = authHttpProxy('u1', 'p1')
    const upPort = await listen(up.server)
    const withProxy = store.createProfile({ name: 'A', proxy: { type: 'http', host: '127.0.0.1', port: upPort, username: 'u1', password: 'p1' } })
    const noProxy = store.createProfile({ name: 'B' })

    const [a, b] = await Promise.all([
      mgr.start(withProxy, { headless: true, args: extraArgs }),
      mgr.start(noProxy, { headless: true, args: extraArgs })
    ])
    expect(a.debugPort).not.toBe(b.debugPort)
    expect(mgr.list()).toHaveLength(2)
    expect(existsSync(mgr.dataDir(withProxy.id))).toBe(true)

    // Playwright attaches over CDP, as an external automation script would.
    const browserA = await chromium.connectOverCDP(a.wsEndpoint)
    const pageA = await browserA.contexts()[0].newPage()
    await pageA.goto(`http://127.0.0.1:${targetPort}/via-proxy`)
    expect(await pageA.textContent('body')).toContain('hello from target /via-proxy')
    expect(up.stats.plain).toBeGreaterThan(0)
    expect(up.stats.denied).toBe(0)

    // Cookies set in A are not visible in B (B never visited the site).
    const browserB = await chromium.connectOverCDP(b.wsEndpoint)
    expect((await browserA.contexts()[0].cookies()).some((c) => c.name === 'sid')).toBe(true)
    expect(await browserB.contexts()[0].cookies()).toHaveLength(0)

    // Starting again while running returns the same instance.
    expect((await mgr.start(withProxy)).pid).toBe(a.pid)

    await mgr.stop(withProxy.id)
    await mgr.stop(noProxy.id)
    expect(mgr.list()).toHaveLength(0)
    up.server.close()
  })

  it('persists cookies across restarts and exports/imports them encrypted', async () => {
    const src = store.createProfile({ name: 'Src' })
    const dst = store.createProfile({ name: 'Dst' })
    const info = await mgr.start(src, { headless: true, args: extraArgs })
    const br = await chromium.connectOverCDP(info.wsEndpoint)
    await (await br.contexts()[0].newPage()).goto(`http://127.0.0.1:${targetPort}/login`)
    await mgr.stop(src.id)

    // Restart: cookie still there (same user-data-dir).
    const again = await mgr.start(src, { headless: true, args: extraArgs })
    const br2 = await chromium.connectOverCDP(again.wsEndpoint)
    expect((await br2.contexts()[0].cookies()).some((c) => c.name === 'sid' && c.value === 'abc123')).toBe(true)

    const { blob, count } = await exportSession(mgr, src, 'pass1234')
    expect(count).toBeGreaterThan(0)
    expect(JSON.stringify(blob)).not.toContain('abc123')
    await mgr.stop(src.id)

    await expect(importSession(mgr, dst, blob, 'wrong-pass')).rejects.toThrow(/Sai mật khẩu/)
    // dst is not running: import starts it headless and closes it again.
    // Root needs --no-sandbox for that internal launch too.
    const origStart = mgr.start.bind(mgr)
    mgr.start = (p, o = {}) => origStart(p, { ...o, args: [...(o.args ?? []), ...extraArgs] })
    const r = await importSession(mgr, dst, blob, 'pass1234')
    expect(r.count).toBe(count)
    expect(mgr.get(dst.id)).toBeNull()

    const d2 = await mgr.start(dst, { headless: true, args: extraArgs })
    const br3 = await chromium.connectOverCDP(d2.wsEndpoint)
    expect((await br3.contexts()[0].cookies()).some((c) => c.name === 'sid' && c.value === 'abc123')).toBe(true)
    mgr.start = origStart
    await mgr.stop(dst.id)
  })

  it('serves the local REST API with an API key', async () => {
    const api = createApi({ store, browsers: mgr, getApiKey: () => 'k' })
    const call = (method: string, url: string, body?: unknown, key = 'k') =>
      api.request(url, { method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })

    expect((await call('GET', '/api/profiles', undefined, 'bad')).status).toBe(401)

    const created = await call('POST', '/api/profiles', { name: 'Từ API', proxyString: 'http://x:y@127.0.0.1:9' })
    expect(created.status).toBe(201)
    const p = (await created.json()) as { id: string; proxy: { password?: string } }
    expect(p.proxy.password).toBe('***')

    await call('PATCH', `/api/profiles/${p.id}`, { proxy: { type: 'none' } })
    const started = await call('POST', `/api/profiles/${p.id}/start`, { headless: true, args: extraArgs })
    expect(started.status).toBe(200)
    const info = (await started.json()) as { wsEndpoint: string }
    expect(info.wsEndpoint).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\//)

    const running = (await (await call('GET', '/api/running')).json()) as unknown[]
    expect(running).toHaveLength(1)
    expect((await call('POST', `/api/profiles/${p.id}/stop`)).status).toBe(200)

    expect((await call('DELETE', `/api/profiles/${p.id}`)).status).toBe(200)
    expect(existsSync(mgr.dataDir(p.id))).toBe(false)
    expect((await call('GET', `/api/profiles/${p.id}`)).status).toBe(404)
  })
})
