import type { ReactNode } from 'react'
import { cx } from '../../lib/cx'

export interface CardProps {
  title?: ReactNode
  /** Right side of the title bar: a button, a link, a "Waarom?". */
  action?: ReactNode
  /** No inner padding, for a table or chart that runs edge to edge. */
  flush?: boolean
  className?: string
  children: ReactNode
}

export function Card({ title, action, flush, className, children }: CardProps) {
  return (
    <section className={cx('rounded-lg border bg-surface shadow-xs', className)}>
      {(title || action) && (
        <header className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-1.5">
          <h2 className="font-semibold">{title}</h2>
          {action}
        </header>
      )}
      <div className={flush ? undefined : 'p-4'}>{children}</div>
    </section>
  )
}
