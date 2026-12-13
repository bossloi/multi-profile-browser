export type ProxyType = 'none' | 'http' | 'socks5'

export interface ProxyConfig {
  type: ProxyType
  host?: string
  port?: number
  username?: string
  password?: string
}

export interface Profile {
  id: string
  name: string
  group: string
  notes: string
  startUrl: string
  proxy: ProxyConfig
  createdAt: number
  updatedAt: number
  lastOpenedAt: number | null
}

export type ProfileInput = Pick<Profile, 'name'> &
  Partial<Pick<Profile, 'group' | 'notes' | 'startUrl' | 'proxy'>>

export interface RunningInfo {
  profileId: string
  pid: number
  debugPort: number
  /** WebSocket endpoint for chromium.connectOverCDP() */
  wsEndpoint: string
  startedAt: number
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
