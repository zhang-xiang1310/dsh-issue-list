/**
 * SQLite store for the issue list.
 *
 * One database file may be shared by several bundles, so this module owns only
 * its own objects: the `issues` / `issue_sessions` tables and one row of the
 * shared `schema_migrations` ledger keyed by `OWNER`. Two guards follow:
 *
 *  - every plugin creates the ledger and records its own version, so install
 *    order does not matter and a bundled plugin never touches another's tables;
 *  - a recorded version ABOVE the one this build understands refuses to run
 *    instead of writing rows an older reader would misread.
 *
 * Step 1 is written entirely with `IF NOT EXISTS`, so a database created before
 * the ledger existed is adopted in place, keeping its rows.
 */

import { DatabaseSync } from 'node:sqlite'

export const STORE_VERSION = 1

const OWNER = 'issue-list'

const STEPS = new Map()

STEPS.set(1, (db) => {
  db.exec(`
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
`)
})

const SEVERITIES = new Set(['high', 'medium', 'low'])
const STATUSES = new Set(['unresolved', 'legacy', 'latent'])

function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** Normalizes one incoming item; returns undefined when it carries no title. */
export function normalizeItem(item) {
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

function migrate(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS schema_migrations (
  owner TEXT PRIMARY KEY,
  version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
`)
  const row = db.prepare('SELECT version FROM schema_migrations WHERE owner = ?').get(OWNER)
  const current = row === undefined ? 0 : Number(row.version)
  if (!Number.isInteger(current) || current < 0) {
    throw new Error(`问题清单数据库记录版本损坏：${String(row.version)}`)
  }
  if (current > STORE_VERSION) {
    throw new Error(
      `问题清单数据库版本 ${current} 高于本插件支持的 ${STORE_VERSION}，请更新插件后再使用（数据库：${db.location ?? 'records.db'}）`,
    )
  }
  for (let version = current + 1; version <= STORE_VERSION; version += 1) {
    const step = STEPS.get(version)
    if (step === undefined) throw new Error(`问题清单数据库缺少迁移步骤 ${version}`)
    db.exec('BEGIN')
    try {
      step(db)
      db
        .prepare(
          'INSERT INTO schema_migrations (owner, version, updated_at) VALUES (?, ?, ?) ON CONFLICT(owner) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at',
        )
        .run(OWNER, version, Date.now())
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}

export function openIssueStore(file) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA busy_timeout = 3000')
  migrate(db)

  const insert = db.prepare(
    'INSERT INTO issues (session_id, title, severity, status, where_, detail, fix, created_at, deleted, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const selectVisible = db.prepare(
    'SELECT id, title, severity, status, where_ AS "where", detail, fix FROM issues WHERE session_id = ? AND deleted = 0 ORDER BY CASE severity WHEN \'high\' THEN 0 WHEN \'medium\' THEN 1 WHEN \'low\' THEN 2 ELSE 3 END, id',
  )
  const countSession = db.prepare('SELECT COUNT(*) AS total FROM issues WHERE session_id = ?')
  const softDeleteStmt = db.prepare('UPDATE issues SET deleted = 1, deleted_at = ? WHERE id = ? AND deleted = 0')
  const selectBackfilled = db.prepare('SELECT backfilled FROM issue_sessions WHERE session_id = ?')
  const markBackfilledStmt = db.prepare(
    'INSERT INTO issue_sessions (session_id, backfilled) VALUES (?, 1) ON CONFLICT(session_id) DO UPDATE SET backfilled = 1',
  )
  const selectTitles = db.prepare('SELECT title FROM issues WHERE session_id = ?')
  const listSessions = db.prepare(
    'SELECT session_id, COUNT(*) AS total FROM issues WHERE deleted = 0 GROUP BY session_id ORDER BY total DESC, session_id',
  )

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

  function addRow(sessionId, item, removed, now) {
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
  }

  /** Visible rows of one session, without database ids. */
  function exportRowList(sessionId) {
    return selectVisible.all(sessionId).map(row => ({
      title: row.title,
      severity: row.severity,
      status: row.status,
      where: row.where ?? '',
      detail: row.detail ?? '',
      fix: row.fix ?? '',
    }))
  }

  /** Inserts entries whose title is not stored yet for that session. */
  function insertMissing(sessionId, entries) {
    const known = new Set(selectTitles.all(sessionId).map(row => row.title))
    const now = Date.now()
    let imported = 0
    let skipped = 0
    withTransaction(() => {
      for (const entry of entries) {
        const item = normalizeItem(entry)
        if (item === undefined || known.has(item.title)) {
          skipped += 1
          continue
        }
        known.add(item.title)
        addRow(sessionId, item, false, now)
        imported += 1
      }
    })
    return { imported, skipped }
  }

  return {
    close() {
      try {
        db.close()
      } catch {
        /* already closed */
      }
    },

    list(sessionId) {
      return {
        items: selectVisible.all(sessionId).map(row => ({
          id: Number(row.id),
          title: row.title,
          severity: row.severity,
          status: row.status,
          where: row.where ?? '',
          detail: row.detail ?? '',
          fix: row.fix ?? '',
        })),
        total: Number(countSession.get(sessionId).total),
        backfilled: (() => {
          const ledger = selectBackfilled.get(sessionId)
          return ledger !== undefined && Number(ledger.backfilled) === 1
        })(),
      }
    },

    /** Appends freshly reported items; returns how many rows were written. */
    record(sessionId, items) {
      const prepared = items.map(normalizeItem).filter(item => item !== undefined)
      if (prepared.length === 0) return 0
      const now = Date.now()
      withTransaction(() => {
        for (const item of prepared) addRow(sessionId, item, false, now)
      })
      return prepared.length
    },

    /**
     * One-time import of rows that lived in the session log before this
     * database existed. Idempotent: a session is marked backfilled once, and
     * titles already stored for that session are skipped.
     */
    backfill(sessionId, entries) {
      const ledger = selectBackfilled.get(sessionId)
      if (ledger !== undefined && Number(ledger.backfilled) === 1) {
        return { imported: 0, backfilled: true }
      }
      const known = new Set(selectTitles.all(sessionId).map(row => row.title))
      const now = Date.now()
      let imported = 0
      withTransaction(() => {
        for (const entry of entries) {
          const item = normalizeItem(entry)
          if (item === undefined || known.has(item.title)) continue
          known.add(item.title)
          const removed = entry !== null && typeof entry === 'object' && entry.deleted === true
          addRow(sessionId, item, removed, now)
          imported += 1
        }
        markBackfilledStmt.run(sessionId)
      })
      return { imported, backfilled: true }
    },

    /** Visible rows of one session, without database ids, for a JSON export. */
    exportRows(sessionId) {
      return exportRowList(sessionId)
    },

    /**
     * Appends rows from an external JSON file. Titles already stored for this
     * session are skipped, and the log-backfill ledger is left untouched so a
     * file import never replaces the one-time import of older log entries.
     */
    importItems(sessionId, entries) {
      return insertMissing(sessionId, entries)
    },

    /** Copies the visible rows of another session into this one, skipping duplicate titles. */
    copyFrom(targetSessionId, sourceSessionId) {
      const rows = exportRowList(sourceSessionId)
      const result = insertMissing(targetSessionId, rows)
      return { ...result, available: rows.length }
    },

    /** Sessions that currently hold visible rows, for the cross-conversation picker. */
    sessionSummaries() {
      return listSessions.all().map(row => ({ sessionId: row.session_id, count: Number(row.total) }))
    },

    remove(id) {
      return Number(softDeleteStmt.run(Date.now(), id).changes)
    },
  }
}
