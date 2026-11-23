import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ORDERS } from './fixtures'
import { MAX_TEXT_CHARS, readDocument } from './read'
import { writeTextPdf } from './textpdf'

const utf8 = (s: string) => new TextEncoder().encode(s)
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, 'latin1'))
const crlf = (lines: string[]) => lines.join('\r\n')
const b64 = (s: string, encoding: BufferEncoding = 'utf8') => Buffer.from(s, encoding).toString('base64')

describe('readDocument: PDF', () => {
  const row = (a: string, b: string, c: string) => a.padEnd(40) + b.padStart(10) + c.padStart(14)
  const lines = [
    'Bakkerij Van Dam V.O.F.'.padEnd(50) + 'Factuur 2026-118',
    row('Omschrijving', 'Aantal', 'Bedrag'),
    row('Croissants', '120', '96,00'),
    row('Desembrood 800 g', '2,5', '11,25'),
    row('', 'BTW 9%', '9,65'),
    row('', 'Totaal', '116,90'),
  ]

  it('keeps the columns of a text PDF and leaves the caller its bytes', async () => {
    const bytes = writeTextPdf(lines)
    const size = bytes.length
    const read = await readDocument(bytes, 'factuur.pdf', 'application/pdf')
    expect(read).toEqual({ kind: 'pdf', text: lines.join('\n'), pages: 1 })
    expect(read.text.split('\n')[3].indexOf('2,5')).toBe(47) // the quantity still sits in its column
    expect(bytes.length).toBe(size) // pdf.js detaches the buffer it is given
  })

  it('recognises a PDF by its content, whatever it is called', async () => {
    expect((await readDocument(writeTextPdf(lines), 'scan0001', 'application/octet-stream')).kind).toBe('pdf')
  })

  it('asks for a vision model when the PDF has no text layer', async () => {
    const read = await readDocument(writeTextPdf(['', '   ']), 'scan.pdf')
    expect(read).toMatchObject({ kind: 'image', text: '', pages: 1 })
    expect(read.note?.nl).toContain('vision-model')
    expect(read.note?.en).toContain('vision model')
  })

  it('caps the text and says so', async () => {
    const long = Array.from({ length: 400 }, (_, i) => `Regel ${String(i).padStart(3, '0')} ${'koffie '.repeat(8)}`.trimEnd())
    const read = await readDocument(writeTextPdf(long), 'lang.pdf')
    expect(read.kind).toBe('pdf')
    expect(read.pages).toBe(7)
    expect(read.text).toHaveLength(MAX_TEXT_CHARS)
    expect(read.text).toBe(long.join('\n').slice(0, 12_000))
    expect(read.note?.en).toContain('12,000')
  })

  it('does not throw on a file that only claims to be a PDF', async () => {
    const read = await readDocument(utf8('%PDF-1.7\nthis is not a pdf'), 'kapot.pdf')
    expect(read).toMatchObject({ kind: 'unsupported', text: '' })
    expect(read.note?.nl).toContain('pdf')
  })
})

