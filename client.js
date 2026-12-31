window.__ModuleLoader__.load({
  id: '@mvyvn/dsh-jlink',
  factory(require) {
    const React = require('react')
    const { createElement: h, useState, useRef, useEffect, useLayoutEffect, useId } = React
    const ns = 'local-jlink-selector'
    const words = {
      zh: {
        title: 'J-Link 探针', choose: '选择当前会话的 J-Link', none: '未选择',
        online: '在线', offline: '离线', conflict: '标识冲突', unknown: '状态未知', inUse: '其他会话正在使用', busyShort: '占用中',
        offlineGroup: '离线设备（{count}）', seen: '最后在线', neverSeen: '暂无记录', edit: '编辑探针',
        forget: '忘记此探针', forgotten: '探针记录已清除', confirmForget: '确认忘记',
        forgetWarn: '将从所有电脑的历史记录中清除该 SN 的名称，并取消 {count} 个会话的选择。不会解除电脑配对。下次插入会作为新设备出现。',
        stillPresent: '探针已重新上线或状态无法确认，不能忘记。', newTicket: '新配对码会替换先前的配对码。',
        select: '使用 {device}', selected: '当前选择', clear: '取消选择',
        refresh: '刷新设备', close: '关闭', loading: '正在读取探针…', saving: '正在保存…', saved: '名称已保存',
        rename: '重命名', name: '探针名称', save: '保存', cancel: '取消', editHint: '按 SN 同步到各会话和配对电脑。留空恢复默认。',
        hint: '仅提示当前会话的 AI，不独占探针。',
        empty: '未发现探针。可插到 DSH 本机，或配对一台 Windows 电脑。',
        local: 'DSH 本机 USB', lan: '局域网直连', manage: '电脑与线路', back: '返回探针',
        web: '网页入口', domain: '域名访问', ip: 'IP 访问', route: 'J-Link 线路',
        lanOnly: '只尝试局域网，不跟随网页入口。公网中继未启用。',
        listener: '客户端报告已监听，未测试目标板或防火墙。',
        lanInput: '局域网入口 · DSH 所在电脑', relayInput: '公网中继地址（选填，尚未启用）',
        lanHint: '更改入口会同步给在线电脑，下次重连时生效。请核对防火墙并重新开启共享。',
        insecure: '当前网页未使用 HTTPS。配对码可能被截获，建议从 HTTPS 网页生成。',
        relayHint: '可填域名或公网 IPv4，可带端口。仅同步保存，不连接。',
        noLan: '找不到可用的局域网入口', badLan: '入口不可用，请检查 DSH 监听的网卡，重新保存。',
        badRelay: '请填公网 IPv4 或域名，可附端口，例如 relay.example.com:443。',
        saveRoute: '保存地址', routeSaved: '地址已保存', full: '已达 16 台上限，请先移除不用的电脑。',
        generate: '生成配对码', pairing: '添加 Windows 电脑', copy: '复制配对码', copied: '已复制',
        pairHint: '在同一局域网打开 J-Link Bridge，粘贴配对码。默认不共享探针。',
        copyHint: '配对码仅用一次，2 分钟内有效。请勿转发。', manual: '无法自动复制，请手动复制下方配对码。',
        expired: '配对码已过期或已被替换，请重新生成。', confirmed: '配对成功。请在 Windows 开启共享，再返回选择探针。', unsaved: '请先保存修改，再生成配对码。',
        paired: '已配对电脑', revoke: '移除', revokeConfirm: '确认移除并取消相关会话的选择？',
        revoked: '已移除电脑', paused: '未共享', notReady: '服务未就绪', moved: '地址已变，请重选',
        connected: '已连接', active: '共享已开启', noHost: '还没有配对的电脑',
        unidentified: '有探针无法读取有效 SN，不能按序列号选择。',
        collision: '序列号或网络端点冲突，相关选择已取消。请核对设备后重选。',
        invalid: '请求无效，请刷新页面。', noSession: '无法访问当前会话，请重新打开会话。',
        remote: '当前会话在远程主机执行，不能使用本机探针。',
        network: '连接失败，请刷新设备重试。', scanError: '无法读取本机 USB 状态，请检查系统权限。',
        storeError: '无法读写探针记录，请检查主机存储。', notFound: '未找到该 SN，请刷新设备。',
        changed: '名称或选择已变更，请核对后重试。', unavailable: '探针已离线或 SN 冲突，请重新选择。',
        duplicate: '此名称已用于另一支探针。', badName: '请使用不超过 32 个字符的单行名称。',
      },
      en: {
        title: 'J-Link probes', choose: 'Select a J-Link for this session', none: 'Not selected',
        online: 'Online', offline: 'Offline', conflict: 'Conflict', unknown: 'Unknown', inUse: 'In use by another session', busyShort: 'Busy',
        offlineGroup: 'Offline devices ({count})', seen: 'Last seen', neverSeen: 'No record', edit: 'Edit probe',
        forget: 'Forget probe', forgotten: 'Probe forgotten', confirmForget: 'Confirm removal',
        forgetWarn: 'Clears the name and history for this SN on all computers and deselects it in {count} sessions. Computers stay paired. Reconnecting adds a new device.',
        stillPresent: 'The probe is present or its status is uncertain. Cannot forget it.', newTicket: 'Creating a code replaces the previous one.',
        select: 'Use {device}', selected: 'Selected', clear: 'Deselect',
        refresh: 'Refresh probes', close: 'Close', loading: 'Reading probes…', saving: 'Saving…', saved: 'Name saved',
        rename: 'Rename', name: 'Probe name', save: 'Save', cancel: 'Cancel', editHint: 'Names sync across sessions and computers by SN. Leave blank to reset.',
        hint: 'Guides the AI in this session without locking the probe.',
        empty: 'Connect a USB probe to the DSH host or pair a Windows computer.',
        local: 'DSH host USB', lan: 'Direct LAN', manage: 'Computers & routes', back: 'Back to probes',
        web: 'Web entry', domain: 'Domain', ip: 'IP', route: 'J-Link route',
        lanOnly: 'LAN only, independent of the web entry. Public relay is disabled.',
        listener: 'Listener reported by the client. Firewall and target have not been tested.',
        lanInput: 'DSH host LAN entry', relayInput: 'Public relay (optional, disabled)',
        lanHint: 'A new LAN entry syncs to online computers for their next connection. Check the firewall and re-enable sharing.',
        insecure: 'This web page does not use HTTPS. Generate the code on an HTTPS page to protect it from interception.',
        relayHint: 'Domain or public IPv4 with optional port. Saved and synced, never dialed.',
        noLan: 'No LAN entry available', badLan: 'Check the DSH listener and re-save the LAN entry.',
        badRelay: 'Use a domain or public IPv4, optionally with a port, e.g. relay.example.com:443.',
        saveRoute: 'Save addresses', routeSaved: 'Addresses saved', full: 'Remove an unused computer first. Limit: 16.',
        generate: 'Create code', pairing: 'Add a Windows computer', copy: 'Copy code', copied: 'Copied',
        pairHint: 'Paste the code into J-Link Bridge on the same LAN. Sharing is off by default.',
        copyHint: 'Single use. Expires in 2 minutes. Keep it private.', manual: 'Copy the code below manually.',
        expired: 'Code expired or replaced. Create a new one.', confirmed: 'Paired. Enable sharing on Windows, then return and select a probe.', unsaved: 'Save changes before creating a code.',
        paired: 'Paired computers', revoke: 'Remove', revokeConfirm: 'Remove and clear affected selections?',
        revoked: 'Computer removed', paused: 'Not shared', notReady: 'Not ready', moved: 'Address changed. Reselect',
        connected: 'Connected', active: 'Sharing on', noHost: 'No computers paired yet',
        unidentified: 'A probe has no valid serial number and cannot be selected.',
        collision: 'Duplicate serial or endpoint. Affected selections were cleared. Check the probes and select again.',
        invalid: 'Invalid request. Reload the page.', noSession: 'Session unavailable. Reopen it to try again.',
        remote: 'This session runs on another host. Local probes are unavailable.',
        network: 'Connection failed. Refresh to retry.', scanError: 'Cannot read USB status. Check host permissions.',
        storeError: 'Cannot read or save probe records. Check host storage.', notFound: 'Unknown serial. Refresh the list.',
        changed: 'The name or selection changed. Review it and retry.', unavailable: 'Probe offline or serial duplicated. Select again.',
        duplicate: 'Another probe uses that name.', badName: 'Use a single line of up to 32 characters.',
      },
    }

    const paths = {
      probe: 'M7 8V3h10v5M5 8h14v11H5zM8 19v3m4-3v3m4-3v3M8 14h2l2-3 2 3h2',
      chevron: 'm6 9 6 6 6-6', check: 'm5 12 4 4 10-10', close: 'm6 6 12 12M18 6 6 18',
      refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7', back: 'm14 6-6 6 6 6',
      pencil: 'm15 5 4 4M4 20l4-1L21 6l-4-4L4 15z',
    }
    function icon(type, size = 16) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: paths[type] }))
    }

    const css = `
      .jl-chip,.jl-panel button,.jl-panel input,.jl-panel select{font:inherit;box-sizing:border-box;color:inherit}
      .jl-chip,.jl-panel button{display:inline-flex;align-items:center;justify-content:center;gap:5px;border:0;background:transparent;padding:0 8px;border-radius:8px;cursor:pointer}
      .jl-chip{height:28px;min-width:28px;max-width:154px;flex:none;font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-secondary)}
      .jl-chip svg,.jl-panel svg{flex:none}
      .jl-chip[aria-expanded=true],.jl-chip:hover,.jl-panel button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
      .jl-chip:focus-visible,.jl-panel :is(button,input,select):focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
      .jl-clip{display:block;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .jl-chip[data-state=online] svg:first-child,.jl-panel [data-state=online] .jl-status::before{color:var(--dsw-alias-state-success-primary)}
      .jl-chip[data-state=alert] svg:first-child,.jl-panel [data-state=conflict] .jl-status::before{color:var(--dsw-alias-state-warn-primary)}
      .jl-panel .jl-warn,.jl-chip .jl-alert{font-size:12px;color:var(--dsw-alias-label-primary);font-weight:500}
      .jl-chip .jl-alert{white-space:nowrap;flex:none}
      .jl-chip .jl-compact{display:none}
      @container (max-width:600px){.jl-chip{max-width:106px;padding:0 4px}.jl-chip svg:last-child{display:none}}
      @container (max-width:460px){.jl-chip{max-width:86px;gap:3px;font-size:12px}.jl-chip .jl-wide{display:none}.jl-chip .jl-compact{display:block}}
      .jl-panel{position:fixed;z-index:1100;display:flex;flex-direction:column;box-sizing:border-box;width:min(344px,calc(100vw - 24px));max-height:min(480px,calc(100dvh - 24px));overflow:auto;padding:6px;gap:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;box-shadow:0 6px 24px var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);font-size:13px;line-height:20px;cursor:default;overscroll-behavior:contain}
      .jl-panel button:disabled{cursor:default}
      .jl-panel .jl-head,.jl-panel .jl-row,.jl-panel .jl-actions,.jl-panel .jl-foot{display:flex;align-items:center;gap:4px;flex:none}
      .jl-panel .jl-head{padding-left:8px}.jl-panel .jl-head strong{font-weight:600;flex:1;font-size:14px}
      .jl-panel .jl-icon{width:32px;height:32px;color:var(--dsw-alias-label-secondary);flex:none}
      .jl-panel .jl-list{overflow:auto;min-height:58px;overscroll-behavior:contain}
      .jl-panel .jl-row{padding-right:4px;border-radius:9px}
      .jl-panel .jl-row+.jl-row{margin-top:3px}
      .jl-panel .jl-row[data-picked=true]{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 9%,transparent)}
      .jl-panel .jl-pick{min-width:0;flex:1;text-align:left;justify-content:start;gap:7px;min-height:56px;padding:6px 8px}
      .jl-panel .jl-info{min-width:0;flex:1}.jl-panel .jl-device{font-size:14px;font-weight:500}
      .jl-panel .jl-meta,.jl-panel .jl-note,.jl-panel .jl-status,.jl-panel .jl-foot{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
      .jl-panel .jl-meta{display:flex;align-items:center;gap:2px 8px;flex-wrap:wrap}
      .jl-panel .jl-sn{font-family:ui-monospace,monospace;white-space:nowrap;letter-spacing:.1px}
      .jl-panel .jl-mark{display:inline-flex;align-items:center;color:var(--dsw-alias-brand-primary)}
      .jl-panel .jl-status{flex:none;white-space:nowrap}.jl-panel .jl-status::before{content:'';display:inline-block;width:6px;height:6px;background:currentColor;border-radius:50%;margin:0 5px 2px 0}
      .jl-panel .jl-note,.jl-panel .jl-warn,.jl-panel .jl-error{margin:0;padding:5px 8px;overflow-wrap:anywhere}
      .jl-panel .jl-meta .jl-warn{padding:0}.jl-panel .jl-warn::before{content:'!';margin-right:4px;font-weight:700}
      .jl-panel .jl-error{color:var(--dsw-alias-label-primary);border-left:3px solid var(--dsw-alias-state-error-primary)}
      .jl-panel .jl-foot{padding:8px 6px 4px 8px;border-top:1px solid var(--dsw-alias-border-l1);gap:10px}
      .jl-panel .jl-foot span{flex:1}.jl-panel .jl-foot button{flex:none;color:var(--dsw-alias-brand-primary);min-height:30px}
      .jl-panel .jl-edit{display:grid;gap:6px;padding:5px 8px}.jl-panel .jl-edit .jl-note{padding:0}
      .jl-panel input,.jl-panel select{width:100%;min-width:0;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);border-radius:8px;padding:7px 10px;font-size:14px}
      .jl-panel .jl-manage{font-size:12px;min-height:34px;color:var(--dsw-alias-brand-primary)}
      .jl-panel .jl-group{padding:5px 8px 2px;color:var(--dsw-alias-label-secondary);font-size:12px;overflow-wrap:anywhere}
      .jl-panel .jl-network{overflow:auto;overscroll-behavior:contain;min-height:130px;overflow-wrap:anywhere}
      .jl-panel .jl-network section{border-top:1px solid var(--dsw-alias-border-l1);padding:10px 8px;display:grid;grid-template-columns:minmax(0,1fr);gap:5px}
      .jl-panel .jl-network .jl-note{padding:0}.jl-panel .jl-network strong{font-weight:600}
      .jl-panel .jl-network .jl-host{display:flex;align-items:center;gap:6px}.jl-panel .jl-host div{flex:1;min-width:0}.jl-panel .jl-host button{flex:none;min-height:34px}
      .jl-panel .jl-network .jl-actions{flex-wrap:wrap}.jl-panel button:disabled:not(.jl-pick){opacity:.6}
      .jl-panel .jl-collapse{width:100%;justify-content:flex-start;min-height:36px;color:var(--dsw-alias-label-secondary)}
      .jl-panel .jl-collapse[aria-expanded=false] svg{transform:rotate(-90deg)}
      .jl-panel .jl-edit .jl-actions{flex-wrap:wrap}.jl-panel .jl-actions .jl-forget{color:var(--dsw-alias-state-error-primary);margin-right:auto}
      .jl-panel .jl-edit strong{overflow-wrap:anywhere}.jl-panel .jl-edit .jl-warn{padding-inline:0}
      .jl-chip .jl-alert{max-width:88px;overflow:hidden;text-overflow:ellipsis}
      .jl-panel .jl-network :is(select,input){margin-top:4px}.jl-panel .jl-route{display:block;font-size:12px;color:var(--dsw-alias-label-secondary)}
      .jl-panel .jl-actions{justify-content:end;margin-top:4px}.jl-panel .jl-actions button{min-height:32px;padding:0 12px}
      .jl-panel .jl-actions .jl-save{color:var(--dsw-alias-brand-primary);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 10%,transparent);font-weight:600}
      .jl-panel progress{display:block;width:100%;height:3px;accent-color:var(--dsw-alias-brand-primary)}
      @media(pointer:coarse){.jl-panel :is(.jl-icon,.jl-manage,.jl-collapse),.jl-panel :is(.jl-host,.jl-actions,.jl-foot) button{min-width:44px;min-height:44px}.jl-panel :is(input,select){font-size:16px}.jl-chip{min-width:44px;height:44px}}
    `

    function useProbes(sessionId, open) {
      const [view, setView] = useState(null)
      const [busy, setBusy] = useState('')
      const [failure, setFailure] = useState('')
      const [notice, setNotice] = useState('')
      const active = useRef(null)
      const run = React.useCallback(async input => {
        const passive = input.action === 'state'
        if (active.current && (!active.current.passive || passive)) return false
        active.current?.controller.abort()
        const controller = new AbortController()
        active.current = { controller, passive }
        const timeout = setTimeout(() => controller.abort(), 8000)
        if (!passive) {
          setBusy(input.action === 'refresh' ? 'loading' : 'saving')
          setNotice('')
        }
        try {
          const res = await fetch('/api/localJlink/probes', {
            method: 'POST', credentials: 'same-origin', signal: controller.signal,
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, ...input }),
          })
          const data = await res.json()
          if (active.current?.controller !== controller) return false
          if (!Array.isArray(data.devices)) {
            setFailure(data.error || 'network')
            return false
          }
          const { ticket, ...snapshot } = data
          setView(snapshot)
          setFailure('')
          if (data.error) setNotice(data.error)
          else if (input.action === 'rename') setNotice('saved')
          else if (input.action === 'forget') setNotice('forgotten')
          return data.error || ticket || true
        } catch {
          if (active.current?.controller === controller) setFailure('network')
          return false
        } finally {
          clearTimeout(timeout)
          if (active.current?.controller === controller) {
            active.current = null
            if (!passive) setBusy('')
          }
        }
      }, [sessionId])

      useEffect(() => {
        const load = () => { if (!document.hidden) void run({ action: 'state' }) }
        load()
        document.addEventListener('visibilitychange', load)
        window.addEventListener('focus', load)
        return () => {
          document.removeEventListener('visibilitychange', load)
          window.removeEventListener('focus', load)
          active.current?.controller.abort()
          active.current = null
        }
      }, [run])
      const interval = open ? 2000 : view?.selected || failure ? 5000 : 20000
      useEffect(() => {
        const timer = setInterval(() => {
          if (!document.hidden) void run({ action: 'state' })
        }, interval)
        return () => clearInterval(timer)
      }, [interval, run])
      return { view, run, busy, failure, notice, setNotice }
    }

    function usePopup(open, trigger, panel, dismiss) {
      useLayoutEffect(() => {
        if (!open) return
        const anchor = trigger.current
        const box = panel.current
        const doc = anchor.ownerDocument
        const win = doc.defaultView
        const viewport = win.visualViewport
        const position = () => {
          const rect = anchor.getBoundingClientRect()
          const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0
          const width = viewport?.width ?? win.innerWidth, height = viewport?.height ?? win.innerHeight
          const above = rect.top - y - 20, below = y + height - rect.bottom - 20
          const floating = Math.max(above, below) < 235
          box.style.width = `${Math.min(376, width - 24)}px`
          box.style.maxHeight = `${Math.min(480, floating ? height - 24 : Math.max(above, below))}px`
          box.style.left = `${Math.max(x + 12, Math.min(rect.left, x + width - box.offsetWidth - 12))}px`
          box.style.top = `${floating ? y + (height - box.offsetHeight) / 2 : above >= below ? rect.top - box.offsetHeight - 8 : rect.bottom + 8}px`
        }
        const outside = event => {
          if (!anchor.contains(event.target) && !box.contains(event.target)) dismiss(false)
        }
        const observer = new ResizeObserver(position)
        observer.observe(box)
        observer.observe(anchor)
        doc.addEventListener('pointerdown', outside, true)
        doc.addEventListener('scroll', position, true)
        win.addEventListener('resize', position)
        viewport?.addEventListener('resize', position)
        viewport?.addEventListener('scroll', position)
        position()
        box.focus({ preventScroll: true })
        return () => {
          observer.disconnect()
          doc.removeEventListener('pointerdown', outside, true)
          doc.removeEventListener('scroll', position, true)
          win.removeEventListener('resize', position)
          viewport?.removeEventListener('resize', position)
          viewport?.removeEventListener('scroll', position)
        }
      }, [open, dismiss])
    }

    function Computers({ network, busy, run, t }) {
      const [draft, setDraft] = useState(null)
      const [ticket, setTicket] = useState(null)
      const [message, setMessage] = useState('')
      const [confirm, setConfirm] = useState(null)
      const { lan, relay, revision } = draft ?? network
      const dirty = lan !== network.lan || relay !== network.relay
      const available = network.options.some(o => o.endpoint === lan)
      const here = window.location
      const kind = /^\d+\.\d+\.\d+\.\d+$|^\[/.test(here.hostname) ? 'ip' : 'domain'
      const change = update => {
        setDraft({ lan, relay, revision, ...update })
        setMessage(''); setTicket(null)
      }
      useEffect(() => {
        if (!ticket) return
        if (network.hosts.some(host => host.id === ticket.hostId)) {
          setMessage('confirmed'); setTicket(null); return
        }
        if (network.activeTicket !== ticket.id) { setTicket(null); setMessage('expired'); return }
        if (network.revision !== ticket.revision) { setTicket(null); setMessage('changed'); return }
        const timer = setTimeout(() => { setTicket(null); setMessage('expired') }, ticket.until - Date.now())
        return () => clearTimeout(timer)
      }, [ticket, network])
      const generate = async () => {
        setMessage(''); setTicket(null)
        const result = await run({ action: 'pair', lan, revision })
        if (result?.code) setTicket({ ...result, until: Date.now() + result.expiresIn, revision })
      }
      const copy = async () => {
        try { await navigator.clipboard.writeText(ticket.code); setMessage('copied') }
        catch { setMessage('manual') }
      }
      const save = async () => {
        setMessage('')
        const result = await run({ action: 'configure', lan, relay, revision })
        if (result === true || result === 'changed') setDraft(null)
        if (result === true) setMessage('routeSaved')
      }
      const remove = async hostId => {
        setMessage(''); setConfirm(null)
        if (await run({ action: 'revoke', hostId }) === true) setMessage('revoked')
      }
      const button = (label, fn, primary, disabled) => h('button', { type: 'button', onClick: fn,
        className: primary ? 'jl-save' : '', disabled: !!busy || disabled }, t(label))
      const note = text => h('p', { className: 'jl-note' }, text)
      return h('div', { className: 'jl-network' },
        h('section', null,
          h('strong', null, `${t('web')} · ${t(kind)} · ${here.host}`),
          note(`${t('route')} · ${t('lanOnly')}`)),
        h('section', null,
          h('strong', null, t('pairing')), note(t('pairHint')),
          !window.isSecureContext && h('p', { className: 'jl-warn' }, t('insecure')),
          dirty && note(t('unsaved')),
          !dirty && !ticket && note(`${t('lan')} · ${available ? lan : t('noLan')}`),
          network.activeTicket && note(t('newTicket')),
          ticket && note(t('copyHint')),
          ticket && message === 'manual' && h('input', { value: ticket.code, readOnly: true,
            'aria-label': t('copy'), autoComplete: 'off', onFocus: e => e.currentTarget.select() }),
          h('div', { className: 'jl-actions' },
            button('generate', generate, !ticket, dirty || !available), ticket && button('copy', copy, true)),
          message && message !== 'routeSaved' && h('div', { role: 'status' }, t(message))),
        h('section', null, h('strong', null, t('paired')),
          network.hosts.length === 0 && note(t('noHost')),
          network.hosts.map(host => h('div', { key: host.id },
            h('div', { className: 'jl-host' }, h('div', null, h('strong', null, host.computer),
              note(host.connected ? `${t('lan')} · ${host.address} · ${t(host.sharing ? 'active' : 'paused')}` : t('offline'))),
            confirm !== host.id && button('revoke', () => setConfirm(host.id))),
            confirm === host.id && h('div', null, note(t('revokeConfirm')),
              h('div', { className: 'jl-actions' }, button('cancel', () => setConfirm(null)), button('revoke', () => remove(host.id), true)))))),
        h('section', null,
          h('label', null, t('lanInput'), h('select', { value: lan, disabled: !!busy,
            onChange: e => change({ lan: e.target.value }) },
          !network.options.some(o => o.endpoint === lan) && h('option', { value: lan, disabled: true }, t('noLan')),
          network.options.map(o => h('option', { value: o.endpoint, key: o.endpoint }, `${o.endpoint} · ${o.iface}`)))),
          (network.options.length > 1 || lan !== network.lan) && note(t('lanHint')),
          h('label', null, t('relayInput'), h('input', { value: relay, readOnly: !!busy,
            autoComplete: 'off', spellCheck: false, maxLength: 280, placeholder: 'relay.example.com:443',
            onChange: e => change({ relay: e.target.value }) })),
          note(t('relayHint')),
          message === 'routeSaved' && h('div', { role: 'status' }, t(message)),
          h('div', { className: 'jl-actions' }, dirty && button('cancel', () => setDraft(null)), button('saveRoute', save, true, !dirty))))
    }

    function Selector({ sessionId, Portal, t }) {
      const [open, setOpen] = useState(false)
      const [editing, setEditing] = useState(null)
      const [forgetting, setForgetting] = useState(false)
      const [expanded, setExpanded] = useState(false)
      const [manage, setManage] = useState(false)
      const [name, setName] = useState('')
      const trigger = useRef(null), panel = useRef(null), field = useRef(null), editButton = useRef(null)
      const id = useId()
      const { view, run, busy, failure, notice, setNotice } = useProbes(sessionId, open)
      const selected = view?.devices.find(d => d.hostId ? d.selected : d.sn === view.selected)
      const hidden = view?.devices.filter(d => d.status === 'offline' && d !== selected) ?? []
      const main = view?.devices.filter(d => d.status !== 'offline' || d === selected) ?? []
      const currentEdit = editing && view.devices.find(d => d.sn === editing.sn && d.hostId === editing.hostId)
      const canForget = !!(editing?.canForget && currentEdit?.canForget && currentEdit.lastSeen === editing.lastSeen &&
        currentEdit.affected === editing.affected && currentEdit.name === editing.name && !failure && !view?.problem)
      const problem = failure || view?.problem
      const collision = view?.devices.some(d => d.status === 'conflict')
      const inUse = !problem && !selected?.changed && !!selected?.inUseElsewhere
      const alert = problem || (selected ? selected.changed || inUse || selected.status !== 'online' : collision)
      const label = selected ? selected.name || selected.sn : 'J-Link'
      const status = problem ? t('unknown') : inUse ? t('inUse') : selected ? t(selected.changed ? 'moved' : selected.status) : t(collision ? 'conflict' : 'none')
      const title = `${t('choose')} · ${selected ? `${t(selected.hostId ? 'lan' : 'local')} · ${selected.name || 'J-Link'} · SN ${selected.sn} · ` : ''}${status}`
      const dismiss = React.useCallback((restore = true) => {
        setOpen(false)
        setForgetting(false)
        setEditing(null)
        setManage(false)
        setNotice('')
        if (restore) trigger.current?.focus({ preventScroll: true })
      }, [setNotice])
      usePopup(open, trigger, panel, dismiss)
      useLayoutEffect(() => {
        if (editing) { field.current?.focus(); field.current?.select() }
        else if (open && editButton.current) {
          panel.current?.querySelector(`[data-rename="${editButton.current}"]`)?.focus()
          editButton.current = null
        }
      }, [editing, open])

      const refresh = () => run({ action: 'refresh' })
      const select = async device => {
        const result = await run({ action: 'select', sn: device?.sn ?? null, key: device?.key, label: device?.name, expected: view.selected })
        if (result === true) dismiss()
      }
      const save = async () => {
        const result = await run({ action: 'rename', sn: editing.sn, previous: editing.name, name })
        if (result === true || result === 'changed') setEditing(null)
      }
      const forget = async () => {
        if (!canForget || busy) return
        const { sn, name: previous, lastSeen, hostId, affected } = editing
        const result = await run({ action: 'forget', sn, previous, lastSeen, hostId, affected })
        setForgetting(false)
        if (result === true || result === 'changed') { setEditing(null); panel.current?.focus() }
      }
      const cancel = () => { setForgetting(false); setEditing(null); setNotice('') }
      const key = event => {
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Escape') {
          event.preventDefault()
          if (manage && !busy) { setManage(false); setNotice(''); panel.current?.focus() }
          else if (forgetting && !busy) setForgetting(false)
          else if (editing && !busy) cancel()
          else dismiss()
        } else if (event.key === 'Enter' && event.target === field.current) {
          event.preventDefault()
          if (!busy) void save()
        } else if (event.key === 'Tab') {
          const list = [...panel.current.querySelectorAll('button:enabled,input:enabled,select:enabled')]
          if (event.target === panel.current || event.target === (event.shiftKey ? list[0] : list.at(-1))) {
            event.preventDefault()
            ;(event.shiftKey ? list.at(-1) : list[0])?.focus()
          }
        }
      }
      function iconButton(glyph, text, onClick, extra) {
        return h('button', { type: 'button', className: 'jl-icon', title: text, 'aria-label': text, onClick, ...extra }, icon(glyph))
      }
      function row(device) {
        const { sn, name } = device
        const inUse = !problem && device.inUseElsewhere
        const state = problem ? 'unknown' : device.status
        const picked = !device.changed && (device.hostId ? device.selected : sn === view.selected)
        const desc = `${name || 'J-Link'} · SN ${sn}${device.hostId ? ` · ${device.computer}` : ''}`
        const hint = `${picked ? t('selected') : t('select', { device: desc })} · ${t(device.changed ? 'moved' : state)}${inUse ? ` · ${t('inUse')}` : ''}`
        return h('div', { key: device.key ?? sn, className: 'jl-row', 'data-picked': picked, 'data-state': state },
          h('button', { type: 'button', className: 'jl-pick', disabled: !!busy || state !== 'online',
            'aria-pressed': picked, 'aria-label': `${desc} · ${hint}`, title: hint, onClick: () => select(device) },
            h('span', { className: 'jl-info' },
              h('span', { className: 'jl-device jl-clip', title: desc }, name || 'J-Link'),
              h('span', { className: 'jl-meta' }, h('span', { className: 'jl-sn' }, `SN ${sn}`),
                inUse && h('span', { className: 'jl-warn' }, t('inUse'))),
              device.hostId && h('span', { className: 'jl-route jl-clip', title: device.endpoint ? t('listener') : '' },
                `${device.computer}${device.endpoint ? ` · ${device.endpoint}` : ''}`),
              state === 'offline' && h('span', { className: 'jl-route' }, `${t('seen')} · ${device.lastSeen ? new Date(device.lastSeen).toLocaleString() : t('neverSeen')}`)),
            picked && h('span', { className: 'jl-mark' }, icon('check')),
            h('span', { className: 'jl-status' }, t(device.changed ? 'moved' : state))),
          iconButton('pencil', `${t('edit')} · ${desc}`, () => {
            setNotice(''); setForgetting(false); editButton.current = device.key ?? sn; setName(name); setEditing(device)
          }, { 'data-rename': device.key ?? sn, disabled: !!busy || !!failure }))
      }
      const group = (label, devices) => devices.length ? h(React.Fragment, null,
        h('div', { className: 'jl-group' }, t(label)), devices.map(row)) : null
      const success = ['saved', 'forgotten'].includes(notice)
      const error = failure || (!success && notice) || view?.problem
      return h(React.Fragment, null,
        h('style', null, css),
        h('button', { ref: trigger, type: 'button', className: 'jl-chip', title, 'aria-label': title,
          'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': open ? id : undefined,
          'data-state': alert ? 'alert' : selected ? 'online' : 'idle',
          onClick: () => { if (open) dismiss(); else { setOpen(true); void refresh() } } },
          icon('probe'), h('span', { className: 'jl-clip jl-wide' }, label),
          h('span', { className: 'jl-clip jl-compact' }, selected && !selected.name ? selected.sn.slice(-4) : label),
          alert && h('span', { className: 'jl-alert jl-wide' }, problem ? '!' : inUse ? t('busyShort') : status),
          alert && h('span', { className: 'jl-alert jl-compact' }, '!'), icon('chevron', 13)),
        open && h(Portal, null,
          h('div', { className: 'jl-panel', id, role: 'dialog', 'aria-label': t('title'), tabIndex: -1,
            ref: panel, onKeyDown: key },
            h('div', { className: 'jl-head' },
              manage && iconButton('back', t('back'), () => { setNotice(''); setManage(false); panel.current?.focus() }),
              h('strong', null, t(editing ? 'edit' : manage ? 'manage' : 'title')),
              !editing && !manage && view?.network && h('button', { type: 'button', className: 'jl-manage',
                onClick: () => { setNotice(''); setManage(true); panel.current?.focus() } }, t('manage')),
              !editing && iconButton('refresh', t('refresh'), refresh, { disabled: !!busy }),
              iconButton('close', t('close'), () => dismiss())),
            busy && h('progress', { 'aria-label': t(busy) }),
            error && h('p', { role: 'alert', className: 'jl-error' }, t(error)),
            success && !error && h('p', { role: 'status', className: 'jl-note' }, t(notice)),
            manage && view?.network ? h(Computers, { network: view.network, busy, run, t }) : forgetting && editing ? h('div', { className: 'jl-edit' },
              h('strong', null, `${editing.name || 'J-Link'} · SN ${editing.sn}`),
              h('p', { className: 'jl-warn', role: 'alert' }, canForget ? t('forgetWarn', { count: editing.affected }) : t('stillPresent')),
              h('div', { className: 'jl-actions' },
                h('button', { type: 'button', autoFocus: true, onClick: () => setForgetting(false), disabled: !!busy }, t('cancel')),
                h('button', { type: 'button', className: 'jl-forget', onClick: forget, disabled: !!busy || !canForget }, t('confirmForget'))))
              : editing ? h('div', { className: 'jl-edit' },
              h('label', { htmlFor: `${id}-name` }, `${t('name')} · SN ${editing.sn}`),
              h('input', { ref: field, id: `${id}-name`, value: name, placeholder: 'J-Link', maxLength: 32,
                readOnly: !!busy, autoComplete: 'off', onChange: e => { setName(e.target.value); setNotice('') } }),
              h('p', { className: 'jl-note' }, t('editHint')),
              h('div', { className: 'jl-actions' },
                canForget && h('button', { type: 'button', className: 'jl-forget', onClick: () => setForgetting(true), disabled: !!busy }, t('forget')),
                h('button', { type: 'button', onClick: cancel, disabled: !!busy }, t('cancel')),
                h('button', { type: 'button', className: 'jl-save', onClick: save, disabled: !!busy || !!failure }, t('save'))))
              : view && h(React.Fragment, null,
                !!view.unidentified && h('p', { className: 'jl-warn' }, t('unidentified')),
                collision && h('p', { className: 'jl-warn' }, t('collision')),
                view.devices.length > 0 ? h('div', { className: 'jl-list' },
                  group('local', main.filter(d => !d.hostId)), group('lan', main.filter(d => d.hostId)),
                  hidden.length > 0 && h('button', { type: 'button', className: 'jl-collapse', 'aria-expanded': expanded,
                    onClick: () => setExpanded(v => !v) }, icon('chevron', 14), t('offlineGroup', { count: hidden.length })),
                  expanded && hidden.map(row))
                  : !problem && h('p', { className: 'jl-note' }, t('empty')),
                h('div', { className: 'jl-foot' }, h('span', null, t('hint')),
                  view.selected && h('button', { type: 'button', onClick: () => select(null), disabled: !!busy || !!failure }, t('clear')))))))
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const localeKey = `${ns}.ui`
        ctx.effect(() => ctx.locale.register(localeKey, words))
        const t = ctx.locale.bind(localeKey)
        function Entry({ sessionId, useDocumentPortal, useSession, useAccess }) {
          const Portal = useDocumentPortal()
          const hidden = useSession(s => !!s.subagent || s.removed)
          const writable = useAccess('session/prompt')
          React.useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot())
          if (hidden || !writable) return null
          return h(Selector, { key: sessionId, sessionId, Portal, t })
        }
        ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
          name: 'conversation.input.left', id: ns, order: -100, label: () => t('title'),
        }, Entry))
      },
    }
  },
})
