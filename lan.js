import { randomBytes } from 'node:crypto'
import { serial, validLabel } from './probes.js'
import { PATH, ID, channel, directPeer, entrances, relayAddress, token, validPort } from './transport.js'

export const TTL = 45000
const TICKET_MS = 120000
const newId = () => randomBytes(12).toString('hex')
// Both DSH credential key segments must begin with a lowercase letter, even
// when the random identifier begins with a digit.
const credential = id => `local-jlink-selector/pc-${id}`
const fail = () => { throw Error('Bridge request denied') }

export function lanSpec(z) {
  return {
    name: 'lan_jlink', version: 1,
    tables: {
      hosts: { valueSchema: z.object({ computer: z.string().refine(validLabel), sns: z.array(z.string().refine(s => serial(s) === s)).max(64) }).strict() },
      presence: { valueSchema: z.number().int().positive() },
      config: { valueSchema: z.object({ lan: z.string().max(32), relay: z.string().refine(s => relayAddress(s) === s), revision: z.number().int().nonnegative() }).strict() },
    },
  }
}

export function inventory(frame) {
  if (frame?.type !== 'sync' || typeof frame.sharing !== 'boolean' || !Array.isArray(frame.devices) || frame.devices.length > 32) fail()
  if (frame.scanOk !== undefined && (typeof frame.scanOk !== 'boolean' || (!frame.scanOk && frame.devices.length))) fail()
  const seen = new Set(), devices = new Map()
  for (const d of frame.devices) {
    if (!d || !d.sn || serial(d.sn) !== d.sn || Object.keys(d).some(k => !['sn', 'port'].includes(k))) fail()
    if (d.port !== null) {
      if (!frame.sharing || !validPort(d.port) || seen.has(d.port)) fail()
      seen.add(d.port)
    }
    const old = devices.get(d.sn)
    devices.set(d.sn, { count: (old?.count ?? 0) + 1, port: old ? null : d.port })
  }
  return devices
}

/** Owner-only settings and a separate, narrowly scoped device protocol. */
export class Lan {
  constructor(domain, credentials, options, secure = false, now = () => performance.now()) {
    this.hosts = domain.table('hosts')
    this.config = domain.table('config')
    this.presence = domain.table('presence')
    this.credentials = credentials
    this.options = options
    this.secure = secure
    this.now = now
    this.live = new Map()
    this.closed = false
  }

  settings() {
    return this.config.get('addresses') ?? { lan: this.options()[0]?.endpoint ?? '', relay: '', revision: 0 }
  }

  connected(id) {
    const connection = this.live.get(id)
    return connection && this.hosts.get(id) && this.now() - connection.last < TTL ? connection : null
  }

  view() {
    return {
      ...this.settings(), options: this.options().map(({ iface, endpoint }) => ({ iface, endpoint })),
      mode: 'lan-direct', relayEnabled: false, activeTicket: this.ticket?.expires > this.now() ? this.ticket.id : null,
      hosts: Array.from(this.hosts.entries(), ([id, { computer }]) => {
        const link = this.connected(id)
        return { id, computer, connected: !!link, address: link?.peer ?? null, sharing: !!link?.sharing }
      }),
    }
  }

  notify(skip) {
    for (const link of this.live.values()) if (link !== skip) link.send({ type: 'changed' })
  }

  async manage(input) {
    const settings = this.settings()
    if (settings.revision !== input.revision) return { error: 'changed' }
    if (input.action === 'configure') {
      const relay = relayAddress(input.relay)
      if (relay === null) return { error: 'badRelay' }
      if (input.lan !== settings.lan && !this.options().some(o => o.endpoint === input.lan)) return { error: 'badLan' }
      await this.config.put('addresses', { lan: input.lan, relay, revision: settings.revision + 1 })
      this.ticket = null
      this.notify()
      return {}
    }
    if (input.action !== 'pair') return { error: 'invalid' }
    if (this.hosts.size >= 16) return { error: 'full' }
    if (!this.options().some(o => o.endpoint === settings.lan) || input.lan !== settings.lan) return { error: 'badLan' }
    // A new ticket supersedes all older ones. Only this owner response contains it.
    const id = newId(), secret = token(), hostId = newId()
    this.ticket = { id, hostId, secret, endpoint: settings.lan, expires: this.now() + TICKET_MS }
    const code = ['JLB1', this.secure ? 'wss' : 'ws', settings.lan, id, secret].join('|')
    return { ticket: { id, hostId, code, expiresIn: TICKET_MS } }
  }

  async revoke(id) {
    const link = this.live.get(id)
    this.live.delete(id)
    if (link) { link.send({ type: 'revoked' }); link.end() }
    await this.credentials.deleteRecord(credential(id))
    await this.hosts.delete(id)
  }

