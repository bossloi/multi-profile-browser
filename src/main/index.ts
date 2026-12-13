import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ServerType } from '@hono/node-server'
import type { AppSettings, ProfileInput, ProxyConfig } from '../shared/types'
import { createApi, startApiServer } from './api'
import { BrowserManager } from './browserManager'
import { detectBrowsers, resolveBrowserPath } from './browserPath'
import { safeStorageCipher } from './cipher'
import { exportSession, importSession } from './sessionVault'
import { generateApiKey, Store } from './store'
import { testProxy } from './proxyTest'

let win: BrowserWindow | null = null
let store: Store
let browsers: BrowserManager
let apiServer: ServerType | null = null
let apiError = ''

if (!app.requestSingleInstanceLock()) app.quit()

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

function wasmPath(): string {
  return require.resolve('sql.js/dist/sql-wasm.wasm')
}

function notifyRenderer(channel: string, payload?: unknown): void {
  win?.webContents.send(channel, payload)
}

async function restartApi(): Promise<void> {
  if (apiServer) {
    await new Promise<void>((r) => apiServer!.close(() => r()))
    apiServer = null
  }
  apiError = ''
  const s = store.getSettings()
  if (!s.apiEnabled) return
  const api = createApi({
    store,
    browsers,
    getApiKey: () => store.getSettings().apiKey,
    onProfilesChanged: () => notifyRenderer('profiles:changed')
  })
  try {
    apiServer = await startApiServer(api, s.apiPort)
  } catch (e) {
    apiError = `Không mở được API ở cổng ${s.apiPort}: ${(e as Error).message}`
  }
}

function registerIpc(): void {
  const getProfile = (id: string) => {
    const p = store.getProfile(id)
    if (!p) throw new Error('Không tìm thấy profile')
    return p
  }

  ipcMain.handle('profiles:list', () => store.listProfiles())
  ipcMain.handle('profiles:create', (_e, input: ProfileInput) => store.createProfile(input))
  ipcMain.handle('profiles:update', (_e, id: string, patch: Partial<ProfileInput>) => store.updateProfile(id, patch))
  ipcMain.handle('profiles:delete', async (_e, id: string) => {
    await browsers.deleteData(id)
    store.deleteProfile(id)
  })
  ipcMain.handle('profiles:duplicate', (_e, id: string) => {
    const p = getProfile(id)
    // A copy gets its own fingerprint seed so the two profiles do not match.
    return store.createProfile({ ...p, name: p.name + ' (bản sao)', identity: { ...p.identity, seed: 0 } })
  })
  ipcMain.handle('browser:start', async (_e, id: string) => {
    const info = await browsers.start(getProfile(id))
    store.markOpened(id)
    return info
  })
  ipcMain.handle('browser:stop', (_e, id: string) => browsers.stop(id))
  ipcMain.handle('browser:running', () => browsers.list())
  ipcMain.handle('proxy:test', (_e, proxy: ProxyConfig) => testProxy(proxy))

  ipcMain.handle('session:export', async (_e, id: string, passphrase: string) => {
    const p = getProfile(id)
    const res = await dialog.showSaveDialog(win!, {
      title: 'Xuất phiên đăng nhập (đã mã hóa)',
      defaultPath: `${p.name.replace(/[\\/:*?"<>|]/g, '_')}.mpbsession`,
      filters: [{ name: 'Phiên đã mã hóa', extensions: ['mpbsession'] }]
    })
    if (res.canceled || !res.filePath) return null
    const { blob, count } = await exportSession(browsers, p, passphrase)
    writeFileSync(res.filePath, JSON.stringify(blob))
    return { path: res.filePath, count }
  })
  ipcMain.handle('session:import', async (_e, id: string, passphrase: string) => {
    const p = getProfile(id)
    const res = await dialog.showOpenDialog(win!, {
      title: 'Nhập phiên đăng nhập',
      properties: ['openFile'],
      filters: [{ name: 'Phiên đã mã hóa', extensions: ['mpbsession'] }]
    })
    if (res.canceled || !res.filePaths[0]) return null
    const blob = JSON.parse(readFileSync(res.filePaths[0], 'utf8'))
    return importSession(browsers, p, blob, passphrase)
  })

  ipcMain.handle('settings:get', () => ({ ...store.getSettings(), detectedBrowsers: detectBrowsers(), apiError }))
  ipcMain.handle('settings:save', async (_e, patch: Partial<AppSettings>) => {
    const before = store.getSettings()
    const after = store.saveSettings(patch)
    if (before.apiEnabled !== after.apiEnabled || before.apiPort !== after.apiPort) await restartApi()
    return after
  })
  ipcMain.handle('settings:regenerateApiKey', () => store.saveSettings({ apiKey: generateApiKey() }).apiKey)
  ipcMain.handle('settings:pickBrowser', async () => {
    const res = await dialog.showOpenDialog(win!, {
      title: 'Chọn tệp chạy Chrome/Chromium',
      properties: ['openFile'],
      filters: process.platform === 'win32' ? [{ name: 'Ứng dụng', extensions: ['exe'] }] : []
    })
    return res.canceled ? null : res.filePaths[0]
  })
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1200,
    height: 760,
    minWidth: 900,
    minHeight: 560,
    title: 'Multi Profile Browser',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: false,
      nodeIntegration: false
    }
  })
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  if (process.env['ELECTRON_RENDERER_URL']) win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
  win.on('closed', () => (win = null))
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData')
  store = await Store.open(path.join(userData, 'profiles.db'), safeStorageCipher(safeStorage), wasmPath())
  browsers = new BrowserManager(path.join(userData, 'profiles'), () =>
    resolveBrowserPath(store.getSettings().browserPath)
  )
  browsers.on('changed', (list) => notifyRenderer('browser:changed', list))
  registerIpc()
  await restartApi()
  createWindow()
})

let quitting = false
app.on('before-quit', (e) => {
  if (quitting) return
  e.preventDefault()
  quitting = true
  Promise.allSettled([browsers?.stopAll(), new Promise<void>((r) => (apiServer ? apiServer.close(() => r()) : r()))])
    .finally(() => app.quit())
})

app.on('window-all-closed', () => app.quit())
