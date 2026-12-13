import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

/** Encrypts short secrets (proxy passwords) at rest. */
export interface SecretCipher {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

/** Uses Electron safeStorage (DPAPI on Windows, Keychain on macOS). */
export function safeStorageCipher(safeStorage: {
  isEncryptionAvailable(): boolean
  encryptString(s: string): Buffer
  decryptString(b: Buffer): string
}): SecretCipher {
  return {
    encrypt(plain) {
      if (!plain) return ''
      if (!safeStorage.isEncryptionAvailable()) return 'plain:' + Buffer.from(plain).toString('base64')
      return 'ss:' + safeStorage.encryptString(plain).toString('base64')
    },
    decrypt(stored) {
      if (!stored) return ''
      if (stored.startsWith('ss:')) return safeStorage.decryptString(Buffer.from(stored.slice(3), 'base64'))
      if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString()
      return stored
    }
  }
}

/** Passphrase-based AES-256-GCM, used for portable session backups. */
export interface EncryptedBlob {
  v: 1
  alg: 'aes-256-gcm'
  kdf: 'scrypt'
  salt: string
  iv: string
  tag: string
  data: string
}

function deriveKey(passphrase: string, salt: Buffer): Buffer {
  return scryptSync(passphrase, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
}

export function encryptWithPassphrase(plain: string, passphrase: string): EncryptedBlob {
  if (!passphrase) throw new Error('Cần mật khẩu để mã hóa')
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv)
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return {
    v: 1,
    alg: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64')
  }
}

export function decryptWithPassphrase(blob: EncryptedBlob, passphrase: string): string {
  if (blob?.v !== 1 || blob.alg !== 'aes-256-gcm') throw new Error('Định dạng tệp phiên không hợp lệ')
  const decipher = createDecipheriv(
    'aes-256-gcm',
    deriveKey(passphrase, Buffer.from(blob.salt, 'base64')),
    Buffer.from(blob.iv, 'base64')
  )
  decipher.setAuthTag(Buffer.from(blob.tag, 'base64'))
  try {
    return Buffer.concat([decipher.update(Buffer.from(blob.data, 'base64')), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('Sai mật khẩu hoặc tệp đã bị sửa')
  }
}
