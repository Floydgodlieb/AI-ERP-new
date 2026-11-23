import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement as h } from 'react'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import { LanguageProvider } from '../../lib/i18n'
import CommandBar, { searchCommands, staticCommands } from '.'
import { forgetRecent, remember } from './ask'

const titles = (query: string, lang: 'nl' | 'en' = 'nl') => searchCommands(staticCommands(lang), query).map((r) => r.title)

test('an empty query lists the two actions and every page', () => {
  const all = staticCommands('nl')
  expect(all.map((r) => r.to)).toEqual(['/sales/new', '/purchases/new', '/', '/inbox', '/sales', '/purchases', '/inventory', '/bank', '/forecast', '/books', '/tax', '/contacts', '/settings'])
  expect(searchCommands(all, '   ')).toBe(all)
  expect(new Set(all.map((r) => r.id)).size).toBe(all.length)
})

test('search ranks title matches first and finds words owners use, in both languages', () => {
  expect(titles('fact')).toEqual(['Facturen', 'Nieuwe factuur', 'Nieuwe inkoopfactuur', 'Inkoop'])
  expect(titles('nieuwe factuur')).toEqual(['Nieuwe factuur', 'Nieuwe inkoopfactuur'])
  expect(titles('NIEUWE inkoop')).toEqual(['Nieuwe inkoopfactuur'])
  expect(titles('btw')).toEqual(['Btw-aangifte'])
  expect(titles('invoice')).toEqual(['Nieuwe factuur', 'Nieuwe inkoopfactuur', 'Facturen']) // English word, Dutch screen
  expect(titles('klanten')).toEqual(['Facturen', 'Contacten'])
  expect(titles('grootboek')).toEqual(['Boekhouding'])
  expect(titles('factúúr')).toEqual(['Nieuwe factuur', 'Nieuwe inkoopfactuur']) // accents do not matter
  expect(titles('vat', 'en')).toEqual(['VAT return'])
  expect(titles('new', 'en')).toEqual(['New invoice', 'New purchase invoice'])
  expect(titles('xyz')).toEqual([])
})

test('the open palette renders the input, the first row highlighted and the keyboard hint', () => {
  vi.stubGlobal('localStorage', { getItem: () => 'nl', setItem: () => {} })
  const render = (open: boolean) => renderToString(h(QueryClientProvider, { client: new QueryClient() }, h(LanguageProvider, null, h(MemoryRouter, null, h(CommandBar, { open, onClose: () => {} })))))
  const html = render(true)
  const closed = render(false)
  remember('omzet deze maand')
  const withRecent = render(true)
  forgetRecent()
  vi.unstubAllGlobals()
  // what was asked this session is offered first, above the screens
  expect(withRecent.match(/role="option"/g)).toHaveLength(14)
  expect(withRecent.indexOf('omzet deze maand')).toBeLessThan(withRecent.indexOf('Nieuwe factuur'))
  expect(withRecent).toContain('Eerder gevraagd')
  for (const text of ['role="combobox"', 'Zoek een scherm, of vraag of doe iets…', 'role="listbox"', 'Nieuwe factuur', 'Nieuwe inkoopfactuur', 'Btw-aangifte', 'Ga naar', 'Actie', 'Enter openen of vragen']) expect(html).toContain(text)
  expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
  expect(html.match(/role="option"/g)).toHaveLength(13)
  expect(closed).not.toContain('combobox')
})
