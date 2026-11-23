// Bank statement files -> rows for core/bank importBankTransactions. Pure: no database, no clock.
//
// NOT VERIFIED AGAINST REAL EXPORTS. The CAMT.053 element paths and the ING and Rabobank CSV column layouts below
// are written from memory of the published format descriptions, and the fixtures next to this file are hand-made
// from the same memory. Check each layout against a real export of that bank before relying on it.
// ABN AMRO's own TXT/CSV layout is left out for that reason; ABN AMRO customers can export CAMT.053.
//
// The file is untrusted input: size-capped, read as data only, and XML with a DOCTYPE is refused (no entity expansion).
import { XMLParser } from 'fast-xml-parser'
import { isISODate, type ISODate } from '../../shared/dates'
import { DomainError, type L10n } from '../../shared/errors'
import { parseAmount } from '../../shared/money'
import { isValidIban, normalizeIban } from '../../shared/validators'

export const MAX_BANK_FILE_BYTES = 5 * 1024 * 1024
export type BankFileFormat = 'camt053' | 'ing_csv' | 'rabobank_csv'

/** A BankTxInput without its bank account: the caller decides which account the file belongs to. */
export interface BankFileRow {
  date: ISODate
  amount_cents: number // + money in, - money out
  counterparty_name: string | null
  counterparty_iban: string | null
  description: string
  external_id: string | null // the bank's own reference; null = the core recognises the line by its content
}
export interface ParsedBankFile {
  format: BankFileFormat
  iban: string | null // the account the file is about, when the file names it with a valid IBAN
  currency: string | null // the currency of the amounts, when the file states it
  rows: BankFileRow[]
  warnings: L10n[]
}

const SUPPORTED = 'CAMT.053 (XML), ING (CSV), Rabobank (CSV)'
const fail = (code: string, nl: string, en: string, details?: unknown) => new DomainError(code, { nl, en }, 422, details)
const FIELD = {
  date: { nl: 'datum', en: 'date' },
  amount: { nl: 'bedrag', en: 'amount' },
  direction: { nl: 'af of bij', en: 'debit or credit' },
  columns: { nl: 'aantal kolommen', en: 'number of columns' },
}
const invalid = (row: L10n, field: keyof typeof FIELD) =>
  fail('BANK_FILE_INVALID', `${row.nl} van het bestand is niet leesbaar (${FIELD[field].nl}). Er is niets geïmporteerd.`,
    `${row.en} of the file cannot be read (${FIELD[field].en}). Nothing was imported.`, { field })
const severalAccounts = () =>
  // shortcut: one account per file, split the rows per account when people export all their accounts at once
  fail('BANK_FILE_MULTIPLE_ACCOUNTS', 'Dit bestand bevat meer dan één rekening. Exporteer bij je bank één rekening per bestand.',
    'This file holds more than one account. Export one account per file at your bank.')
/** Bank accounts are kept in one currency: an amount in another one cannot be imported as if it were that currency. */
export const currencyError = (found: string, expected: string) =>
  fail('BANK_FILE_CURRENCY', `Dit bestand bevat bedragen in ${found}, maar de rekening is in ${expected}. Alleen bedragen in ${expected} kunnen worden geïmporteerd.`,
    `This file holds amounts in ${found}, but the account is in ${expected}. Only amounts in ${expected} can be imported.`, { found, expected })

export const fileTooLarge = (filename?: string) =>
  fail('BANK_FILE_TOO_LARGE', 'Dit bestand is groter dan 5 MB. Exporteer een kortere periode.', 'This file is larger than 5 MB. Export a shorter period.', { filename })

/** UTF-8, else Windows-1252: what Dutch banks write when it is not UTF-8. */
function decode(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

// ------------------------------------------------------------------ CAMT.053

type X = any
const xml = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, htmlEntities: true })
const list = (v: X): X[] => (v == null ? [] : Array.isArray(v) ? v : [v])
/** Node at a path of element names; a repeated element resolves to its first occurrence. */
const at = (n: X, path: string): X => path.split('/').reduce((cur, key) => list(cur)[0]?.[key], n)
const leaf = (v: X): string | null => String((v && typeof v === 'object' ? v['#text'] : v) ?? '').trim() || null
const str = (n: X, path: string): string | null => leaf(list(at(n, path))[0])

