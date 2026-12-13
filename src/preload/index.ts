import { contextBridge, ipcRenderer } from 'electron'
import type { MpbApi, RunningInfo } from '../shared/types'

const api: MpbApi = {
  listProfiles: () => ipcRenderer.invoke('profiles:list'),
  createProfile: (input) => ipcRenderer.invoke('profiles:create', input),
  updateProfile: (id, patch) => ipcRenderer.invoke('profiles:update', id, patch),
  deleteProfile: (id) => ipcRenderer.invoke('profiles:delete', id),
  duplicateProfile: (id) => ipcRenderer.invoke('profiles:duplicate', id),
  startProfile: (id) => ipcRenderer.invoke('browser:start', id),
  stopProfile: (id) => ipcRenderer.invoke('browser:stop', id),
  listRunning: () => ipcRenderer.invoke('browser:running'),
  testProxy: (proxy) => ipcRenderer.invoke('proxy:test', proxy),
  exportSession: (id, pass) => ipcRenderer.invoke('session:export', id, pass),
  importSession: (id, pass) => ipcRenderer.invoke('session:import', id, pass),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  regenerateApiKey: () => ipcRenderer.invoke('settings:regenerateApiKey'),
  pickBrowserPath: () => ipcRenderer.invoke('settings:pickBrowser'),
  onRunningChanged: (cb) => {
    const h = (_e: unknown, list: RunningInfo[]): void => cb(list)
    ipcRenderer.on('browser:changed', h)
    return () => ipcRenderer.off('browser:changed', h)
  },
  onProfilesChanged: (cb) => {
    const h = (): void => cb()
    ipcRenderer.on('profiles:changed', h)
    return () => ipcRenderer.off('profiles:changed', h)
  }
}

contextBridge.exposeInMainWorld('mpb', api)
