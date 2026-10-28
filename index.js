/**
 * Host half of the issue-list bundle.
 *
 * Owns two things:
 *  - the `report_issues` tool, which appends rows to the local SQLite store;
 *  - the `/dsh-issues/api` JSON routes the Client half reads and mutates through.
 *
 * Rows are never removed: "delete" sets `deleted = 1` and the panel only lists
 * `deleted = 0`. The database lives under `$DSH_HOME/plugin-data/records.db`,
 * shared with the conversation-manager bundle, which owns its own tables.
 * Schema, ownership and version handling live in `./store.js`.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { openIssueStore } from './store.js'

export const inject = ['tools', 'webServer']

const API_PREFIX = '/dsh-issues/api'
const API_MATCH = '/dsh-issues/api/'
const MAX_BODY_BYTES = 4 * 1024 * 1024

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

const READ_DESCRIPTION =
  '读取本会话已在「问题清单」中登记的问题，只读，不修改任何条目。返回每条的标题、严重程度、状态、位置、详情和建议；已被用户从清单移除的条目不返回。登记新问题前先调用，可以避免重复登记同一个问题。'

const SEVERITY_LABEL = { high: '高', medium: '中', low: '低' }
const STATUS_LABEL = { unresolved: '未修复', legacy: '遗留', latent: '潜在' }

function renderIssues(items) {
  if (items.length === 0) return '本会话还没有登记问题。'
  const lines = [`本会话共 ${items.length} 条问题：`]
  items.forEach((item, index) => {
    const severity = SEVERITY_LABEL[item.severity] ?? item.severity
    const status = STATUS_LABEL[item.status] ?? item.status
    lines.push(`${index + 1}. [${severity}·${status}] ${item.title}`)
    if (item.where !== '') lines.push(`   位置：${item.where}`)
    if (item.detail !== '') lines.push(`   详情：${item.detail}`)
    if (item.fix !== '') lines.push(`   建议：${item.fix}`)
  })
  return lines.join('\n')
}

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
 * Store location.
 * ------------------------------------------------------------------ */

function dshHome() {
  const env = process.env.DSH_HOME
  return typeof env === 'string' && env.trim() !== '' ? env : join(homedir(), '.dsh')
}

function databasePath() {
  return join(dshHome(), 'plugin-data', 'records.db')
}

/** Where an export is written: the user's Downloads folder. */
function downloadsDirectory() {
  return join(homedir(), 'Downloads')
}

function fileStamp(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function exportFileName(sessionId, date) {
  const short = sessionId.replace(/^session-/, '').slice(0, 8).replace(/[^A-Za-z0-9]/g, '') || 'session'
  return `issues-${short}-${fileStamp(date)}.json`
}

function requireSessionId(payload) {
  const sessionId = payload !== null && typeof payload === 'object' ? payload.sessionId : undefined
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new ApiError('bad-request', 'sessionId is required')
  }
  return sessionId
}

export function apply(ctx) {
  const target = databasePath()
  mkdirSync(dirname(target), { recursive: true })
  const store = openIssueStore(target)

  ctx.effect(() => () => store.close(), 'issue-list: database')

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
          const items = args !== null && typeof args === 'object' && Array.isArray(args.items) ? args.items : []
          return { recorded: store.record(sessionId, items) }
        },
      }),
    'issue-list: report_issues',
  )

  ctx.effect(
    () =>
      ctx.tools.register({
        name: 'list_issues',
        description: READ_DESCRIPTION,
        parameters: {
          type: 'object',
          additionalProperties: false,
          properties: {},
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    title: { type: 'string' },
                    severity: { type: 'string', enum: ['high', 'medium', 'low'] },
                    status: { type: 'string', enum: ['unresolved', 'legacy', 'latent'] },
                    where: { type: 'string' },
                    detail: { type: 'string' },
                    fix: { type: 'string' },
                  },
                  required: ['title', 'severity', 'status', 'where', 'detail', 'fix'],
                },
              },
            },
            required: ['items'],
          },
          render: (_args, value) => [{ type: 'text', text: renderIssues(value.items) }],
        },
        async execute(_args, exec) {
          const sessionId = typeof exec?.agent?.id === 'string' ? exec.agent.id : ''
          if (sessionId === '') throw new Error('list_issues 需要在某个会话内调用，无法确定会话 ID')
          return {
            items: store.list(sessionId).items.map(item => ({
              title: item.title,
              severity: item.severity,
              status: item.status,
              where: item.where,
              detail: item.detail,
              fix: item.fix,
            })),
          }
        },
      }),
    'issue-list: list_issues',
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
              case 'list':
                value = store.list(requireSessionId(payload))
                break
              case 'delete': {
                const id = Number(payload.id)
                if (!Number.isInteger(id) || id <= 0) throw new ApiError('bad-request', 'id must be a positive integer')
                value = { deleted: store.remove(id) }
                break
              }
              case 'import':
                value = store.backfill(
                  requireSessionId(payload),
                  Array.isArray(payload.items) ? payload.items : [],
                )
                break
              case 'export': {
                const sessionId = requireSessionId(payload)
                const items = store.exportRows(sessionId)
                const now = new Date()
                const directory = downloadsDirectory()
                mkdirSync(directory, { recursive: true })
                const file = join(directory, exportFileName(sessionId, now))
                writeFileSync(
                  file,
                  JSON.stringify(
                    { version: 1, sessionId, exportedAt: now.toISOString(), count: items.length, items },
                    null,
                    2,
                  ),
                  'utf8',
                )
                value = { path: file, count: items.length }
                break
              }
              case 'import-file':
                value = store.importItems(
                  requireSessionId(payload),
                  Array.isArray(payload.items) ? payload.items : [],
                )
                break
              case 'sessions':
                value = { sessions: store.sessionSummaries() }
                break
              case 'import-session': {
                const sessionId = requireSessionId(payload)
                const source = typeof payload.sourceSessionId === 'string' ? payload.sourceSessionId : ''
                if (source === '') throw new ApiError('bad-request', 'sourceSessionId is required')
                if (source === sessionId) throw new ApiError('bad-request', 'sourceSessionId must differ from sessionId')
                value = store.copyFrom(sessionId, source)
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
