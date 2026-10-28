window.__ModuleLoader__.load({
  id: '@local/dsh-issue-list',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'issues'
    const TOOL_NAME = 'report_issues'
    const API = '/dsh-issues/api/'
    /** Only read once, to migrate pre-database hidden keys; never written again. */
    const LEGACY_PREFIX = 'dsh-issue-list:hidden:'

    const SEVERITY = {
      high: { label: '高', color: 'var(--dsw-alias-state-error-primary)' },
      medium: { label: '中', color: 'var(--dsw-alias-state-warn-primary)' },
      low: { label: '低', color: 'var(--dsw-alias-state-idle-primary)' },
    }
    const STATUS = { unresolved: '未修复', legacy: '遗留', latent: '潜在' }

    function text(value) {
      return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
    }

    function messageOf(error) {
      if (error instanceof Error && error.message !== '') return error.message
      if (error && typeof error.message === 'string' && error.message !== '') return error.message
      if (typeof error === 'string' && error !== '') return error
      return '未知错误'
    }

    async function callApi(method, payload) {
      let response
      try {
        response = await fetch(API + method, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
        })
      } catch (error) {
        throw new Error('无法连接问题清单服务：' + messageOf(error))
      }
      let body
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (!response.ok || body === null || body.ok !== true) {
        const reason = body !== null && body.error && typeof body.error.message === 'string' ? body.error.message : 'HTTP ' + response.status
        throw new Error(reason)
      }
      return body.value
    }

    function readLegacyHidden(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return new Set()
      try {
        const raw = window.localStorage.getItem(LEGACY_PREFIX + sessionId)
        if (raw === null) return new Set()
        const parsed = JSON.parse(raw)
        return new Set(Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : [])
      } catch {
        return new Set()
      }
    }

    function clearLegacyHidden(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return
      try {
        window.localStorage.removeItem(LEGACY_PREFIX + sessionId)
      } catch {
        /* storage unavailable */
      }
    }

    /** Reads this conversation's `report_issues` calls in log order; used only for the one-time migration. */
    function readIssues(nodes) {
      const out = []
      if (!Array.isArray(nodes)) return out
      for (const node of nodes) collectIssues(node, out)
      return out
    }

    /** Visits one Tool node and every nested PTC sub-call it carries. */
    function collectIssues(node, out) {
      if (node === null || typeof node !== 'object') return
      // A settled Tool node carries the call under `call`; a running one carries it at the top level.
      const call = node.call !== null && typeof node.call === 'object' ? node.call : null
      const name = call !== null && typeof call.name === 'string' ? call.name : node.name
      if (name === TOOL_NAME) {
        const argsRaw = call !== null && typeof call.argsRaw === 'string' ? call.argsRaw : node.argsRaw
        if (typeof argsRaw === 'string') {
          let args
          try {
            args = JSON.parse(argsRaw)
          } catch {
            args = null
          }
          if (args !== null && typeof args === 'object' && Array.isArray(args.items)) {
            for (const item of args.items) {
              if (item === null || typeof item !== 'object') continue
              const title = text(item.title)
              if (title === '') continue
              out.push({
                key: String(node.callId) + ':' + out.length,
                title,
                severity: item.severity,
                status: item.status,
                where: text(item.where),
                detail: text(item.detail),
                fix: text(item.fix),
              })
            }
          }
        }
      }
      if (Array.isArray(node.subCalls)) {
        for (const child of node.subCalls) collectIssues(child, out)
      }
    }

    function IssuesIcon() {
      return h(
        'svg',
        { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true },
        h('rect', { x: 3, y: 4.8, width: 14, height: 2.6, rx: 1.3, fill: '#4c9aff' }),
        h('rect', { x: 3, y: 10.7, width: 14, height: 2.6, rx: 1.3, fill: '#4c9aff' }),
        h('rect', { x: 3, y: 16.6, width: 9, height: 2.6, rx: 1.3, fill: '#4c9aff' }),
        h('circle', { cx: 19, cy: 17.9, r: 2.6, fill: '#ff9f2e' }),
      )
    }

    /** Transfer glyph for the import / export menu. */
    function TransferIcon() {
      return h(
        'svg',
        { viewBox: '0 0 16 16', width: 14, height: 14, 'aria-hidden': true, fill: 'none' },
        h('path', {
          d: 'M5.2 12.8V3.2M2.8 5.6 5.2 3.2l2.4 2.4',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M10.8 3.2v9.6M8.4 10.4l2.4 2.4 2.4-2.4',
          stroke: 'currentColor',
          strokeWidth: 1.3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function IssuesTab(props) {
      const sessionId = props.sessionId
      const [openKeys, setOpenKeys] = React.useState(() => new Set())
      const [items, setItems] = React.useState([])
      const [phase, setPhase] = React.useState('loading')
      const [error, setError] = React.useState(null)
      const [opError, setOpError] = React.useState(null)
      const [menuOpen, setMenuOpen] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [transferNote, setTransferNote] = React.useState(null)
      const [picker, setPicker] = React.useState(null)
      const fileRef = React.useRef(null)
      const toolbarRef = React.useRef(null)

      let sessionsById
      try {
        sessionsById = typeof props.useSessions === 'function' ? props.useSessions((state) => (state && state.byId ? state.byId : undefined)) : undefined
      } catch {
        sessionsById = undefined
      }

      React.useEffect(() => {
        if (!menuOpen) return undefined
        const closeOnOutside = (event) => {
          const host = toolbarRef.current
          if (host !== null && host !== undefined && event.target instanceof Node && host.contains(event.target)) return
          setMenuOpen(false)
        }
        document.addEventListener('pointerdown', closeOnOutside)
        return () => document.removeEventListener('pointerdown', closeOnOutside)
      }, [menuOpen])

      let nodes
      try {
        nodes = typeof props.useChat === 'function' ? props.useChat((state) => (state && state.legacy ? state.legacy.nodes : undefined)) : undefined
      } catch {
        nodes = undefined
      }
      const nodesRef = React.useRef(undefined)
      nodesRef.current = nodes
      const nodeCount = Array.isArray(nodes) ? nodes.length : 0

      const load = React.useCallback(async () => {
        if (typeof sessionId !== 'string' || sessionId === '') {
          setItems([])
          setPhase('ready')
          return
        }
        try {
          let value = await callApi('list', { sessionId })
          if (value.backfilled !== true) {
            const fromLog = readIssues(nodesRef.current)
            if (fromLog.length > 0) {
              const legacyHidden = readLegacyHidden(sessionId)
              const payload = fromLog.map((item) => ({
                title: item.title,
                severity: item.severity,
                status: item.status,
                where: item.where,
                detail: item.detail,
                fix: item.fix,
                deleted: legacyHidden.has(item.key),
              }))
              await callApi('import', { sessionId, items: payload })
              clearLegacyHidden(sessionId)
              value = await callApi('list', { sessionId })
            }
          }
          setItems(Array.isArray(value.items) ? value.items : [])
          setPhase('ready')
          setError(null)
        } catch (failure) {
          setItems([])
          setPhase('error')
          setError(messageOf(failure))
        }
      }, [sessionId])

      React.useEffect(() => {
        load()
      }, [load, nodeCount])

      const toggle = (key) => {
        setOpenKeys((prev) => {
          const next = new Set(prev)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }

      const remove = async (item) => {
        setOpError(null)
        setItems((prev) => prev.filter((entry) => entry.id !== item.id))
        try {
          await callApi('delete', { id: item.id })
        } catch (failure) {
          setOpError('删除失败：' + messageOf(failure))
          await load()
        }
      }

      const exportIssues = async () => {
        setMenuOpen(false)
        setOpError(null)
        setTransferNote(null)
        setBusy(true)
        try {
          const value = await callApi('export', { sessionId })
          setTransferNote('已导出 ' + value.count + ' 条到 ' + value.path)
        } catch (failure) {
          setOpError('导出失败：' + messageOf(failure))
        } finally {
          setBusy(false)
        }
      }

      const importIssues = async (file) => {
        setOpError(null)
        setTransferNote(null)
        setBusy(true)
        try {
          const parsed = JSON.parse(await file.text())
          const list = Array.isArray(parsed) ? parsed : parsed !== null && typeof parsed === 'object' && Array.isArray(parsed.items) ? parsed.items : null
          if (list === null) throw new Error('文件里没有 items 数组')
          const value = await callApi('import-file', { sessionId, items: list })
          setTransferNote('导入 ' + value.imported + ' 条，跳过重复 ' + value.skipped + ' 条')
          await load()
        } catch (failure) {
          setOpError('导入失败：' + messageOf(failure))
        } finally {
          setBusy(false)
        }
      }

      const openPicker = async () => {
        setMenuOpen(false)
        setOpError(null)
        setTransferNote(null)
        setPicker({ phase: 'loading', sessions: [], error: null })
        try {
          const value = await callApi('sessions', {})
          setPicker({ phase: 'ready', sessions: Array.isArray(value.sessions) ? value.sessions : [], error: null })
        } catch (failure) {
          setPicker({ phase: 'error', sessions: [], error: messageOf(failure) })
        }
      }

      const importFromSession = async (sourceSessionId) => {
        setOpError(null)
        setBusy(true)
        try {
          const value = await callApi('import-session', { sessionId, sourceSessionId })
          setTransferNote('已从所选会话导入 ' + value.imported + ' 条，跳过重复 ' + value.skipped + ' 条')
          setPicker(null)
          await load()
        } catch (failure) {
          setOpError('导入失败：' + messageOf(failure))
        } finally {
          setBusy(false)
        }
      }

      /** Conversation title for an id, falling back to the id when the store has not loaded it. */
      const sessionTitle = (id) => {
        const row = sessionsById !== undefined && sessionsById !== null ? sessionsById[id] : undefined
        if (row !== undefined && typeof row.title === 'string' && row.title !== '') return row.title
        return id
      }

      // The pane body is a flex column with `overflow: hidden`, so this element
      // takes the remaining height and splits it: a fixed header row and one
      // scrolling list below it.
      const container = {
        flex: '1 1 auto',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
      }

      const scrollBody = {
        flex: '1 1 auto',
        minHeight: 0,
        boxSizing: 'border-box',
        overflowY: 'auto',
        overflowX: 'hidden',
        padding: '2px 12px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      }

      const headerBar = {
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        padding: '8px 12px 4px',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: '11px',
      }

      const centerBox = {
        flex: '1',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '6px',
        padding: '24px 8px',
        textAlign: 'center',
        color: 'var(--dsw-alias-label-secondary)',
        fontSize: '12px',
      }

      const menuItem = (label, onClick) =>
        h(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            disabled: busy,
            onClick,
            style: {
              display: 'block',
              width: '100%',
              padding: '6px 8px',
              border: 0,
              borderRadius: '6px',
              background: 'transparent',
              color: 'var(--dsw-alias-label-primary)',
              font: 'inherit',
              fontSize: '12px',
              textAlign: 'left',
              cursor: busy ? 'default' : 'pointer',
            },
          },
          label,
        )

      const toolbar = h(
        'div',
        { ref: toolbarRef, style: { position: 'relative', marginLeft: 'auto' } },
        h(
          'button',
          {
            type: 'button',
            title: '导入 / 导出',
            'aria-label': '导入 / 导出',
            'aria-haspopup': 'menu',
            'aria-expanded': menuOpen,
            disabled: busy,
            onClick: () => setMenuOpen((open) => !open),
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              width: '24px',
              height: '24px',
              padding: 0,
              border: 0,
              borderRadius: '6px',
              background: 'transparent',
              color: 'var(--dsw-alias-label-secondary)',
              cursor: busy ? 'default' : 'pointer',
              opacity: busy ? 0.5 : 1,
            },
          },
          TransferIcon(),
        ),
        menuOpen
          ? h(
              'div',
              {
                role: 'menu',
                style: {
                  position: 'absolute',
                  top: '100%',
                  right: 0,
                  zIndex: 20,
                  marginTop: '4px',
                  minWidth: '132px',
                  padding: '4px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '2px',
                  border: '1px solid var(--dsw-alias-border-l1)',
                  borderRadius: '8px',
                  background: 'var(--dsw-alias-bg-layer-1)',
                  boxShadow: '0 6px 16px rgba(0, 0, 0, 0.18)',
                },
              },
              menuItem('导出 JSON', exportIssues),
              menuItem('导入 JSON', () => {
                setMenuOpen(false)
                const input = fileRef.current
                if (input !== null && input !== undefined) input.click()
              }),
              menuItem('从其他会话导入', openPicker),
            )
          : null,
        h('input', {
          ref: fileRef,
          type: 'file',
          accept: '.json,application/json',
          style: { display: 'none' },
          onChange: (event) => {
            const file = event.target.files && event.target.files[0]
            event.target.value = ''
            if (file) importIssues(file)
          },
        }),
      )

      /** One frame for every state, so the transfer button is reachable even when the list is empty. */
      const shell = (...content) =>
        h(
          'div',
          { style: container },
          h(
            'div',
            { style: headerBar },
            h('span', null, items.length + ' 条'),
            h('span', { style: { opacity: 0.6 } }, '·'),
            h('span', null, '由模型记录'),
            toolbar,
          ),
          transferNote === null
            ? null
            : h(
                'div',
                {
                  style: {
                    flexShrink: 0,
                    padding: '0 12px 6px',
                    color: 'var(--dsw-alias-label-secondary)',
                    fontSize: '11px',
                    lineHeight: '16px',
                    wordBreak: 'break-all',
                  },
                },
                transferNote,
              ),
          h('div', { style: scrollBody }, ...content),
        )

      const notice = (content) =>
        h(
          'div',
          {
            role: 'alert',
            style: {
              flexShrink: 0,
              border: '1px solid var(--dsw-alias-state-error-primary)',
              borderRadius: '8px',
              padding: '6px 8px',
              color: 'var(--dsw-alias-state-error-primary)',
              fontSize: '12px',
              lineHeight: '18px',
              wordBreak: 'break-word',
            },
          },
          content,
        )

      if (picker !== null) {
        const others = picker.sessions.filter((entry) => entry.sessionId !== sessionId)
        return shell(
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 } },
            h(
              'button',
              {
                type: 'button',
                onClick: () => setPicker(null),
                style: {
                  padding: '2px 6px',
                  border: 0,
                  borderRadius: '6px',
                  background: 'transparent',
                  color: 'var(--dsw-alias-brand-primary)',
                  font: 'inherit',
                  fontSize: '12px',
                  cursor: 'pointer',
                },
              },
              '← 返回清单',
            ),
            h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px' } }, '选择来源会话'),
          ),
          picker.phase === 'loading'
            ? h('div', { style: { padding: '16px 2px', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } }, '正在读取会话列表…')
            : picker.phase === 'error'
              ? notice(picker.error)
              : others.length === 0
                ? h('div', { style: centerBox }, h('div', null, '没有其他会话记录过问题'))
                : others.map((entry) =>
                    h(
                      'button',
                      {
                        key: entry.sessionId,
                        type: 'button',
                        disabled: busy,
                        onClick: () => importFromSession(entry.sessionId),
                        style: {
                          flex: 'none',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '2px',
                          width: '100%',
                          padding: '8px 10px',
                          border: '1px solid var(--dsw-alias-border-l1)',
                          borderRadius: '8px',
                          background: 'var(--dsw-alias-bg-layer-1)',
                          color: 'var(--dsw-alias-label-primary)',
                          font: 'inherit',
                          textAlign: 'left',
                          cursor: busy ? 'default' : 'pointer',
                        },
                      },
                      h('span', { style: { fontWeight: 500, lineHeight: '20px', wordBreak: 'break-word' } }, sessionTitle(entry.sessionId)),
                      h(
                        'span',
                        { style: { color: 'var(--dsw-alias-label-secondary)', fontSize: '11px', wordBreak: 'break-all' } },
                        entry.count + ' 条 · ' + entry.sessionId,
                      ),
                    ),
                  ),
        )
      }

      if (phase === 'error') {
        return shell(
          h(
            'div',
            { style: centerBox },
            h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, '读取问题清单失败'),
            h('div', { style: { wordBreak: 'break-word' } }, error === null ? '' : error),
          ),
        )
      }

      if (phase === 'loading') {
        return shell(
          h(
            'div',
            { style: { padding: '24px 8px', textAlign: 'center', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
            '正在读取问题清单…',
          ),
        )
      }

      if (items.length === 0) {
        return shell(
          opError === null ? null : notice(opError),
          h(
            'div',
            { style: centerBox },
            h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, '本会话还没有问题记录'),
            h('div', null, '智能体发现问题但没有修复时，会登记到这里。'),
          ),
        )
      }

      return shell(
        opError === null ? null : notice(opError),
        ...items.map((item) => {
          const open = openKeys.has(item.id)
          const sev = SEVERITY[item.severity] || {
            label: typeof item.severity === 'string' ? item.severity : '—',
            color: 'var(--dsw-alias-label-secondary)',
          }
          const status = STATUS[item.status] || (typeof item.status === 'string' ? item.status : '')
          return h(
            'div',
            {
              key: item.id,
              style: {
                // A shrinkable card in a fixed-height column would compress every
                // row into a sliver instead of overflowing the scroll container.
                flex: 'none',
                border: '1px solid var(--dsw-alias-border-l1)',
                borderRadius: '8px',
                background: 'var(--dsw-alias-bg-layer-1)',
                overflow: 'hidden',
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'stretch' } },
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => toggle(item.id),
                  'aria-expanded': open,
                  style: {
                    display: 'flex',
                    flex: '1',
                    minWidth: 0,
                    gap: '8px',
                    alignItems: 'center',
                    padding: '10px 6px 10px 10px',
                    background: 'transparent',
                    border: 0,
                    color: 'inherit',
                    font: 'inherit',
                    textAlign: 'left',
                    cursor: 'pointer',
                  },
                },
                h('span', {
                  style: {
                    flex: 'none',
                    width: '3px',
                    alignSelf: 'stretch',
                    minHeight: '16px',
                    borderRadius: '2px',
                    background: sev.color,
                  },
                }),
                h(
                  'span',
                  { style: { flex: '1', minWidth: 0, fontWeight: 500, lineHeight: '20px', wordBreak: 'break-word' } },
                  item.title,
                ),
              ),
              h(
                'button',
                {
                  type: 'button',
                  title: '删除这条问题',
                  'aria-label': '删除这条问题',
                  onClick: (event) => {
                    event.stopPropagation()
                    remove(item)
                  },
                  style: {
                    flex: 'none',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '34px',
                    padding: 0,
                    border: 0,
                    background: 'transparent',
                    color: 'var(--dsw-alias-label-secondary)',
                    font: 'inherit',
                    fontSize: '13px',
                    lineHeight: 1,
                    cursor: 'pointer',
                  },
                },
                '🗑',
              ),
            ),
            open
              ? h(
                  'div',
                  {
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      padding: '8px 10px 10px 21px',
                      borderTop: '1px solid var(--dsw-alias-border-l1)',
                      color: 'var(--dsw-alias-label-secondary)',
                      fontSize: '12px',
                      lineHeight: '18px',
                    },
                  },
                  status === '' && item.where === ''
                    ? null
                    : h(
                        'div',
                        { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '11px', opacity: 0.85 } },
                        status === '' ? null : h('span', null, status),
                        status !== '' && item.where !== '' ? h('span', { style: { opacity: 0.5 } }, '·') : null,
                        item.where === '' ? null : h('span', { style: { wordBreak: 'break-all' } }, item.where),
                      ),
                  item.detail === ''
                    ? null
                    : h('div', { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, item.detail),
                  item.fix === ''
                    ? null
                    : h(
                        'div',
                        { style: { whiteSpace: 'pre-wrap', wordBreak: 'break-word' } },
                        h('span', { style: { color: 'var(--dsw-alias-label-primary)' } }, '建议：'),
                        item.fix,
                      ),
                  item.detail === '' && item.fix === '' && status === '' && item.where === ''
                    ? h('div', { style: { opacity: 0.7 } }, '没有更多详情。')
                    : null,
                )
              : null,
          )
        }),
      )
    }

    function apply(ctx) {
      const dispose = ctx.inject(['sidebarRightTabs'], (inner) => {
        const tabs = inner.sidebarRightTabs
        if (tabs === undefined || typeof tabs.register !== 'function') return
        const disposers = []
        disposers.push(
          tabs.register({
            id: TAB_ID,
            kind: TAB_ID,
            title: () => '问题清单',
            guide: [
              {
                order: 30,
                title: () => '问题清单',
                description: () => '查看本会话中发现但未修复的问题。',
                icon: IssuesIcon,
              },
            ],
          }),
        )
        disposers.push(
          inner.slots.inject('sidebar.right.pane.tab', () =>
            inner.slots.register({ name: 'sidebar.right.pane.tab', key: TAB_ID }, IssuesTab),
          ),
        )
        disposers.push(
          inner.slots.inject('sidebar.right.pane.tab.title', () =>
            inner.slots.register({ name: 'sidebar.right.pane.tab.title', key: TAB_ID }, () => h('span', null, '问题清单')),
          ),
        )
        return () => {
          for (const disposer of disposers) {
            try {
              disposer()
            } catch {
              /* already released */
            }
          }
        }
      })
      return () => {
        if (dispose !== undefined && typeof dispose.dispose === 'function') dispose.dispose()
      }
    }

    return { name: '@local/dsh-issue-list', inject: ['slots'], apply }
  },
})
