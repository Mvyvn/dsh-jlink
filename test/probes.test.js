import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { temporaryDirectory } from './temp.js'
import { enumerate, Probes, serial } from '../probes.js'

const a = { id: 'A', header: {} }, b = { id: 'B', header: {} }
const first = '10000001', second = '123456789'
const select = (sn, expected = null, label = '') => ({ action: 'select', sn, expected, label })
const rename = (sn, name, previous = '') => ({ action: 'rename', sn, name, previous })
const state = { action: 'state' }

async function setup() {
  const sessions = new Map([[a.id, a], [b.id, b]])
  const tables = { probes: new Map(), selections: new Map() }
  for (const table of Object.values(tables)) table.put = (k, v) => table.set(k, v)
  const scan = { counts: new Map([[first, 1], [second, 1]]), unidentified: 0 }
  const probes = new Probes({ table: name => tables[name] }, sessions, s => !!s.remote,
    async () => ({ ...scan, counts: new Map(scan.counts) }))
  await probes.refresh()
  return { sessions, tables, probes, scan }
}

test('Linux USB descriptors: canonical serial, no duplicate interfaces or unrelated devices', async t => {
  const root = await temporaryDirectory(t)
  async function port(id, sn, product = 'J-Link', vendor = '1366') {
    const dir = join(root, id)
    await mkdir(dir)
    for (const [name, text] of Object.entries({ idVendor: vendor, product, serial: sn })) {
      if (text !== undefined) await writeFile(join(dir, name), text + '\n')
    }
  }
  assert.equal((await enumerate(root)).counts.size, 0)
  await port('1-1', '000010000001')
  await port('1-1:1.0', first)
  await port('1-2', '000010000002', 'J-Link_J-Link V9.3 Plus')
  await port('1-2:1.2', '000010000002', 'J-Link_J-Link V9.3 Plus')
  await port('1-4', '123', 'FakeJ-LinkTest')
  await port('1-2.4', second, 'J-Link OB-SAM3U128-V2-NordicSemi')
  await port('1-2.5', '999', 'J-Flash')
  await port('1-3', '111', 'J-Link', '0440')
  await port('2-1', undefined)
  await port('2-2', '00000')
  await port('2-3', '999; exit')
  assert.deepEqual(await enumerate(root), { counts: new Map([[first, 1], ['10000002', 1], [second, 1]]), unidentified: 3 })
  await port('2-4', first, 'J-Link PLUS')
  assert.equal((await enumerate(root)).counts.get(first), 2)
  for (const sn of ['0', '', '4294967296', 42, 'a1', '01\n', '01 2']) assert.equal(serial(sn), null)
})

test('independent sessions, user labels shared, a fork starts unbound and delegated work follows its owner', async () => {
  const { probes } = await setup()
  assert.equal((await probes.request(a, state)).selected, null)
  await Promise.all([probes.request(a, rename(first, ' 一号板 ')), probes.request(b, rename(second, '电机台'))])
  const [one, two] = await Promise.all([
    probes.request(a, select(first, null, '一号板')), probes.request(b, select(second, null, '电机台')),
  ])
  assert.equal(one.selected, first)
  assert.equal(two.selected, second)
  assert.equal(two.devices.find(d => d.sn === first).name, '一号板')
  assert.equal(two.devices.find(d => d.sn === first).inUseElsewhere, false)
  assert.match(probes.context(a), /-SelectEmuBySN 10000001/)
  assert.doesNotMatch(probes.context(a), /123456789/)
  assert.match(probes.context(b), /-select USB=123456789/)
  assert.doesNotMatch(probes.context(b), /10000001/)
  assert.match(probes.context({ id: 'fork', header: { parentSession: 'A' } }), /未选择/)
  assert.equal(probes.context({ id: 'sub', header: { origin: 'subagent', parentSession: 'A' } }), probes.context(a))
  await probes.request(a, select(null, first))
  assert.doesNotMatch(probes.context(a), /10000001|123456789/)
  assert.equal((await probes.request(b, state)).selected, second)
})

