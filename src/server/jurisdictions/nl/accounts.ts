// Dutch decimal chart for a trading B.V. that also sells services (research/dutch.md section 8).
// RGS codes are the ones in the research table (from a vendor's RGS-mapped chart); accounts without one are unverified.
// shortcut: one chart for every legal form; a V.O.F. needs partner capital accounts instead of 0800/0840/1790/9700.
import type { AccountGroup, AccountRole, AccountType } from '../../../shared/types'
import type { AccountSeed } from '../types'

const a = (code: string, nl: string, en: string, type: AccountType, grp: AccountGroup, ref_code?: string, role?: AccountRole): AccountSeed =>
  ({ code, name: { nl, en }, type, grp, ref_code, role })

export const accounts: AccountSeed[] = [
  a('0230', 'Inventaris en inrichting', 'Fixtures and equipment', 'asset', 'fixed_assets', 'BMvaBeiVvp'),
  a('0235', 'Afschrijving inventaris', 'Accumulated depreciation fixtures', 'asset', 'fixed_assets', 'BMvaBeiCae'),
  a('0260', 'Vervoermiddelen', 'Vehicles', 'asset', 'fixed_assets', 'BMvaTevVvp'),
  a('0265', 'Afschrijving vervoermiddelen', 'Accumulated depreciation vehicles', 'asset', 'fixed_assets', 'BMvaTevCae'),
  a('0711', 'Langlopende banklening', 'Long-term bank loan', 'liability', 'long_term_debt', 'BLasSakLvl'),
  a('0800', 'Aandelenkapitaal', 'Share capital', 'equity', 'equity', 'BEivGokGea'),
  a('0840', 'Algemene reserve', 'Retained earnings', 'equity', 'equity', 'BEivOvrAlr', 'retained_earnings'),

  a('1000', 'Kas', 'Cash', 'asset', 'cash', 'BLimKasKas'),
  a('1100', 'Bank', 'Bank current account', 'asset', 'cash', 'BLimBanRba'),
  a('1300', 'Debiteuren', 'Accounts receivable', 'asset', 'receivables', 'BVorDebHad', 'ar'),
  a('1320', 'Nog te factureren', 'Accrued revenue', 'asset', 'receivables', 'BVorOvaNtf'),
  a('1335', 'Vooruitontvangen van klanten', 'Customer prepayments', 'liability', 'other_liabilities', 'BSchVobVob'),
  a('1370', 'Rekening-courant aandeelhouder', 'Shareholder current account', 'asset', 'other_assets', 'BVorOvrRca'),
  a('1390', 'Vooruitbetaalde kosten', 'Prepaid expenses', 'asset', 'other_assets', 'BVorOvaVan'),
  a('1500', 'Af te dragen btw 21%', 'Output VAT 21%', 'liability', 'tax_liabilities', 'BSchBepBtw'),
  a('1510', 'Af te dragen btw 9%', 'Output VAT 9%', 'liability', 'tax_liabilities', 'BSchBepBtw'),
  a('1520', 'Af te dragen btw verlegd en buitenland', 'Self-assessed VAT (reverse charge)', 'liability', 'tax_liabilities', 'BSchBepBtw'),
  a('1530', 'Te vorderen btw (voorbelasting)', 'Input VAT', 'asset', 'receivables', 'BSchBepBtw'),
  a('1590', 'Btw-afdracht', 'VAT settlement', 'liability', 'tax_liabilities', 'BSchBepBtw', 'vat_settlement'),
  a('1600', 'Crediteuren', 'Accounts payable', 'liability', 'payables', 'BSchCreHac', 'ap'),
  a('1650', 'Overige te betalen kosten', 'Accrued expenses', 'liability', 'other_liabilities', 'BSchOpaNtb'),
  a('1700', 'Te betalen netto lonen', 'Net wages payable', 'liability', 'other_liabilities', 'BSchSalNet'),
  a('1710', 'Te betalen loonheffing', 'Payroll tax payable', 'liability', 'tax_liabilities', 'BSchBepLhe'),
  a('1720', 'Te betalen pensioenpremies', 'Pension premiums payable', 'liability', 'other_liabilities', 'BSchOvsStp'),
  a('1750', 'Reservering vakantiegeld', 'Holiday allowance accrual', 'liability', 'other_liabilities', 'BSchSalTvg'),
  a('1790', 'Te betalen vennootschapsbelasting', 'Corporate income tax payable', 'liability', 'tax_liabilities', 'BSchBepVpb'),

  a('2300', 'Kruisposten', 'Cash in transit', 'asset', 'cash', 'BLimKruSto'),
  a('2350', 'Vraagposten', 'Suspense', 'liability', 'other_liabilities', 'BSchTusTov', 'suspense'),

  a('3000', 'Voorraad handelsgoederen', 'Inventory', 'asset', 'inventory', 'BVrdHanVoo', 'inventory'),

  a('4000', 'Brutolonen', 'Gross wages', 'expense', 'personnel', 'WPerLesLon'),
  a('4010', 'Sociale lasten', 'Social security', 'expense', 'personnel', 'WPerSolPsv'),
  a('4015', 'Pensioenlasten', 'Pension cost', 'expense', 'personnel', 'WPerPenPen'),
  a('4100', 'Huur bedrijfspand', 'Rent', 'expense', 'opex', 'WBedHuiBeh'),
  a('4120', 'Gas, water, elektra', 'Utilities', 'expense', 'opex', 'WBedHuiGwe'),
  a('4200', "Leasekosten auto's", 'Vehicle lease', 'expense', 'opex', 'WBedAutOpa'),
  a('4300', 'Uitgaande vrachtkosten', 'Outbound freight', 'expense', 'opex'),
  a('4400', 'Marketing en reclame', 'Marketing and advertising', 'expense', 'opex', 'WBedVkkRea'),
  a('4450', 'Reis- en verblijfkosten', 'Travel', 'expense', 'opex', 'WBedVkkRev'),
  a('4485', 'Afboeking dubieuze debiteuren', 'Bad-debt expense', 'expense', 'opex', 'WBedVkkAdd'),
  a('4510', 'Telefoon en internet', 'Phone and internet', 'expense', 'opex', 'WBedKanTef'),
  a('4530', 'Kantoorartikelen', 'Office supplies', 'expense', 'opex', 'WBedKanKan'),
  a('4535', 'Software en automatisering', 'Software and IT', 'expense', 'opex', 'WBedKanKoa'),
  a('4540', 'Verzekeringen', 'Insurance', 'expense', 'opex', 'WBedAssOva'),
  a('4550', 'Administratie- en accountantskosten', 'Accounting fees', 'expense', 'opex', 'WBedAeaAea'),
  a('4580', 'Bankkosten', 'Bank charges', 'expense', 'opex', 'WBedAdlBan'),
  // the research has one account for payment and rounding differences; a role needs an account of its own
  a('4590', 'Betalingsverschillen', 'Payment differences', 'expense', 'opex', 'WBedAdlBet', 'payment_difference'),
  a('4595', 'Afrondingsverschillen', 'Rounding differences', 'expense', 'opex', undefined, 'rounding'),
  a('4599', 'Overige kosten', 'Other costs', 'expense', 'opex', 'WBedAlkOal', 'expense_default'),
  a('4870', 'Afschrijvingskosten inventaris', 'Depreciation fixtures', 'expense', 'depreciation', 'WAfsAmvBei'),
  a('4880', 'Afschrijvingskosten vervoermiddelen', 'Depreciation vehicles', 'expense', 'depreciation', 'WAfsAmvTev'),

  a('7000', 'Kostprijs verkopen', 'Cost of goods sold', 'expense', 'cogs', 'WKprInhInh', 'cogs'),
  a('7100', 'Uitbesteed werk en inkoop diensten', 'Cost of services', 'expense', 'cogs', 'WKprKuwKuw'),
  a('7200', 'Inkomende vracht en invoerkosten', 'Inbound freight and duties', 'expense', 'cogs'),
  a('7300', 'Voorraadverschillen', 'Inventory adjustments', 'expense', 'cogs', undefined, 'stock_adjustment'),
  a('7310', 'Prijsverschillen inkoop', 'Purchase price variances', 'expense', 'cogs', undefined, 'price_variance'),

  a('8000', 'Omzet goederen binnenland', 'Goods revenue Netherlands', 'revenue', 'revenue', 'WOmzGrpGr1', 'revenue_default'),
  a('8010', 'Omzet goederen EU', 'Goods revenue EU', 'revenue', 'revenue'),
  a('8020', 'Omzet goederen export', 'Goods revenue outside the EU', 'revenue', 'revenue'),
  a('8100', 'Omzet diensten', 'Services revenue', 'revenue', 'revenue'),
  a('8900', 'Verkoopkortingen', 'Sales discounts', 'revenue', 'revenue', 'WOmzKebVek'),

  a('9000', 'Rentebaten', 'Interest income', 'revenue', 'financial', 'WFbeRlmObr'),
  a('9010', 'Rentelasten', 'Interest expense', 'expense', 'financial', 'WFbeOrlRkb'),
  a('9020', 'Koersverschillen', 'Exchange differences', 'expense', 'financial', 'WFbeWisWis', 'fx_result'),
  a('9700', 'Vennootschapsbelasting', 'Corporate income tax', 'expense', 'tax', 'WBelBgrBgr'),
]
