import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { temporaryDirectory } from './temp.js'
import * as selector from '../index.js'
import { Lan } from '../lan.js'
import { channel, token, PATH } from '../transport.js'

// Exercise the installed DSH stack in a new, isolated Context. No web server,
// profile, user sessions, user aliases, model calls or target connection.
test('DSH owner route → persistent session choice → rendered model context and reload', {
  skip: !process.env.DSH_INSTALL_DIR && 'Run in the DSH shell for the installed runtime', timeout: 12000,
}, async t => {
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = name => import(require.resolve(`@deepseek-ai/${name}`))
  const { Context } = await load('cordis')
  const { Storage } = await load('dsh-storage')
  const { SystemPrompt, renderContextSnapshot } = await load('dsh-system-prompt')
  const root = await temporaryDirectory(t)
  const ctx = new Context()
  try {
    await exercise(t, ctx, { root, Storage, SystemPrompt, renderContextSnapshot, load })
  } finally {
    await ctx.fiber.dispose()
  }
})

async function exercise(t, ctx, { root, Storage, SystemPrompt, renderContextSnapshot, load }) {
  const session = { id: 'demo-A', header: { id: 'demo-A' } }
  const other = { id: 'demo-B', header: { id: 'demo-B' } }
  const sessions = new Map([[session.id, session], [other.id, other]])
  let tool
  ctx.provide('sessionProjections', { register: async () => ({ stateOf: () => ({ sections: [] }) }) })
  ctx.provide('sessions', { get: id => sessions.get(id) })
  ctx.provide('agents', { list: () => [], get: () => undefined })
  ctx.provide('sessionController', { resolveAgent: async () => ({ error: 'missing' }) })
  ctx.provide('tools', { register: definition => { tool = definition } })
  await ctx.plugin(Storage)
  await ctx.plugin(await load('dsh-storage-json'), { root })
  await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
  await ctx.plugin(await load('dsh-client-connection'))
  await ctx.plugin(SystemPrompt, {})
  const fiber = ctx.plugin(selector)
  await fiber
  assert.equal(tool?.name, 'local_jlink')
  const handler = ctx.connection.createSharedFetchHandler('/api')
  const route = (args, peer = ctx.connection.browserPeer, type = 'application/json') => handler.fetch(
    new Request('http://localhost/api/localJlink/probes', {
      method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify({ sessionId: session.id, ...args }),
    }), peer)
  const post = async args => (await route(args)).json()
  const execute = async args => JSON.parse(await tool.execute(args, { agent: { session }, signal: t.signal }))
  const context = async session => renderContextSnapshot(await ctx.systemPrompt.assemble({ session }))
  assert.equal((await route({ action: 'state' }, { principal: { kind: 'non-owner' } })).status, 403)
  assert.equal((await route({ action: 'state' }, undefined, 'text/plain')).status, 415)
  assert.equal((await route({ action: 'select', sessionId: 'missing' })).status, 409)
  assert.equal((await route({ action: 'execute' })).status, 400)
  await assert.rejects(execute({ action: 'select', sn: '123' }), /composer/)
  await assert.rejects(execute({ action: 'forget', sn: '123' }), /composer/)
  await assert.rejects(execute({ action: 'pair' }), /composer/)
  const list = await post({ action: 'refresh' })
  assert.deepEqual(await execute({ action: 'list' }), list)
  assert.equal(list.selected, null)
  const online = list.devices.filter(d => d.status === 'online')
  if (process.env.JLINK_EXPECT_SNS) {
    assert.deepEqual(online.map(d => d.sn).sort(), process.env.JLINK_EXPECT_SNS.split(',').sort())
  }
  const [probe, extra] = online
  if (!probe) return t.skip('No unambiguous physical J-Link connected for the live descriptor check')
  const { sn } = probe
  t.diagnostic('Testing cached USB descriptors only, using temporary storage')
  const before = await ctx.systemPrompt.assemble({ session })
  assert.match(renderContextSnapshot(before), /未选择/)
  const named = await execute({ action: 'rename', sn, name: '测试板 A' })
  assert.deepEqual(named, await post({ action: 'state' }))
  const renamed = await post({ action: 'rename', sn, name: '测试板 B', previous: '测试板 A' })
  assert.deepEqual(renamed, await execute({ action: 'list' }))
  assert.equal((await post({ action: 'rename', sn, name: '坏\n名' })).error, 'badName')
  await assert.rejects(execute({ action: 'rename', sn, name: '坏\n名' }), /badName/)
  const picked = await post({ action: 'select', sn, label: '测试板 B', expected: null })
  assert.equal(picked.selected, sn)
  assert.deepEqual(await execute({ action: 'list' }), picked)
  const prompt = renderContextSnapshot(ctx.systemPrompt.refreshContext(before, { session }))
  assert.ok(prompt.includes(`-SelectEmuBySN ${sn}`) && prompt.includes(`-select USB=${sn}`))
  assert.doesNotMatch(prompt, /测试板/)
  assert.equal(prompt, await context(session))
  assert.ok(!(await context(other)).includes(sn))
  assert.equal((await post({ action: 'state', sessionId: other.id })).selected, null)
  if (extra) {
    const second = extra.sn
    const [a, b] = await Promise.all([
      post({ action: 'select', sn, label: '测试板 B', expected: sn }),
      post({ action: 'select', sessionId: other.id, sn: second, label: '', expected: null }),
    ])
    assert.equal(a.selected, sn)
    assert.equal(b.selected, second)
    const [firstPrompt, secondPrompt] = await Promise.all([context(session), context(other)])
    assert.equal(firstPrompt, prompt)
    assert.ok(!firstPrompt.includes(second))
    assert.ok(secondPrompt.includes(`-SelectEmuBySN ${second}`) && secondPrompt.includes(`-select USB=${second}`))
    assert.ok(!secondPrompt.includes(sn))
    assert.equal((await execute({ action: 'list' })).devices.find(d => d.sn === second).inUseElsewhere, false)
    t.diagnostic('Each isolated context excludes the other serial')
  }
  await fiber.dispose()
  assert.equal((await route({ action: 'state' })).status, 404)
  assert.equal(await context(session), '')
  assert.equal(ctx.storageDomain.get('local_jlink'), undefined)
  await ctx.plugin(selector)
  assert.equal(await context(session), prompt)
  assert.deepEqual(await post({ action: 'state' }), picked)
  assert.equal((await post({ action: 'select', sn: null, expected: sn })).selected, null)
  assert.match(await context(session), /未选择/)
  assert.ok(!(await context(session)).includes(sn))
  if (extra) {
    assert.ok((await context(other)).includes(`-select USB=${extra.sn}`))
    assert.equal((await post({ action: 'state', sessionId: other.id })).selected, extra.sn)
    const switched = await post({ action: 'select', sessionId: other.id, sn, label: '测试板 B', expected: extra.sn })
    assert.equal(switched.selected, sn)
    assert.ok((await context(other)).includes(`-select USB=${sn}`))
    assert.ok(!(await context(other)).includes(extra.sn))
    assert.match(await context(session), /未选择/)
  }
}

