import { existsSync } from 'node:fs'
import path from 'node:path'

/** Finds Chromium-based browsers installed in standard locations. */
export function detectBrowsers(): string[] {
  const env = process.env
  const candidates: string[] = []
  if (process.platform === 'win32') {
    const roots = [env['PROGRAMFILES'], env['PROGRAMFILES(X86)'], env['LOCALAPPDATA']].filter(Boolean) as string[]
    for (const r of roots) {
      candidates.push(
        path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(r, 'Chromium', 'Application', 'chrome.exe'),
        path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(r, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
      )
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
    )
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/opt/pw-browsers/chromium'
    )
  }
  return [...new Set(candidates)].filter((p) => existsSync(p))
}

export function resolveBrowserPath(configured: string): string {
  if (configured) {
    if (!existsSync(configured)) throw new Error('Không tìm thấy trình duyệt tại: ' + configured)
    return configured
  }
  const found = detectBrowsers()[0]
  if (!found) throw new Error('Chưa tìm thấy Chrome/Chromium. Hãy chọn đường dẫn trình duyệt trong Cài đặt.')
  return found
}