/** XML decimals are dot-decimal ("12.5", "100.000"): parseAmount would read the last one as a hundred thousand. */
function xmlCents(s: string | null): number | null {
  const m = /^(\d+)(?:\.(\d{0,2})0*)?$/.exec(s ?? '')
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null
}

function camt(text: string): Draft | null {
  // a statement never declares entities; refusing the declaration is what rules out entity expansion
  if (/<!DOCTYPE/i.test(text)) return null
  let stmts: X[]
  try {
    stmts = list(at(xml.parse(text, true), 'Document/BkToCstmrStmt/Stmt'))
  } catch {
    return null
  }
  if (!stmts.length) return null
  const accounts = new Set(stmts.map((s) => str(s, 'Acct/Id/IBAN') ?? str(s, 'Acct/Id/Othr/Id') ?? ''))
  if (accounts.size > 1) throw severalAccounts()

  let currency = str(stmts[0], 'Acct/Ccy')
  const rows: BankFileRow[] = []
  const warnings: L10n[] = []
  const seen = new Map<string, number>()
  let n = 0
  let pending = 0
  let unsplit = 0
  for (const e of stmts.flatMap((s) => list(s.Ntry))) {
    const where = { nl: `Boeking ${++n}`, en: `Entry ${n}` }
    // .001.08 wraps the status code in <Cd>, .001.02 does not
    if ((str(e, 'Sts/Cd') ?? str(e, 'Sts')) !== 'BOOK') {
      pending++
      continue
    }
    const ccy: string | null = at(e, 'Amt')?.['@_Ccy'] ?? null
    currency ??= ccy
    if (ccy && ccy !== currency) throw currencyError(ccy, currency!)
    const amount = xmlCents(str(e, 'Amt'))
    if (amount == null) throw invalid(where, 'amount')
    const ind = str(e, 'CdtDbtInd')
    if (ind !== 'CRDT' && ind !== 'DBIT') throw invalid(where, 'direction')
    const sign = ind === 'CRDT' ? 1 : -1
    const date = (str(e, 'BookgDt/Dt') ?? str(e, 'BookgDt/DtTm') ?? str(e, 'ValDt/Dt') ?? '').slice(0, 10)
    if (!isISODate(date)) throw invalid(where, 'date')

    const entryRef = str(e, 'AcctSvcrRef')
    /** The payer's own reference, usable as the line's identity only together with its day and amount. */
    const endToEnd = (tx: X, cents: number): string | null => {
      const id = str(tx, 'Refs/EndToEndId')
      if (!id || id.toUpperCase() === 'NOTPROVIDED') return null
      // the payer chooses this id and may use it again (a standing order, a second customer): on its own it would make a real payment look like a duplicate
      const key = `${date}/${cents}/${id}`
      const nth = (seen.get(key) ?? 0) + 1
      seen.set(key, nth)
      return nth > 1 ? `${key}#${nth}` : key
    }
    const row = (tx: X, cents: number, ref: string | null): BankFileRow => {
      const side = cents > 0 ? 'Dbtr' : 'Cdtr' // money in comes from the debtor, money out goes to the creditor
      const remittance = [...list(at(tx, 'RmtInf/Ustrd')).map(leaf), ...list(at(tx, 'RmtInf/Strd')).map((s) => str(s, 'CdtrRefInf/Ref'))]
      return {
        date,
        amount_cents: cents,
        counterparty_name: str(tx, `RltdPties/${side}/Pty/Nm`) ?? str(tx, `RltdPties/${side}/Nm`), // .08 / .02
        counterparty_iban: str(tx, `RltdPties/${side}Acct/Id/IBAN`) ?? str(tx, `RltdPties/${side}Acct/Id/Othr/Id`),
        description: remittance.filter(Boolean).join(' ') || str(tx, 'AddtlTxInf') || str(e, 'AddtlNtryInf') || '',
        external_id: ref ?? endToEnd(tx, cents),
      }
    }

    const details = list(e.NtryDtls).flatMap((d) => list(d.TxDtls))
    const parts = details.map((tx) => {
      const path = at(tx, 'Amt') != null ? 'Amt' : 'AmtDtls/TxAmt/Amt' // .08 / .02
      const cents = at(tx, path)?.['@_Ccy'] === ccy ? xmlCents(str(tx, path)) : null
      const txInd = str(tx, 'CdtDbtInd')
      return cents == null ? NaN : (txInd ? (txInd === 'CRDT' ? 1 : -1) : sign) * cents
    })
    if (details.length > 1 && parts.reduce((s, p) => s + p, 0) === sign * amount) {
      // a batch: one line per payment in it, each recognisable by the entry's reference and its place in the batch
      details.forEach((tx, i) => rows.push(row(tx, parts[i], entryRef && `${entryRef}/${i + 1}`)))
    } else {
      if (details.length > 1) unsplit++
      const tx = details.length === 1 ? details[0] : undefined
      rows.push(row(tx, sign * amount, entryRef ?? str(tx, 'Refs/AcctSvcrRef')))
    }
  }
  if (pending)
    warnings.push({ nl: `${pending} nog niet definitieve regel(s) overgeslagen; die komen mee zodra de bank ze heeft geboekt`,
      en: `${pending} line(s) that are not final yet were skipped; they will come along once the bank has booked them` })
  if (unsplit)
    warnings.push({ nl: `${unsplit} verzamelboeking(en) als één regel overgenomen: de losse posten erin tellen niet op tot het totaal`,
      en: `${unsplit} batch(es) taken as one line: the payments in it do not add up to its total` })
  return { format: 'camt053', account: [...accounts][0], currency, rows, warnings }
}

