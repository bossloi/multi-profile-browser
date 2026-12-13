import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, rmSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import type { Profile, RunningInfo } from '../shared/types'
import { CdpClient } from './cdp'
import { acceptLanguage, lookupGeo, type GeoLookup } from './geo'
import { IdentityKeeper, needsEmulation, resolveIdentity } from './identity'
import { ProxyForwarder } from './proxyForwarder'

interface Running extends RunningInfo {
  proc: ChildProcess
  forwarder: ProxyForwarder | null
  keeper: IdentityKeeper | null
  exited: Promise<void>
}

export interface LaunchOptions {
  headless?: boolean
  /** Extra Chromium switches (from the API caller). */
  args?: string[]
}

/**
 * Launches each profile as its own Chromium process with its own
 * --user-data-dir (cookies, storage, cache, extensions stay separate)
 * and a remote debugging port so tools like Playwright can attach.
 */
export class BrowserManager extends EventEmitter {
  private running = new Map<string, Running>()
  private starting = new Map<string, Promise<RunningInfo>>()

  constructor(
    private profilesRoot: string,
    private getBrowserPath: () => string,
    private geoLookup: GeoLookup = lookupGeo
  ) {
    super()
    mkdirSync(profilesRoot, { recursive: true })
  }

  dataDir(profileId: string): string {
    if (!/^[\w-]+$/.test(profileId)) throw new Error('ID profile không hợp lệ')
    return path.join(this.profilesRoot, profileId)
  }

  list(): RunningInfo[] {
    return [...this.running.values()].map(publicInfo)
  }

  get(profileId: string): RunningInfo | null {
    const r = this.running.get(profileId)
    return r ? publicInfo(r) : null
  }

  start(profile: Profile, opts: LaunchOptions = {}): Promise<RunningInfo> {
    const cur = this.running.get(profile.id)
    if (cur) return Promise.resolve(publicInfo(cur))
    const pending = this.starting.get(profile.id)
    if (pending) return pending
    const p = this.launch(profile, opts).finally(() => this.starting.delete(profile.id))
    this.starting.set(profile.id, p)
    return p
  }

  private async launch(profile: Profile, opts: LaunchOptions): Promise<RunningInfo> {
    const exe = this.getBrowserPath()
    const userDataDir = this.dataDir(profile.id)
    mkdirSync(userDataDir, { recursive: true })

    let forwarder: ProxyForwarder | null = null
    const args = [
      `--user-data-dir=${userDataDir}`,
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-features=ChromeWhatsNewUI'
    ]
    if (profile.proxy.type !== 'none') {
      forwarder = new ProxyForwarder(profile.proxy)
      await forwarder.listen()
      args.push(
        `--proxy-server=${forwarder.url}`,
        '--proxy-bypass-list=<-loopback>',
        // Keep WebRTC traffic on the proxy so the real IP is not exposed.
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
      )
    }
    // Chromium refuses to start as root on Linux without this.
    if (process.platform === 'linux' && process.getuid?.() === 0) args.push('--no-sandbox')
    if (opts.headless) args.push('--headless=new')
    if (opts.args) args.push(...opts.args.filter(isAllowedArg))

    // Match timezone / language / location to the proxy's exit IP.
    const identity = await resolveIdentity(profile, this.geoLookup)
    const emulate = needsEmulation(identity)
    if (identity.language) args.push(`--lang=${identity.language}`, `--accept-lang=${acceptLanguage(identity.language)}`)

    const debugPort = await freePort()
    args.push(`--remote-debugging-port=${debugPort}`)
    // With overrides, load the start page only after they are in place.
    if (profile.startUrl) args.push(emulate ? 'about:blank' : profile.startUrl)

    const proc = spawn(exe, args, { stdio: 'ignore', detached: false })
    const exited = new Promise<void>((resolve) => proc.once('exit', () => resolve()))
    const spawnError = new Promise<never>((_, reject) => proc.once('error', reject))

    let wsEndpoint: string
    let keeper: IdentityKeeper | null = null
    try {
      wsEndpoint = await Promise.race([waitForDevTools(debugPort, 20000, exited), spawnError])
      if (emulate) {
        keeper = await IdentityKeeper.attach(wsEndpoint, identity)
        if (profile.startUrl) await keeper.openStartPage(profile.startUrl)
      }
    } catch (e) {
      keeper?.close()
      proc.kill()
      await forwarder?.close()
      throw new Error('Không mở được trình duyệt: ' + (e as Error).message)
    }

    const info: Running = {
      profileId: profile.id,
      pid: proc.pid ?? 0,
      debugPort,
      wsEndpoint,
      startedAt: Date.now(),
      identity,
      proc,
      forwarder,
      keeper,
      exited
    }
    this.running.set(profile.id, info)
    exited.then(async () => {
      this.running.delete(profile.id)
      keeper?.close()
      await forwarder?.close()
      this.emit('changed', this.list())
    })
    this.emit('changed', this.list())
    return publicInfo(info)
  }

  /** Asks Chromium to close (so cookies are flushed); kills it if that fails. */
  async stop(profileId: string, timeoutMs = 5000): Promise<void> {
    const r = this.running.get(profileId)
    if (!r) return
    try {
      const cdp = await CdpClient.connect(r.wsEndpoint, 2000)
      await cdp.send('Browser.close').catch(() => {})
      cdp.close()
    } catch {
      r.proc.kill()
    }
    const timedOut = await Promise.race([r.exited.then(() => false), sleep(timeoutMs).then(() => true)])
    if (timedOut) {
      r.proc.kill('SIGKILL')
      await r.exited
    }
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.running.keys()].map((id) => this.stop(id)))
  }

  async deleteData(profileId: string): Promise<void> {
    await this.stop(profileId)
    rmSync(this.dataDir(profileId), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

function publicInfo(r: Running): RunningInfo {
  const { profileId, pid, debugPort, wsEndpoint, startedAt } = r
  const { fingerprintScript: _script, ...identity } = r.identity
  return { profileId, pid, debugPort, wsEndpoint, startedAt, identity }
}

/** Switches that would break isolation or the app's control are refused. */
function isAllowedArg(a: string): boolean {
  return (
    typeof a === 'string' &&
    a.startsWith('--') &&
    !/^--(user-data-dir|remote-debugging-|proxy-server|proxy-pac-url|headless|lang|accept-lang)/.test(a)
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo
      srv.close(() => resolve(port))
    })
  })
}

async function waitForDevTools(port: number, timeoutMs: number, exited: Promise<void>): Promise<string> {
  let dead = false
  exited.then(() => (dead = true))
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (dead) throw new Error('trình duyệt đã thoát ngay khi khởi động (profile có đang mở ở nơi khác?)')
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`)
      if (res.ok) {
        const j = (await res.json()) as { webSocketDebuggerUrl?: string }
        if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl
      }
    } catch {
      /* not up yet */
    }
    await sleep(200)
  }
  throw new Error('hết thời gian chờ DevTools')
}
