import type { CompanyProfile } from '../../shared/types'
import { initCompany } from '../core/company'
import type { DB } from '../db'

/** The company a new database starts with: no data, details filled in by the owner under Instellingen > Bedrijf. */
export const EMPTY_COMPANY: CompanyProfile = {
  name: 'Mijn bedrijf', legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR',
  company_no: '', vat_id: '', iban: '', email: '', phone: '',
  street: '', postal_code: '', city: '', country: 'NL', vat_period: 'quarter',
}

export const setupEmpty = (db: DB): void => initCompany(db, EMPTY_COMPANY)
