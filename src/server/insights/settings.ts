import { getSetting, type DB } from '../db'

/** What autopilot may do without asking. Bank lines: off by default. Small, faultless supplier invoices: on by default. */
export interface AutopilotSettings {
  auto_book_exact: boolean // book a bank line that matches exactly one invoice on amount + IBAN + invoice number
  auto_book_max_cents: number // never above this amount
  reminder_after_days: number // propose a payment reminder this many days after the due date
  auto_accept_bills: boolean // accept a supplier invoice at once when every check passes and it is at most bill_auto_max_cents
  bill_auto_max_cents: number // never above this amount (incl. VAT, in the base currency)
  bill_high_cents: number // from this amount a supplier invoice gets an extra "high amount" warning
}

export const AUTOPILOT_DEFAULTS: AutopilotSettings = {
  auto_book_exact: false, auto_book_max_cents: 2_500_00, reminder_after_days: 7,
  auto_accept_bills: true, bill_auto_max_cents: 500_00, bill_high_cents: 5_000_00,
}

/** Settings key 'autopilot' (JSON), merged over the defaults. */
export const autopilotSettings = (db: DB): AutopilotSettings => ({ ...AUTOPILOT_DEFAULTS, ...getSetting<Partial<AutopilotSettings>>(db, 'autopilot', {}) })
