import { FilePlus, type LucideIcon } from 'lucide-react'
import { NAV } from '../../components/layout/AppShell'
import { translate, type Lang } from '../../lib/i18n'

/** One row in the palette: it opens a route (`to`) or sends a sentence to "ask or do" (`ask`). */
export interface CommandResult {
  id: string
  title: string
  /** Shown on the right: what choosing it does ("Ga naar", "Actie"). */
  hint: string
  icon: LucideIcon
  /** Route to open when chosen. */
  to?: string
  /** Sentence to send to POST /ai/command when chosen. */
  ask?: string
  /** Extra words that find it: the title in the other language and the words owners use for it. */
  keywords: string
}

const ACTIONS = [
  { to: '/sales/new', key: 'command.newInvoice' },
  { to: '/purchases/new', key: 'command.newBill' },
]

// Owners search in their own words (research/pains.md section 4), in either language.
const SYNONYMS: Record<string, string> = {
  '/': 'home start dashboard vandaag today',
  '/inbox': 'voorstellen documenten goedkeuren proposals documents approve',
  '/sales': 'verkoopfacturen klanten nog te ontvangen debiteuren herinneringen receivables',
  '/purchases': 'inkoopfacturen bonnetjes bestellingen bijbestellen nog te betalen crediteuren bills orders payables',
  '/inventory': 'producten diensten artikelen products items',
  '/bank': 'bij- en afschrijvingen transacties koppelen betalingen payments transactions',
  '/forecast': 'cashflow liquiditeit scenario runway',
  '/books': 'grootboek boekingen saldibalans balans winst en verlies ledger journal trial balance profit loss',
  '/tax': 'btw vat aangifte',
  '/contacts': 'klanten leveranciers relaties customers suppliers',
  '/settings': 'bedrijf taal ai autopilot company language',
}

/** Everything the palette can do without the server: the two "new" actions, then every page of the shell's menu. */
export function staticCommands(lang: Lang): CommandResult[] {
  const other = lang === 'nl' ? 'en' : 'nl'
  const make = (to: string, key: string, hint: string, icon: LucideIcon, extra = ''): CommandResult => ({
    id: to,
    title: translate(lang, key),
    hint: translate(lang, hint),
    icon,
    to,
    keywords: `${translate(other, key)} ${extra}`,
  })
  return [
    ...ACTIONS.map((a) => make(a.to, a.key, 'command.group.actions', FilePlus)),
    ...NAV.map((n) => make(n.to, `common.nav.${n.key}`, 'command.group.pages', n.icon, SYNONYMS[n.to])),
  ]
}

// "één" finds "een": compare without accents and case
const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * The results that contain every word of the query in their title or keywords.
 * Order: title starts with the query, then title contains it, then keyword matches; ties keep their order.
 * An empty query returns everything.
 */
export function searchCommands(all: CommandResult[], query: string): CommandResult[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (words.length === 0) return all
  const rank = (r: CommandResult): number => {
    const title = fold(r.title)
    const text = `${title} ${fold(r.keywords)}`
    if (!words.every((w) => text.includes(w))) return -1
    return title.startsWith(words[0]) ? 0 : words.every((w) => title.includes(w)) ? 1 : 2
  }
  return all
    .map((result) => ({ result, rank: rank(result) }))
    .filter((x) => x.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.result)
}
