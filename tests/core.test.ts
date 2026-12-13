import { describe, expect, it, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { decryptWithPassphrase, encryptWithPassphrase, safeStorageCipher } from '../src/main/cipher'
import { parseProxyString, Store } from '../src/main/store'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s.split('').reverse().join('')),
  decryptString: (b: Buffer) => b.toString().split('').reverse().join('')
}

const dir = mkdtempSync(path.join(tmpdir(), 'mpb-core-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('cipher', () => {
  it('round-trips with the right passphrase and rejects the wrong one', () => {
    const blob = encryptWithPassphrase('bí mật', 'correct horse')
    expect(blob.data).not.toContain('bí mật')
    expect(decryptWithPassphrase(blob, 'correct horse')).toBe('bí mật')
    expect(() => decryptWithPassphrase(blob, 'wrong')).toThrow(/Sai mật khẩu/)
  })
})

describe('store', () => {
  it('persists profiles to disk and encrypts proxy passwords', async () => {
    const file = path.join(dir, 'p.db')
    const cipher = safeStorageCipher(fakeSafeStorage)
    const s1 = await Store.open(file, cipher)
    const p = s1.createProfile({
      name: 'Shop 01',
      group: 'Bán hàng',
      proxy: { type: 'socks5', host: '1.2.3.4', port: 1080, username: 'u', password: 'secret-pass' }
    })
    expect(p.proxy.password).toBe('secret-pass')

    const s2 = await Store.open(file, cipher)
    const loaded = s2.getProfile(p.id)!
    expect(loaded.name).toBe('Shop 01')
    expect(loaded.group).toBe('Bán hàng')
    expect(loaded.proxy).toMatchObject({ type: 'socks5', host: '1.2.3.4', port: 1080, password: 'secret-pass' })

    const { readFileSync } = await import('node:fs')
    expect(readFileSync(file).includes('secret-pass')).toBe(false)

    // '***' (what the API shows) keeps the stored password
    const upd = s2.updateProfile(p.id, { proxy: { ...loaded.proxy, password: '***' }, name: 'Shop 01b' })
    expect(upd.proxy.password).toBe('secret-pass')
    expect(upd.name).toBe('Shop 01b')

    s2.deleteProfile(p.id)
    expect(s2.listProfiles()).toHaveLength(0)
  })

  it('validates input', async () => {
    const s = await Store.open(null, safeStorageCipher(fakeSafeStorage))
    expect(() => s.createProfile({ name: '  ' })).toThrow()
    expect(() => s.createProfile({ name: 'x', proxy: { type: 'http', host: 'h', port: 0 } })).toThrow(/Cổng/)
    expect(s.getSettings().apiKey.length).toBeGreaterThan(20)
    expect(() => s.saveSettings({ apiPort: 80 })).toThrow()
  })

  it('parses proxy strings', () => {
    expect(parseProxyString('1.2.3.4:8080:user:pa')).toEqual({ type: 'http', host: '1.2.3.4', port: 8080, username: 'user', password: 'pa' })
    expect(parseProxyString('socks5://a%40b:p@host.com:1080')).toEqual({ type: 'socks5', host: 'host.com', port: 1080, username: 'a@b', password: 'p' })
    expect(parseProxyString('')).toEqual({ type: 'none' })
  })
})