// ------------------------------------------------------------------ CSV

/** Records of a delimited file: ';' or ',' (whichever the header uses), "quoted" fields, "" for a quote, blank lines dropped. */
function csvRecords(text: string): string[][] {
  const head = text.slice(0, text.search(/\r|\n|$/))
  const sep = head.split(';').length > head.split(',').length ? ';' : ','
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  const endRecord = () => {
    record.push(field)
    if (record.some((f) => f.trim())) records.push(record)
    record = []
    field = ''
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch !== '"') field += ch
      else if (text[i + 1] === '"') field += text[i++]
      else quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === sep) {
      record.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      endRecord()
    } else field += ch
  }
  endRecord()
  return records
}

/** yyyymmdd, yyyy-mm-dd or dd-mm-yyyy (also with / or .). */
function csvDate(s: string): ISODate | null {
  const ymd = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s)
  const dmy = /^(\d{2})[-/.](\d{2})[-/.](\d{4})$/.exec(s)
  const iso = ymd ? `${ymd[1]}-${ymd[2]}-${ymd[3]}` : dmy ? `${dmy[3]}-${dmy[2]}-${dmy[1]}` : ''
  return isISODate(iso) ? iso : null
}

function csv(text: string): Draft | null {
  const [head, ...records] = csvRecords(text)
  if (!head) return null
  const header = head.map((h) => h.trim().toLowerCase())
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h))
  // ING: Datum;Naam / Omschrijving;Rekening;Tegenrekening;Code;Af Bij;Bedrag (EUR);Mutatiesoort;Mededelingen[;Saldo na mutatie;Tag]
  //      (older exports: comma-separated, yyyymmdd; the English export has the same columns under English names)
  // Rabobank: IBAN/BBAN,Munt,BIC,Volgnr,Datum,Rentedatum,Bedrag,Saldo na trn,Tegenrekening IBAN/BBAN,Naam tegenpartij,...,
  //      Betalingskenmerk,Omschrijving-1,Omschrijving-2,Omschrijving-3,... (signed amounts, Volgnr = running number per account)
  const ing = col('naam / omschrijving', 'name / description') >= 0
  const c = ing
    ? { format: 'ing_csv' as const, account: col('rekening', 'account'), date: col('datum', 'date'), amount: header.findIndex((h) => /^(bedrag|amount) \(/.test(h)),
        direction: col('af bij', 'debit/credit'), name: col('naam / omschrijving', 'name / description'), iban: col('tegenrekening', 'counterparty'),
        text: [col('mededelingen', 'notifications')], ref: -1, currency: -1 }
    : { format: 'rabobank_csv' as const, account: col('iban/bban'), date: col('datum'), amount: col('bedrag'),
        direction: -1, name: col('naam tegenpartij'), iban: col('tegenrekening iban/bban'),
        text: [col('omschrijving-1'), col('omschrijving-2'), col('omschrijving-3'), col('betalingskenmerk')], ref: col('volgnr'), currency: col('munt') }
  const needed = [c.account, c.date, c.amount, c.name, c.iban, ing ? c.direction : c.ref]
  if (needed.some((i) => i < 0)) return null

  const accounts = new Set<string>()
  const currencies = new Set<string>(ing ? [/\(([a-z]{3})\)/.exec(header[c.amount])?.[1].toUpperCase() ?? ''] : [])
  const rows = records.map((r, i): BankFileRow => {
    const where = { nl: `Regel ${i + 2}`, en: `Row ${i + 2}` }
    // a row with another number of fields has a stray separator or quote in it: every column after it would be the wrong one
    if (r.length !== head.length) throw invalid(where, 'columns')
    const cell = (j: number) => (j < 0 ? '' : r[j].trim())
    const date = csvDate(cell(c.date))
    if (!date) throw invalid(where, 'date')
    let cents = parseAmount(cell(c.amount))
    if (cents == null) throw invalid(where, 'amount')
    if (c.direction >= 0) {
      const dir = cell(c.direction).toLowerCase()
      if (!['af', 'bij', 'debit', 'credit'].includes(dir)) throw invalid(where, 'direction')
      cents = (dir === 'af' || dir === 'debit' ? -1 : 1) * Math.abs(cents)
    }
    accounts.add(cell(c.account))
    if (c.currency >= 0) currencies.add(cell(c.currency).toUpperCase())
    return {
      date, amount_cents: cents, counterparty_name: cell(c.name) || null, counterparty_iban: cell(c.iban) || null,
      description: c.text.map(cell).filter(Boolean).join(' '), external_id: cell(c.ref) || null,
    }
  })
  if (accounts.size > 1) throw severalAccounts()
  currencies.delete('')
  const [currency = null, other] = [...currencies]
  if (other) throw currencyError(other, currency!)
  return { format: c.format, account: [...accounts][0], currency, rows, warnings: [] }
}

