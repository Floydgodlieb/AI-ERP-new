import { describe, expect, it } from 'vitest'
import type { Item, TaxCode } from '../../../shared/types'
import { blankDoc, blankLine, docGap, filterOf, formOf, issuePlace, lineGap, listQuery, matchOptions, moveActive, pickItem, statusOf, taxFor, toInput, withDefaults } from './model'

const code = (id: number, treatment: TaxCode['treatment'], rate_bp: number) => ({ id, treatment, rate_bp }) as TaxCode
const D = { kind: 'sale' as const, tax_code_goods_id: 1, tax_code_services_id: 1, tax_codes: [code(1, 'standard', 2100), code(2, 'standard', 900), code(3, 'reverse_charge', 0)], issue_date: '2026-11-16', account_id: 80, accounts: [{ id: 80 }, { id: 81 }] as never }
const bread = { id: 7, kind: 'stock', sales_tax_code_id: 2, purchase_tax_code_id: null, name_nl: 'Brood', name_en: 'Bread', unit: 'pc', sales_price_cents: 250, purchase_price_cents: 100 } as Item

describe('list', () => {
  it('reads the filter from the links other screens use', () => {
    expect(filterOf(new URLSearchParams('filter=overdue'))).toBe('overdue')
    expect(filterOf(new URLSearchParams('tab=bills&status=draft'))).toBe('draft')
    expect(filterOf(new URLSearchParams('filter=nonsense'))).toBe('all')
  })
  it('bounds "all" to three months unless the user searches', () => {
    const s = { filter: 'all' as const, text: '', from: null, to: null, contact_id: null }
    expect(listQuery('sale', s, '2026-11-16')).toMatchObject({ kind: 'sale', from: '2026-08-16' })
    expect(listQuery('sale', { ...s, text: ' 2026-0012 ' }, '2026-11-16')).toMatchObject({ text: '2026-0012', from: null })
    expect(listQuery('purchase', { ...s, filter: 'overdue' }, '2026-11-16')).toMatchObject({ overdue: true, from: null })
    expect(listQuery('sale', { ...s, filter: 'paid', from: '2026-01-01' }, '2026-11-16')).toMatchObject({ status: 'posted', from: '2026-01-01' })
  })
  it('derives the status', () => {
    expect(statusOf({ status: 'draft', open_fc: 0, overdue: false })).toBe('draft')
    expect(statusOf({ status: 'posted', open_fc: 0, overdue: false })).toBe('paid')
    expect(statusOf({ status: 'posted', open_fc: 100, overdue: true })).toBe('overdue')
    expect(statusOf({ status: 'posted', open_fc: -100, overdue: false })).toBe('open')
  })
})

describe('pick-list', () => {
  const options = [{ id: 1, label: 'Bakkerij Jansen', hint: 'Utrecht' }, { id: 2, label: 'De Vries B.V.' }, { id: 3, label: 'Jansen Installatie' }]
  it('matches every word in label or hint', () => {
    expect(matchOptions(options, 'jansen').map((o) => o.id)).toEqual([1, 3])
    expect(matchOptions(options, 'jan utr').map((o) => o.id)).toEqual([1])
    expect(matchOptions(options, '', 2)).toHaveLength(2)
  })
  it('wraps the highlight', () => {
    expect(moveActive('ArrowDown', 2, 3)).toBe(0)
    expect(moveActive('ArrowUp', 0, 3)).toBe(2)
    expect(moveActive('ArrowDown', 0, 0)).toBe(0)
    expect(moveActive('a', 0, 3)).toBeNull()
  })
})

