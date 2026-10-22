/**
 * Host half of the issue-list bundle.
 *
 * Owns two things:
 *  - the `report_issues` tool, which appends rows to the local SQLite store;
 *  - the `/dsh-issues/api` JSON routes the Client half reads and mutates through.
 *
 * Rows are never removed: "delete" sets `deleted = 1` and the panel only lists
 * `deleted = 0`. The database lives under `$DSH_HOME/plugin-data/records.db`,
 * shared with the conversation-manager bundle (each owns its own table).
 */

import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const inject = ['tools', 'webServer']

const API_PREFIX = '/dsh-issues/api'
const API_MATCH = '/dsh-issues/api/'
const MAX_BODY_BYTES = 4 * 1024 * 1024

const SCHEMA = `
CREATE TABLE IF NOT EXISTS issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'unresolved',
  where_ TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  fix TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS issues_session ON issues (session_id, deleted);
CREATE TABLE IF NOT EXISTS issue_sessions (
  session_id TEXT PRIMARY KEY,
  backfilled INTEGER NOT NULL DEFAULT 0
);
`

const ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    title: { type: 'string', description: '一句话说明问题。' },
    severity: {
      type: 'string',
      enum: ['high', 'medium', 'low'],
      description: '严重程度：high 严重，medium 一般，low 轻微。',
    },
    status: {
      type: 'string',
      enum: ['unresolved', 'legacy', 'latent'],
      description:
        '状态：unresolved 未修复（发现了问题但这次没改），legacy 历史遗留（之前就存在、这次没处理），latent 潜在风险（目前没暴露，但可能出问题）。',
    },
    where: { type: 'string', description: '位置，尽量写成 相对路径:行号。' },
    detail: { type: 'string', description: '现象、原因和影响。' },
    fix: { type: 'string', description: '建议的修复方式；暂时没有想法可以省略。' },
  },
  required: ['title', 'severity', 'status'],
}

const DESCRIPTION = [
  '把「发现但还没有修复的问题」登记到右侧栏的「问题清单」，供用户随时查看。',
  '判断标准只有一条：你发现了问题，但这次没有把它改好。包括任务推进中遇到的阻碍、卡住后绕过去的点、发现了却决定暂不修改的、改不动的、需要用户确认的、之前就存在一直没处理的、以及目前只是隐患的。',
  '每轮结束前自查一次：有这类问题就调用本工具，items 放本轮新增的全部条目，按重要程度排列；没有就什么都不要调用。',
  '已经修复的问题不要记录。登记后问题已经显示在清单中，你不需要在回复里重复罗列，也不要再次提及。',
].join('')

/* ------------------------------------------------------------------ *
 * Wire helpers (same conventions as every other /xxx/api bundle route).
 * ------------------------------------------------------------------ */

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

async function readJsonBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buffer.length
    if (total > MAX_BODY_BYTES) throw new ApiError('bad-request', 'request body too large', 400)
    chunks.push(buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError('bad-request', 'request body is not valid JSON', 400)
  }
}

function writeJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function writeOk(res, value) {
  writeJson(res, 200, { ok: true, value })
}

function writeError(res, error) {
  if (error instanceof ApiError) {
    writeJson(res, error.status, { ok: false, error: { code: error.code, message: error.message } })
    return
  }
  writeJson(res, 500, {
    ok: false,
    error: { code: 'internal', message: error instanceof Error ? error.message : String(error) },
  })
}

function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]') return true
  const parts = hostname.split('.')
  return (
    parts.length === 4
    && parts[0] === '127'
    && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  )
}

