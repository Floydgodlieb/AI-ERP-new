import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export type DB = DatabaseSync

const SCHEMA = readFileSync(fileURLToPath(new URL('./schema.sql', import.meta.url)), 'utf8')

/** The one database file the app uses. Printed at boot so there is never doubt which file is live. */
export const DB_PATH = resolve(process.env.HELDER_DB ?? 'data/helder.db')

/** Open (and create if needed) a database. Use ':memory:' in tests. */
export function openDb(path: string = DB_PATH): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;')
  const hasSchema = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get()
  if (!hasSchema) db.exec(SCHEMA)
  return db
}

/** Delete the database file(s). The caller must have closed every connection first. */
export function deleteDbFiles(path: string = DB_PATH): void {
  for (const suffix of ['', '-wal', '-shm']) if (existsSync(path + suffix)) rmSync(path + suffix)
}

/**
 * Empty the database inside the open connection, so everything that holds the handle keeps working: drop every
 * object, apply the schema again, and remove the uploaded files its documents pointed to. All or nothing.
 */
export function resetDb(db: DB): void {
  const dbFile = db.location()
  const uploads = dbFile ? all<{ path: string }>(db, 'SELECT path FROM documents WHERE path IS NOT NULL').map((d) => d.path) : []
  db.exec('PRAGMA foreign_keys = OFF') // has no effect inside a transaction, so before it
  try {
    tx(db, () => {
      for (const kind of ['trigger', 'view', 'index', 'table'])
        for (const o of all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%'", kind))
          db.exec(`DROP ${kind} IF EXISTS "${o.name.replaceAll('"', '""')}"`)
      db.exec(SCHEMA)
    })
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
  // only files this database names, and only names the upload store gives out (a sha256): never a path
  for (const name of uploads) {
    if (!/^[0-9a-f]{64}$/.test(name)) continue
    try {
      rmSync(join(dirname(dbFile!), 'uploads', name), { force: true })
    } catch {
      // a file that is open elsewhere stays behind as an orphan: the reset itself is done and must not fail on it
    }
  }
}

const depth = new WeakMap<DB, number>()

/**
 * Run `fn` atomically. Nested calls become savepoints, so core functions can call each other
 * and a failure anywhere rolls back the whole outermost unit of work.
 */
export function tx<T>(db: DB, fn: () => T): T {
  const d = depth.get(db) ?? 0
  const sp = `sp_${d}`
  db.exec(d === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`)
  depth.set(db, d + 1)
  try {
    const result = fn()
    db.exec(d === 0 ? 'COMMIT' : `RELEASE ${sp}`)
    return result
  } catch (e) {
    db.exec(d === 0 ? 'ROLLBACK' : `ROLLBACK TO ${sp}; RELEASE ${sp}`)
    throw e
  } finally {
    depth.set(db, d)
  }
}

// Thin typed helpers; node:sqlite returns null-prototype rows.
type Param = string | number | bigint | null | Uint8Array
export const all = <T>(db: DB, sql: string, ...params: Param[]): T[] => db.prepare(sql).all(...params) as T[]
export const get = <T>(db: DB, sql: string, ...params: Param[]): T | undefined => db.prepare(sql).get(...params) as T | undefined
export const run = (db: DB, sql: string, ...params: Param[]): number => Number(db.prepare(sql).run(...params).lastInsertRowid)

export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const row = get<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', key)
  if (!row) return fallback
  try {
    return JSON.parse(row.value) as T
  } catch {
    return row.value as T
  }
}

/** Plain strings are stored raw (the lock_date trigger compares it as text); everything else as JSON. */
export function setSetting(db: DB, key: string, value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, text)
}
