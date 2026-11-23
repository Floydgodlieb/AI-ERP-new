// The Btw-aangifte screen without JSX: one shape for a live and a filed return, the form's sections, what may be filed.
import type { GlQuery, L10n } from '../../../shared/types'
import type { FiledTaxReturn, TaxReturn, TaxReturnBox } from '../../../server/core/taxreturn'
import type { TaxPeriodRow } from '../../../server/routes/tax'

export type ShownBox = TaxReturnBox & { query: GlQuery | null }
export type Outcome = 'payable' | 'refund' | 'nil'

export const periodKey = (p: { from: string; to: string }): string => `${p.from}|${p.to}`
export const outcomeOf = (payable_cents: number): Outcome => (payable_cents > 0 ? 'payable' : payable_cents < 0 ? 'refund' : 'nil')

/** A filed return carries its boxes as filed but no drill-down: the lines behind a box are those of its period. */
export const filedBoxes = (r: TaxReturn): ShownBox[] => r.boxes.map((b) => ({ ...b, query: b.lines ? { box: b.code, from: r.from, to: r.to } : null }))

/** The boxes under the headings of the form, in form order. */
export function boxSections<B extends { section: L10n }>(boxes: B[]): { section: L10n; boxes: B[] }[] {
  const out: { section: L10n; boxes: B[] }[] = []
  for (const b of boxes) {
    const last = out[out.length - 1]
    if (last && last.section.nl === b.section.nl) last.boxes.push(b)
    else out.push({ section: b.section, boxes: [b] })
  }
  return out
}

/** Returns are filed in order: the oldest period that is not filed yet is the only one that can be (the API lists those first, oldest first). */
export const nextToFile = (periods: TaxPeriodRow[]): TaxPeriodRow | undefined => periods.find((p) => p.status !== 'filed')

/** The period label of a filed return, from the periods list; its dates when the list does not have it. */
export const filedLabel = (r: FiledTaxReturn, periods: TaxPeriodRow[]): L10n => periods.find((p) => p.return_id === r.id)?.label ?? { nl: `${r.from} t/m ${r.to}`, en: `${r.from} to ${r.to}` }