function isTrustedApiRequest(request) {
  const host = request.headers?.host
  if (typeof host !== 'string' || host === '') return false
  let hostname
  try {
    hostname = new URL(`http://${host}`).hostname
  } catch {
    return false
  }
  if (!isLoopbackHostname(hostname)) return false
  if (request.headers?.['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers?.origin
  if (origin === undefined || origin === '') return true
  try {
    return new URL(origin).hostname === hostname
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ *
 * Store location and row mapping.
 * ------------------------------------------------------------------ */

function dshHome() {
  const env = process.env.DSH_HOME
  return typeof env === 'string' && env.trim() !== '' ? env : join(homedir(), '.dsh')
}

function databasePath() {
  return join(dshHome(), 'plugin-data', 'records.db')
}

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

const SEVERITIES = new Set(['high', 'medium', 'low'])
const STATUSES = new Set(['unresolved', 'legacy', 'latent'])

function normalizeItem(item) {
  if (item === null || typeof item !== 'object') return undefined
  const title = text(item.title)
  if (title === '') return undefined
  return {
    title,
    severity: SEVERITIES.has(item.severity) ? item.severity : 'medium',
    status: STATUSES.has(item.status) ? item.status : 'unresolved',
    where: text(item.where),
    detail: typeof item.detail === 'string' ? item.detail : '',
    fix: typeof item.fix === 'string' ? item.fix : '',
  }
}

export function apply(ctx) {
  const target = databasePath()
  mkdirSync(dirname(target), { recursive: true })
  const db = new DatabaseSync(target)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA busy_timeout = 3000')
  db.exec(SCHEMA)

  ctx.effect(
    () => () => {
      try {
        db.close()
      } catch {
        /* already closed */
      }
    },
    'issue-list: database',
  )

  const insert = db.prepare(
    'INSERT INTO issues (session_id, title, severity, status, where_, detail, fix, created_at, deleted, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const selectVisible = db.prepare(
    'SELECT id, title, severity, status, where_ AS "where", detail, fix FROM issues WHERE session_id = ? AND deleted = 0 ORDER BY CASE severity WHEN \'high\' THEN 0 WHEN \'medium\' THEN 1 WHEN \'low\' THEN 2 ELSE 3 END, id',
  )
  const countSession = db.prepare('SELECT COUNT(*) AS total FROM issues WHERE session_id = ?')
  const softDelete = db.prepare('UPDATE issues SET deleted = 1, deleted_at = ? WHERE id = ? AND deleted = 0')
  const selectBackfilled = db.prepare('SELECT backfilled FROM issue_sessions WHERE session_id = ?')
  const markBackfilled = db.prepare(
    'INSERT INTO issue_sessions (session_id, backfilled) VALUES (?, 1) ON CONFLICT(session_id) DO UPDATE SET backfilled = 1',
  )
  const selectTitles = db.prepare('SELECT title FROM issues WHERE session_id = ?')

  function storedItems(sessionId) {
    return selectVisible.all(sessionId).map(row => ({
      id: Number(row.id),
      title: row.title,
      severity: row.severity,
      status: row.status,
      where: row.where ?? '',
      detail: row.detail ?? '',
      fix: row.fix ?? '',
    }))
  }

  function withTransaction(run) {
    db.exec('BEGIN')
    try {
      const value = run()
      db.exec('COMMIT')
      return value
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function isBackfilled(sessionId) {
    const row = selectBackfilled.get(sessionId)
    return row !== undefined && Number(row.backfilled) === 1
  }

  ctx.effect(
    () =>
      ctx.tools.register({
        name: 'report_issues',
        description: DESCRIPTION,
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {
            items: {
              type: 'array',
              description: '本轮新增的问题条目；已修复的不要放。',
              items: ITEM_SCHEMA,
            },
          },
          required: ['items'],
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { recorded: { type: 'integer' } },
            required: ['recorded'],
          },
          render: () => [{ type: 'text', text: '已记录' }],
        },
        async execute(args, exec) {
          const sessionId = typeof exec?.agent?.id === 'string' ? exec.agent.id : ''
          if (sessionId === '') throw new Error('report_issues 需要在某个会话内调用，无法确定会话 ID')
          const raw = args !== null && typeof args === 'object' && Array.isArray(args.items) ? args.items : []
          const items = raw.map(normalizeItem).filter(item => item !== undefined)
          if (items.length === 0) return { recorded: 0 }
          const now = Date.now()
          withTransaction(() => {
            for (const item of items) {
              insert.run(
                sessionId,
                item.title,
                item.severity,
                item.status,
                item.where,
                item.detail,
                item.fix,
                now,
                0,
                null,
              )
            }
          })
          return { recorded: items.length }
        },
      }),
    'issue-list: report_issues',
  )

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: async (req, res) => {
          if (!isTrustedApiRequest(req)) {
            writeJson(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
            return
          }
          if (req.method !== 'POST') {
            writeJson(res, 405, { ok: false, error: { code: 'method-error', message: 'method not allowed' } })
            return
          }
          const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
          const method = pathname.startsWith(API_MATCH) ? pathname.slice(API_MATCH.length) : undefined
          if (method === undefined || method === '' || method.includes('/')) {
            writeError(res, new ApiError('not-found', 'unknown issue-list API method', 404))
            return
          }
          try {
            const payload = await readJsonBody(req)
            let value
            switch (method) {
              case 'list': {
                const sessionId = requireSessionId(payload)
                value = {
                  items: storedItems(sessionId),
                  total: Number(countSession.get(sessionId).total),
                  backfilled: isBackfilled(sessionId),
                }
                break
              }
              case 'delete': {
                const id = Number(payload.id)
                if (!Number.isInteger(id) || id <= 0) throw new ApiError('bad-request', 'id must be a positive integer')
                const result = softDelete.run(Date.now(), id)
                value = { deleted: Number(result.changes) }
                break
              }
              case 'import': {
                const sessionId = requireSessionId(payload)
                const incoming = Array.isArray(payload.items) ? payload.items : []
                if (isBackfilled(sessionId)) {
                  value = { imported: 0, backfilled: true }
                  break
                }
                const known = new Set(selectTitles.all(sessionId).map(row => row.title))
                const now = Date.now()
                let imported = 0
                withTransaction(() => {
                  for (const entry of incoming) {
                    const item = normalizeItem(entry)
                    if (item === undefined || known.has(item.title)) continue
                    known.add(item.title)
                    const removed = entry !== null && typeof entry === 'object' && entry.deleted === true
                    insert.run(
                      sessionId,
                      item.title,
                      item.severity,
                      item.status,
                      item.where,
                      item.detail,
                      item.fix,
                      now,
                      removed ? 1 : 0,
                      removed ? now : null,
                    )
                    imported += 1
                  }
                  markBackfilled.run(sessionId)
                })
                value = { imported, backfilled: true }
                break
              }
              default:
                throw new ApiError('not-found', `unknown issue-list API method "${method}"`, 404)
            }
            writeOk(res, value)
          } catch (error) {
            writeError(res, error)
          }
        },
      }),
    'issue-list: /dsh-issues/api routes',
  )
}

function requireSessionId(payload) {
  const sessionId = payload !== null && typeof payload === 'object' ? payload.sessionId : undefined
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new ApiError('bad-request', 'sessionId is required')
  }
  return sessionId
}
