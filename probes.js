import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ID, resolveTransport } from './transport.js'

// Linux pads the descriptor (e.g. 000010000001). SEGGER accepts the decimal SN.
export function serial(value) {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null
  const sn = value.replace(/^0+/, '')
  return sn && Number(sn) <= 0xffffffff ? sn : null
}

export function validLabel(value) {
  return typeof value === 'string' && value.length <= 32 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
}

// Preserve the original local SN storage format. A remote selection additionally
// pins the paired computer and the endpoint the operator actually saw.
export function selection(value) {
  if (value && serial(value) === value) return { sn: value, hostId: null }
  if (typeof value !== 'string') return null
  const parts = /^([a-f0-9]{24})\/(\d{1,10})@([0-9.]+):(\d{5})$/.exec(value)
  if (!parts || !ID.test(parts[1]) || serial(parts[2]) !== parts[2]) return null
  const transport = resolveTransport('lan-direct', parts[3], Number(parts[4]))
  return transport ? { sn: parts[2], hostId: parts[1], endpoint: transport.endpoint } : null
}

// Only read cached kernel descriptors. Never open a USB interface, spawn a
// debugger, attach to a target or probe a network interface during discovery.
export async function enumerate(root = '/sys/bus/usb/devices') {
  const ports = (await readdir(root)).filter(id => /^\d+-\d+(?:\.\d+)*$/.test(id))
  const counts = new Map()
  let unidentified = 0
  await Promise.all(ports.map(async port => {
    const attr = async name => (await readFile(join(root, port, name), 'utf8')).trim()
    try {
      if ((await attr('idVendor')).toLowerCase() !== '1366') return
      // A factory nickname can follow an underscore (J-Link_J-Link V9.3 Plus).
      // Treat it as a delimiter, not as part of the product family token.
      const product = (await attr('product')).replaceAll('_', ' ')
      if (!/\bJ[ -]?(?:Link|Trace)\b/i.test(product)) return
      const raw = await attr('serial').catch(error => {
        if (error.code === 'ENOENT') return ''
        throw error
      })
      const sn = serial(raw)
      if (sn === null) unidentified++
      else counts.set(sn, (counts.get(sn) ?? 0) + 1)
    } catch (error) {
      // A device can be unplugged between readdir and reading its descriptors.
      if (error.code !== 'ENOENT' && error.code !== 'ENODEV') throw error
    }
  }))
  return { counts, unidentified }
}

export const SCAN_MS = 2000

/** A single Host instance owns discovery and serializes all state transitions. */
export class Probes {
  #pending = Promise.resolve()
  #counts = new Map()
  #ambiguous = new Set()
  #unidentified = 0
  #error = 'scanError'
  #lastScan = -Infinity
  #closed = false
  #lastSeen = new Map()

  constructor(domain, sessions, isRemote, scan = enumerate, lan = null, activity = null) {
    this.names = domain.table('probes')
    this.selections = domain.table('selections')
    this.sessions = sessions
    this.isRemote = isRemote
    this.scan = scan
    this.lan = lan
    this.activity = activity
  }

