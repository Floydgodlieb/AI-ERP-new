import { expect, test } from 'vitest'
import { BankReconcileInput } from '../../../shared/types'
import { EMPTY, addSplit, allocated, fromProposal, keyAction, remaining, toAllocations, togglePick, type Draft } from './logic'

const inv = (invoice_id: number, open_cents: number, foreign = false) => ({ invoice_id, open_cents, foreign })

test('ticking invoices divides the bank amount and states what is left', () => {
  let d = togglePick(EMPTY, inv(1, 60000), 100000)
  expect(d.picks).toEqual([{ invoice_id: 1, amount_cents: 60000 }])
  expect(remaining(100000, d)).toBe(40000)
  d = togglePick(d, inv(2, 75000), 100000) // only what is left of the bank line
  expect(d.picks[1]).toEqual({ invoice_id: 2, amount_cents: 40000 })
  expect(remaining(100000, d)).toBe(0)
  d = togglePick(d, inv(3, 5000), 100000) // nothing left: its own open amount, the difference shows as negative
  expect(remaining(100000, d)).toBe(-5000)
  d = togglePick(d, inv(3, 5000), 100000)
  expect(d.picks.map((p) => p.invoice_id)).toEqual([1, 2])
  expect(togglePick(EMPTY, inv(4, 90000, true), -95000).picks[0].amount_cents).toBe(95000) // foreign: the bank money, not the booked value
})

test('money out is divided as a positive amount, and an account row takes the rest', () => {
  const d = addSplit(togglePick(EMPTY, inv(1, 30000), -50000), -50000)
  expect(d.splits).toEqual([{ id: 1, account_id: null, amount_cents: 20000, tax_code_id: null, memo: '' }])
  expect(allocated(d)).toBe(50000)
  expect(addSplit(d, -50000).splits[1]).toMatchObject({ id: 2, amount_cents: null })
})

test('the request body is only built when complete and adding up, and the server schema accepts it', () => {
  const d: Draft = { picks: [{ invoice_id: 7, amount_cents: 30000 }], splits: [{ id: 1, account_id: null, amount_cents: 20000, tax_code_id: null, memo: ' ' }] }
  expect(toAllocations(d, -50000)).toBeNull() // no account chosen
  d.splits[0].account_id = 44
  expect(toAllocations(d, -50001)).toBeNull() // one cent short
  expect(toAllocations(EMPTY, 0)).toBeNull()
  expect(toAllocations({ ...d, picks: [{ invoice_id: 7, amount_cents: null }] }, -20000)).toBeNull()
  const allocations = toAllocations({ ...d, splits: [{ ...d.splits[0], tax_code_id: 3, memo: ' kantoor ' }] }, -50000)
  expect(allocations).toEqual([
    { type: 'invoice', invoice_id: 7, amount_cents: 30000 },
    { type: 'account', account_id: 44, amount_cents: 20000, tax_code_id: 3, memo: 'kantoor' },
  ])
  expect(BankReconcileInput.safeParse({ bank_tx_id: 1, allocations }).success).toBe(true)
  expect(BankReconcileInput.safeParse({ bank_tx_id: 1, allocations: toAllocations(d, -50000) }).success).toBe(true)
})

test('a suggestion pre-fills the dialog with what can still be chosen', () => {
  const payload = { bank_tx_id: 5, allocations: [
    { type: 'invoice', invoice_id: 7, amount_cents: 100 }, { type: 'invoice', invoice_id: 8, amount_cents: 200 },
    { type: 'account', account_id: 44, amount_cents: 300, tax_code_id: 2 }, { type: 'account', account_id: 45, amount_cents: 400 },
  ] }
  expect(fromProposal(payload, [7], [44])).toEqual({
    picks: [{ invoice_id: 7, amount_cents: 100 }],
    splits: [{ id: 1, account_id: 44, amount_cents: 300, tax_code_id: 2, memo: '' }],
  })
  expect(fromProposal(null, [7], [44])).toBe(EMPTY)
  expect(fromProposal({ nonsense: true }, [7], [44])).toBe(EMPTY)
})

test('keys: J/K move, Enter approves a suggestion or opens the dialog, E explains, X rejects', () => {
  const suggested = { status: 'open' as const, proposal_id: 9 }
  const bare = { status: 'open' as const, proposal_id: null }
  const done = { status: 'reconciled' as const, proposal_id: null }
  expect(keyAction({ key: 'j' }, undefined)).toBe('next')
  expect(keyAction({ key: 'K' }, suggested)).toBe('prev')
  expect(keyAction({ key: 'Enter' }, suggested)).toBe('approve')
  expect(keyAction({ key: 'Enter' }, bare)).toBe('explain')
  expect(keyAction({ key: 'Enter' }, done)).toBe('explain')
  expect(keyAction({ key: 'Enter' }, suggested, { onButton: true })).toBeNull() // the button's own Enter
  expect(keyAction({ key: 'Enter' }, undefined)).toBeNull()
  expect(keyAction({ key: 'e' }, bare)).toBe('explain')
  expect(keyAction({ key: 'x' }, suggested)).toBe('reject')
  expect(keyAction({ key: 'x' }, bare)).toBeNull()
  expect(keyAction({ key: 'x' }, done)).toBeNull()
  expect(keyAction({ key: 'j' }, suggested, { typing: true })).toBeNull()
  expect(keyAction({ key: 'k', ctrlKey: true }, suggested)).toBeNull() // Ctrl+K is the command bar
  expect(keyAction({ key: 'a' }, suggested)).toBeNull()
})

test('ux-UX-02: Enter posts a suggestion only when the focus is on that line; elsewhere on the page it does nothing', () => {
  const suggested = { status: 'open' as const, proposal_id: 9 }
  expect(keyAction({ key: 'Enter' }, suggested, { elsewhere: true })).toBeNull()
  expect(keyAction({ key: 'Enter' }, { status: 'open', proposal_id: null }, { elsewhere: true })).toBe('explain') // opening the dialog commits nothing
  expect(keyAction({ key: 'j' }, suggested, { elsewhere: true })).toBe('next')
})
