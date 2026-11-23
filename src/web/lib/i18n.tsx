import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { L10n } from '../../shared/types'
import bank from '../i18n/bank'
import books from '../i18n/books'
import command from '../i18n/command'
import common from '../i18n/common'
import contacts from '../i18n/contacts'
import forecast from '../i18n/forecast'
import inbox from '../i18n/inbox'
import inventory from '../i18n/inventory'
import overview from '../i18n/overview'
import purchases from '../i18n/purchases'
import sales from '../i18n/sales'
import settings from '../i18n/settings'
import tax from '../i18n/tax'

export type Lang = 'nl' | 'en'
/** Shape of every file in src/web/i18n: the same keys in both languages. */
export type Dict = Record<Lang, Record<string, string>>
export type Vars = Record<string, string | number>

const areas: Record<string, Dict> = { common, overview, inbox, sales, purchases, inventory, bank, forecast, books, tax, contacts, settings, command }
const merged = (lang: Lang): Record<string, string> =>
  Object.fromEntries(Object.entries(areas).flatMap(([area, d]) => Object.entries(d[lang]).map(([k, v]) => [`${area}.${k}`, v])))
const DICT: Record<Lang, Record<string, string>> = { nl: merged('nl'), en: merged('en') }

/** Look up '<area>.<key>' and fill {placeholders}; with n = 1 a '<key>.one' wins. Falls back to Dutch, then to the key itself. */
export function translate(lang: Lang, key: string, vars?: Vars): string {
  const s = (vars?.n === 1 ? DICT[lang][`${key}.one`] : undefined) ?? DICT[lang][key] ?? DICT.nl[key] ?? key
  return vars ? s.replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m)) : s
}

export interface I18n {
  lang: Lang
  setLang: (lang: Lang) => void
  /** UI text from the dictionaries: t('sales.title'), t('common.ai.local', { model }). */
  t: (key: string, vars?: Vars) => string
  /** Server text ({ nl, en }) in the current language; '' for null. */
  tl: (text: L10n | null | undefined) => string
}

const make = (lang: Lang, setLang: (lang: Lang) => void): I18n => ({
  lang,
  setLang,
  t: (key, vars) => translate(lang, key, vars),
  tl: (text) => text?.[lang] ?? '',
})

const I18nContext = createContext<I18n>(make('nl', () => {}))
const STORAGE_KEY = 'helder.lang'

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'nl'))
  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, lang)
    document.documentElement.lang = lang
  }, [lang])
  const value = useMemo(() => make(lang, setLang), [lang])
  return <I18nContext value={value}>{children}</I18nContext>
}

export const useI18n = (): I18n => useContext(I18nContext)