test('shared preferences survive idle, active transport and release; no false warning to the same conversation', async () => {
  const { probes, scan } = await setup()
  let current, next
  probes.activity = Object.assign(owner => key => owner !== a.id && key === current, {
    async refresh() { current = next },
  })
  await probes.request(a, select(first))
  await probes.request(b, select(first))
  const busy = async session => (await probes.request(session, state)).devices.filter(d => d.inUseElsewhere).map(d => d.sn)
  assert.deepEqual(await busy(b), [])
  next = first
  assert.deepEqual(await busy(b), [first])
  assert.deepEqual(await busy(a), [])
  assert.deepEqual(await busy({ id: 'child', header: { parentSession: a.id, origin: 'subagent' } }), [])
  next = second
  assert.deepEqual(await busy(b), [second])
  scan.counts.delete(second)
  await probes.refresh()
  assert.deepEqual(await busy(b), [])
  next = undefined
  assert.deepEqual(await busy(b), [])
  for (const session of [a, b]) assert.equal((await probes.request(session, state)).selected, first)
})

test('offline, return and scan failures never switch to the other online probe', async () => {
  const { probes, scan } = await setup()
  await probes.request(a, select(first))
  await probes.request(a, rename(first, 'A板'))
  scan.counts.delete(first)
  await probes.refresh()
  assert.match(probes.context(a), /10000001（已离线）/)
  assert.doesNotMatch(probes.context(a), /123456789|SelectEmu/)
  assert.equal((await probes.request(b, select(first, null, 'A板'))).error, 'unavailable')
  scan.counts.set(first, 1)
  await probes.refresh()
  assert.match(probes.context(a), /10000001（在线）/)
  assert.equal((await probes.request(b, state)).devices.find(d => d.sn === first).name, 'A板')
  probes.scan = async () => { throw new Error('USB error') }
  await probes.refresh()
  assert.match(probes.context(a), /无法确认在线/)
  assert.equal((await probes.request(b, state)).problem, 'scanError')
  assert.equal((await probes.request(a, select(null, first))).selected, null)
})

test('duplicate serial numbers block selection and prevent automatic use of an ambiguous device', async () => {
  const { probes, scan } = await setup()
  await probes.request(a, select(first))
  scan.counts.set(first, 2)
  const result = await probes.request(b, select(first))
  assert.equal(result.error, 'unavailable')
  assert.equal(result.devices.find(d => d.sn === first).status, 'conflict')
  assert.doesNotMatch(probes.context(a), /-SelectEmuBySN/)
  scan.counts.set(first, 1)
  await probes.refresh()
  assert.equal((await probes.request(a, state)).selected, null)
  assert.equal((await probes.request(a, select(first))).selected, first)
})

test('reject stale tabs, duplicate labels, bad inputs and remote hosts; never promote labels to instructions', async () => {
  const { probes } = await setup()
  const results = await Promise.all([probes.request(a, select(first)), probes.request(a, select(second))])
  assert.equal(results[1].error, 'changed')
  assert.equal((await probes.request(a, rename(first, '板\n测试'))).error, 'badName')
  assert.equal((await probes.request(a, rename(first, 'x'.repeat(33)))).error, 'badName')
  assert.equal((await probes.request(a, rename('999', '新设备'))).error, 'notFound')
  assert.equal((await probes.request(a, rename(first, 'A'))).error, null)
  assert.equal((await probes.request(b, rename(second, 'a'))).error, 'duplicate')
  assert.equal((await probes.request(b, select(first))).error, 'changed')
  const stale = await probes.request(b, rename(first, '覆盖'))
  assert.equal(stale.error, 'changed')
  assert.equal(stale.devices.find(d => d.sn === first).name, 'A')
  assert.equal((await probes.request(b, rename(first, '{{variable}}', 'A'))).error, null)
  assert.doesNotMatch(probes.context(a), /variable/)
  const remote = { ...a, remote: true }
  assert.equal(probes.context(remote), '')
  assert.equal((await probes.request(remote, select(second, first))).error, 'remote')
  await assert.rejects(probes.request(a, select(second, first), AbortSignal.abort()), /abort/i)
  assert.equal((await probes.request(a, state)).selected, first)
  await probes.close()
  await assert.rejects(probes.refresh(), /closed/)
})
