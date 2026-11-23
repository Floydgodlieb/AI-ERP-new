import { useState, type ReactNode } from 'react'
import { CircleX, TriangleExclamationPoint } from 'lucide-react'
import type { L10n } from '../../../shared/types'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { Button } from './Button'
import { ErrorState } from './States'

/** A validation result as the server returns it (e.g. invoiceIssues): errors block, warnings need a tick. */
export interface Issue {
  severity: 'error' | 'warning'
  text: L10n
  code?: string
}

export interface ConfirmStepProps {
  /** What is about to happen, in words and figures. */
  summary: ReactNode
  issues?: Issue[]
  /** States the consequence: "Boek € 1.210,00 op 4400 — btw € 210,00". */
  confirmLabel: string
  onConfirm: () => void
  onCancel?: () => void
  /** Nothing was filled in yet: errors still block the button, but are not shown as mistakes. */
  quiet?: boolean
  /** The commit is running: spinner, no second click. */
  busy?: boolean
  /** What the commit threw, shown above the buttons. */
  error?: unknown
}

/** "Jouw beslissing": the explicit human step before a commitment (post, file, pay). Place it in a page, Dialog or Drawer. */
export function ConfirmStep({ summary, issues = [], quiet, confirmLabel, onConfirm, onCancel, busy, error }: ConfirmStepProps) {
  const { t, tl } = useI18n()
  const errors = issues.filter((i) => i.severity === 'error')
  const shown = quiet ? [] : errors
  const warnings = issues.filter((i) => i.severity === 'warning')
  // the tick belongs to the warnings it was given for: a new or changed warning must be ticked again
  const warningKey = warnings.map((w) => w.code ?? w.text.en).join('|')
  const [ticked, setTicked] = useState<string | null>(null)
  const blocked = errors.length > 0 || (warnings.length > 0 && ticked !== warningKey)

  return (
    <section className="rounded-lg border border-line-strong bg-surface">
      <h3 className="border-b px-4 py-2 text-xs font-semibold tracking-wide text-ink-2 uppercase">{t('common.decision.title')}</h3>
      <div className="space-y-3 p-4">
        <div>{summary}</div>
        {shown.length + warnings.length > 0 && (
          <ul className="space-y-1.5">
            {[...shown, ...warnings].map((issue, i) => {
              const isError = issue.severity === 'error'
              const Icon = isError ? CircleX : TriangleExclamationPoint
              return (
                <li key={i} className={cx('flex items-start gap-2 rounded-md px-2.5 py-1.5', isError ? 'bg-danger-soft' : 'bg-warn-soft')}>
                  <Icon className={cx('mt-0.5 size-4 shrink-0', isError ? 'text-danger' : 'text-warn')} aria-hidden />
                  {tl(issue.text)}
                </li>
              )
            })}
          </ul>
        )}
        {shown.length > 0 ? (
          <p className="text-xs font-medium text-danger">{t('common.decision.blocked')}</p>
        ) : (
          warnings.length > 0 && (
            <label className="flex min-h-10 items-center gap-2">
              <input type="checkbox" className="size-4 accent-brand" checked={ticked === warningKey} onChange={(e) => setTicked(e.target.checked ? warningKey : null)} />
              {t('common.decision.ack')}
            </label>
          )
        )}
        {error != null && <ErrorState error={error} />}
        <div className="flex flex-wrap justify-end gap-2">
          {onCancel && (
            <Button variant="ghost" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
          )}
          <Button variant="primary" wrap loading={busy} disabled={blocked} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </section>
  )
}
