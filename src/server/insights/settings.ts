import { getSetting, type DB } from '../db'

/** What autopilot may do without asking. Off by default: Helder only prepares proposals (ARCHITECTURE 9.4). */
export interface AutopilotSettings {
  auto_book_exact: boolean // book a bank line that matches exactly one invoice on amount + IBAN + invoice number
  auto_book_max_cents: number // never above this amount
  reminder_after_days: number // propose a payment reminder this many days after the due date
}

export const AUTOPILOT_DEFAULTS: AutopilotSettings = { auto_book_exact: false, auto_book_max_cents: 2_500_00, reminder_after_days: 7 }

/** Settings key 'autopilot' (JSON), merged over the defaults. */
export const autopilotSettings = (db: DB): AutopilotSettings => ({ ...AUTOPILOT_DEFAULTS, ...getSetting<Partial<AutopilotSettings>>(db, 'autopilot', {}) })
