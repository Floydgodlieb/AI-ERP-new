// The Netherlands. Decisions and their sources: docs/ARCHITECTURE.md section 8 and research/dutch.md.
import type { JurisdictionPack } from '../types'
import { accounts } from './accounts'
import { corporateTax, invoiceIssues, isValidBtwId, isValidKvk, suggestTaxCode } from './rules'
import { taxCodes } from './taxcodes'
import { boxes, dueDate, finalize } from './taxreturn'

export const nl: JurisdictionPack = {
  code: 'NL',
  name: { nl: 'Nederland', en: 'Netherlands' },
  baseCurrency: 'EUR',
  locale: 'nl-NL',
  legalForms: [
    { code: 'bv', name: { nl: 'B.V.', en: 'B.V. (private limited company)' } },
    { code: 'vof', name: { nl: 'V.O.F.', en: 'V.O.F. (general partnership)' } },
  ],
  accounts,
  bankAccountCode: '1100',
  taxCodes,
  // the filing frequency is set by the Belastingdienst, so it is a company setting; quarter is only the default
  taxReturn: { boxes, finalize, dueDate, period: 'quarter' },
  validate: { vatId: isValidBtwId, companyNo: isValidKvk },
  invoiceIssues,
  suggestTaxCode,
  // Peppol BIS Billing 3.0; the NLCIUS id is a per-export choice and never goes in the same file
  einvoice: {
    customizationId: 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
    profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0',
    companyScheme: '0106',
    vatScheme: '9944',
  },
  corporateTax,
}
