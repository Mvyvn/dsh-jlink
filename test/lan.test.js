import test from 'node:test'
import assert from 'node:assert/strict'
import { inventory, Lan, TTL } from '../lan.js'
import { Probes } from '../probes.js'
import { channel, directPeer, entrances, PATH, resolveTransport, token } from '../transport.js'

const address = '192.168.7.2', endpoint = `${address}:8080`, peer = '192.168.7.8'
const adapter = { address, netmask: '255.255.255.0', internal: false }
const options = [{ ...adapter, iface: 'eth0', endpoint }]
const a = { id: 'A' }, b = { id: 'B' }
const probe = { sn: '10000001', port: 19020 }, other = { sn: '12345678', port: 19022 }
const select = ({ sn, name, key }, expected = null) => ({ action: 'select', sn, label: name, key, expected })

async function setup() {
  const tables = new Map(), records = new Map(), local = new Map()
  const domain = { table(name) {
    if (!tables.has(name)) tables.set(name, Object.assign(new Map(), { put: Map.prototype.set }))
    return tables.get(name)
  } }
  const credentials = {
    readRecord: key => records.get(key), deleteRecord: key => records.delete(key),
    modifyRecord: async (key, fn) => records.set(key, await fn(records.get(key))),
  }
  let now = 0
  const lan = new Lan(domain, credentials, () => options, false, () => now)
  const probes = new Probes(domain, new Map([[a.id, a], [b.id, b]]), s => s.remote,
    async () => ({ counts: new Map(local), unidentified: 0 }), lan)
  await probes.refresh()
  const request = (input, session = a) => probes.request(session, input)
  const state = session => request({ action: 'state' }, session)
  async function issue() {
    const { ticket } = await request({ action: 'pair', ...lan.settings() })
    const [version, protocol, target, id, secret] = ticket.code.split('|')
    assert.deepEqual([version, protocol, target], ['JLB1', 'ws', endpoint])
    return { id, secret, expiresIn: ticket.expiresIn }
  }
  async function connect({ id, secret, expiresIn }, origin = {}) {
    const messages = []
    const link = { peer, endpoint, ...origin, messages, open: () => !link.ended,
      send: msg => messages.push(msg), end: () => { link.ended = true } }
    const hello = token(), nonce = token()
    const frame = expiresIn ? { type: 'pair', computer: ' Lab PC ' } : { type: 'join' }
    const proof = channel(secret, hello, nonce, id, link, true).seal(frame)
    await lan.authenticate(link, hello, { id, nonce, proof })
    assert.equal(messages[0].type, 'ready')
    return link
  }
  const pair = async origin => connect(await issue(), origin)
  const sync = (link, devices = [probe], rename, sharing = true) => probes.run(async () => {
    await lan.update(link, { type: 'sync', sharing, devices })
    return probes.report(link, rename)
  })
  return { request, state, issue, connect, pair, sync, local, records, probes, hosts: domain.table('hosts'),
    advance: ms => { now += ms } }
}

test('only bound private interfaces and same-subnet direct socket peers qualify', () => {
  const server = { host: '0.0.0.0', getOrigin: () => 'http://localhost:8080' }
  const adapters = { docker0: [adapter], wg0: [adapter], eth0: [adapter, { ...adapter, internal: true },
    { ...adapter, address: '203.0.113.1' }], eth1: [{ ...adapter, address: '10.0.0.1' }] }
  const routes = entrances(server, adapters)
  assert.deepEqual(routes.map(r => r.endpoint), [endpoint, '10.0.0.1:8080'])
  assert.deepEqual(entrances({ ...server, host: address }, adapters), [routes[0]])
  assert.deepEqual(entrances({ ...server, host: '127.0.0.1' }, adapters), [])
  const admit = (remoteAddress, headers = {}, localPort = 8080) => directPeer(
    { url: PATH, headers: { host: endpoint, ...headers } }, { localAddress: address, localPort, remoteAddress }, routes)
  assert.deepEqual(admit(`::ffff:${peer}`), { peer, endpoint })
  for (const ip of [address, '192.168.8.1', '127.0.0.1', '203.0.113.9', '::1']) assert.equal(admit(ip), null)
  for (const key of ['origin', 'x-forwarded-for', 'forwarded', 'cookie', 'host']) assert.equal(admit(peer, { [key]: peer }), null)
  assert.equal(admit(peer, {}, 8081), null)
})

test('inventory enforces per-device ports and marks repeated serials ambiguous', () => {
  const read = (devices, sharing = true) => inventory({ type: 'sync', sharing, devices })
  assert.equal(read([probe, other]).get(other.sn).port, other.port)
  assert.deepEqual(read([probe, { ...probe, port: 19051 }]).get(probe.sn), { count: 2, port: null })
  for (const port of [19019, 19021, 19052, '19020']) assert.throws(() => read([{ ...probe, port }]))
  assert.throws(() => read([probe, { ...other, port: probe.port }]))
  assert.throws(() => read([{ ...probe, address: peer }]))
  assert.throws(() => read([probe], false))
})

