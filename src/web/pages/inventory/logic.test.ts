import { expect, test } from 'vitest'
import type { Item, TaxCode } from '../../../shared/types'
import { blankItem, defaultTaxCode, itemFormOf, itemInput } from './logic'

const code = (id: number, direction: string, rate_bp: number, treatment = 'standard', active = 1) => ({ id, direction, rate_bp, treatment, active }) as TaxCode
const CODES = [code(1, 'sale', 900), code(2, 'sale', 2100), code(3, 'sale', 2500, 'standard', 0), code(4, 'purchase', 2100), code(5, 'purchase', 2100, 'reverse_charge')]

test('a new product starts with the highest ordinary rate of each direction', () => {
  expect(defaultTaxCode(CODES, 'sale')).toBe(2)
  expect(defaultTaxCode(CODES, 'purchase')).toBe(4)
  expect(defaultTaxCode([], 'sale')).toBeNull()
  expect(blankItem(CODES)).toMatchObject({ kind: 'stock', unit: 'pc', sales_tax_code_id: 2, lead_time_days: 7, min_order_qty_milli: 1000 })
})

test('itemInput fills defaults, needs a code and a name, and empties stock accounts of a service', () => {
  const f = { ...blankItem(CODES), sku: ' A-1 ', name_nl: 'Bout', sales_price_cents: 250, cogs_account_id: 7, supplier_id: 9 }
  expect(itemInput(f)).toMatchObject({ sku: 'A-1', name_nl: 'Bout', name_en: 'Bout', sales_price_cents: 250, purchase_price_cents: 0, revenue_account_id: null, cogs_account_id: 7, inventory_account_id: null, supplier_id: 9 })
  expect(itemInput({ ...f, kind: 'service' })).toMatchObject({ cogs_account_id: null, inventory_account_id: null })
  expect(itemInput({ ...f, sku: ' ' })).toBeNull()
  expect(itemInput({ ...f, name_nl: '' })).toBeNull()
  expect(itemInput({ ...f, lead_time_days: 400 })).toBeNull()
  expect(itemInput({ ...f, min_order_qty_milli: 0 })).toBeNull()
})

test('an existing item round-trips through the form', () => {
  const fields = {
    sku: 'A-1', name_nl: 'Bout', name_en: 'Bolt', kind: 'stock', category: 'IJzerwaren', unit: 'box', sales_price_cents: 250, purchase_price_cents: 100,
    sales_tax_code_id: 2, purchase_tax_code_id: 4, revenue_account_id: 80, cogs_account_id: 70, inventory_account_id: 30, supplier_id: null, lead_time_days: 14, min_order_qty_milli: 5000,
  }
  expect(itemInput(itemFormOf({ id: 1, ...fields } as Item))).toEqual(fields)
})