  run(fn) {
    if (this.#closed) return Promise.reject(new Error('J-Link selector is closed'))
    const job = this.#pending.then(fn)
    this.#pending = job.catch(() => {})
    return job
  }

  close() {
    this.#closed = true
    return this.#pending
  }

  refresh() { return this.run(() => this.#discover()) }

  async #discover() {
    let result
    try {
      result = await this.scan()
    } catch {
      this.#error = 'scanError'
      return
    }
    this.#counts = result.counts
    this.#unidentified = result.unidentified
    this.#lastScan = performance.now()
    try {
      await this.#conflicts()
      for (const sn of this.#counts.keys()) {
        if (this.names.get(sn) === undefined) await this.names.put(sn, '')
      }
      await this.#remember()
      this.#error = null
    } catch {
      this.#error = 'storeError'
    }
  }

  #problem() {
    return this.#error ?? (performance.now() - this.#lastScan > SCAN_MS * 4 ? 'scanError' : null)
  }

  #countsAll() {
    const counts = new Map(this.#counts)
    const endpoints = new Map()
    if (this.lan) for (const [id] of this.lan.live) {
      const link = this.lan.connected(id)
      if (link) for (const [sn, d] of link.devices) {
        counts.set(sn, (counts.get(sn) ?? 0) + d.count)
        if (!d.port) continue
        const endpoint = `${link.peer}:${d.port}`
        // A different machine can acquire the same address while an older
        // socket is still within its lease. Neither claim is safe to use.
        if (endpoints.has(endpoint)) {
          counts.set(endpoints.get(endpoint), 2)
          counts.set(sn, 2)
        }
        endpoints.set(endpoint, sn)
      }
    }
    return counts
  }

  async #remember(report) {
    if (!this.lan) return
    const now = Date.now(), present = new Set(), store = this.lan.presence
    for (const sn of this.#counts.keys()) present.add(`usb:${sn}`)
    for (const [id] of this.lan.live) {
      const link = this.lan.connected(id)
      if (link) for (const sn of link.devices.keys()) present.add(`${id}:${sn}`)
    }
    // Record actual observations, not the time a disconnected host expired.
    // Checkpoint on arrival/departure and at most every five minutes otherwise.
    for (const key of present) {
      if (key.startsWith(report ? `${report.id}:` : 'usb:')) this.#lastSeen.set(key, now)
      const at = this.#lastSeen.get(key)
      if (at && at - (store.get(key) ?? 0) >= 300000) await store.put(key, at)
    }
    for (const [key, at] of this.#lastSeen) if (!present.has(key)) {
      if (store.get(key) !== at) await store.put(key, at)
      this.#lastSeen.delete(key)
    }
  }

  #history(sn, hostId) {
    const key = `${hostId ?? 'usb'}:${sn}`
    return this.#lastSeen.get(key) ?? this.lan?.presence.get(key) ?? null
  }

  #lastObservation(sn) {
    let at = this.#history(sn, null)
    if (this.lan) for (const [key, value] of this.lan.presence.entries()) {
      if (key.endsWith(`:${sn}`)) at = Math.max(at ?? 0, this.#lastSeen.get(key) ?? value)
    }
    return at
  }

  #canForget(sn, counts) {
    if (this.#problem() || this.#unidentified || counts.has(sn)) return false
    if (this.lan) for (const [id, host] of this.lan.hosts.entries()) {
      if (host.sns.includes(sn) && this.lan.connected(id)?.scanOk === false) return false
    }
    return true
  }

