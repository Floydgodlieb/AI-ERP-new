import { useMemo } from 'react'
import type { Formula } from '../../../shared/forecast/explain'
import { WhyPopover } from '../../components/ui'
import { LOCALE, useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { daysCount, whyTerms, type TermFmt } from './logic'

/** "Waarom?" for a figure the forecast engine explains: the server's formula with its numbers filled in. */
export function FormulaWhy({ formula, label, note }: { formula: Formula; label?: string; note?: string }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const f = useMemo<TermFmt>(() => {
    const number = new Intl.NumberFormat(LOCALE[lang], { maximumFractionDigits: 2 })
    return { money: fmt.money, qty: fmt.qty, percent: fmt.percent, days: (n) => t('purchases.days', { n: daysCount(n, (x) => number.format(x)) }), perDay: (qty) => t('purchases.perDay', { qty }), number: (n) => number.format(n) }
  }, [fmt, lang, t])
  return <WhyPopover formula={tl(formula.title)} terms={whyTerms(formula, lang, f)} label={label} note={note} />
}
