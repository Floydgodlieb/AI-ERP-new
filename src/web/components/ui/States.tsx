import type { ReactNode } from 'react'
import { CircleExclamationPoint, type LucideIcon } from 'lucide-react'
import { errorMessage } from '../../lib/api'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { Button } from './Button'

export interface EmptyStateProps {
  icon?: LucideIcon
  title: string
  text?: ReactNode
  /** Usually the one button that fills this screen. */
  action?: ReactNode
}

export function EmptyState({ icon: Icon, title, text, action }: EmptyStateProps) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      {Icon && <Icon className="size-8 text-ink-3" aria-hidden />}
      <p className="font-medium">{title}</p>
      {text && <p className="max-w-md text-ink-2">{text}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}

/** Loading placeholder. Size it with classes: <Skeleton className="h-24 w-full" />. */
export function Skeleton({ className = 'h-4 w-full' }: { className?: string }) {
  return <div aria-hidden className={cx('animate-pulse rounded-md bg-sunken motion-reduce:animate-none', className)} />
}

/** Shows what went wrong in the user's language. `error` is whatever a query or mutation threw. */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t, tl } = useI18n()
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft p-3">
      <CircleExclamationPoint className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-danger">{t('common.errorTitle')}</p>
        <p>{tl(errorMessage(error))}</p>
      </div>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </div>
  )
}
