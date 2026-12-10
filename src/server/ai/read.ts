// Turns an uploaded file into text the extraction step can read. Pure: bytes in, text out.
// Files are untrusted: nothing here throws on bad input, and no pattern can backtrack badly on a crafted file.
import { getDocumentProxy } from 'unpdf'
import type { L10n } from '../../shared/errors'

export interface ReadResult {
  kind: 'pdf' | 'text' | 'email' | 'ubl' | 'image' | 'unsupported'
  text: string
  pages?: number
  note?: L10n
}

/** Fits num_ctx 8192 next to the prompt even for digit-heavy text (2 characters per token, measured). */
export const MAX_TEXT_CHARS = 12_000

const UNSUPPORTED: L10n = {
  nl: 'Dit bestand kan Helder niet lezen. Gebruik een pdf, e-mail (.eml), tekstbestand, UBL-xml of afbeelding.',
  en: 'Helder cannot read this file. Use a PDF, e-mail (.eml), text file, UBL XML or image.',
}
const BAD_PDF: L10n = {
  nl: 'Deze pdf kan niet worden geopend: het bestand is beschadigd of beveiligd met een wachtwoord.',
  en: 'This PDF cannot be opened: the file is damaged or protected with a password.',
}
const SCANNED_PDF: L10n = {
  nl: 'Deze pdf is een scan zonder tekst. Om scans te lezen is een lokaal vision-model nodig; upload de pagina dan als afbeelding (PNG of JPG).',
  en: 'This PDF is a scan without text. Reading scans needs a local vision model; upload the page as an image (PNG or JPG).',
}
const IMAGE: L10n = {
  nl: "Om foto's en scans te lezen is een lokaal vision-model nodig.",
  en: 'Reading photos and scans needs a local vision model.',
}
const TRUNCATED: L10n = {
  nl: 'Dit document is lang: alleen de eerste 12.000 tekens zijn gelezen. Controleer de regels en totalen.',
  en: 'This document is long: only the first 12,000 characters were read. Check the lines and totals.',
}

export async function readDocument(bytes: Uint8Array, filename: string, mime = ''): Promise<ReadResult> {
  try {
    return await read(bytes, filename, mime)
  } catch {
    // a file built to exhaust the stack (thousands of nested mail parts, an endless run of XML declarations)
    return { kind: 'unsupported', text: '', note: UNSUPPORTED }
  }
}

async function read(bytes: Uint8Array, filename: string, mime: string): Promise<ReadResult> {
  const ext = /\.(\w+)$/.exec(filename)?.[1].toLowerCase() ?? ''

  if (ext === 'pdf' || mime.startsWith('application/pdf') || String.fromCharCode(...bytes.subarray(0, 5)) === '%PDF-') {
    let pages: string[]
    try {
      pages = await pdfPages(bytes)
    } catch {
      return { kind: 'unsupported', text: '', note: BAD_PDF }
    }
    const text = pages.join('\n')
    return text.trim() ? capped('pdf', text, pages.length) : { kind: 'image', text: '', pages: pages.length, note: SCANNED_PDF }
  }
  if (mime.startsWith('image/') || /^(png|jpe?g|gif|webp|bmp|tiff?|heic)$/.test(ext)) return { kind: 'image', text: '', note: IMAGE }

  const raw = Buffer.from(bytes).toString('latin1') // one character per byte
  // shortcut: control characters mean "binary", which also rejects UTF-16 text files; decode by BOM when one turns up.
  if (!raw.trim() || /[\x00-\x08\x0E-\x1F]/.test(raw)) return { kind: 'unsupported', text: '', note: UNSUPPORTED }
  if (ext === 'eml' || mime.startsWith('message/rfc822')) return capped('email', emailText(raw))

  const text = decode(bytes)
  // The whole XML, uncapped: an e-invoice is parsed exactly, not read by the model.
  if (isUbl(text)) return { kind: 'ubl', text }
  return capped('text', text.replace(/\r\n?/g, '\n'))
}

const capped = (kind: ReadResult['kind'], text: string, pages?: number): ReadResult => ({
  kind,
  text: text.slice(0, MAX_TEXT_CHARS),
  ...(pages ? { pages } : {}),
  ...(text.length > MAX_TEXT_CHARS ? { note: TRUNCATED } : {}),
})

