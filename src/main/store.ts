import { randomInt, randomUUID, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import initSqlJs, { type Database } from 'sql.js'
import { DEFAULT_FINGERPRINT, DEFAULT_IDENTITY, type AppSettings, type IdentitySettings, type Profile, type ProfileInput, type ProxyConfig } from '../shared/types'
import type { SecretCipher } from './cipher'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_name TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  start_url TEXT NOT NULL DEFAULT '',
  proxy_json TEXT NOT NULL DEFAULT '{"type":"none"}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  last_opened_at INTEGER
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`

export const DEFAULT_API_PORT = 35400

/** Profile + settings store backed by SQLite (sql.js, no native build needed). */
export class Store {
  private constructor(
    private db: Database,
    private file: string | null,
    private cipher: SecretCipher
  ) {}

  static async open(file: string | null, cipher: SecretCipher, wasmPath?: string): Promise<Store> {
    const SQL = await initSqlJs(wasmPath ? { locateFile: () => wasmPath } : undefined)
    const db = file && existsSync(file) ? new SQL.Database(readFileSync(file)) : new SQL.Database()
    db.run(SCHEMA)
    migrate(db)
    return new Store(db, file, cipher)
  }

  private persist(): void {
    if (!this.file) return
    const tmp = this.file + '.tmp'
    writeFileSync(tmp, Buffer.from(this.db.export()))
    renameSync(tmp, this.file)
  }

  // ---------- profiles ----------

  private encodeProxy(p: ProxyConfig | undefined): string {
    const proxy = normalizeProxy(p)
    return JSON.stringify({ ...proxy, password: proxy.password ? this.cipher.encrypt(proxy.password) : undefined })
  }

  private decodeProxy(json: string): ProxyConfig {
    const p = JSON.parse(json) as ProxyConfig
    if (p.password) p.password = this.cipher.decrypt(p.password)
    return p
  }

  private decodeIdentity(id: string, json: string): IdentitySettings {
    const raw = JSON.parse(json || '{}') as ProfileInput['identity'] & object
    const identity = normalizeIdentity(raw)
    // Profiles from before seeds existed get one, saved so it stays stable.
    if (!raw.seed) this.db.run('UPDATE profiles SET identity_json=? WHERE id=?', [JSON.stringify(identity), id])
    return identity
  }

  private rowToProfile(r: Record<string, unknown>): Profile {
    return {
      id: r.id as string,
      name: r.name as string,
      group: r.group_name as string,
      notes: r.notes as string,
      startUrl: r.start_url as string,
      proxy: this.decodeProxy(r.proxy_json as string),
      identity: this.decodeIdentity(r.id as string, r.identity_json as string),
      createdAt: r.created_at as number,
      updatedAt: r.updated_at as number,
      lastOpenedAt: (r.last_opened_at as number | null) ?? null
    }
  }

  listProfiles(): Profile[] {
    const stmt = this.db.prepare('SELECT * FROM profiles ORDER BY created_at DESC')
    const out: Profile[] = []
    while (stmt.step()) out.push(this.rowToProfile(stmt.getAsObject()))
    stmt.free()
    return out
  }

  getProfile(id: string): Profile | null {
    const stmt = this.db.prepare('SELECT * FROM profiles WHERE id = ?', [id])
    const row = stmt.step() ? this.rowToProfile(stmt.getAsObject()) : null
    stmt.free()
    return row
  }

  createProfile(input: ProfileInput): Profile {
    const name = (input.name ?? '').trim()
    if (!name) throw new Error('Tên profile không được để trống')
    const now = Date.now()
    const id = randomUUID()
    this.db.run(
      `INSERT INTO profiles (id, name, group_name, notes, start_url, proxy_json, identity_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        name,
        input.group ?? '',
        input.notes ?? '',
        input.startUrl ?? '',
        this.encodeProxy(input.proxy),
        JSON.stringify(normalizeIdentity(input.identity)),
        now,
        now
      ]
    )
    this.persist()
    return this.getProfile(id)!
  }

  updateProfile(id: string, patch: Partial<ProfileInput>): Profile {
    const cur = this.getProfile(id)
    if (!cur) throw new Error('Không tìm thấy profile')
    const proxy = patch.proxy ? { ...patch.proxy } : cur.proxy
    // '***' is the redacted placeholder the API returns: keep the stored password.
    if (proxy.password === '***') proxy.password = cur.proxy.password
    const next = { ...cur, ...patch, proxy }
    if (!next.name?.trim()) throw new Error('Tên profile không được để trống')
    this.db.run(
      `UPDATE profiles SET name=?, group_name=?, notes=?, start_url=?, proxy_json=?, identity_json=?, updated_at=? WHERE id=?`,
      [
        next.name.trim(),
        next.group ?? '',
        next.notes ?? '',
        next.startUrl ?? '',
        this.encodeProxy(next.proxy),
        JSON.stringify(
          normalizeIdentity({
            ...cur.identity,
            ...patch.identity,
            fingerprint: { ...cur.identity.fingerprint, ...patch.identity?.fingerprint }
          })
        ),
        Date.now(),
        id
      ]
    )
    this.persist()
    return this.getProfile(id)!
  }

  markOpened(id: string): void {
    this.db.run('UPDATE profiles SET last_opened_at=? WHERE id=?', [Date.now(), id])
    this.persist()
  }

  deleteProfile(id: string): void {
    this.db.run('DELETE FROM profiles WHERE id=?', [id])
    this.persist()
  }

  // ---------- settings ----------

  private getSetting(key: string): string | null {
    const stmt = this.db.prepare('SELECT value FROM settings WHERE key=?', [key])
    const v = stmt.step() ? (stmt.get()[0] as string) : null
    stmt.free()
    return v
  }

  private setSetting(key: string, value: string): void {
    this.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', [
      key,
      value
    ])
  }

  getSettings(): AppSettings {
    let apiKey = this.getSetting('apiKey')
    if (!apiKey) {
      apiKey = generateApiKey()
      this.setSetting('apiKey', apiKey)
      this.persist()
    }
    return {
      browserPath: this.getSetting('browserPath') ?? '',
      apiEnabled: (this.getSetting('apiEnabled') ?? 'true') === 'true',
      apiPort: Number(this.getSetting('apiPort') ?? DEFAULT_API_PORT),
      apiKey
    }
  }

  saveSettings(patch: Partial<AppSettings>): AppSettings {
    if (patch.browserPath !== undefined) this.setSetting('browserPath', patch.browserPath)
    if (patch.apiEnabled !== undefined) this.setSetting('apiEnabled', String(patch.apiEnabled))
    if (patch.apiPort !== undefined) {
      const port = Number(patch.apiPort)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Cổng API phải từ 1024 đến 65535')
      this.setSetting('apiPort', String(port))
    }
    if (patch.apiKey !== undefined) this.setSetting('apiKey', patch.apiKey)
    this.persist()
    return this.getSettings()
  }
}