test('only a live LAN client triggers a warning; a withdrawn listener never becomes selectable', async () => {
  const { state, request, pair, sync, probes } = await setup()
  const link = await pair()
  await sync(link)
  const [device] = (await state()).devices
  await request(select(device))
  assert.equal((await state(b)).devices[0].inUseElsewhere, false)
  let socket = device.key
  probes.activity = Object.assign(owner => key => owner !== a.id && key === socket, { refresh() {} })
  assert.equal((await state(a)).devices[0].inUseElsewhere, false)
  assert.equal((await state(b)).devices[0].inUseElsewhere, true)
  const withdrawn = [{ ...probe, port: null }]
  await sync(link, withdrawn)
  await sync(link, withdrawn)
  const [row] = (await state(b)).devices
  assert.equal(row.inUseElsewhere, true)
  assert.equal(row.status, 'notReady')
  assert.equal(row.endpoint, null)
  assert.equal((await request(select(device), b)).error, 'unavailable')
  socket = null
  assert.equal((await state(b)).devices[0].inUseElsewhere, false)
  socket = device.key
  await sync(link, withdrawn, undefined, false)
  assert.equal((await state(b)).devices[0].inUseElsewhere, false)
  await sync(link, withdrawn)
  assert.equal((await state(b)).devices[0].inUseElsewhere, false)
  assert.equal((await state(a)).selected, device.key)
})

test('pair code is bound to the listener, superseded, expiring and single use', async () => {
  const { issue, connect, advance, records, state } = await setup()
  const old = await issue(), ticket = await issue()
  await assert.rejects(connect(old))
  await assert.rejects(connect(ticket, { endpoint: `${address}:8081` }))
  advance(ticket.expiresIn)
  await assert.rejects(connect(ticket))
  assert.equal(records.size, 0)
  const fresh = await issue()
  const link = await connect(fresh)
  await assert.rejects(connect(fresh))
  assert.notEqual(link.id, fresh.id)
  assert.equal(records.size, 1)
  const view = await state()
  assert.deepEqual(view.network.hosts, [{ id: link.id, computer: 'Lab PC', connected: true, address: peer, sharing: false }])
  assert.ok(!JSON.stringify(view).includes(link.messages[0].secret))
})

test('failed host registration leaves no grant and consumes the ticket', async () => {
  const { hosts, issue, connect, records, state } = await setup()
  const ticket = await issue()
  hosts.put = () => { throw Error('storage unavailable') }
  await assert.rejects(connect(ticket), /storage unavailable/)
  assert.equal(records.size, 0)
  assert.deepEqual((await state()).network.hosts, [])
  hosts.put = Map.prototype.set
  await assert.rejects(connect(ticket), /denied/)
})

test('saving addresses invalidates outstanding codes; relay never becomes a route', async () => {
  const { issue, connect, request, pair, sync, state, probes } = await setup()
  const ticket = await issue()
  const config = { action: 'configure', revision: 0, lan: endpoint, relay: 'Relay.Example.org:443/' }
  assert.equal((await request({ ...config, lan: '10.0.0.1:8080' })).error, 'badLan')
  assert.equal((await request({ ...config, relay: 'wss://192.168.7.1' })).error, 'badRelay')
  const { network } = await request(config)
  assert.equal(network.relay, 'wss://relay.example.org')
  assert.equal(network.relayEnabled, false)
  assert.equal(network.mode, 'lan-direct')
  assert.equal((await request(config)).error, 'changed')
  await assert.rejects(connect(ticket))
  assert.equal(resolveTransport('relay', peer, probe.port), null)
  assert.equal(resolveTransport('lan-direct', '203.0.113.9', probe.port), null)
  await sync(await pair())
  await request(select((await state()).devices[0]))
  assert.ok(probes.context(a).includes(`-IP ${peer}:${probe.port}`))
  assert.doesNotMatch(probes.context(a), /relay.example.org/)
})

test('bridge and UI exchange aliases; stale edits or unreported devices cannot overwrite them', async () => {
  const { pair, sync, state, request } = await setup()
  const link = await pair()
  const rename = { sn: probe.sn, previous: '', name: ' 一号板 ' }
  await sync(link, [probe], rename)
  assert.equal((await state()).devices[0].name, '一号板')
  await request({ action: 'rename', sn: probe.sn, previous: '一号板', name: '控制器' })
  assert.deepEqual(link.messages.at(-1), { type: 'changed' })
  assert.deepEqual(await sync(link, [probe], rename), { error: 'changed', names: { [probe.sn]: '控制器' } })
  assert.equal((await sync(link, [probe], { ...rename, sn: other.sn })).error, 'notFound')
})