// ------------------------------------------------------------------ entry point

interface Draft extends Omit<ParsedBankFile, 'iban'> { account: string | undefined }
const clip = (s: string | null, max: number): string | null => s?.replace(/\s+/g, ' ').trim().slice(0, max) || null

/**
 * Read a bank export. Recognised by content, not by file name: CAMT.053 (.001.02 and .001.08), ING CSV, Rabobank CSV.
 * Lines the bank has not booked yet and lines of zero are left out, each with a warning.
 * Throws BANK_FILE_TOO_LARGE, BANK_FILE_UNSUPPORTED, BANK_FILE_INVALID (one unreadable line refuses the file),
 * BANK_FILE_CURRENCY, BANK_FILE_MULTIPLE_ACCOUNTS (all 422).
 */
export function parseBankFile(filename: string, bytes: Uint8Array): ParsedBankFile {
  if (bytes.length > MAX_BANK_FILE_BYTES) throw fileTooLarge(filename)
  const text = decode(bytes).trim()
  const draft = text.startsWith('<') ? camt(text) : csv(text)
  if (!draft)
    throw fail('BANK_FILE_UNSUPPORTED', `Dit bestand wordt niet herkend. Helder leest: ${SUPPORTED}. Kies bij je bank een export in een van deze formaten.`,
      `This file is not recognised. Helder reads: ${SUPPORTED}. Choose an export in one of these formats at your bank.`, { filename })

  const { account, warnings, ...rest } = draft
  // the core refuses over-long text and a line of zero, and one refused line refuses the file
  const rows = draft.rows.filter((r) => r.amount_cents !== 0).map((r) => ({
    ...r, counterparty_name: clip(r.counterparty_name, 140), counterparty_iban: clip(r.counterparty_iban, 40),
    description: clip(r.description, 500) ?? '', external_id: clip(r.external_id, 120),
  }))
  const zero = draft.rows.length - rows.length
  if (zero) warnings.push({ nl: `${zero} regel(s) met een bedrag van nul overgeslagen`, en: `${zero} line(s) with an amount of zero were skipped` })
  if (!rows.length) warnings.push({ nl: 'Dit bestand bevat geen geboekte transacties', en: 'This file holds no booked transactions' })
  return { ...rest, iban: account && isValidIban(account) ? normalizeIban(account) : null, rows, warnings }
}