/** The declared charset (UTF-8 when none), else Windows-1252: an unknown label or bytes that do not fit it. */
function decode(bytes: Uint8Array, charset = 'utf-8'): string {
  try {
    return new TextDecoder(charset, { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** XML whose root element is a UBL 2 Invoice or CreditNote (any prefix). */
function isUbl(text: string): boolean {
  const root = /^\s*(?:<[?!][^>]*>\s*)*<(?:[\w.-]+:)?(Invoice|CreditNote)\b[^>]*>/.exec(text)
  return !!root && root[0].includes(`urn:oasis:names:specification:ubl:schema:xsd:${root[1]}-2`)
}

// ---------------------------------------------------------------- PDF

type Item = { str: string; x: number; y: number; w: number }

/**
 * Text per page with the columns kept: every text item is placed on a character grid by its x position
 * (research/ai.md section E; whitespace-collapsed text made the model misread quantities).
 */
async function pdfPages(data: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(data.slice()) // a copy: pdf.js detaches the buffer it is given
  try {
    const pages: string[] = []
    for (let n = 1; n <= pdf.numPages; n++) {
      const content = await (await pdf.getPage(n)).getTextContent()
      const items: Item[] = content.items.flatMap((it) =>
        'str' in it && it.str.trim() ? [{ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width }] : [])
      if (!items.length) {
        pages.push('') // no text layer: a scan
        continue
      }
      const charW = items.reduce((a, it) => a + it.w, 0) / items.reduce((a, it) => a + it.str.length, 0) || 5
      const minX = Math.min(...items.map((it) => it.x))
      const rows = new Map<number, Item[]>()
      for (const it of items) {
        const key = [...rows.keys()].find((y) => Math.abs(y - it.y) < 3) ?? it.y
        rows.set(key, [...(rows.get(key) ?? []), it])
      }
      pages.push([...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, row]) => {
        let line = ''
        let end = -Infinity
        for (const it of row.sort((a, b) => a.x - b.x)) {
          const col = Math.round((it.x - minX) / charW)
          // no gap: a word in pieces, as some fonts store "koffie" (ko-ffi-e)
          line = (it.x - end < 0.12 * charW ? line : line.length && col <= line.length ? line + ' ' : line.padEnd(col)) + it.str
          end = it.x + it.w
        }
        return line.trimEnd()
      }).join('\n'))
    }
    return pages
  } finally {
    await pdf.loadingTask.destroy()
  }
}

// ---------------------------------------------------------------- e-mail (.eml)
// Works on the latin1 string (one character per byte) so each part can be decoded with its own charset.

/** The headers that say who, what and when, then the plain-text body (the HTML body stripped when there is none). */
function emailText(raw: string): string {
  const { headers } = splitPart(raw)
  const head = ['From', 'Subject', 'Date'].flatMap((name) => {
    const value = headers[name.toLowerCase()]
    return value ? [`${name}: ${decodeWords(decode(Buffer.from(value, 'latin1')))}`] : []
  })
  const parts = textParts(raw)
  const body = parts.find((p) => !p.html && p.text.trim())?.text ?? htmlToText(parts.find((p) => p.html)?.text ?? '')
  return `${head.join('\n')}\n\n${body.replace(/\r\n?/g, '\n').trim()}`
}

function splitPart(raw: string): { headers: Record<string, string>; body: string } {
  const end = /^\r?\n|\r?\n\r?\n/.exec(raw) // no headers at all, or the blank line after them
  const headers: Record<string, string> = {}
  for (const line of (end ? raw.slice(0, end.index) : raw).replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([^:\s]+):(.*)$/.exec(line)
    if (m) headers[m[1].toLowerCase()] ??= m[2].trim()
  }
  return { headers, body: end ? raw.slice(end.index + end[0].length) : '' }
}

/** The decoded text/plain and text/html parts of a message in document order, attachments skipped. */
function textParts(raw: string, out: { html: boolean; text: string }[] = []): { html: boolean; text: string }[] {
  const { headers, body } = splitPart(raw)
  const type = headers['content-type'] ?? 'text/plain'
  const boundary = /^multipart\/.*?boundary="?([^";]+)/i.exec(type)?.[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  if (boundary) {
    const inner = body.split(new RegExp(`(?:^|\\r?\\n)--${boundary}--`))[0]
    for (const part of inner.split(new RegExp(`(?:^|\\r?\\n)--${boundary}[ \\t]*(?=\\r?\\n)`)).slice(1)) textParts(part.replace(/^\r?\n/, ''), out)
  } else if (/^text\/(plain|html)/i.test(type) && !/attachment/i.test(headers['content-disposition'] ?? '')) {
    const encoding = (headers['content-transfer-encoding'] ?? '').toLowerCase()
    const bytes = encoding === 'base64' ? Buffer.from(body, 'base64') : Buffer.from(encoding === 'quoted-printable' ? unquote(body) : body, 'latin1')
    out.push({ html: /^text\/html/i.test(type), text: decode(bytes, /charset="?([^";\s]+)/i.exec(type)?.[1]) })
  }
  return out
}

/** Quoted-printable to one character per byte. */
const unquote = (s: string) => s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))

/** RFC 2047 encoded words in a header: =?utf-8?Q?Caf=C3=A9?= and =?utf-8?B?Q2Fmw6k=?= */
const decodeWords = (s: string) =>
  s
    .replace(/(\?=)\s+(?==\?)/g, '$1') // white space between two encoded words is not text
    .replace(/=\?([^?\s]+)\?([bq])\?([^?\s]*)\?=/gi, (_, charset, enc, data) =>
      decode(enc.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : Buffer.from(unquote(data.replace(/_/g, ' ')), 'latin1'), charset))

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", euro: '€' }

// shortcut: tags are dropped, not interpreted (no table layout, no link targets); enough for a mail body.
const htmlToText = (html: string) =>
  html
    .replace(/<(style|script|head)\b[\s\S]*?(?:<\/\1>|$)/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\b[^<>]*>|<\/(?:p|div|tr|li|h\d|table)>/gi, '\n') // [^<>]: an unclosed "<br" stops at the next tag instead of scanning to the end for each one
    .replace(/<\/t[dh]>/gi, '  ')
    .replace(/<[^>]*(?:>|$)/g, '')
    .replace(/&(#x?)?(\w+);/g, (m, numeric, v) => {
      if (!numeric) return ENTITIES[v.toLowerCase()] ?? m
      const code = parseInt(v, numeric === '#' ? 10 : 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : m
    })
    .split('\n').map((line) => line.trim()).join('\n') // not / *\n */: that is quadratic on a long run of spaces (one per stripped tag or &nbsp;)
    .replace(/\n{3,}/g, '\n\n')
