import { expect, test } from 'vitest'
import type { ProposalView } from '../../../server/routes/ai'
import type { InvoiceProposalPayload } from '../../../shared/types'
import { engineName } from '../../lib/engine'
import { translate } from '../../lib/i18n'
import { afterDecision, canApprove, groupByKind, keyAction, neighbour, patchLine, previewInput, reasonChips, setContact } from './logic'

const p = (over: Partial<ProposalView>) => ({ id: 1, kind: 'bill', status: 'pending', certainty: 'sure', evidence: [], display: { type: 'contact' }, ...over }) as ProposalView
const key = (k: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) => ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...mods })

test('the queue is grouped by kind in a fixed order and empty groups are left out', () => {
  const groups = groupByKind([p({ id: 1, kind: 'reminder' }), p({ id: 2, kind: 'bill' }), p({ id: 3, kind: 'bank_match' }), p({ id: 4, kind: 'bill' })])
  expect(groups.map((g) => [g.kind, g.rows.map((r) => r.id)])).toEqual([['bill', [2, 4]], ['bank_match', [3]], ['reminder', [1]]])
})

test('reason chips: failed checks first, then warnings, never what passed', () => {
  const e = (kind: string, nl: string) => ({ kind, text: { nl, en: nl } }) as ProposalView['evidence'][number]
  expect(reasonChips([e('check_ok', 'a'), e('warning', 'b'), e('info', 'c'), e('check_failed', 'd')]).map((x) => x.text.nl)).toEqual(['d', 'b'])
})

test('approval is offered only for a pending proposal the server could resolve', () => {
  expect(canApprove(p({}))).toBe(true)
  expect(canApprove(p({ status: 'approved' }))).toBe(false)
  expect(canApprove(p({ display: null }))).toBe(false)
  expect(canApprove(p({ display: { type: 'invoice', problem: { nl: 'x', en: 'x' } } as ProposalView['display'] }))).toBe(false)
})

test('keys: J/K move, Enter approves, E edits, X rejects, Shift+A approves all certain', () => {
  expect(['j', 'K', 'Enter', 'e', 'x'].map((k) => keyAction(key(k), { tagName: 'BODY' }))).toEqual(['next', 'prev', 'approve', 'edit', 'reject'])
  expect(keyAction(key('A', { shiftKey: true }), null)).toBe('approveAll')
  expect(keyAction(key('a'), null)).toBeNull()
  expect(keyAction(key('J', { shiftKey: true }), null)).toBeNull()
})

test('keys do nothing while typing, with a browser modifier, or on a control that owns Enter', () => {
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) expect(keyAction(key('x'), { tagName })).toBeNull()
  expect(keyAction(key('x'), { tagName: 'DIV', isContentEditable: true })).toBeNull()
  expect(keyAction(key('A', { shiftKey: true }), { tagName: 'INPUT' })).toBeNull()
  for (const mod of ['ctrlKey', 'metaKey', 'altKey']) expect(keyAction(key('k', { [mod]: true }), null)).toBeNull()
  expect(keyAction(key('Enter'), { tagName: 'BUTTON', dataset: {} })).toBeNull()
  expect(keyAction(key('Enter'), { tagName: 'A' })).toBeNull()
  expect(keyAction(key('Enter'), { tagName: 'BUTTON', dataset: { queue: '' } })).toBe('approve') // a queue row
  expect(keyAction(key('x'), { tagName: 'BUTTON', dataset: {} })).toBe('reject')
})

test('J/K stay on the ends; a decided proposal hands the selection to its neighbour', () => {
  expect(neighbour([], null, 1)).toBeNull()
  expect(neighbour([5, 6, 7], null, 1)).toBe(5)
  expect(neighbour([5, 6, 7], 6, 1)).toBe(7)
  expect(neighbour([5, 6, 7], 7, 1)).toBe(7)
  expect(neighbour([5, 6, 7], 5, -1)).toBe(5)
  expect(neighbour([5, 6, 7], 99, -1)).toBe(5)
  expect(afterDecision([5, 6, 7], 6)).toBe(7)
  expect(afterDecision([5, 6, 7], 7)).toBe(6)
  expect(afterDecision([5], 5)).toBeNull()
})

test('edits: a product drops the account, a chosen contact drops the new one, the preview waits for a contact', () => {
  const line = { description: 'Papier', qty_milli: 1000, unit_price_fc: 500, tax_code_id: 1, account_id: 40, item_id: null }
  const original = { invoice: { kind: 'purchase', contact_id: null, lines: [line, line] }, new_contact: { name: 'Nieuw BV' } } as unknown as InvoiceProposalPayload
  const withItem = patchLine(original, 1, { item_id: 9 })
  expect(withItem.invoice.lines[1]).toMatchObject({ item_id: 9, account_id: null })
  expect(withItem.invoice.lines[0]).toBe(original.invoice.lines[0])
  expect(patchLine(original, 0, { qty_milli: 2000 }).invoice.lines[0]).toMatchObject({ qty_milli: 2000, account_id: 40 })

  expect(previewInput(original)).toBeNull()
  const chosen = setContact(original, original, 3)
  expect(chosen.new_contact).toBeNull()
  expect(previewInput(chosen)?.contact_id).toBe(3)
  expect(setContact(chosen, original, null)).toMatchObject({ invoice: { contact_id: null }, new_contact: { name: 'Nieuw BV' } })
})

test('who prepared a proposal is named in owner words, never by the engine id', () => {
  const nl = (key: string, vars?: Record<string, string | number>) => translate('nl', key, vars)
  expect(engineName('rules', nl)).toBe('vaste regels')
  expect(engineName('autopilot', nl)).toBe('automatisch')
  expect(engineName('ollama:llama3.1:latest', nl)).toBe('lokale AI: llama3.1:latest')
})

test('ux-UX-02: Enter approves only a proposal the owner chose, or the queue row that has the focus', () => {
  expect(keyAction(key('Enter'), { tagName: 'BODY' }, false)).toBeNull() // nothing chosen: the first proposal is only shown
  expect(keyAction(key('Enter'), { tagName: 'BUTTON', dataset: { queue: '' } }, false)).toBe('approve')
  expect(keyAction(key('Enter'), { tagName: 'BODY' }, true)).toBe('approve')
  expect(keyAction(key('j'), { tagName: 'BODY' }, false)).toBe('next')
})