  #affected(sn) {
    return [...this.selections.entries()].filter(([, key]) => selection(key)?.sn === sn)
  }

  async #forget(input) {
    const { sn, previous, affected, hostId, lastSeen } = input
    if (!sn || !this.#canForget(sn, this.#countsAll())) return 'stillPresent'
    if (hostId != null && (typeof hostId !== 'string' || !ID.test(hostId) || !this.lan?.hosts.get(hostId)?.sns.includes(sn))) return 'changed'
    const choices = this.#affected(sn)
    if (this.names.get(sn) !== previous || choices.length !== affected || this.#lastObservation(sn) !== lastSeen) return 'changed'
    for (const [id] of choices) await this.selections.delete(id)
    if (this.lan) {
      for (const [id, host] of this.lan.hosts.entries()) if (host.sns.includes(sn)) {
        await this.lan.hosts.put(id, { ...host, sns: host.sns.filter(value => value !== sn) })
      }
      for (const [key] of this.lan.presence.entries()) if (key.endsWith(`:${sn}`)) await this.lan.presence.delete(key)
    }
    await this.names.delete(sn)
    return null
  }

  async #conflicts() {
    // Even after one of two copies disappears, do not assume the remaining
    // probe is the one that the user originally authorized.
    for (const [sn, count] of this.#countsAll()) if (count > 1) this.#ambiguous.add(sn)
    if (!this.#ambiguous.size) return
    for (const [id, key] of this.selections.entries()) {
      if (this.#ambiguous.has(selection(key)?.sn)) await this.selections.delete(id)
    }
    this.#ambiguous.clear()
  }

  #status(sn, hostId, endpoint, counts = this.#countsAll()) {
    if (this.#problem()) return 'unknown'
    if (this.#ambiguous.has(sn) || counts.get(sn) > 1) return 'conflict'
    if (!hostId) return this.#counts.get(sn) === 1 ? 'online' : 'offline'
    const link = this.lan?.connected(hostId)
    const device = link?.devices.get(sn)
    if (!device) return 'offline'
    if (!link.sharing) return 'paused'
    const route = resolveTransport('lan-direct', link.peer, device.port)
    if (!route) return 'notReady'
    return endpoint && endpoint !== route.endpoint ? 'moved' : 'online'
  }

  // Delegated subagents work for the same conversation. A new conversation,
  // ordinary fork or side chat never adopts another conversation's selection.
  #owner(session) {
    while (session.header?.origin === 'subagent' && session.header.parentSession) {
      const parent = this.sessions.get(session.header.parentSession)
      if (!parent) break
      session = parent
    }
    return session.id
  }

  #view(session, error = null) {
    const id = this.#owner(session)
    // A saved selection is a preference, not a claim on a device. Never use
    // another session's selection table or a running turn alone as evidence.
    const occupied = this.activity?.(id) ?? (() => false)
    const selected = this.selections.get(id) ?? null
    const current = selection(selected)
    const counts = this.#countsAll()
    const devices = [], known = new Set()
    if (this.lan) for (const [hostId, host] of this.lan.hosts.entries()) {
      const link = this.lan.connected(hostId)
      for (const sn of host.sns) {
        known.add(sn)
        const active = current?.hostId === hostId && current.sn === sn
        const d = link?.devices.get(sn)
        if (!d && !active && counts.has(sn)) continue
        const route = resolveTransport('lan-direct', link?.peer, d?.port)
        const key = `${hostId}/${sn}${route ? '@' + route.endpoint : ''}`
        const observed = route ?? resolveTransport('lan-direct', link?.peer, d?.activityPort)
        const status = this.#status(sn, hostId, null, counts)
        const inUseElsewhere = !!observed && (status === 'online' || status === 'notReady') &&
          occupied(`${hostId}/${sn}@${observed.endpoint}`)
        devices.push({ sn, name: this.names.get(sn) ?? '', key, hostId, computer: host.computer,
          transport: 'lan-direct', endpoint: route?.endpoint ?? null, inUseElsewhere, status,
          selected: active, changed: active && !!route && route.endpoint !== current.endpoint })
      }
    }
    for (const [sn, name] of this.names.entries()) {
      if (known.has(sn) && !this.#counts.has(sn) && selected !== sn) {
        // A LAN record also creates a shared label. Only include a USB candidate
        // in offline deduplication if the serial was actually seen locally.
        if (counts.has(sn) || this.#problem() || !this.#history(sn, null)) continue
      }
      const status = this.#status(sn, null, null, counts)
      devices.push({ sn, name, status, inUseElsewhere: status === 'online' && occupied(sn) })
    }
    // The offline list is an inventory of physical serials, not a list of
    // every PC a probe has ever visited. Preserve the selected source instead
    // of silently transferring selection to a different machine.
    const offline = new Map(), visible = []
    for (const d of devices) {
      if (d.status !== 'offline') { visible.push(d); continue }
      const prior = offline.get(d.sn)
      d.lastSeen = this.#history(d.sn, d.hostId)
      if (!prior || d.selected || d.sn === selected && !d.hostId ||
          (!prior.selected && (prior.hostId || prior.sn !== selected) && d.lastSeen > prior.lastSeen)) offline.set(d.sn, d)
    }
    for (const d of offline.values()) {
      d.affected = this.#affected(d.sn).length
      d.canForget = this.#canForget(d.sn, counts)
      if (!counts.has(d.sn)) d.lastSeen = this.#lastObservation(d.sn)
      visible.push(d)
    }
    visible.sort((a, b) => Number(b.status === 'online') - Number(a.status === 'online') ||
      Number(a.sn) - Number(b.sn))
    const view = { selected, devices: visible, unidentified: this.#unidentified, problem: this.#problem(), error }
    if (this.lan) view.network = this.lan.view()
    return view
  }

  async #rename(sn, input) {
    if (!sn || !validLabel(input.name)) return 'badName'
    const name = input.name.trim().normalize('NFC')
    if (!validLabel(name)) return 'badName'
    if (input.previous !== undefined && input.previous !== this.names.get(sn)) return 'changed'
    if (name && [...this.names.entries()].some(([key, other]) =>
      key !== sn && (key === name || other.toLowerCase() === name.toLowerCase()))) return 'duplicate'
    await this.names.put(sn, name)
    return null
  }

  async revoke(hostId) {
    await this.lan.revoke(hostId)
    for (const [id, key] of this.selections.entries()) {
      if (selection(key)?.hostId === hostId) await this.selections.delete(id)
    }
  }

  async report(link, rename) {
    await this.#conflicts()
    for (const sn of link.devices.keys()) if (this.names.get(sn) === undefined) await this.names.put(sn, '')
    await this.#remember(link)
    let error = null
    if (rename) {
      if (!link.devices.has(rename.sn) || !validLabel(rename.previous)) error = 'notFound'
      else if (this.#countsAll().get(rename.sn) !== 1) error = 'unavailable'
      else error = await this.#rename(rename.sn, rename)
      if (!error) this.lan.notify(link)
    }
    return { error, names: Object.fromEntries([...link.devices.keys()].map(sn => [sn, this.names.get(sn)])) }
  }

  // Both callers use this same operation. Only the authenticated UI can
  // authorize a selection; the model's tool is deliberately narrower.
  request(session, input, signal) {
    return this.run(async () => {
      signal?.throwIfAborted()
      if (this.isRemote(session)) return { error: 'remote' }
      const { action, sn } = input
      const id = this.#owner(session)
      // Only sample on demand. The independent USB inventory timer never
      // enumerates processes and a missed sample must not break discovery.
      if (action === 'state' || action === 'refresh' || action === 'select') await this.activity?.refresh()
      if (action === 'refresh' || action === 'forget' || (action === 'select' && sn !== null)) await this.#discover()
      signal?.throwIfAborted()
      if (action === 'state' || action === 'refresh') return this.#view(session)
      if (this.lan && ['configure', 'pair', 'revoke'].includes(action)) {
        if (action === 'revoke') {
          if (typeof input.hostId !== 'string' || !ID.test(input.hostId) || !this.lan.hosts.get(input.hostId)) return this.#view(session, 'changed')
          await this.revoke(input.hostId)
          return this.#view(session)
        }
        const result = await this.lan.manage(input)
        return { ...this.#view(session), ...result }
      }
      if (!['select', 'rename', 'forget'].includes(action)) return { error: 'invalid' }
      if (sn !== null && (!sn || serial(sn) !== sn || this.names.get(sn) === undefined)) {
        return this.#view(session, 'notFound')
      }
      if (action === 'forget') return this.#view(session, await this.#forget(input))
      if (action === 'select') {
        if (input.expected !== (this.selections.get(id) ?? null)) return this.#view(session, 'changed')
        if (sn === null) await this.selections.delete(id)
        else {
          const key = input.key ?? sn
          const pick = selection(key)
          if (pick?.sn !== sn || this.#status(sn, pick.hostId, pick.endpoint) !== 'online') return this.#view(session, 'unavailable')
          if (input.label !== this.names.get(sn)) return this.#view(session, 'changed')
          await this.selections.put(id, key)
        }
      } else {
        const error = await this.#rename(sn, input)
        if (error) return this.#view(session, error)
        this.lan?.notify()
      }
      return this.#view(session)
    })
  }

  // This runs synchronously during request assembly and again on admission.
  // No USB/network I/O here. Only numeric SNs and validated private endpoints,
  // never arbitrary machine names, relays or labels, enter runtime instructions.
  context(session) {
    if (!session) return ''
    try {
      if (this.isRemote(session)) return ''
      const key = this.selections.get(this.#owner(session))
      if (!key) return this.names.size ? '本会话未选择 J-Link。连接、调试或烧录前请用户在底部选择，不沿用历史或默认 SN。' : ''
      const { sn, hostId, endpoint } = selection(key)
      const state = this.#status(sn, hostId, endpoint)
      if (hostId) {
        const prefix = `当前会话指定局域网直连 J-Link：SN ${sn}`
        if (state !== 'online') return `${prefix}（离线、未共享、地址变化或状态不确定）。停止连接、调试和烧录，请用户检查并重新确认，不得改用本机、其他探针或公网线路。`
        return `${prefix}。仅使用已配对电脑的 SEGGER Remote Server ${endpoint}，Commander 用 -IP ${endpoint}，GDB Server 用 -select IP=${endpoint}。操作前刷新列表并复核实际 SN 和目标；若不一致、忙、不可达或连接中断，停止并询问，不得自动重试、切换或终止其他会话的调试。`
      }
      const prefix = `当前会话指定的本机 USB J-Link：SN ${sn}`
      if (state !== 'online') {
        const why = { offline: '已离线', conflict: '有多个同 SN 设备', unknown: '无法确认在线状态' }[state]
        return `${prefix}（${why}）。暂停连接、调试和烧录，等用户处理；不得改用其他探针。`
      }
      return `${prefix}（在线）。操作前复核目标，仅使用该 SN，忽略示例、历史或默认 SN。Commander 用 -SelectEmuBySN ${sn}，GDB Server 用 -select USB=${sn}。不可用或被占用时停止并询问，不切换探针或终止其他会话的调试。`
    } catch {
      return '本会话无法确认 J-Link 选择。暂停连接、调试和烧录，请用户核对。'
    }
  }
}
