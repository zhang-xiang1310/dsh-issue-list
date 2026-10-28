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

    function IssuesTab(props) {
      const sessionId = props.sessionId
      const [openKeys, setOpenKeys] = React.useState(() => new Set())
      const [items, setItems] = React.useState([])
      const [phase, setPhase] = React.useState('loading')
      const [error, setError] = React.useState(null)
      const [opError, setOpError] = React.useState(null)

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

      // The pane body is a flex column with `overflow: hidden`, so this element
      // must take the remaining height and scroll inside it. `height: 100%` with
      // default content-box sizing made it taller than the pane by its own
      // padding, which clipped the bottom of the list instead of scrolling it.
      const container = {
        flex: '1 1 auto',
        minHeight: 0,
        boxSizing: 'border-box',
        overflowY: 'auto',
        overflowX: 'hidden',
        padding: '10px 12px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
      }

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

      if (phase === 'error') {
        return h(
          'div',
          { style: container },
          h(
            'div',
            {
              style: {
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
              },
            },
            h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, '读取问题清单失败'),
            h('div', { style: { wordBreak: 'break-word' } }, error === null ? '' : error),
          ),
        )
      }

      if (phase === 'loading') {
        return h(
          'div',
          { style: container },
          h(
            'div',
            { style: { padding: '24px 8px', textAlign: 'center', color: 'var(--dsw-alias-label-secondary)', fontSize: '12px' } },
            '正在读取问题清单…',
          ),
        )
      }

      if (items.length === 0) {
        return h(
          'div',
          { style: container },
          opError === null ? null : notice(opError),
          h(
            'div',
            {
              style: {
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
              },
            },
            h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, '本会话还没有问题记录'),
            h('div', null, '智能体发现问题但没有修复时，会登记到这里。'),
          ),
        )
      }

      return h(
        'div',
        { style: container },
        opError === null ? null : notice(opError),
        h(
          'div',
          {
            style: {
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '2px 2px 4px',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: '11px',
            },
          },
          h('span', null, items.length + ' 条'),
          h('span', { style: { opacity: 0.6 } }, '·'),
          h('span', null, '由模型记录'),
        ),
        items.map((item) => {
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
