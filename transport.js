import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'

export const PATH = '/jlink-bridge/v1'
export const ID = /^[a-f0-9]{24}$/
export const token = () => randomBytes(32).toString('base64url')
export const validPort = port => Number.isInteger(port) && port >= 19020 && port <= 19051 && port !== 19021
export const privateIp = ip => isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip)
const ipv4 = value => String(value).replace(/^::ffff:/i, '')
const word = ip => ip.split('.').reduce((n, x) => (n << 8) | Number(x), 0)

export function entrances(server, adapters = networkInterfaces()) {
  const url = new URL(server.getOrigin())
  const port = +(url.port || (url.protocol === 'https:' ? 443 : 80))
  const result = []
  for (const [iface, addresses] of Object.entries(adapters)) {
    if (/^(?:docker\d*|br-[a-f\d]+|veth.*|virbr\d*|tun\d*|wg\d*|tailscale\d*)$/i.test(iface)) continue
    for (const { address, netmask, internal } of addresses ?? []) {
      if (internal || !privateIp(address) || !isIPv4(netmask)) continue
      if (!['0.0.0.0', '::', '[::]', address].includes(ipv4(server.host))) continue
      result.push({ iface, address, netmask, endpoint: `${address}:${port}` })
    }
  }
  return result.sort((a, b) => Number(b.address.startsWith('192.168.')) - Number(a.address.startsWith('192.168.')))
}

// No forwarded headers, DNS, self-reported client IP, proxy, or arbitrary
// destination. Both socket addresses also enter the session key derivation.
export function directPeer(req, socket, options) {
  const peer = ipv4(socket.remoteAddress), local = ipv4(socket.localAddress)
  const endpoint = `${local}:${socket.localPort}`
  const route = options.find(o => o.endpoint === endpoint)
  const h = req.headers
  if (!route || req.url !== PATH || h.host !== endpoint || !privateIp(peer) || peer === local ||
      options.some(o => o.address === peer) || (word(peer) & word(route.netmask)) !== (word(local) & word(route.netmask)) ||
      Object.keys(h).some(k => /^(?:origin|cookie|authorization|forwarded|via|x-forwarded-.*|x-real-ip|cf-connecting-ip)$/i.test(k))) return null
  return { peer, endpoint }
}

// Configuration only. V1 never resolves, dials or advertises a relay route.
export function relayAddress(input) {
  if (typeof input !== 'string' || input.length > 280) return null
  const raw = input.trim()
  if (!raw) return ''
  const match = /^(?:wss:\/\/)?([a-z0-9.-]+)(?::([1-9]\d{0,4}))?\/?$/i.exec(raw)
  if (!match || Number(match[2]) > 65535) return null
  const host = match[1].toLowerCase()
  if (isIPv4(host)) {
    if (privateIp(host) || /^(?:0\.|127\.|169\.254\.)/.test(host) || +host.split('.')[0] >= 224) return null
  } else if (host.length > 253 || !/\.[a-z]{2,63}$/.test(host) || /\.(?:local|localhost)$/.test(host) ||
      host.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) return null
  return `wss://${host}${match[2] && match[2] !== '443' ? ':' + match[2] : ''}`
}

export function resolveTransport(kind, peer, port) {
  if (kind !== 'lan-direct' || !privateIp(peer) || !validPort(port)) return null
  return { kind, endpoint: `${peer}:${port}` }
}

// The existing DSH listener may be plain HTTP inside the LAN. Even there,
// all application data is authenticated and encrypted. Only the challenge,
// random record identifier and ephemeral nonces are sent outside AEAD.
export function channel(secret, hello, nonce, id, { peer, endpoint }, client = false) {
  if (![secret, hello, nonce].every(v => typeof v === 'string' && /^[\w-]{43}$/.test(v)) || !ID.test(id)) throw Error('invalid channel')
  const salt = Buffer.concat([Buffer.from(hello, 'base64url'), Buffer.from(nonce, 'base64url')])
  const info = Buffer.from(`JLB1|${id}|${endpoint}|${peer}`)
  const keys = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'base64url'), salt, info, 64))
  const tx = keys.subarray(client ? 0 : 32, client ? 32 : 64)
  const rx = keys.subarray(client ? 32 : 0, client ? 64 : 32)
  let sent = 0, received = 0
  const iv = seq => { const b = Buffer.alloc(12); b.writeUInt32BE(seq, 8); return b }
  return {
    seal(value) {
      const enc = createCipheriv('aes-256-gcm', tx, iv(sent++))
      return Buffer.concat([enc.update(JSON.stringify(value), 'utf8'), enc.final(), enc.getAuthTag()]).toString('base64url')
    },
    open(value) {
      if (typeof value !== 'string' || !/^[\w-]{24,16384}$/.test(value)) throw Error('invalid frame')
      const data = Buffer.from(value, 'base64url')
      const dec = createDecipheriv('aes-256-gcm', rx, iv(received++))
      dec.setAuthTag(data.subarray(-16))
      return JSON.parse(Buffer.concat([dec.update(data.subarray(0, -16)), dec.final()]).toString('utf8'))
    },
  }
}
