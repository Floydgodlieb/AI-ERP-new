// A minimal PDF writer for monospaced text: just enough to make sample documents that readDocument
// reads back with the same columns. Courier 9 pt on A4: 96 characters per line fit, 66 lines per page.

const PAGE_LINES = 66

/** A WinAnsi-safe PDF string: "€" becomes "EUR", anything else outside printable Latin-1 becomes "?". */
const pdfString = (line: string) =>
  '(' +
  line
    .replace(/€/g, 'EUR')
    .replace(/[^\x20-\x7E\xA0-\xFF]/gu, '?')
    .replace(/[\\()]/g, '\\$&')
    .replace(/[\xA0-\xFF]/g, (c) => '\\' + c.charCodeAt(0).toString(8)) + // octal escapes keep the file pure ASCII
  ')'

/** One string per text line; long input continues on the next page. Lines are not wrapped. */
export function writeTextPdf(lines: string[]): Uint8Array {
  const pages: string[][] = []
  for (let i = 0; i < Math.max(lines.length, 1); i += PAGE_LINES) pages.push(lines.slice(i, i + PAGE_LINES))

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}] >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>',
  ]
  pages.forEach((page, i) => {
    // the ' operator moves one line down and then shows the string, so the first line sits one leading below 817
    const stream = `BT /F1 9 Tf 11 TL 36 817 Td\n${page.map((l) => (l.trim() ? `${pdfString(l)} '` : 'T*')).join('\n')}\nET`
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * i} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    )
  })

  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = pdf.length
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(pdf)
}
