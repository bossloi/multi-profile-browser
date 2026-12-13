import https from 'node:https'
import tls from 'node:tls'
import type { ProxyConfig, ProxyTestResult } from '../shared/types'
import { ProxyForwarder } from './proxyForwarder'
import { normalizeProxy } from './store'

const IP_HOST = 'api.ipify.org'

/** Checks a proxy by fetching the public IP through it. */
export async function testProxy(input: ProxyConfig, timeoutMs = 15000): Promise<ProxyTestResult> {
  const t0 = Date.now()
  try {
    const proxy = normalizeProxy(input)
    let createConnection: (() => tls.TLSSocket) | undefined
    if (proxy.type !== 'none') {
      const raw = await new ProxyForwarder(proxy).openTunnel(IP_HOST, 443)
      createConnection = () => tls.connect({ socket: raw, servername: IP_HOST })
    }
    const body = await new Promise<string>((resolve, reject) => {
      const req = https.get(
        { host: IP_HOST, path: '/?format=json', createConnection, agent: createConnection ? false : undefined },
        (res) => {
          let data = ''
          res.on('data', (c) => (data += c))
          res.on('end', () => resolve(data))
        }
      )
      req.setTimeout(timeoutMs, () => req.destroy(new Error('Hết thời gian chờ')))
      req.on('error', reject)
    })
    return { ok: true, ip: JSON.parse(body).ip, ms: Date.now() - t0 }
  } catch (e) {
    return { ok: false, error: (e as Error).message, ms: Date.now() - t0 }
  }
}