describe('readDocument: e-mail', () => {
  it('reads headers and a quoted-printable body', async () => {
    const eml = crlf([
      'Received: from mail.example.nl',
      'From: =?UTF-8?Q?Caf=C3=A9_De_Hoek?= <info@cafedehoek.example>',
      'To: administratie@helder.example',
      'Subject: =?iso-8859-1?Q?Factuur_2026-044_=E0_=80_121,00?=',
      ' =?utf-8?B?IOKAkyBoZXJpbm5lcmluZw==?=',
      'Date: Mon, 16 Nov 2026 09:12:00 +0100',
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Beste klant,',
      '',
      'Hierbij de factuur voor 40 kg koffie =C3=A0 =E2=82=AC 25,00. Dit is een lange regel die door het mailprogramma is afgebr=',
      'oken.',
      'Totaal: =E2=82=AC 1.210,00 incl. btw =3D 21%',
    ])
    expect(await readDocument(utf8(eml), 'Factuur.EML')).toEqual({
      kind: 'email',
      text: [
        'From: Café De Hoek <info@cafedehoek.example>',
        'Subject: Factuur 2026-044 à € 121,00 – herinnering',
        'Date: Mon, 16 Nov 2026 09:12:00 +0100',
        '',
        'Beste klant,',
        '',
        'Hierbij de factuur voor 40 kg koffie à € 25,00. Dit is een lange regel die door het mailprogramma is afgebroken.',
        'Totaal: € 1.210,00 incl. btw = 21%',
      ].join('\n'),
    })
  })

  it('reads a base64 body in its own charset', async () => {
    const eml = crlf([
      'From: leverancier@example.nl',
      'Subject: Orderbevestiging',
      'Content-Type: text/plain; charset=iso-8859-1',
      'Content-Transfer-Encoding: base64',
      '',
      b64('Geachte heer Jansen,\r\nUw order voor 12 dozen thé à 4,50 is ontvangen.', 'latin1').replace(/(.{40})/g, '$1\r\n'),
    ])
    const read = await readDocument(latin1(eml), 'order.eml')
    expect(read.text).toBe('From: leverancier@example.nl\nSubject: Orderbevestiging\n\nGeachte heer Jansen,\nUw order voor 12 dozen thé à 4,50 is ontvangen.')
  })

  it('takes the plain-text part of a nested multipart message and skips attachments', async () => {
    const eml = crlf([
      'From: Jan <jan@example.nl>',
      'Subject: Bestelling',
      'Content-Type: multipart/mixed;',
      ' boundary="outer.1"',
      '',
      'This is a multi-part message in MIME format.',
      '--outer.1',
      'Content-Type: multipart/alternative; boundary=outer.1_alt',
      '',
      '--outer.1_alt',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Graag 3 dozen bekers =C3=A0 12,50.',
      '-- ',
      'Jan',
      '--outer.1_alt',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Graag <b>3 dozen</b> bekers.</p>',
      '--outer.1_alt--',
      '--outer.1',
      'Content-Type: text/plain; name="notitie.txt"',
      'Content-Disposition: attachment; filename="notitie.txt"',
      '',
      'NIET DE MAILTEKST',
      '--outer.1',
      'Content-Type: application/pdf; name="factuur.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'JVBERi0xLjQK',
      '--outer.1--',
      'epilogue',
    ])
    const read = await readDocument(utf8(eml), 'mail', 'message/rfc822')
    // the "-- " signature line is body text, not a boundary
    expect(read).toStrictEqual({ kind: 'email', text: 'From: Jan <jan@example.nl>\nSubject: Bestelling\n\nGraag 3 dozen bekers à 12,50.\n-- \nJan' })
  })

  it('falls back to the HTML part, stripped to text', async () => {
    const eml = [
      'Subject: Uw factuur',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain',
      '',
      '   ',
      '--b',
      'Content-Type: text/html; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      b64(`<html><head><title>x</title><style>p { color: red }</style></head><body>
        <p>Beste klant,</p>
        <table><tr><th>Omschrijving</th><th>Bedrag</th></tr>
        <tr><td>Koffie &amp; thee</td><td>&euro;&nbsp;12,50</td></tr></table>
        <div>Totaal &#8364; 12,50<br>Betaal v&#xF3;&#xf3;r 1 december &lt;niet later&gt; &onbekend; &#99999999;</div>
        <script>alert(1)</script></body></html>`),
      '--b--',
    ].join('\n')
    const read = await readDocument(utf8(eml), 'factuur.eml')
    expect(read.text).toBe('Subject: Uw factuur\n\nBeste klant,\nOmschrijving  Bedrag\nKoffie & thee  € 12,50\n\nTotaal € 12,50\nBetaal vóór 1 december <niet later> &onbekend; &#99999999;')
  })

  it.each([['order-nl.eml', ORDERS[0]], ['order-en.eml', ORDERS[1]]] as const)('%s: reads to the text the extraction fixtures start from', async (file, order) => {
    const eml = readFileSync(new URL(`./fixtures/${file}`, import.meta.url))
    expect(await readDocument(eml, file)).toEqual({ kind: 'email', text: order.text })
  })

  it('reads a message without a body or headers it knows', async () => {
    expect(await readDocument(utf8('X-Mailer: test\n'), 'leeg.eml')).toEqual({ kind: 'email', text: '\n\n' })
  })
})

describe('readDocument: text, UBL, images, garbage', () => {
  it('reads text files as UTF-8, else as Windows-1252', async () => {
    expect(await readDocument(utf8('﻿# Notitie\r\nCafé à € 2,50\r\n'), 'notitie.md')).toEqual({ kind: 'text', text: '# Notitie\nCafé à € 2,50\n' })
    expect(await readDocument(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80, 0x20, 0x35]), 'oud.txt', 'text/plain')).toEqual({ kind: 'text', text: 'Café € 5' })
  })

  it('caps long text', async () => {
    const read = await readDocument(utf8('abcdefghij'.repeat(2000)), 'lang.txt')
    expect(read.text).toHaveLength(12_000)
    expect(read.note?.nl).toContain('12.000')
  })

  const ubl = (root: string, prefix = '') => `<?xml version="1.0" encoding="UTF-8"?>
<!-- export from the supplier's system -->
<${prefix}${root} xmlns${prefix ? ':' + prefix.slice(0, -1) : ''}="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>F-2026-17</cbc:ID>${'<cbc:Note>x</cbc:Note>'.repeat(800)}
</${prefix}${root}>`

  it('recognises a UBL invoice or credit note by its root element and returns the whole XML', async () => {
    for (const xml of [ubl('Invoice'), ubl('CreditNote'), ubl('Invoice', 'ubl:'), '﻿' + ubl('Invoice')]) {
      const read = await readDocument(utf8(xml), 'factuur.xml', 'text/xml')
      expect(read).toEqual({ kind: 'ubl', text: xml.replace('﻿', '') })
      expect(read.text.length).toBeGreaterThan(MAX_TEXT_CHARS)
    }
  })

  it('treats other XML as text', async () => {
    const camt = '<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><Invoice/></Document>'
    expect((await readDocument(utf8(camt), 'bank.xml')).kind).toBe('text')
    const order = '<Order xmlns="urn:oasis:names:specification:ubl:schema:xsd:Order-2"/>'
    expect((await readDocument(utf8(order), 'order.xml')).kind).toBe('text')
    const noNamespace = '<Invoice><ID>1</ID></Invoice>'
    expect((await readDocument(utf8(noNamespace), 'x.xml')).kind).toBe('text')
    expect((await readDocument(utf8('Zie bijlage: ' + ubl('Invoice')), 'x.txt')).kind).toBe('text')
  })

  it('passes images on for a vision model', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
    for (const [name, mime] of [['bon.PNG', undefined], ['bon.jpeg', undefined], ['upload', 'image/webp']] as const) {
      const read = await readDocument(png, name, mime)
      expect(read).toMatchObject({ kind: 'image', text: '' })
      expect(read.note?.en).toContain('vision model')
    }
  })

  it('refuses garbage and empty files without throwing', async () => {
    let seed = 42
    const garbage = Uint8Array.from({ length: 4096 }, () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16 & 0xff)
    for (const [bytes, name] of [[garbage, 'data.bin'], [garbage, 'brief.txt'], [garbage, 'mail.eml'], [garbage, 'factuur.xml'], [new Uint8Array(), 'leeg.txt'], [utf8(' \n\t '), 'wit']] as const) {
      const read = await readDocument(bytes, name)
      expect(read).toMatchObject({ kind: 'unsupported', text: '' })
      expect(read.note?.nl).toBeTruthy()
    }
    expect((await readDocument(garbage, 'kapot.pdf')).kind).toBe('unsupported')
    expect((await readDocument(utf8('Tekst in UTF-16'.split('').join('\0')), 'utf16.txt')).kind).toBe('unsupported')
  })

  it('stays fast on input built to make patterns backtrack', async () => {
    const t = performance.now()
    const html = ['Content-Type: text/html', '', '<style'.repeat(50_000) + '<'.repeat(200_000) + '&#x'.repeat(50_000)].join('\n')
    await readDocument(utf8(html), 'kwaad.eml')
    await readDocument(utf8('<!-- a -->'.repeat(20_000) + '<Order/>'), 'kwaad.xml')
    await readDocument(utf8('Subject: ' + '=?utf-8?q?'.repeat(50_000)), 'kwaad2.eml')
    expect(performance.now() - t).toBeLessThan(2000)
  })
})
