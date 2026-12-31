import * as fs from 'node:fs/promises'
import { endianness } from 'node:os'
import { basename } from 'node:path'
import { selection, serial } from './probes.js'
import { resolveTransport } from './transport.js'

// A shell mentioning a probe isn't a debugger. Check the actual executable,
// a single explicit selector and the corresponding open transport, in order.
const debuggerName = /^JLink(?:Exe|GDBServer(?:CL)?(?:Exe)?|RTTLogger(?:Exe)?)$/i

function target(command) {
  const args = command.split('\0').slice(1)
  let result
  for (let i = 0; i < args.length; i++) {
    const flag = args[i].toLowerCase()
    if (!['-selectemubysn', '-ip', '-select'].includes(flag)) continue
    if (result) return null
    const value = args[++i] ?? ''
    const spec = flag === '-select' ? value : `${flag === '-ip' ? 'IP' : 'USB'}=${value}`
    const usb = /^USB=(\d+)$/i.exec(spec)
    const lan = /^IP=([\d.]+):(\d{5})$/i.exec(spec)
    result = usb ? serial(usb[1]) : lan && resolveTransport('lan-direct', lan[1], +lan[2])?.endpoint
    if (!result) return null
  }
  return result
}

async function openTransport(io, dir, probe) {
  const sockets = new Set()
  for (const fd of await io.readdir(`${dir}/fd`)) {
    const link = await io.readlink(`${dir}/fd/${fd}`).catch(() => '')
    const usb = /^\/dev\/bus\/usb\/(\d{3})\/(\d{3})$/.exec(link)
    if (usb && !probe.includes(':')) {
      // Linux usbfs major 189, 128 device numbers per bus. Read only cached
      // sysfs metadata; never open the device (including via the fd symlink).
      const minor = (+usb[1] - 1) * 128 + +usb[2] - 1
      const path = `/sys/dev/char/189:${minor}`
      const attr = async name => (await io.readFile(`${path}/${name}`, 'utf8')).trim()
      if (await attr('idVendor') === '1366' && serial(await attr('serial')) === probe) return true
    }
    const socket = /^socket:\[(\d+)\]$/.exec(link)
    if (socket) sockets.add(socket[1])
  }
  if (!sockets.size || !probe.includes(':')) return false
  const [ip, port] = probe.split(':')
  const bytes = ip.split('.').map(Number)
  if (endianness() === 'LE') bytes.reverse()
  const remote = `${Buffer.from(bytes).toString('hex')}:${Number(port).toString(16)}`.toUpperCase()
  // net/tcp covers the namespace, not just this process. Require its own fd
  // inode, TCP_ESTABLISHED and the exact remote IPv4 address and port.
  const tcp = await io.readFile(`${dir}/net/tcp`, 'utf8')
  return tcp.split('\n').some(row => {
    const fields = row.trim().split(/\s+/)
    return fields[2] === remote && fields[3] === '01' && sockets.has(fields[9])
  })
}

async function activeStart(io, dir) {
  const stat = await io.readFile(`${dir}/stat`, 'utf8')
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  return /^[RSD]$/.test(fields[0]) && fields[19] // field 22: process start time
}

async function sessionId(io, dir) {
  // Do not convert unrelated variables to immutable JS strings.
  const marker = 'DSH_SESSION_ID='
  const env = await io.readFile(`${dir}/environ`)
  try {
    let start = marker.length
    if (env.indexOf(marker) !== 0) {
      const offset = env.indexOf(`\0${marker}`)
      if (offset < 0) return
      start += offset + 1
    }
    const end = env.indexOf(0, start)
    if (end > start && end - start <= 200) return env.toString('utf8', start, end)
  } finally {
    env.fill(0)
  }
}

async function inspect(io, pid, running) {
  const dir = `/proc/${pid}`
  try {
    if ((await io.stat(dir)).uid !== process.geteuid()) return
    const exe = await io.readlink(`${dir}/exe`)
    if (!debuggerName.test(basename(exe))) return
    const start = await activeStart(io, dir)
    if (!start) return
    const probe = target(await io.readFile(`${dir}/cmdline`, 'utf8'))
    if (!probe || !await openTransport(io, dir, probe)) return
    if (await io.readlink(`${dir}/exe`) !== exe || await activeStart(io, dir) !== start) return
    // Only this connected SEGGER process qualifies for the ownership check.
    // Never log, return or cache the command or environment.
    const id = await sessionId(io, dir)
    if (running.has(id) && await activeStart(io, dir) === start) return { id, probe }
  } catch { /* Exited, inaccessible or incomplete evidence. */ }
}

async function scan(ctx, io) {
  const running = new Set(ctx.agents.list().filter(a => a.status === 'running').map(a => a.id))
  if (!running.size) return []
  const pids = (await io.readdir('/proc')).filter(name => /^\d+$/.test(name))
  const found = []
  // Bound concurrent filesystem work even on a host with many processes.
  for (let i = 0; i < pids.length; i += 16) {
    const batch = await Promise.all(pids.slice(i, i + 16).map(pid => inspect(io, pid, running)))
    found.push(...batch.filter(Boolean))
  }
  return found
}

function runningOwner(ctx, id) {
  let agent = ctx.agents.get(id)
  if (agent?.status !== 'running') return
  const seen = new Set()
  while (agent?.session.header.origin === 'subagent') {
    if (seen.has(agent.id)) return
    seen.add(agent.id)
    agent = ctx.agents.get(agent.session.header.parentSession)
  }
  return agent?.id
}

// Driven by the existing probe refresh, with no background timer or listener.
export function createActivity(ctx, io = fs, now = () => performance.now()) {
  let snapshot = [], updated = -Infinity, pending
  function activity(ownerId) {
    const occupied = new Set()
    if (now() - updated < 5000) {
      for (const { id, probe } of snapshot) {
        const owner = runningOwner(ctx, id)
        if (owner && owner !== ownerId) occupied.add(probe)
      }
    }
    return key => {
      const pick = selection(key)
      return occupied.has(pick?.endpoint ?? pick?.sn)
    }
  }
  activity.refresh = () => {
    if (pending) return pending
    if (process.platform !== 'linux' || now() - updated < 1000) return
    pending = scan(ctx, io).catch(() => []).then(rows => {
      snapshot = rows
      updated = now()
      pending = undefined
    })
    return pending
  }
  return activity
}