test('expiry, join, sharing and revocation gate the original selection', async () => {
  const { pair, connect, sync, advance, probes, state, request, records } = await setup()
  const link = await pair(), grant = link.messages[0]
  await sync(link)
  const pick = select((await state()).devices[0])
  await request(pick)
  await request(pick, b)
  advance(TTL)
  assert.equal((await state()).devices[0].status, 'offline')
  assert.doesNotMatch(probes.context(a), /-IP/)
  await assert.rejects(sync(link))
  const resumed = await connect(grant)
  assert.equal(link.ended, true)
  assert.equal((await state()).devices[0].status, 'offline')
  await sync(resumed, [{ ...probe, port: null }], undefined, false)
  assert.equal((await state()).devices[0].status, 'paused')
  await sync(resumed, [{ ...probe, port: null }])
  assert.equal((await state()).devices[0].status, 'notReady')
  await sync(resumed)
  assert.ok(probes.context(a).includes(`-select IP=${peer}:${probe.port}`))
  await request({ action: 'revoke', hostId: link.id })
  assert.equal(resumed.messages.at(-1).type, 'revoked')
  assert.equal(resumed.ended, true)
  assert.equal(records.size, 0)
  assert.deepEqual((await state()).network.hosts, [])
  for (const s of [a, b]) assert.equal((await state(s)).selected, null)
  await assert.rejects(connect(grant))
})

test('sessions pin distinct ports; moving IP or port requires explicit reselection', async () => {
  const { pair, connect, sync, probes, state, request } = await setup()
  const link = await pair()
  await sync(link, [probe, other])
  const devices = (await state()).devices
  const one = devices.find(d => d.sn === probe.sn), two = devices.find(d => d.sn === other.sn)
  await request(select(one))
  await request(select(two), b)
  assert.ok(probes.context(a).includes(`-IP ${peer}:${probe.port}`))
  assert.ok(probes.context(b).includes(`-IP ${peer}:${other.port}`))
  const child = { id: 'child', header: { origin: 'subagent', parentSession: a.id } }
  assert.equal(probes.context(child), probes.context(a))
  assert.equal((await state({ id: 'fork', header: { parentSession: a.id } })).selected, null)
  assert.deepEqual(await state({ ...a, remote: true }), { error: 'remote' })
  await sync(link, [{ ...probe, port: 19023 }, other])
  assert.doesNotMatch(probes.context(a), /-IP/)
  assert.ok(probes.context(b).includes(`-IP ${peer}:${other.port}`))
  const moved = await connect(link.messages[0], { peer: '192.168.7.9' })
  await sync(moved, [probe, other])
  await assert.rejects(sync(link))
  for (const s of [a, b]) assert.doesNotMatch(probes.context(s), /-IP/)
  const current = (await state()).devices.find(d => d.selected)
  assert.equal(current.changed, true)
  assert.equal((await request(select(one, one.key))).error, 'unavailable')
  await request(select(current, one.key))
  assert.ok(probes.context(a).includes(`-IP ${moved.peer}:${probe.port}`))
  assert.doesNotMatch(probes.context(b), /-IP/)
})

test('two paired hosts advertising different serials at one endpoint block both routes', async () => {
  const { pair, sync, state, request, probes } = await setup()
  const first = await pair(), second = await pair()
  await sync(first)
  await request(select((await state()).devices[0]))
  assert.ok(probes.context(a).includes(`-IP ${peer}:${probe.port}`))
  await sync(second, [{ ...other, port: probe.port }])
  assert.doesNotMatch(probes.context(a), /-IP|-select IP=/)
  const { devices } = await state(b)
  assert.equal(devices.length, 2)
  for (const device of devices) {
    assert.notEqual(device.status, 'online')
    assert.equal((await request(select(device), b)).error, 'unavailable')
  }
})

test('same serial moving to another host never transfers consent; collisions invalidate it', async () => {
  const { pair, sync, state, request, probes, local } = await setup()
  const first = await pair(), second = await pair({ peer: '192.168.7.9' })
  await sync(first)
  const original = (await state()).devices[0]
  await request(select(original))
  await sync(first, [])
  await sync(second)
  assert.equal((await state()).selected, original.key)
  assert.doesNotMatch(probes.context(a), /-IP|SelectEmu/)
  await sync(first)
  const conflict = await state()
  assert.deepEqual(conflict.devices.map(d => d.status), ['conflict', 'conflict'])
  assert.equal(conflict.selected, null)
  assert.equal((await request(select(original))).error, 'unavailable')
  await sync(second, [])
  assert.equal((await state()).selected, null)
  assert.equal((await request(select(original))).selected, original.key)
  local.set(probe.sn, 1)
  assert.equal((await request({ action: 'refresh' })).selected, null)
  local.clear()
  await probes.refresh()
  assert.doesNotMatch(probes.context(a), /-IP|SelectEmu/)
})
