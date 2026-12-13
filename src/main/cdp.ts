import { EventEmitter } from 'node:events'

/**
 * Minimal Chrome DevTools Protocol client over the browser WebSocket,
 * with flat-mode sessions. Events are emitted as (method, params, sessionId).
 */
export class CdpClient extends EventEmitter {
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>()
  closed = false

  private constructor(private ws: WebSocket) {
    super()
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id === undefined) {
        this.emit('event', msg.method, msg.params, msg.sessionId)
        return
      }
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.message))
      else p.resolve(msg.result)
    })
    ws.addEventListener('close', () => {
      this.closed = true
      for (const p of this.pending.values()) p.reject(new Error('CDP đã đóng'))
      this.pending.clear()
      this.emit('close')
    })
  }

  static connect(wsUrl: string, timeoutMs = 10000): Promise<CdpClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        ws.close()
        reject(new Error('Không kết nối được CDP'))
      }, timeoutMs)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(new CdpClient(ws))
      })
      ws.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new Error('Không kết nối được CDP'))
      })
    })
  }

  send<T = unknown>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error('CDP đã đóng'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
    })
  }

  close(): void {
    this.ws.close()
  }
}
