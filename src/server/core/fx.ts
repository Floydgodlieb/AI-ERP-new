// Exchange rates: rate_micro = base-currency units per 1 foreign unit x 1,000,000.
import { isISODate, type ISODate } from '../../shared/dates'
import { DomainError } from '../../shared/errors'
import { FX_SCALE } from '../../shared/money'
import { all, get, run, tx, type DB } from '../db'
import { getCompany } from './company'

/** The latest rate on or before the date. The base currency is always 1. */
export function rateOn(db: DB, currency: string, date: ISODate): number {
  if (currency === getCompany(db).base_currency) return FX_SCALE
  const row = get<{ rate_micro: number }>(db, 'SELECT rate_micro FROM fx_rates WHERE currency = ? AND date <= ? ORDER BY date DESC LIMIT 1', currency, date)
  if (!row) throw new DomainError('FX_RATE_MISSING', {
    nl: `Er is geen wisselkoers voor ${currency} op of voor ${date}`,
    en: `There is no exchange rate for ${currency} on or before ${date}`,
  })
  return row.rate_micro
}

export function setRate(db: DB, currency: string, date: ISODate, rateMicro: number): void {
  if (!/^[A-Z]{3}$/.test(currency) || currency === getCompany(db).base_currency || !isISODate(date) || !Number.isSafeInteger(rateMicro) || rateMicro <= 0)
    throw new DomainError('INVALID_FX_RATE', { nl: 'Deze wisselkoers klopt niet', en: 'This exchange rate is not valid' })
  tx(db, () => run(db, 'INSERT INTO fx_rates(currency, date, rate_micro) VALUES (?, ?, ?) ON CONFLICT(currency, date) DO UPDATE SET rate_micro = excluded.rate_micro', currency, date, rateMicro))
}

export interface FxRate { currency: string; date: ISODate; rate_micro: number }

/** Every rate that was entered; per currency the newest first. */
export const listRates = (db: DB): FxRate[] => all<FxRate>(db, 'SELECT currency, date, rate_micro FROM fx_rates ORDER BY currency, date DESC')
