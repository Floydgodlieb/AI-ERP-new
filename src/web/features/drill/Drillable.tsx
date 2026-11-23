import type { ReactNode } from 'react'
import type { GlQuery } from '../../../shared/types'
import { TOUCH, cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { useDrill } from './drill'

export interface DrillableProps {
  /** Which journal lines make up the figure. */
  query: GlQuery
  /** Names the figure in the drawer: "Omzet oktober 2026". */
  title: string
  /** The figure itself, already formatted. */
  children: ReactNode
  className?: string
}

/** Makes a figure clickable: it opens the journal lines behind it. Inherits the text style around it. */
export function Drillable({ query, title, children, className }: DrillableProps) {
  const { t } = useI18n()
  const { openLines } = useDrill()
  return (
    <button
      type="button"
      title={t('common.drill.show', { title })}
      // inside a clickable table row or tile the figure wins
      onClick={(e) => {
        e.stopPropagation()
        openLines(title, query)
      }}
      className={cx(TOUCH, 'rounded-sm text-inherit tabular-nums underline decoration-line-strong decoration-dotted underline-offset-4 hover:text-brand hover:decoration-brand', className)}
    >
      {children}
    </button>
  )
}
