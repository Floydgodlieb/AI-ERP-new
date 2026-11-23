import { useEffect, type ReactNode } from 'react'
import { ArrowLeft } from 'lucide-react'
import { Link } from 'react-router-dom'
import { TOUCH, cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'

export interface PageHeaderProps {
  title: string
  subtitle?: ReactNode
  /** Route of the parent list; shows a "Terug" link above the title (detail and editor pages). */
  back?: string
  /** Buttons on the right; they wrap under the title on a phone. */
  actions?: ReactNode
  /** Below the title row: tabs or filters. */
  children?: ReactNode
}

/** Title block at the top of every page; also sets the browser tab title. */
export function PageHeader({ title, subtitle, back, actions, children }: PageHeaderProps) {
  const { t } = useI18n()
  useEffect(() => {
    document.title = `${title} · Helder`
  }, [title])
  return (
    <header className="mb-4">
      {back && (
        <Link to={back} className={cx(TOUCH, 'mb-1 inline-flex items-center gap-1 text-xs text-ink-2 hover:text-ink')}>
          <ArrowLeft className="size-3.5" aria-hidden />
          {t('common.back')}
        </Link>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">{title}</h1>
          {subtitle && <p className="text-ink-2">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="mt-3">{children}</div>}
    </header>
  )
}
