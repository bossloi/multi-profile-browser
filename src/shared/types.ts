export type ProxyType = 'none' | 'http' | 'socks5'

export interface ProxyConfig {
  type: ProxyType
  host?: string
  port?: number
  username?: string
  password?: string
}

/**
 * Keeps a profile consistent with its proxy's location.
 * 'auto' = look up the proxy's exit IP; 'system' = leave the browser default.
 */
export interface IdentitySettings {
  /** 'auto' | 'system' | IANA zone, e.g. 'Asia/Ho_Chi_Minh' */
  timezone: string
  /** 'auto' | 'system' | BCP 47 tag, e.g. 'vi-VN' */
  language: string
  /** 'auto' (proxy location) | 'system' | 'block' */
  geolocation: 'auto' | 'system' | 'block'
  fingerprint: FingerprintProtection
  /** Per-profile seed so noise is stable within a profile and differs between profiles. */
  seed: number
}

/** Per-profile fingerprint protection (noise on readback, generic hardware values). */
export interface FingerprintProtection {
  canvas: boolean
  webgl: boolean
  audio: boolean
  hardware: boolean
}

export const DEFAULT_FINGERPRINT: FingerprintProtection = { canvas: true, webgl: true, audio: true, hardware: true }

export const DEFAULT_IDENTITY: IdentitySettings = {
  timezone: 'auto',
  language: 'auto',
  geolocation: 'auto',
  fingerprint: DEFAULT_FINGERPRINT,
  seed: 0
}

export interface GeoInfo {
  ip: string
  country?: string
  countryCode?: string
  city?: string
  timezone?: string
  latitude?: number
  longitude?: number
}

/** What was actually applied when a profile was launched. */
export interface AppliedIdentity {
  timezone?: string
  language?: string
  geolocation?: { latitude: number; longitude: number } | 'block'
  /** Injected protection script, if any fingerprint protection is on. */
  fingerprintScript?: string
  fingerprint?: FingerprintProtection
  exitIp?: string
  warning?: string
}

export interface Profile {
  id: string
  name: string
  group: string
  notes: string
  startUrl: string
  proxy: ProxyConfig
  identity: IdentitySettings
  createdAt: number
  updatedAt: number
  lastOpenedAt: number | null
}

export type ProfileInput = Pick<Profile, 'name'> &
  Partial<Pick<Profile, 'group' | 'notes' | 'startUrl' | 'proxy'>> & {
    identity?: Partial<Omit<IdentitySettings, 'fingerprint'>> & { fingerprint?: Partial<FingerprintProtection> }
  }

export interface RunningInfo {
  profileId: string
  pid: number
  debugPort: number
  /** WebSocket endpoint for chromium.connectOverCDP() */
  wsEndpoint: string
  startedAt: number
  identity: AppliedIdentity
}

export interface AppSettings {
  browserPath: string
  apiEnabled: boolean
  apiPort: number
  apiKey: string
}

export interface ProxyTestResult {
  ok: boolean
  ip?: string
  country?: string
  city?: string
  timezone?: string
  ms?: number
  error?: string
}

/** API exposed to the renderer via contextBridge (window.mpb). */
export interface MpbApi {
  listProfiles(): Promise<Profile[]>
  createProfile(input: ProfileInput): Promise<Profile>
  updateProfile(id: string, patch: Partial<ProfileInput>): Promise<Profile>
  deleteProfile(id: string): Promise<void>
  duplicateProfile(id: string): Promise<Profile>
  startProfile(id: string): Promise<RunningInfo>
  stopProfile(id: string): Promise<void>
  listRunning(): Promise<RunningInfo[]>
  testProxy(proxy: ProxyConfig): Promise<ProxyTestResult>
  exportSession(id: string, passphrase: string): Promise<{ path: string; count: number } | null>
  importSession(id: string, passphrase: string): Promise<{ count: number } | null>
  getSettings(): Promise<AppSettings & { detectedBrowsers: string[]; apiError: string }>
  saveSettings(patch: Partial<AppSettings>): Promise<AppSettings>
  regenerateApiKey(): Promise<string>
  pickBrowserPath(): Promise<string | null>
  onRunningChanged(cb: (running: RunningInfo[]) => void): () => void
  /** Fired when profiles change outside the UI (e.g. via the local API). */
  onProfilesChanged(cb: () => void): () => void
}
