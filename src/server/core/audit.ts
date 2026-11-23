import { run, type DB } from '../db'

/** One append-only row per business action. Call it inside the action's transaction so both stand or fall together. */
export function audit(db: DB, actor: string, action: string, entity: string, entityId: number | null, detail?: unknown): void {
  run(db, 'INSERT INTO audit_log(actor, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?)',
    actor, action, entity, entityId, detail === undefined ? null : JSON.stringify(detail))
}
