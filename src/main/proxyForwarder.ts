import http from 'node:http'
import net from 'node:net'
import { SocksClient } from 'socks'
import type { ProxyConfig } from '../shared/types'

/**
 * Local, auth-free HTTP proxy on 127.0.0.1 that forwards to the profile's
 * upstream proxy (HTTP or SOCKS5, with credentials). Chromium cannot take
 * proxy credentials on the command line, and has no SOCKS5 auth at all, so
 * each running profile points at its own forwarder instead.
 */
export class ProxyForwarder {
  private server: http.Server
  private sockets = new Set<net.Socket>()
  port = 0

  constructor(private upstream: ProxyConfig) {
    if (upstream.type === 'none') throw new Error('Không có proxy để chuyển tiếp')
    this.server = http.createServer((req, res) => this.onRequest(req, res))
    this.server.on('connect', (req, socket, head) => this.onConnect(req, socket as net.Socket, head))
    this.server.on('connection', (s) => {
      this.sockets.add(s)
      s.on('close', () => this.sockets.delete(s))
    })
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', () => resolve())
    })
    this.port = (this.server.address() as net.AddressInfo).port
    return this.port
  }

  get url(): string {
    return `http://127.0.0.1:${this.port}`
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  private authHeader(): string | undefined {
    const { username, password } = this.upstream
    if (!username) return undefined
    return 'Basic ' + Buffer.from(`${username}:${password ?? ''}`).toString('base64')
  }

  /** Opens a raw TCP tunnel to host:port through the upstream proxy. */
  openTunnel(host: string, port: number): Promise<net.Socket> {
    const up = this.upstream
    if (up.type === 'socks5') {
      return SocksClient.createConnection({
        proxy: { host: up.host!, port: up.port!, type: 5, userId: up.username, password: up.password },
        command: 'connect',
        destination: { host, port },
        timeout: 15000
      }).then((r) => r.socket)
    }
    return new Promise((resolve, reject) => {
      const sock = net.connect(up.port!, up.host!)
      sock.setTimeout(15000, () => sock.destroy(new Error('Hết thời gian kết nối proxy')))
      sock.once('error', reject)
      sock.once('connect', () => {
        const auth = this.authHeader()
        sock.write(
          `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n` +
            (auth ? `Proxy-Authorization: ${auth}\r\n` : '') +
            '\r\n'
        )
      })
      let buf = Buffer.alloc(0)
      const onData = (chunk: Buffer): void => {
        buf = Buffer.concat([buf, chunk])
        const end = buf.indexOf('\r\n\r\n')
        if (end === -1) {
          if (buf.length > 16384) sock.destroy(new Error('Phản hồi proxy quá lớn'))
          return
        }
        sock.off('data', onData)
        sock.setTimeout(0)
        const status = buf.subarray(0, buf.indexOf('\r\n')).toString()
        if (!/^HTTP\/1\.[01] 200/.test(status)) {
          sock.destroy()
          reject(new Error('Proxy từ chối: ' + status))
          return
        }
        const rest = buf.subarray(end + 4)
        if (rest.length) sock.unshift(rest)
        sock.off('error', reject)
        resolve(sock)
      }
      sock.on('data', onData)
    })
  }

  private onConnect(req: http.IncomingMessage, client: net.Socket, head: Buffer): void {
    const [host, portStr] = splitHostPort(req.url ?? '')
    client.on('error', () => {})
    this.openTunnel(host, Number(portStr) || 443).then(
      (upstream) => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) upstream.write(head)
        upstream.on('error', () => client.destroy())
        client.on('error', () => upstream.destroy())
        upstream.pipe(client)
        client.pipe(upstream)
      },
      () => {
        client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
      }
    )
  }

  private onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
    let target: URL
    try {
      target = new URL(req.url ?? '')
    } catch {
      res.writeHead(400).end('Bad request')
      return
    }
    const headers = { ...req.headers }
    delete headers['proxy-connection']
    delete headers['proxy-authorization']

    const forward = (opts: http.RequestOptions): void => {
      const upReq = http.request(opts, (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers)
        upRes.pipe(res)
      })
      upReq.on('error', () => {
        if (!res.headersSent) res.writeHead(502)
        res.end()
      })
      req.pipe(upReq)
    }

    if (this.upstream.type === 'http') {
      const auth = this.authHeader()
      forward({
        host: this.upstream.host,
        port: this.upstream.port,
        method: req.method,
        path: target.href,
        headers: auth ? { ...headers, 'proxy-authorization': auth } : headers
      })
      return
    }
    const port = Number(target.port) || 80
    this.openTunnel(target.hostname, port).then(
      (sock) =>
        forward({
          method: req.method,
          path: target.pathname + target.search,
          headers,
          createConnection: () => sock
        }),
      () => res.writeHead(502).end()
    )
  }
}

function splitHostPort(s: string): [string, string] {
  if (s.startsWith('[')) {
    const i = s.indexOf(']')
    return [s.slice(1, i), s.slice(i + 2)]
  }
  const i = s.lastIndexOf(':')
  return i === -1 ? [s, ''] : [s.slice(0, i), s.slice(i + 1)]
}
