import type { AppliedIdentity, IdentitySettings, Profile } from '../shared/types'
import { CdpClient } from './cdp'
import { buildFingerprintScript } from './fingerprintScript'
import { languageForCountry, type GeoLookup } from './geo'

/** Works out the concrete timezone/language/location for a launch. */
export async function resolveIdentity(profile: Profile, lookup: GeoLookup): Promise<AppliedIdentity> {
  const id: IdentitySettings = profile.identity
  const out: AppliedIdentity = {}
  const wantsGeo = id.timezone === 'auto' || id.language === 'auto' || id.geolocation === 'auto'
  // Without a proxy the exit IP is the machine's own, so the system defaults already match.
  if (wantsGeo && profile.proxy.type !== 'none') {
    try {
      const g = await lookup(profile.proxy)
      out.exitIp = g.ip
      if (id.timezone === 'auto' && g.timezone) out.timezone = g.timezone
      if (id.language === 'auto') out.language = languageForCountry(g.countryCode)
      if (id.geolocation === 'auto' && g.latitude !== undefined && g.longitude !== undefined) {
        out.geolocation = { latitude: g.latitude, longitude: g.longitude }
      }
    } catch (e) {
      out.warning = `Không xác định được vị trí IP proxy (${(e as Error).message}); vị trí đã bị chặn, múi giờ/ngôn ngữ dùng mặc định máy.`
      // Better to deny location than to expose the real one behind a proxy.
      if (id.geolocation === 'auto') out.geolocation = 'block'
    }
  }
  if (!['auto', 'system'].includes(id.timezone)) out.timezone = id.timezone
  if (!['auto', 'system'].includes(id.language)) out.language = id.language
  if (id.geolocation === 'block') out.geolocation = 'block'
  const fp = id.fingerprint
  if (fp.canvas || fp.webgl || fp.audio || fp.hardware) {
    out.fingerprint = fp
    out.fingerprintScript = buildFingerprintScript(fp, id.seed)
  }
  return out
}

export function needsEmulation(a: AppliedIdentity): boolean {
  return !!(a.timezone || a.language || a.geolocation || a.fingerprintScript)
}

const PAGE_TYPES = new Set(['page', 'iframe'])
const WORKER_TYPES = new Set(['worker', 'shared_worker', 'service_worker'])

/**
 * Holds a CDP connection to a running profile and applies the timezone,
 * locale and geolocation overrides to every page, frame and worker before
 * its scripts run (targets are paused on start until overrides are set).
 */
export class IdentityKeeper {
  private constructor(
    private cdp: CdpClient,
    private applied: AppliedIdentity
  ) {}

  static async attach(wsEndpoint: string, applied: AppliedIdentity): Promise<IdentityKeeper> {
    const cdp = await CdpClient.connect(wsEndpoint)
    const k = new IdentityKeeper(cdp, applied)
    cdp.on('event', (method: string, params: Record<string, unknown>) => {
      if (method === 'Target.attachedToTarget') k.onAttached(params as unknown as AttachedEvent)
    })
    if (applied.geolocation === 'block') {
      await cdp.send('Browser.setPermission', { permission: { name: 'geolocation' }, setting: 'denied' }).catch(() => {})
    }
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    return k
  }

  private async onAttached(ev: AttachedEvent): Promise<void> {
    const { sessionId, targetInfo } = ev
    const send = (m: string, p: Record<string, unknown> = {}) => this.cdp.send(m, p, sessionId).catch(() => undefined)
    const a = this.applied
    if (PAGE_TYPES.has(targetInfo.type) || WORKER_TYPES.has(targetInfo.type)) {
      const tasks: Promise<unknown>[] = []
      if (a.timezone) tasks.push(send('Emulation.setTimezoneOverride', { timezoneId: a.timezone }))
      if (a.language) tasks.push(send('Emulation.setLocaleOverride', { locale: a.language }))
      if (PAGE_TYPES.has(targetInfo.type)) {
        if (a.geolocation && a.geolocation !== 'block') {
          tasks.push(send('Emulation.setGeolocationOverride', { ...a.geolocation, accuracy: 50 }))
        }
        // Follow child frames (OOPIFs) and workers of this page too.
        tasks.push(send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }))
        if (a.fingerprintScript) {
          tasks.push(
            send('Page.enable').then(() =>
              send('Page.addScriptToEvaluateOnNewDocument', { source: a.fingerprintScript, runImmediately: true })
            )
          )
        }
      } else if (a.fingerprintScript) {
        // Workers: run it in the worker scope before its own script starts.
        tasks.push(send('Runtime.evaluate', { expression: a.fingerprintScript }))
      }
      await Promise.all(tasks)
    }
    await send('Runtime.runIfWaitingForDebugger')
  }

  /** Opens the profile's start page once overrides are in place. */
  async openStartPage(url: string): Promise<void> {
    const { targetInfos } = await this.cdp.send<{ targetInfos: { targetId: string; type: string }[] }>('Target.getTargets')
    const page = targetInfos.find((t) => t.type === 'page')
    if (page) {
      const { sessionId } = await this.cdp.send<{ sessionId: string }>('Target.attachToTarget', { targetId: page.targetId, flatten: true })
      await this.cdp.send('Page.navigate', { url }, sessionId).catch(() => {})
      await this.cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {})
    } else {
      await this.cdp.send('Target.createTarget', { url })
    }
  }

  close(): void {
    this.cdp.close()
  }
}

interface AttachedEvent {
  sessionId: string
  targetInfo: { type: string; targetId: string; url: string }
  waitingForDebugger: boolean
}
