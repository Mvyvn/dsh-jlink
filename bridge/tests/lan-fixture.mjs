// Launched only by the Rust interop test. All traffic stays on loopback, with
// two synthetic LAN addresses and disposable in-memory records.
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { Lan } from '../../lan.js'
import { Probes } from '../../probes.js'

const { WebSocketServer } = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))('ws')
const tables = new Map(), grants = new Map()
const domain = { table(key) {
  if (!tables.has(key)) tables.set(key, Object.assign(new Map(), { put: Map.prototype.set }))
  return tables.get(key)
} }
const credentials = {
  readRecord: key => grants.get(key), deleteRecord: key => grants.delete(key),
  modifyRecord: async (key, update) => grants.set(key, await update(grants.get(key))),
}
const listener = createServer()
const carrier = { registerUpgrade(route) {
  listener.on('upgrade', route.handler)
  return () => listener.off('upgrade', route.handler)
} }
const endpoint = '192.168.5.3:3080', peer = '192.168.5.6'
const lan = new Lan(domain, credentials, () => [{ iface: 'test', endpoint }])
const session = { id: 'cross' }
const probes = new Probes(domain, new Map([[session.id, session]]), () => false,
  async () => ({ counts: new Map(), unidentified: 0 }), lan)
const post = input => probes.request(session, input)
const detach = lan.attach(carrier, WebSocketServer, probes, req => {
  assert.equal(req.url, '/jlink-bridge/v1'); assert.equal(req.headers.host, endpoint)
  return { endpoint, peer }
})
const guard = setTimeout(() => process.exit(2), 25000)
try {
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  await probes.refresh()
  const { ticket } = await post({ action: 'pair', lan: endpoint, revision: 0 })
  // stdout is the parent test's private pipe, never inherited by the test console.
  process.stdout.write(`${listener.address().port} ${ticket.code}\n`)
  for await (const line of createInterface({ input: process.stdin })) {
    if (line === 'change') {
      const d = (await post({ action: 'refresh' })).devices[0]
      assert.equal(d.endpoint, `${peer}:19020`)
      assert.equal(d.name, '来自 Windows')
      await post({ action: 'select', key: d.key, sn: d.sn, expected: null, label: d.name })
      assert.match(probes.context(session), /192\.168\.5\.6:19020/)
      await post({ action: 'configure', lan: endpoint, relay: 'relay.example.org:5443', revision: 0 })
      await post({ action: 'rename', sn: d.sn, previous: d.name, name: '来自网页' })
    } else if (line === 'check') {
      assert.equal(grants.size, 0)
      assert.equal(lan.hosts.size, 0)
      assert.equal((await post({ action: 'state' })).selected, null)
      break
    } else assert.fail('test message')
    process.stdout.write('ok\n')
  }
} finally {
  clearTimeout(guard); detach(); await probes.close(); listener.close()
}
