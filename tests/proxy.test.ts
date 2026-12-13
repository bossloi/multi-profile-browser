import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type http from 'node:http'
import { ProxyForwarder } from '../src/main/proxyForwarder'
import { authHttpProxy, authSocks5, getViaConnect, getViaProxy, listen, targetServer } from './helpers'

let target: http.Server
let targetPort: number
beforeAll(async () => {
  target = targetServer()
  targetPort = await listen(target)
})
afterAll(() => target.close())

describe('ProxyForwarder', () => {
  it('forwards plain HTTP and CONNECT to an authenticated HTTP proxy', async () => {
    const up = authHttpProxy('alice', 's3cret')
    const upPort = await listen(up.server)
    const fwd = new ProxyForwarder({ type: 'http', host: '127.0.0.1', port: upPort, username: 'alice', password: 's3cret' })
    const port = await fwd.listen()

    expect(await getViaProxy(port, `http://127.0.0.1:${targetPort}/a`)).toBe('200 hello from target /a')
    expect(await getViaConnect(port, '127.0.0.1', targetPort, '/b')).toContain('hello from target /b')
    expect(up.stats).toMatchObject({ plain: 1, connect: 1, denied: 0 })

    await fwd.close()
    up.server.close()
  })

  it('returns 502 when upstream credentials are wrong', async () => {
    const up = authHttpProxy('alice', 's3cret')
    const upPort = await listen(up.server)
    const fwd = new ProxyForwarder({ type: 'http', host: '127.0.0.1', port: upPort, username: 'alice', password: 'nope' })
    const port = await fwd.listen()
    expect(await getViaConnect(port, '127.0.0.1', targetPort)).toBe('502')
    await fwd.close()
    up.server.close()
  })

  it('forwards through an authenticated SOCKS5 proxy', async () => {
    const up = authSocks5('bob', 'pw')
    const upPort = await listen(up.server)
    const fwd = new ProxyForwarder({ type: 'socks5', host: '127.0.0.1', port: upPort, username: 'bob', password: 'pw' })
    const port = await fwd.listen()

    expect(await getViaProxy(port, `http://127.0.0.1:${targetPort}/c`)).toBe('200 hello from target /c')
    expect(await getViaConnect(port, '127.0.0.1', targetPort, '/d')).toContain('hello from target /d')
    expect(up.stats.ok).toBe(2)

    await fwd.close()
    up.server.close()
  })
})
