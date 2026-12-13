import type { ProxyConfig, ProxyTestResult } from '../shared/types'
import { lookupGeo, type GeoLookup } from './geo'
import { normalizeProxy } from './store'

/** Checks a proxy by looking up its exit IP and location through it. */
export async function testProxy(input: ProxyConfig, lookup: GeoLookup = lookupGeo): Promise<ProxyTestResult> {
  const t0 = Date.now()
  try {
    const proxy = normalizeProxy(input)
    const g = await lookup(proxy.type === 'none' ? null : proxy)
    return { ok: true, ip: g.ip, country: g.country, city: g.city, timezone: g.timezone, ms: Date.now() - t0 }
  } catch (e) {
    return { ok: false, error: (e as Error).message, ms: Date.now() - t0 }
  }
}