describe('editor', () => {
  it('names what is missing', () => {
    const f = blankDoc()
    expect(docGap(f)).toBe('contact')
    f.contact_id = 3
    expect(docGap(f)).toBe('date')
    f.issue_date = '2026-11-16'
    expect(docGap(f)).toBe('lines')
    f.lines[0].description = 'Advies'
    expect(docGap(f)).toBe('line')
    expect(lineGap(f.lines[0])).toBe('price')
    expect(lineGap({ ...f.lines[0], unit_price_fc: 100, qty_milli: 0 })).toBe('qty')
    expect(lineGap({ ...f.lines[0], unit_price_fc: 100 })).toBe('tax')
    expect(toInput('sale', f)).toBeNull()
  })

  it('sends complete lines and skips untouched ones', () => {
    const f = withDefaults({ ...blankDoc(3), lines: [{ ...blankLine(), description: ' Advies ', unit_price_fc: 9500, qty_milli: 2500, discount_bp: 1000 }, blankLine()] }, D, [], false)
    const out = toInput('sale', f)!
    expect(out.keys).toEqual([f.lines[0].key])
    expect(out.input).toMatchObject({ kind: 'sale', contact_id: 3, issue_date: '2026-11-16', due_date: null, currency: null, external_ref: null })
    expect(out.input.lines).toEqual([{ item_id: null, description: 'Advies', qty_milli: 2500, unit_price_fc: 9500, discount_bp: 1000, tax_code_id: 1, account_id: 80 }])
  })

  it('keeps the product rate at home and the contact situation abroad', () => {
    expect(taxFor(D, bread)).toBe(2)
    expect(taxFor(D, null)).toBe(1)
    expect(taxFor({ ...D, tax_code_goods_id: 3 }, bread)).toBe(3)
    expect(taxFor({ ...D, kind: 'purchase' }, bread)).toBe(1) // no purchase code on the product
  })

  it('fills a line from a product; a foreign-currency document keeps its price', () => {
    const l = pickItem(blankLine(), bread, D, 'nl', true)
    expect(l).toMatchObject({ item_id: 7, description: 'Brood', unit: 'pc', unit_price_fc: 250, tax_code_id: 2, account_id: null })
    expect(pickItem(blankLine(), bread, D, 'en', false)).toMatchObject({ description: 'Bread', unit_price_fc: null })
    expect(pickItem(blankLine(), bread, { ...D, kind: 'purchase' }, 'nl', true).unit_price_fc).toBe(100)
  })

  it('re-suggests the situation only when the contact changed', () => {
    const f = { ...blankDoc(3), lines: [{ ...blankLine(), tax_code_id: 2, account_id: 999 }, { ...blankLine(), item_id: 7, account_id: 81 }] }
    const eu = { ...D, tax_code_goods_id: 3, tax_code_services_id: 3 }
    expect(withDefaults(f, eu, [bread], false).lines.map((l) => [l.tax_code_id, l.account_id])).toEqual([[2, 80], [3, null]])
    expect(withDefaults(f, eu, [bread], true).lines.map((l) => l.tax_code_id)).toEqual([3, 3])
  })

  it('round-trips a stored draft', () => {
    const f = formOf({
      invoice: { contact_id: 3, issue_date: '2026-11-01', due_date: '2026-12-01', currency: 'USD', fx_rate_micro: 920000, external_ref: null, notes: 'x', document_id: 5, po_id: null },
      lines: [{ item_id: 7, description: 'Brood', qty_milli: 1000, unit_price_fc: 250, discount_bp: 0, tax_code_id: 2, account_id: 80, unit: 'pc' }],
    })
    const { input } = toInput('purchase', f)!
    expect(input).toMatchObject({ due_date: '2026-12-01', currency: 'USD', fx_rate_micro: 920000, notes: 'x', document_id: 5 })
    expect(input.lines[0].account_id).toBeNull() // a product line books on the product's account
  })

  it('places issues', () => {
    expect(issuePlace('CUSTOMER_VAT_ID_REQUIRED')).toBe('contact')
    expect(issuePlace('EU_CUSTOMER_DOMESTIC_RATE')).toBe('contact')
    expect(issuePlace('SELLER_INCOMPLETE')).toBe('document')
  })
})