  async authenticate(link, hello, frame) {
    const { id, nonce, proof } = frame
    if (typeof id !== 'string' || !ID.test(id)) fail()
    const ticket = this.ticket?.id === id ? this.ticket : null
    let secret
    if (ticket) {
      if (ticket.expires <= this.now() || ticket.endpoint !== link.endpoint) fail()
      secret = ticket.secret
    } else {
      if (!this.hosts.get(id)) fail()
      secret = (await this.credentials.readRecord(credential(id)))?.payload?.secret
    }
    const cipher = channel(secret, hello, nonce, id, link)
    const request = cipher.open(proof)
    if (this.closed || !link.open()) fail()
    let hostId = id, fresh
    if (ticket) {
      if (request.type !== 'pair' || !validLabel(request.computer) || !request.computer.trim() || this.ticket !== ticket) fail()
      this.ticket = null
      hostId = ticket.hostId
      fresh = token()
      await this.credentials.modifyRecord(credential(hostId), async () => ({ kind: 'grant', payload: { secret: fresh } }))
      try {
        await this.hosts.put(hostId, { computer: request.computer.trim(), sns: [] })
      } catch (error) {
        await this.credentials.deleteRecord(credential(hostId))
        throw error
      }
    } else if (request.type !== 'join' || !this.hosts.get(id)) fail()
    if (this.closed || !link.open()) fail()
    const old = this.live.get(hostId)
    if (old) old.end()
    Object.assign(link, { cipher, id: hostId, last: this.now(), devices: new Map(), sharing: false, scanOk: false })
    this.live.set(hostId, link)
    link.send({ type: 'ready', id: hostId, secret: fresh, relay: this.settings().relay })
  }

  // Called under the same queue as the owner and USB operations. No command,
  // executable path, target address or destination host is accepted on the wire.
  async update(link, frame) {
    if (this.connected(link.id) !== link) fail()
    const devices = inventory(frame)
    // Some servers stop listening once a client connects. Remember the binding
    // only for this uninterrupted link and SN, never as an available route.
    // The host must still observe an established socket owned by another turn.
    if (frame.sharing && link.sharing) {
      const ports = new Set([...devices.values()].map(d => d.port).filter(Boolean))
      for (const [sn, d] of devices) {
        const prior = link.devices.get(sn)
        const port = prior?.port ?? prior?.activityPort
        if (d.count === 1 && !d.port && port && !ports.has(port)) d.activityPort = port
      }
    }
    const host = this.hosts.get(link.id)
    const sns = [...new Set([...host.sns, ...devices.keys()])]
    if (sns.length > 64) fail()
    if (sns.length !== host.sns.length) await this.hosts.put(link.id, { ...host, sns })
    Object.assign(link, { devices, sharing: frame.sharing, scanOk: frame.scanOk !== false, last: this.now() })
  }

  attach(server, WebSocketServer, probes, admit = directPeer) {
    const ws = new WebSocketServer({ noServer: true, maxPayload: 16384, perMessageDeflate: false })
    const off = server.registerUpgrade({
      path: PATH, auth: 'anonymous', // DSH origin checks, then our own single-purpose credential. Never creates a DSH Peer.
      handler: (req, socket, head) => {
        const origin = admit(req, socket, this.options())
        if (this.closed || !origin || ws.clients.size >= 32 || (!this.hosts.size && !(this.ticket?.expires > this.now()))) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n')
          return
        }
        ws.handleUpgrade(req, socket, head, client => this.accept(client, origin, probes))
      },
    })
    const clock = setInterval(() => {
      if (this.ticket?.expires <= this.now()) this.ticket = null
      for (const [id, link] of this.live) if (!this.connected(id)) link.end()
    }, 2000)
    clock.unref()
    return () => {
      this.closed = true
      off(); clearInterval(clock)
      for (const client of ws.clients) client.terminate()
      this.live.clear(); this.ticket = null; ws.close()
    }
  }

  accept(ws, origin, probes) {
    const hello = token()
    const timer = setTimeout(() => ws.terminate(), 6000)
    const link = {
      ...origin, open: () => ws.readyState === 1,
      end: () => ws.close(1000),
      send: value => {
        if (!link.open()) return
        if (ws.bufferedAmount > 32768) return ws.terminate()
        ws.send(link.cipher.seal(value))
      },
    }
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      clearTimeout(timer)
      if (link.id && this.live.get(link.id) === link) this.live.delete(link.id)
    })
    let busy = false, budget = 12, start = this.now()
    ws.on('message', (raw, binary) => {
      if (this.now() - start >= 5000) { budget = 12; start = this.now() }
      if (binary || busy || --budget < 0 || !link.open()) return ws.terminate()
      busy = true
      probes.run(async () => {
        if (!link.open()) return
        if (!link.id) {
          await this.authenticate(link, hello, JSON.parse(raw.toString()))
          clearTimeout(timer)
          return
        }
        const frame = link.cipher.open(raw.toString())
        if (this.connected(link.id) !== link) fail()
        if (frame.type === 'forget') return probes.revoke(link.id)
        await this.update(link, frame)
        const result = await probes.report(link, frame.rename)
        const { lan, relay, revision } = this.settings()
        // Keep active operations on the existing socket. Only forward an
        // explicitly saved LAN entry that this host is currently listening on.
        const nextLan = revision && this.options().some(o => o.endpoint === lan) ? lan : link.endpoint
        link.send({ type: 'state', ...result, relay, lan: nextLan })
      }).catch(() => ws.terminate()).finally(() => { busy = false })
    })
    ws.send(JSON.stringify({ v: 1, hello, ...origin }))
  }
}

export const optionsFor = server => () => entrances(server)