function migrate(db: Database): void {
  const cols = db.exec('PRAGMA table_info(profiles)')[0]?.values.map((r) => r[1]) ?? []
  if (!cols.includes('identity_json')) db.run(`ALTER TABLE profiles ADD COLUMN identity_json TEXT NOT NULL DEFAULT '{}'`)
}

const LANG_RE = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/

export function normalizeIdentity(i: ProfileInput['identity'] | undefined): IdentitySettings {
  const out = { ...DEFAULT_IDENTITY, ...i }
  if (!['auto', 'system'].includes(out.timezone)) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: out.timezone })
    } catch {
      throw new Error('Múi giờ không hợp lệ: ' + out.timezone)
    }
  }
  if (!['auto', 'system'].includes(out.language) && !LANG_RE.test(out.language)) {
    throw new Error('Mã ngôn ngữ không hợp lệ: ' + out.language)
  }
  if (!['auto', 'system', 'block'].includes(out.geolocation)) throw new Error('Tùy chọn vị trí không hợp lệ')
  const fp = { ...DEFAULT_FINGERPRINT, ...i?.fingerprint }
  const seed = Number.isInteger(out.seed) && out.seed > 0 ? out.seed : randomInt(1, 2 ** 31)
  return {
    timezone: out.timezone,
    language: out.language,
    geolocation: out.geolocation,
    fingerprint: { canvas: !!fp.canvas, webgl: !!fp.webgl, audio: !!fp.audio, hardware: !!fp.hardware },
    seed
  }
}

export function generateApiKey(): string {
  return randomBytes(24).toString('base64url')
}

export function normalizeProxy(p: ProxyConfig | undefined): ProxyConfig {
  if (!p || p.type === 'none' || !p.type) return { type: 'none' }
  if (p.type !== 'http' && p.type !== 'socks5') throw new Error('Loại proxy không hỗ trợ: ' + p.type)
  const host = (p.host ?? '').trim()
  const port = Number(p.port)
  if (!host) throw new Error('Thiếu host proxy')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Cổng proxy không hợp lệ')
  return {
    type: p.type,
    host,
    port,
    username: p.username?.trim() || undefined,
    password: p.password || undefined
  }
}

/** Parses "type://user:pass@host:port" or "host:port:user:pass". */
export function parseProxyString(s: string): ProxyConfig {
  const str = s.trim()
  if (!str) return { type: 'none' }
  const m = str.match(/^(https?|socks5h?):\/\//i)
  if (m) {
    const u = new URL(str)
    return normalizeProxy({
      type: m[1].toLowerCase().startsWith('socks') ? 'socks5' : 'http',
      host: u.hostname,
      port: Number(u.port),
      username: decodeURIComponent(u.username) || undefined,
      password: decodeURIComponent(u.password) || undefined
    })
  }
  const [host, port, username, password] = str.split(':')
  return normalizeProxy({ type: 'http', host, port: Number(port), username, password })
}
