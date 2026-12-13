import https from 'node:https'
import tls from 'node:tls'
import type { GeoInfo, ProxyConfig } from '../shared/types'
import { ProxyForwarder } from './proxyForwarder'

/** GET https://host/path as JSON, through the proxy when one is given. */
export async function httpsGetJson(host: string, path: string, proxy: ProxyConfig | null, timeoutMs = 5000): Promise<unknown> {
  let createConnection: (() => tls.TLSSocket) | undefined
  if (proxy && proxy.type !== 'none') {
    const raw = await new ProxyForwarder(proxy).openTunnel(host, 443)
    createConnection = () => tls.connect({ socket: raw, servername: host })
  }
  const body = await new Promise<string>((resolve, reject) => {
    const req = https.get(
      { host, path, createConnection, agent: createConnection ? false : undefined, headers: { 'user-agent': 'multi-profile-browser' } },
      (res) => {
        let data = ''
        res.on('data', (c) => (data += c))
        res.on('end', () => (res.statusCode === 200 ? resolve(data) : reject(new Error(`HTTP ${res.statusCode}`))))
      }
    )
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Hết thời gian chờ')))
    req.on('error', reject)
  })
  return JSON.parse(body)
}

export type GeoLookup = (proxy: ProxyConfig | null) => Promise<GeoInfo>

/** Finds the exit IP and its location; gives up after timeoutMs so launches stay fast. */
export const lookupGeo: GeoLookup = (proxy) => withTimeout(lookupGeoInner(proxy), 8000)

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('hết thời gian tra vị trí IP')), ms)
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e))
    )
  })
}

/** ipwho.is, falling back to ipinfo.io. */
async function lookupGeoInner(proxy: ProxyConfig | null): Promise<GeoInfo> {
  try {
    const j = (await httpsGetJson('ipwho.is', '/', proxy)) as {
      success?: boolean
      ip: string
      country?: string
      country_code?: string
      city?: string
      latitude?: number
      longitude?: number
      timezone?: { id?: string }
      message?: string
    }
    if (j.success === false) throw new Error(j.message ?? 'ipwho.is lỗi')
    return {
      ip: j.ip,
      country: j.country,
      countryCode: j.country_code,
      city: j.city,
      timezone: j.timezone?.id,
      latitude: j.latitude,
      longitude: j.longitude
    }
  } catch (first) {
    try {
      const j = (await httpsGetJson('ipinfo.io', '/json', proxy)) as {
        ip: string
        country?: string
        city?: string
        loc?: string
        timezone?: string
      }
      const [lat, lon] = (j.loc ?? '').split(',').map(Number)
      return {
        ip: j.ip,
        countryCode: j.country,
        country: j.country,
        city: j.city,
        timezone: j.timezone,
        latitude: Number.isFinite(lat) ? lat : undefined,
        longitude: Number.isFinite(lon) ? lon : undefined
      }
    } catch {
      throw first
    }
  }
}


const COUNTRY_LANG: Record<string, string> = {
  VN: 'vi-VN', US: 'en-US', GB: 'en-GB', AU: 'en-AU', CA: 'en-CA', NZ: 'en-NZ', IE: 'en-IE', SG: 'en-SG',
  IN: 'en-IN', PH: 'en-PH', JP: 'ja-JP', KR: 'ko-KR', CN: 'zh-CN', TW: 'zh-TW', HK: 'zh-HK', TH: 'th-TH',
  ID: 'id-ID', MY: 'ms-MY', KH: 'km-KH', LA: 'lo-LA', MM: 'my-MM', FR: 'fr-FR', DE: 'de-DE', AT: 'de-AT',
  CH: 'de-CH', ES: 'es-ES', MX: 'es-MX', AR: 'es-AR', CO: 'es-CO', CL: 'es-CL', PE: 'es-PE', BR: 'pt-BR',
  PT: 'pt-PT', IT: 'it-IT', NL: 'nl-NL', BE: 'nl-BE', PL: 'pl-PL', RU: 'ru-RU', UA: 'uk-UA', TR: 'tr-TR',
  SE: 'sv-SE', NO: 'nb-NO', DK: 'da-DK', FI: 'fi-FI', CZ: 'cs-CZ', RO: 'ro-RO', HU: 'hu-HU', GR: 'el-GR',
  IL: 'he-IL', SA: 'ar-SA', AE: 'ar-AE', EG: 'ar-EG'
}

export function languageForCountry(code: string | undefined): string {
  return (code && COUNTRY_LANG[code.toUpperCase()]) || 'en-US'
}

/** "vi-VN" -> "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7" */
export function acceptLanguage(lang: string): string {
  const base = lang.split('-')[0]
  const parts = [lang]
  if (base !== lang) parts.push(`${base};q=0.9`)
  if (base !== 'en') parts.push('en-US;q=0.8', 'en;q=0.7')
  return parts.join(',')
}
