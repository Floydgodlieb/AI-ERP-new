import { beforeEach, expect, test } from 'vitest'
import type { Intent } from '../../../server/ai/intent'
import { engineModel, forgetRecent, mergePicks, recentCommands, remember, understoodParts } from './ask'

beforeEach(forgetRecent)

test('recent commands: newest first, no doubles, at most eight, blanks ignored', () => {
  remember('omzet deze maand')
  remember('  ')
  remember('factuur voor Jansen')
  remember('Omzet deze maand ')
  expect(recentCommands()).toEqual(['Omzet deze maand', 'factuur voor Jansen'])
  for (let i = 0; i < 10; i++) remember(`vraag ${i}`)
  expect(recentCommands()).toHaveLength(8)
  expect(recentCommands()[0]).toBe('vraag 9')
})

test('a second answer keeps the first: the customer stays when a product is picked', () => {
  expect(mergePicks(undefined, { contact_id: 4 })).toEqual({ contact_id: 4 })
  expect(mergePicks({ contact_id: 4, items: { 0: 7 } }, { items: { 1: 9 } })).toEqual({ contact_id: 4, items: { 0: 7, 1: 9 } })
  expect(mergePicks({ contact_id: 4 }, { new_contact: true })).toEqual({ contact_id: 4, new_contact: true })
})

test('the engine and the intent read back in words', () => {
  expect(engineModel('rules')).toBeNull()
  expect(engineModel('ollama:llama3.1')).toBe('llama3.1')
  const fmt = { money: (c: number) => `€${c / 100}`, qty: (m: number) => String(m / 1000) }
  const intent = { contact_name: 'Jansen', invoice_number: null, sku: 'ADV', amount_cents: null, lines: [{ description: 'advies', qty_milli: 2000, unit_price_cents: 8000 }] } as unknown as Intent
  expect(understoodParts(intent, fmt)).toEqual(['Jansen', '2 × advies à €80'])
  expect(understoodParts({ ...intent, lines: [], amount_cents: 1250 }, fmt)).toEqual(['Jansen', 'ADV', '€12.5'])
  expect(understoodParts({ ...intent, lines: [], amount_cents: 0 }, fmt)).toEqual(['Jansen', 'ADV']) // 0 is the model's "no amount"
})
