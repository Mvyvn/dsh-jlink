import assert from 'node:assert/strict'
import test from 'node:test'
import { Lan } from '../lan.js'
import { Probes } from '../probes.js'

const a = { id: 'A' }, b = { id: 'B' }, c = { id: 'C' }
const sn = '1000001', other = '1000002', hostId = 'a'.repeat(24)
const choose = (sn, key) => ({ action: 'select', sn, label: '', expected: null, key })
const forget = d => ({ action: 'forget', sn: d.sn, hostId: d.hostId, previous: d.name, lastSeen: d.lastSeen, affected: d.affected })

async function setup() {
  const tables = new Map()
  const domain = { table(k) {
    if (!tables.has(k)) tables.set(k, Object.assign(new Map(), { put: Map.prototype.set }))
    return tables.get(k)
  } }
  const lan = new Lan(domain, {}, () => [])
  const local = new Map([[sn, 1], [other, 1]])
  const create = () => new Probes(domain, new Map([a, b, c].map(s => [s.id, s])), () => false,
    async () => ({ counts: new Map(local), unidentified: 0 }), lan)
  const probes = create()
  const post = (input, session = a) => probes.request(session, input)
  const row = async () => (await post({ action: 'refresh' })).devices.find(d => d.sn === sn)
  await probes.refresh()
  await post(choose(sn)); await post(choose(sn), b); await post(choose(other), c)
  await post({ action: 'rename', sn, name: '旧设备', previous: '' })
  return { probes, create, local, lan, post, row, domain }
}

test('unplug, remember last observation across reload, forget only this SN, reconnect as new', async () => {
  const { create, probes, local, post, row, domain } = await setup()
  local.delete(sn)
  const d = await row()
  assert.equal(d.canForget, true)
  assert.equal(d.affected, 2)
  assert.ok(d.lastSeen > 0 && d.lastSeen <= Date.now())
  assert.match(probes.context(a), /离线/)
  const reloaded = create()
  await reloaded.refresh()
  assert.equal((await reloaded.request(a, { action: 'state' })).devices.find(d => d.sn === sn).lastSeen, d.lastSeen)
  await reloaded.close()
  assert.equal((await post(forget(d))).error, null)
  assert.equal(await row(), undefined)
  assert.equal(domain.table('presence').has(`usb:${sn}`), false)
  for (const session of [a, b]) assert.equal((await post({ action: 'state' }, session)).selected, null)
  assert.equal((await post({ action: 'state' }, c)).selected, other)
  local.set(sn, 1)
  assert.equal((await row()).name, '')
  assert.doesNotMatch(probes.context(a), /SelectEmuBySN/)
})

test('stale confirmations, fresh reconnection, and failed enumeration never erase data', async () => {
  const { probes, local, post, row, domain } = await setup()
  local.delete(sn)
  const d = await row()
  for (const override of [{ affected: 1 }, { previous: 'wrong' }, { lastSeen: 0 }]) {
    assert.equal((await post({ ...forget(d), ...override })).error, 'changed')
  }
  local.set(sn, 1)
  assert.equal((await post(forget(d))).error, 'stillPresent')
  probes.scan = async () => { throw Error('cannot read USB') }
  assert.equal((await post(forget(d))).error, 'stillPresent')
  assert.equal(domain.table('probes').get(sn), '旧设备')
})

test('a paired host still reporting the SN blocks forgetting even when paused; forgetting preserves pairing', async () => {
  const { local, lan, probes, post, row } = await setup()
  local.delete(sn)
  const old = await row()
  const link = { id: hostId, peer: '192.168.4.9', last: lan.now(), devices: new Map() }
  lan.hosts.set(hostId, { computer: '测试', sns: [] }); lan.live.set(hostId, link)
  const sync = async devices => {
    await lan.update(link, { type: 'sync', sharing: false, devices })
    await probes.report(link)
  }
  await sync([{ sn, port: null }])
  assert.equal((await post(forget(old))).error, 'stillPresent')
  await lan.update(link, { type: 'sync', sharing: false, devices: [], scanOk: false })
  await probes.report(link)
  assert.equal((await post(forget(old))).error, 'stillPresent')
  await sync([])
  const selected = await post({ action: 'state' })
  assert.equal(selected.devices.filter(d => d.sn === sn).length, 1)
  assert.equal(selected.devices.find(d => d.sn === sn).hostId, undefined)
  const d = (await post({ action: 'state' }, c)).devices.find(d => d.hostId === hostId)
  assert.equal(d.status, 'offline')
  assert.ok(d.lastSeen)
  assert.equal((await post(forget(d))).error, null)
  assert.deepEqual(lan.hosts.get(hostId), { computer: '测试', sns: [] })
  assert.equal(lan.connected(hostId), link)
  assert.equal(await row(), undefined)
  await sync([{ sn, port: null }])
  assert.equal((await row()).name, '')
})

test('one offline row follows the last physical source unless a session pinned another source', async t => {
  let now = 1700000000000
  t.mock.method(Date, 'now', () => now)
  const { local, lan, probes, post, row } = await setup()
  const rows = async session => (await post({ action: 'state' }, session)).devices.filter(d => d.sn === sn)
  local.delete(sn)
  await row()
  const link = { id: hostId, peer: '192.168.4.9', last: lan.now(), devices: new Map() }
  lan.hosts.set(hostId, { computer: '测试', sns: [] }); lan.live.set(hostId, link)
  const sync = async devices => {
    await lan.update(link, { type: 'sync', sharing: true, devices })
    await probes.report(link)
  }
  now += 1000
  await sync([{ sn, port: 19020 }])
  assert.equal((await rows(c)).length, 1)
  const key = (await rows(c))[0].key
  assert.equal((await post({ ...choose(sn, key), label: '旧设备', expected: sn }, b)).error, null)
  await sync([])
  assert.equal((await rows(c))[0].hostId, hostId)
  now += 1000
  local.set(sn, 1); await row()
  local.delete(sn); await row()
  const latest = await rows(c)
  assert.equal(latest.length, 1)
  assert.equal(latest[0].lastSeen, now)
  assert.equal(latest[0].hostId, undefined)
  assert.equal((await rows(b))[0].hostId, hostId)
  assert.equal((await rows(b))[0].selected, true)
  assert.equal((await post({ action: 'state' }, b)).selected, key)
})