test('DSH LAN owner route, separate temporary credential provider, storage reload and revocation', {
  skip: !process.env.DSH_INSTALL_DIR && 'Requires the installed DSH runtime', timeout: 12000,
}, async t => {
  const require = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'))
  const load = name => import(require.resolve(`@deepseek-ai/${name}`))
  const { Context } = await load('cordis')
  const { Storage } = await load('dsh-storage')
  const { LocalCredentialProvider } = await load('dsh-credentials-local')
  const { parseCredentialKey } = await load('dsh-credentials')
  const root = await temporaryDirectory(t)
  const ctx = new Context(), session = { id: 'mock-owner', header: {} }
  let upgrade, tool
  try {
    ctx.provide('sessions', { get: () => session })
    ctx.provide('agents', { list: () => [], get: () => undefined })
    ctx.provide('sessionController', { resolveAgent: async () => ({ error: 'missing' }) })
    ctx.provide('tools', { register: definition => { tool = definition } })
    ctx.provide('systemPrompt', { context() {} })
    ctx.provide('webServer', {
      protocol: 'http:', host: '127.0.0.1', getOrigin: () => 'http://127.0.0.1:3080',
      registerUpgrade(route) { assert.equal(upgrade, undefined); upgrade = route; return () => { upgrade = undefined } },
    })
    await ctx.plugin(Storage)
    await ctx.plugin(await load('dsh-storage-json'), { root })
    await ctx.plugin(await load('dsh-storage-domain'), { backend: 'json' })
    await ctx.plugin(await load('dsh-client-connection'))
    const storage = { path: join(root, 'test-only.yaml'), dshHome: root, watch: false, debounceMs: 50 }
    const credentials = ctx.plugin(LocalCredentialProvider, storage)
    await credentials
    const plugin = ctx.plugin(selector)
    await plugin
    assert.equal(upgrade?.path, PATH)
    const handler = ctx.connection.createSharedFetchHandler('/api')
    const post = async (args, peer = ctx.connection.browserPeer) => handler.fetch(
      new Request('http://localhost/api/localJlink/probes', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...args, sessionId: session.id }) }), peer)
    for (const action of ['pair', 'forget', 'configure', 'revoke']) {
      assert.equal((await post({ action }, { principal: { kind: 'non-owner' } })).status, 403)
      await assert.rejects(tool.execute({ action }, { agent: { session } }), /composer/)
    }
    const state = async () => (await post({ action: 'state' })).json()
    const network = (await state()).network
    assert.equal(network.lan, '')
    assert.equal((await (await post({ action: 'pair', lan: '', revision: 0 })).json()).error, 'badLan')
    const config = { action: 'configure', lan: '', revision: 0, relay: 'relay.example.org:444' }
    assert.equal((await (await post(config)).json()).network.relay, 'wss://relay.example.org:444')
    const status = JSON.parse(await tool.execute({ action: 'list' }, { agent: { session } }))
    assert.equal(status.lanAvailable, false)
    assert.equal(status.network, undefined)
    const domain = ctx.storageDomain.get('lan_jlink')
    const endpoint = '192.168.5.3:3080', peer = '192.168.5.6'
    const lan = new Lan(domain, ctx.credentials, () => [{ endpoint }])
    await lan.manage({ ...config, revision: 1, lan: endpoint })
    const { ticket } = await lan.manage({ action: 'pair', lan: endpoint, revision: 2 })
    const [, , , id, secret] = ticket.code.split('|')
    // Exercise a leading digit explicitly: credential IDs must start with a letter.
    lan.ticket.hostId = '1'.repeat(24)
    const link = { endpoint, peer, open: () => true, send() {} }
    const hello = token(), nonce = token()
    const proof = channel(secret, hello, nonce, id, link, true).seal({ type: 'pair', computer: '测试客户端' })
    await lan.authenticate(link, hello, { id, nonce, proof })
    const records = await ctx.credentials.listRecords()
    assert.equal(records.length, 1)
    const key = parseCredentialKey(records[0].key)
    assert.equal((await ctx.credentials.describeRecord(key)).kind, 'grant')
    assert.equal((await state()).network.hosts[0].id, link.id)
    const sn = '4020202020'
    await domain.table('presence').put(`usb:${sn}`, 12345)
    await ctx.storageDomain.get('local_jlink').table('probes').put(sn, '仅测试')
    await plugin.dispose()
    assert.equal(upgrade, undefined)
    await credentials.dispose()
    await ctx.plugin(LocalCredentialProvider, storage)
    await ctx.plugin(selector)
    assert.equal((await ctx.credentials.describeRecord(key)).kind, 'grant')
    const list = await state()
    assert.equal(list.network.revision, 2)
    assert.equal(list.devices.find(d => d.sn === sn).lastSeen, 12345)
    assert.equal((await (await post({ action: 'forget', sn, previous: '仅测试', affected: 0, lastSeen: 12345 })).json()).error, null)
    assert.equal((await state()).devices.some(d => d.sn === sn), false)
    assert.equal((await (await post({ action: 'revoke', hostId: link.id })).json()).network.hosts.length, 0)
    assert.equal((await ctx.credentials.listRecords()).length, 0)
  } finally {
    await ctx.fiber.dispose()
  }
})
