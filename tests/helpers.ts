import http from 'node:http'
import net from 'node:net'

export function listen(server: net.Server): Promise<number> {
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port)))
}

/** Plain HTTP site that echoes a marker. */
export function targetServer(): http.Server {
  return http.createServer((req, res) => {
    res.setHeader('set-cookie', 'sid=abc123; Path=/; Max-Age=3600')
    res.end(`hello from target ${req.url}`)
  })
}

/** Upstream HTTP proxy that requires Basic auth; counts what it handled. */
export function authHttpProxy(user: string, pass: string) {
  const want = 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64')
  const stats = { connect: 0, plain: 0, denied: 0 }
  const server = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== want) {
      stats.denied++
      res.writeHead(407).end()
      return
    }
    stats.plain++
    const u = new URL(req.url!)
    const headers = { ...req.headers }
    delete headers['proxy-authorization']
    const up = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers }, (r) => {
      res.writeHead(r.statusCode!, r.headers)
      r.pipe(res)
    })
    req.pipe(up)
  })
  server.on('connect', (req, sock: net.Socket, head) => {
    if (req.headers['proxy-authorization'] !== want) {
      stats.denied++
      sock.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n')
      return
    }
    stats.connect++
    const [h, p] = req.url!.split(':')
    const up = net.connect(Number(p), h, () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      up.write(head)
      up.pipe(sock)
      sock.pipe(up)
    })
    up.on('error', () => sock.destroy())
    sock.on('error', () => up.destroy())
  })
  return { server, stats }
}

/** Minimal SOCKS5 server with username/password auth (RFC 1928/1929). */
export function authSocks5(user: string, pass: string) {
  const stats = { ok: 0, denied: 0 }
  const server = net.createServer((sock) => {
    sock.on('error', () => {})
    sock.once('data', (greet: Buffer) => {
      if (greet[0] !== 5 || !greet.subarray(2).includes(2)) return sock.end(Buffer.from([5, 0xff]))
      sock.write(Buffer.from([5, 2]))
      sock.once('data', (auth: Buffer) => {
        const ul = auth[1]
        const u = auth.subarray(2, 2 + ul).toString()
        const pl = auth[2 + ul]
        const p = auth.subarray(3 + ul, 3 + ul + pl).toString()
        if (u !== user || p !== pass) {
          stats.denied++
          return sock.end(Buffer.from([1, 1]))
        }
        sock.write(Buffer.from([1, 0]))
        sock.once('data', (reqBuf: Buffer) => {
          let host: string
          let off: number
          if (reqBuf[3] === 1) {
            host = [...reqBuf.subarray(4, 8)].join('.')
            off = 8
          } else if (reqBuf[3] === 3) {
            const l = reqBuf[4]
            host = reqBuf.subarray(5, 5 + l).toString()
            off = 5 + l
          } else return sock.end(Buffer.from([5, 8, 0, 1, 0, 0, 0, 0, 0, 0]))
          const port = reqBuf.readUInt16BE(off)
          const up = net.connect(port, host, () => {
            stats.ok++
            sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]))
            up.pipe(sock)
            sock.pipe(up)
          })
          up.on('error', () => sock.destroy())
        })
      })
    })
  })
  return { server, stats }
}

/** GET through an HTTP proxy (absolute-form request). */
export function getViaProxy(proxyPort: number, url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: proxyPort, path: url }, (res) => {
        let d = ''
        res.on('data', (c) => (d += c))
        res.on('end', () => resolve(`${res.statusCode} ${d}`))
      })
      .on('error', reject)
  })
}

/** GET through an HTTP proxy using a CONNECT tunnel. */
export function getViaConnect(proxyPort: number, host: string, port: number, path = '/'): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: `${host}:${port}` })
    req.on('connect', (res, sock) => {
      if (res.statusCode !== 200) return resolve(`${res.statusCode}`)
      sock.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)
      let d = ''
      sock.on('data', (c) => (d += c))
      sock.on('end', () => resolve(d))
    })
    req.on('error', reject)
    req.end()
  })
}
