import { describe, expect, it } from 'vitest'
import { readDocument } from './read'
import { writeTextPdf } from './textpdf'

const ascii = (pdf: Uint8Array) => Buffer.from(pdf).toString('latin1')

describe('writeTextPdf', () => {
  it('writes a structurally valid, pure-ASCII PDF', () => {
    const pdf = ascii(writeTextPdf(['Factuur 2026-0001', '', 'Totaal  (incl. btw) \\ 121,00']))
    expect(pdf.startsWith('%PDF-1.4\n')).toBe(true)
    expect(pdf.endsWith('%%EOF\n')).toBe(true)
    expect(/[^\x0A\x20-\x7E]/.test(pdf)).toBe(false)

    // every cross-reference entry is 20 bytes and points at its object
    const xrefAt = Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1])
    expect(pdf.slice(xrefAt, xrefAt + 5)).toBe('xref\n')
    const entries = [...pdf.slice(xrefAt).matchAll(/(\d{10}) 00000 n \n/g)].map((m) => Number(m[1]))
    expect(entries).toHaveLength(5) // catalog, pages, font, page, content
    entries.forEach((offset, i) => expect(pdf.slice(offset, offset + `${i + 1} 0 obj\n`.length)).toBe(`${i + 1} 0 obj\n`))

    // the stream length is exact
    const stream = /<< \/Length (\d+) >>\nstream\n([\s\S]*?)\nendstream/.exec(pdf)!
    expect(stream[2]).toHaveLength(Number(stream[1]))
    expect(stream[2]).toContain('(Totaal  \\(incl. btw\\) \\\\ 121,00) \'')
  })

  it('reads back with the same lines and columns', async () => {
    const row = (a: string, b: string, c: string, d: string) => a.padEnd(44) + b.padStart(8) + c.padStart(14) + d.padStart(14)
    const lines = [
      'Koffiebranderij De Gouden Boon B.V.'.padEnd(73) + 'FACTUUR',
      '    Keizersgracht 12  -  1015 CX Amsterdam',
      row('Omschrijving', 'Aantal', 'Prijs', 'Bedrag'),
      row('Arabica bonen 1kg (biologisch)', '40', '25,00', '1.000,00'),
      row('Bekers 250 st. \\ wit', '2,5', '12,50', '31,25'),
      row('', '', 'Totaal', '1.031,25'),
    ]
    const read = await readDocument(writeTextPdf(lines), 'factuur.pdf')
    expect(read).toEqual({ kind: 'pdf', text: lines.join('\n'), pages: 1 })
  })

  it('keeps Latin-1, writes the euro sign as EUR and replaces what WinAnsi cannot show', async () => {
    const read = await readDocument(writeTextPdf(['Café crème à €12,50', 'Żółć 日本 😀 tab\there']), 'x.pdf')
    expect(read.text).toBe('Café crème à EUR12,50\n?ó?? ?? ? tab?here') // ó is Latin-1; Ż, ł, ć are not
  })

  it('continues on the next page after 66 lines', async () => {
    const lines = Array.from({ length: 140 }, (_, i) => `Regel ${i + 1}`.padEnd(30) + `${i + 1},00`.padStart(10))
    const read = await readDocument(writeTextPdf(lines), 'lang.pdf')
    expect(read.pages).toBe(3)
    expect(read.text).toBe(lines.join('\n'))
  })

  it('writes one empty page for no lines', async () => {
    expect(await readDocument(writeTextPdf([]), 'leeg.pdf')).toMatchObject({ kind: 'image', pages: 1 })
  })
})
