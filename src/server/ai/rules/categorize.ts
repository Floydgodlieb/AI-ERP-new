// Picking a cost account without a model: what this counterparty was booked on before, then keywords.
// No account number is named here: every cost type finds its account in the company's own chart by name or hint.
import type { AccountOption, CategorizeInput, Suggestion } from '../categorize'

/** The account this counterparty was booked on most. 'sure' from three bookings that make up at least 80% of its history. */
export function byHistory({ history = [], accounts, counterparty }: CategorizeInput): Suggestion | null {
  const total = history.reduce((sum, h) => sum + h.count, 0)
  const top = history.filter((h) => h.count > 0 && accounts.some((a) => a.code === h.code)).sort((a, b) => b.count - a.count)[0]
  if (!top) return null
  const account = accounts.find((a) => a.code === top.code)!
  const who = counterparty?.trim()
  return {
    code: top.code,
    certainty: top.count >= 3 && top.count * 5 >= total * 4 ? 'sure' : 'check',
    reason: {
      nl: `${top.count} van de ${total} eerdere boekingen van ${who || 'dit contact'} staan op ${account.code} ${account.name_nl}`,
      en: `${top.count} of ${total} earlier bookings for ${who || 'this counterparty'} are on ${account.code} ${account.name_en}`,
    },
    engine: 'rules',
  }
}

// Per cost type: how its account is recognised in a chart (names and hint), and the words that give a transaction away.
// A word matches whole; "*" lets it be part of a longer word (Dutch compounds). The lists double as hints for the model.
const COST_TYPES: [account: RegExp, words: string][] = [
  [/bankkosten|bank (?:charges|fees|costs)/i, 'bankkosten, kosten zakelijk, betaalpakket, transactiekosten, kosten betalingsverkeer, bank charges, bank fee*, account fee*, mollie, sumup, adyen'],
  [/brandstof|fuel|\bauto(?:'s|kosten)?\b|vehicle|voertuig/i, 'tankstation, shell, bp, esso, texaco, totalenergies, tango, tinq, tamoil, tanken, getankt, benzine, diesel, brandstof*, fuel, petrol, parkeren, parkeer*, parking, q-park, garage, apk, wegenbelasting, leaseplan, athlon, autolease'],
  [/telefoon|telefonie|telecom|phone|internet/i, 'kpn, vodafone, ziggo, odido, t-mobile, tele2, simyo, telefoon*, telefonie, internet, telecom, mobile plan'],
  [/\breis|travel|verblijf/i, 'ns, ov-chipkaart, trein*, train, hotel, booking.com, klm, transavia, easyjet, ryanair, taxi, uber, vliegticket, flight, reiskosten'],
  [/software|automatisering|\bict\b|\bit\b|subscription|abonnement/i, 'microsoft, google workspace, adobe, dropbox, slack, notion, zoom, atlassian, github, openai, software*, *licentie*, license, hosting, domeinnaam, transip, saas, abonnement, subscription'],
  [/\bhuur\b|\brent\b|huisvesting|premises/i, 'huur, kantoorhuur, huurpenning, bedrijfsruimte, rent, verhuurder, landlord'],
  [/\bgas\b|elektr|energie|energy|utilit/i, 'vattenfall, eneco, essent, greenchoice, budget energie, vitens, waternet, evides, dunea, energie*, energy, elektriciteit, electricity, gas en licht'],
  [/verzeker|insurance|assurantie/i, '*verzekering*, insurance, nationale-nederlanden, achmea, interpolis, centraal beheer, aegon, allianz, univé, polis'],
  [/kantoor(?:artikelen|benodigdheden|kosten)|office (?:supplies|costs|expenses)|stationery/i, 'staples, bruna, office centre, viking, kantoorartikelen, kantoorbenodigdheden, toner, cartridge, printerpapier, enveloppen, stationery, office supplies'],
  [/marketing|reclame|advert/i, 'google ads, facebook, linkedin, instagram, advertentie*, advertising, reclame*, drukwerk, flyers, vistaprint, mailchimp, marketing'],
  [/verpakking|packaging|emballage/i, '*verpakking*, karton, rajapack, packaging, verzenddozen, noppenfolie'],
  [/vracht|freight|transport|verzend|shipping|porti|postage/i, 'postnl, dhl, dpd, ups, gls, fedex, sendcloud, myparcel, verzendkosten, *vracht*, transport*, shipping, freight, koerier, courier'],
  [/\bloon\b|lonen|salaris|wages|salar/i, '*salaris*, loon, lonen, nettoloon, loonbetaling, salary, payroll, wages'],
  [/accountant|accounting|boekhoud|administratiekosten/i, 'accountant*, accountancy, boekhouder, boekhouding, administratiekantoor, jaarrekening, bookkeeper, bookkeeping, accounting'],
]

const label = (a: AccountOption) => `${a.name_nl} ${a.name_en} ${a.hint ?? ''}`
// a depreciation account shares words with the cost it depreciates ("vehicles") but is never where a payment goes
const costTypeOf = (a: AccountOption) => (/afschrijv|depreciat/i.test(label(a)) ? [] : COST_TYPES.filter(([account]) => account.test(label(a))))

/** The first term of a comma-separated list that occurs in the text. */
function termIn(text: string, terms: string): string | undefined {
  return terms.split(',').map((t) => t.trim()).find((t) => {
    const word = t.replace(/\*/g, '')
    const edge = (open: boolean, look: string) => (open ? '' : `(?${look}[\\p{L}\\d])`)
    return word.length > 1 && new RegExp(edge(t.startsWith('*'), '<!') + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + edge(t.endsWith('*'), '!'), 'iu').test(text)
  })?.replace(/\*/g, '')
}

/** Keywords for an account: its own hint, else the words of the cost type its name stands for. Also what the model is shown. */
export const hintFor = (a: AccountOption): string => a.hint ?? costTypeOf(a)[0]?.[1].replace(/\*/g, '') ?? ''

/** A word from an account's own hint, else a word of a cost type the chart has an account for. Always 'check'. */
export function byKeyword({ description, counterparty, accounts }: CategorizeInput): Suggestion | null {
  const text = `${counterparty ?? ''} ${description}`
  const hit = (a: AccountOption, word: string): Suggestion => ({
    code: a.code,
    certainty: 'check',
    reason: { nl: `"${word}" hoort meestal bij ${a.code} ${a.name_nl}`, en: `"${word}" usually belongs to ${a.code} ${a.name_en}` },
    engine: 'rules',
  })
  for (const a of accounts) {
    const word = a.hint && termIn(text, a.hint)
    if (word) return hit(a, word)
  }
  for (const type of COST_TYPES) {
    const word = termIn(text, type[1])
    const a = word && accounts.find((o) => costTypeOf(o).includes(type))
    if (a) return hit(a, word)
  }
  return null
}
