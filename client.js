window.__ModuleLoader__.load({
  id: '@local/dsh-issue-list',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const TAB_ID = 'issues'
    const TOOL_NAME = 'report_issues'
    const STORAGE_PREFIX = 'dsh-issue-list:hidden:'

    const SEVERITY = {
      high: { label: '高', color: 'var(--dsw-alias-state-error-primary)' },
      medium: { label: '中', color: 'var(--dsw-alias-state-warn-primary)' },
      low: { label: '低', color: 'var(--dsw-alias-state-idle-primary)' },
    }
    const STATUS = { unresolved: '未修复', legacy: '遗留', latent: '潜在' }
    const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 }

    function severityRank(value) {
      const rank = SEVERITY_ORDER[value]
      return rank === undefined ? 3 : rank
    }

    function text(value) {
      return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
    }

    function loadHidden(sessionId) {
      if (typeof sessionId !== 'string' || sessionId === '') return new Set()
      try {
        const raw = window.localStorage.getItem(STORAGE_PREFIX + sessionId)
        if (raw === null) return new Set()
        const parsed = JSON.parse(raw)
        return new Set(Array.isArray(parsed) ? parsed.filter((key) => typeof key === 'string') : [])
      } catch {
        return new Set()
      }
    }

    function saveHidden(sessionId, hidden) {
      if (typeof sessionId !== 'string' || sessionId === '') return
      try {
        window.localStorage.setItem(STORAGE_PREFIX + sessionId, JSON.stringify(Array.from(hidden)))
      } catch {
        /* storage unavailable */
      }
    }

    /** Reads this conversation's `report_issues` calls in log order; every call appends its items. */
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
      const [openKeys, setOpenKeys] = React.useState(() => new Set())
      const [hidden, setHidden] = React.useState(() => loadHidden(props.sessionId))
      let nodes
      try {
        nodes = typeof props.useChat === 'function' ? props.useChat((state) => (state && state.legacy ? state.legacy.nodes : undefined)) : undefined
      } catch {
        nodes = undefined
      }
      const items = React.useMemo(() => readIssues(nodes), [nodes])
      const visible = React.useMemo(
        () =>
          items
            .filter((item) => !hidden.has(item.key))
            .sort((left, right) => severityRank(left.severity) - severityRank(right.severity)),
        [items, hidden],
      )

      React.useEffect(() => {
        saveHidden(props.sessionId, hidden)
      }, [props.sessionId, hidden])

      const toggle = (key) => {
        setOpenKeys((prev) => {
          const next = new Set(prev)
          if (next.has(key)) next.delete(key)
          else next.add(key)
          return next
        })
      }

      const remove = (key) => {
        setHidden((prev) => {
          const next = new Set(prev)
          next.add(key)
          return next
        })
      }

      const container = {
        height: '100%',
        minHeight: 0,
        overflowY: 'auto',
        padding: '10px 12px 18px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px',
      }

      if (visible.length === 0) {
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
            h('div', { style: { color: 'var(--dsw-alias-label-primary)', fontSize: '13px' } }, '本会话还没有问题记录'),
            h('div', null, '智能体发现问题但没有修复时，会登记到这里。'),
          ),
        )
      }

      return h(
        'div',
        { style: container },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '2px 2px 4px',
              color: 'var(--dsw-alias-label-secondary)',
              fontSize: '11px',
            },
          },
          h('span', null, visible.length + ' 条'),
          h('span', { style: { opacity: 0.6 } }, '·'),
          h('span', null, '由模型记录'),
        ),
        visible.map((item) => {
          const open = openKeys.has(item.key)
          const sev = SEVERITY[item.severity] || {
            label: typeof item.severity === 'string' ? item.severity : '—',
            color: 'var(--dsw-alias-label-secondary)',
          }
          const status = STATUS[item.status] || (typeof item.status === 'string' ? item.status : '')
          return h(
            'div',
            {
              key: item.key,
              style: {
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
                  onClick: () => toggle(item.key),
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
                    remove(item.key)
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
