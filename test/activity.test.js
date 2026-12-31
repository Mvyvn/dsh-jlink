import assert from 'node:assert/strict'
import { endianness } from 'node:os'
import { test } from 'node:test'
import { createActivity } from '../activity.js'

const sn = '123456'
const endpoint = '192.168.1.10:19020'
const key = `${'a'.repeat(24)}/${sn}@${endpoint}`
const remote = `${endianness() === 'LE' ? '0A01A8C0' : 'C0A8010A'}:4A4C`

// Fully synthetic procfs/sysfs. No subprocesses, hardware or network calls.
function fixture() {
  let time = 0
  const agents = new Map()
  function add(id, parentSession) {
    const header = parentSession ? { origin: 'subagent', parentSession } : {}
    const agent = { id, status: 'running', session: { header } }
    agents.set(id, agent)
    return agent
  }
  const agent = add('other')
  const state = {
    pids: ['42'], exe: 'JLinkExe', uid: process.geteuid(), status: 'S', id: agent.id,
    args: ['-SelectEmuBySN', sn], fd: '/dev/bus/usb/002/003', vendor: '1366',
    serial: `0000${sn}`, tcp: '01', inode: '501', remote, envReads: 0, scans: 0,
  }
  const io = {
    async readdir(path) {
      if (path === '/proc') { state.scans++; return state.pids }
      if (path === '/proc/42/fd') return ['9']
      throw Error()
    },
    async stat() { return { uid: state.uid } },
    async readlink(path) {
      if (path === '/proc/42/exe') return `/opt/SEGGER/${state.exe}`
      if (path === '/proc/42/fd/9') return state.fd
      throw Error()
    },
    async readFile(path) {
      switch (path) {
        case '/proc/42/stat': return `42 (JLink) ${state.status} ${'0 '.repeat(18)}333 0`
        case '/proc/42/cmdline': return [state.exe, ...state.args, ''].join('\0')
        case '/sys/dev/char/189:130/idVendor': return state.vendor
        case '/sys/dev/char/189:130/serial': return state.serial
        case '/proc/42/net/tcp': return `  0: 0100007F:2345 ${state.remote} ${state.tcp} 0 0 0 0 0 ${state.inode}\n`
        case '/proc/42/environ':
          state.envReads++
          return Buffer.from(`NOT_DSH_SESSION_ID=other\0DSH_SESSION_ID=${state.id}\0`)
        default: throw Error()
      }
    },
  }
  const activity = createActivity({ agents: { get: id => agents.get(id), list: () => [...agents.values()] } }, io, () => time)
  const advance = ms => { time += ms }
  async function refresh() {
    advance(1100)
    await activity.refresh()
    return activity('self')
  }
  return { state, activity, agent, add, refresh, advance }
}

test('USB requires running agent, matching SN and open SEGGER device; no stale selection', async () => {
  const { agent, state, refresh, activity } = fixture()
  agent.status = 'idle'
  assert.equal((await refresh())(sn), false)
  assert.equal(state.scans, 0)
  agent.status = 'running'
  const busy = await refresh()
  assert.equal(busy(sn), true)
  assert.equal(busy('12345'), false)
  assert.equal(busy(key), false)
  assert.equal(activity('other')(sn), false)
  agent.status = 'idle'
  assert.equal(activity('self')(sn), false)
  agent.status = 'running'
  state.exe = 'JLinkGDBServerCLExe'
  state.args = ['-select', `USB=${sn}`]
  assert.equal((await refresh())(sn), true)
  for (const status of ['T', 't', 'Z', 'X']) {
    state.status = status
    assert.equal((await refresh())(sn), false)
  }
  state.status = 'R'
  assert.equal((await refresh())(sn), true)
  state.pids = []
  assert.equal((await refresh())(sn), false)
})

test('unrelated, ambiguous, stopped and unconnected processes never trigger an environment read', async () => {
  for (const changes of [
    { exe: 'bash' }, { exe: 'JLinkExe-backup' }, { uid: process.geteuid() + 1 },
    { status: 'T' }, { fd: '/dev/null' }, { serial: '99999' }, { vendor: 'ffff' },
    { args: ['-select', 'USB=12345'] }, { args: ['-select', `USB=${sn}`, '-IP', endpoint] },
    { args: ['-help'] }, { args: ['-c', `JLinkExe -SelectEmuBySN ${sn}`] },
  ]) {
    const { state, refresh } = fixture()
    Object.assign(state, changes)
    assert.equal((await refresh())(sn), false)
    assert.equal(state.envReads, 0)
  }
})

test('only another live tree counts, including nested active subagents', async () => {
  const { state, add, refresh, activity } = fixture()
  add('child', 'other')
  const leaf = add('leaf', 'child')
  state.id = 'leaf'
  assert.equal((await refresh())(sn), true)
  assert.equal(activity('other')(sn), false)
  leaf.status = 'idle'
  assert.equal(activity('self')(sn), false)
  leaf.status = 'running'
  leaf.session.header.parentSession = 'missing'
  assert.equal(activity('self')(sn), false)
  state.id = 'unknown'
  assert.equal((await refresh())(sn), false)
})

test('LAN matches exact remote address, port and established socket owned by the debugger', async () => {
  const { state, refresh } = fixture()
  state.fd = 'socket:[501]'
  state.args = ['-IP', endpoint]
  const busy = await refresh()
  assert.equal(busy(key), true)
  assert.equal(busy(sn), false)
  assert.equal(busy(key.replace('19020', '19022')), false)
  assert.equal(busy(key.replace('1.10:', '1.11:')), false)
  state.exe = 'JLinkGDBServer'
  state.args = ['-select', `IP=${endpoint}`]
  assert.equal((await refresh())(key), true)
  state.tcp = '02'
  assert.equal((await refresh())(key), false)
  state.tcp = '01'
  state.inode = '502'
  assert.equal((await refresh())(key), false)
  state.inode = '501'
  state.remote = remote.replace('4A4C', '4A4E')
  assert.equal((await refresh())(key), false)
})

test('refresh coalesces reads, expires evidence and fails closed on inaccessible procfs', async () => {
  const { activity, state, advance, refresh } = fixture()
  await Promise.all([activity.refresh(), activity.refresh()])
  await activity.refresh()
  assert.equal(state.scans, 1)
  assert.equal(activity('self')(sn), true)
  advance(5000)
  assert.equal(activity('self')(sn), false)
  assert.equal((await refresh())(sn), true)
  state.pids = null
  assert.equal((await refresh())(sn), false)
})
