import type { Profile } from '../shared/types'
import type { BrowserManager } from './browserManager'
import { CdpClient } from './cdp'
import { decryptWithPassphrase, encryptWithPassphrase, type EncryptedBlob } from './cipher'

interface SessionFile {
  kind: 'mpb-session'
  profileName: string
  exportedAt: number
  cookies: unknown[]
}

/** Runs fn against the profile's browser, starting it headless if needed. */
async function withBrowser<T>(mgr: BrowserManager, profile: Profile, fn: (cdp: CdpClient) => Promise<T>): Promise<T> {
  const already = mgr.get(profile.id)
  const info = already ?? (await mgr.start(profile, { headless: true }))
  const cdp = await CdpClient.connect(info.wsEndpoint)
  try {
    return await fn(cdp)
  } finally {
    cdp.close()
    if (!already) await mgr.stop(profile.id)
  }
}

/** Exports the profile's cookies as an AES-256-GCM encrypted blob. */
export async function exportSession(
  mgr: BrowserManager,
  profile: Profile,
  passphrase: string
): Promise<{ blob: EncryptedBlob; count: number }> {
  const cookies = await withBrowser(mgr, profile, async (cdp) => {
    const r = await cdp.send<{ cookies: unknown[] }>('Storage.getCookies')
    return r.cookies
  })
  const payload: SessionFile = { kind: 'mpb-session', profileName: profile.name, exportedAt: Date.now(), cookies }
  return { blob: encryptWithPassphrase(JSON.stringify(payload), passphrase), count: cookies.length }
}

/** Restores cookies from an encrypted blob into the profile. */
export async function importSession(
  mgr: BrowserManager,
  profile: Profile,
  blob: EncryptedBlob,
  passphrase: string
): Promise<{ count: number }> {
  const payload = JSON.parse(decryptWithPassphrase(blob, passphrase)) as SessionFile
  if (payload.kind !== 'mpb-session' || !Array.isArray(payload.cookies)) throw new Error('Tệp phiên không hợp lệ')
  const cookies = payload.cookies.map((c) => {
    // getCookies output has read-only fields setCookies rejects.
    const { size: _s, session, expires, ...rest } = c as Record<string, unknown>
    return session || (expires as number) < 0 ? rest : { ...rest, expires }
  })
  await withBrowser(mgr, profile, (cdp) => cdp.send('Storage.setCookies', { cookies }))
  return { count: cookies.length }
}
