import { serve, type ServerType } from '@hono/node-server'
import { Hono } from 'hono'
import type { ProfileInput } from '../shared/types'
import type { BrowserManager } from './browserManager'
import type { Store } from './store'
import { parseProxyString } from './store'
import { testProxy } from './proxyTest'

export interface ApiDeps {
  store: Store
  browsers: BrowserManager
  getApiKey: () => string
  onProfilesChanged?: () => void
}

function errorStatus(msg: string): 400 | 404 {
  return /không tìm thấy/i.test(msg) ? 404 : 400
}

/** Local REST API (127.0.0.1 only), authenticated with an API key. */
export function createApi(deps: ApiDeps): Hono {
  const { store, browsers } = deps
  const app = new Hono()

  app.onError((err, c) => c.json({ error: err.message }, errorStatus(err.message)))

  app.use('/api/*', async (c, next) => {
    const key = c.req.header('x-api-key') ?? c.req.query('key')
    if (!key || key !== deps.getApiKey()) return c.json({ error: 'Sai hoặc thiếu API key' }, 401)
    await next()
  })

  app.get('/', (c) => c.json({ name: 'multi-profile-browser', ok: true }))

  const changed = (): void => deps.onProfilesChanged?.()

  const readInput = async (c: { req: { json: () => Promise<unknown> } }): Promise<Partial<ProfileInput>> => {
    const body = (await c.req.json().catch(() => ({}))) as Partial<ProfileInput> & { proxyString?: string }
    if (typeof body.proxyString === 'string') body.proxy = parseProxyString(body.proxyString)
    delete (body as { proxyString?: string }).proxyString
    return body
  }

  const withStatus = (id: string) => ({ running: browsers.get(id) })

  app.get('/api/profiles', (c) =>
    c.json(store.listProfiles().map((p) => ({ ...redact(p), ...withStatus(p.id) })))
  )

  app.post('/api/profiles', async (c) => {
    const p = store.createProfile((await readInput(c)) as ProfileInput)
    changed()
    return c.json(redact(p), 201)
  })

  app.get('/api/profiles/:id', (c) => {
    const p = store.getProfile(c.req.param('id'))
    if (!p) return c.json({ error: 'Không tìm thấy profile' }, 404)
    return c.json({ ...redact(p), ...withStatus(p.id) })
  })

  app.patch('/api/profiles/:id', async (c) => {
    const p = store.updateProfile(c.req.param('id'), await readInput(c))
    changed()
    return c.json(redact(p))
  })

  app.delete('/api/profiles/:id', async (c) => {
    const id = c.req.param('id')
    if (!store.getProfile(id)) return c.json({ error: 'Không tìm thấy profile' }, 404)
    await browsers.deleteData(id)
    store.deleteProfile(id)
    changed()
    return c.json({ ok: true })
  })

  app.post('/api/profiles/:id/start', async (c) => {
    const p = store.getProfile(c.req.param('id'))
    if (!p) return c.json({ error: 'Không tìm thấy profile' }, 404)
    const body = (await c.req.json().catch(() => ({}))) as { headless?: boolean; args?: string[] }
    const info = await browsers.start(p, { headless: !!body.headless, args: body.args })
    store.markOpened(p.id)
    changed()
    return c.json(info)
  })

  app.post('/api/profiles/:id/stop', async (c) => {
    await browsers.stop(c.req.param('id'))
    return c.json({ ok: true })
  })

  app.get('/api/running', (c) => c.json(browsers.list()))

  app.post('/api/proxy/test', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { proxyString?: string }
    return c.json(await testProxy(parseProxyString(body.proxyString ?? '')))
  })

  return app
}

/** Never send proxy passwords out over the API. */
function redact<T extends { proxy: { password?: string } }>(p: T): T {
  return { ...p, proxy: { ...p.proxy, password: p.proxy.password ? '***' : undefined } }
}

export function startApiServer(app: Hono, port: number): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => resolve(server))
    server.once('error', reject)
  })
}
