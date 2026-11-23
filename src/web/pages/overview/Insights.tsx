import { CalendarClock, Check, CircleCheck, Clock, EyeOff } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import type { Insight, TaxCard } from '../../../server/insights/detectors'
import type { CurrentTaxReturn } from '../../../server/routes/tax'
import { addDays } from '../../../shared/dates'
import { Badge, Button, Card, EmptyState, IconButton, WhyPopover, useToast, type Tone } from '../../components/ui'
import { Drillable } from '../../features/drill'
import { api, errorMessage, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { termValue, whyProps } from './model'

const SEVERITY: Record<Insight['severity'], { tone: Tone; edge: string }> = {
  act: { tone: 'danger', edge: 'border-l-danger' },
  watch: { tone: 'warn', edge: 'border-l-warn' },
  info: { tone: 'info', edge: 'border-l-info' },
}

/** What stands out, most urgent first (the API's order): the numbers, the reason and one thing to do. */
export function Insights({ insights, today, className }: { insights: Insight[]; today: string; className?: string }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const navigate = useNavigate()
  const path = (key: string) => `/insights/insights/${encodeURIComponent(key)}/dismiss`
  const restore = useApiMutation((key: string) => api.del(path(key)))
  const dismiss = useApiMutation(({ key, until }: { key: string; until?: string }) => api.post(path(key), until ? { until } : {}))
  const hide = (key: string, until?: string) =>
    dismiss.mutate({ key, until }, {
      onSuccess: () => toast(t(until ? 'overview.insight.snoozed' : 'overview.insight.hidden'), { undo: () => restore.mutate(key) }),
      onError: (e) => toast(tl(errorMessage(e)), { tone: 'danger' }),
    })

  return (
    <section className={className} aria-label={t('overview.insight.title')}>
      {insights.length === 0 ? (
        <Card title={t('overview.insight.title')}>
          <EmptyState icon={CircleCheck} title={t('overview.insight.none')} />
        </Card>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {insights.map((i) => (
            <li key={i.key} className={cx('flex flex-col rounded-lg border border-l-4 bg-surface p-3 shadow-xs', SEVERITY[i.severity].edge)}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={SEVERITY[i.severity].tone}>{t(`overview.severity.${i.severity}`)}</Badge>
                  {i.due && (
                    <span className="text-xs text-ink-2">
                      {t('overview.insight.due', { date: fmt.date(i.due) })} · {fmt.relDays(i.due)}
                    </span>
                  )}
                </div>
                <div className="-mt-1.5 -mr-1.5 flex shrink-0">
                  <IconButton size="sm" icon={Clock} label={t('overview.insight.snooze')} disabled={dismiss.isPending} onClick={() => hide(i.key, addDays(today, 7))} />
                  <IconButton size="sm" icon={EyeOff} label={t('overview.insight.hide')} disabled={dismiss.isPending} onClick={() => hide(i.key)} />
                </div>
              </div>
              <h3 className="mt-1 font-semibold">{tl(i.title)}</h3>
              <p className="text-ink-2">{tl(i.body)}</p>
              {i.figures.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {i.figures.map((f) => (
                    <Badge key={f.key}>
                      {tl(f.label)}: {termValue(f, lang)}
                    </Badge>
                  ))}
                </div>
              )}
              <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 pt-3">
                <Button size="sm" variant="primary" wrap onClick={() => navigate(i.action.href)}>
                  {tl(i.action.label)}
                </Button>
                <WhyPopover {...whyProps(i.why, lang)} />
                {i.drill && (
                  <Drillable title={tl(i.title)} query={i.drill} className="text-xs text-ink-3">
                    {t('overview.insight.entries')}
                  </Drillable>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

/** The return that needs attention (to file or to pay, else the running period) and what is left to do before filing. */
export function TaxCardView({ tax }: { tax: TaxCard | null }) {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const current = useApiQuery<CurrentTaxReturn>('/tax/current', undefined, { enabled: !!tax && tax.status !== 'filed' })
  const open = (
    <Link to="/tax" className={cx(TOUCH, 'text-xs font-medium text-brand hover:underline')}>
      {t('overview.tax.open')}
    </Link>
  )
  if (!tax)
    return (
      <Card title={t('overview.tax.title')} action={open}>
        <EmptyState icon={CircleCheck} title={t('overview.tax.none')} />
      </Card>
    )
  const kind = `${tax.status === 'filed' ? 'filed' : 'estimate'}.${tax.amount_cents >= 0 ? 'pay' : 'receive'}`
  const late = tax.days_left < 0
  return (
    <Card title={t('overview.tax.title')} action={open}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium">{tl(tax.label)}</p>
        <Badge tone={tax.status === 'current' ? 'neutral' : late ? 'danger' : 'warn'}>{t(`overview.tax.status.${tax.status}`)}</Badge>
      </div>
      <p className="mt-2 text-xs text-ink-2">{t(`overview.tax.${kind}`)}</p>
      <p className="text-2xl font-semibold tracking-tight tabular-nums">{fmt.money(Math.abs(tax.amount_cents))}</p>
      <p className={cx('mt-1 flex items-center gap-1.5', late ? 'font-medium text-danger' : 'text-ink-2')}>
        <CalendarClock className="size-4 shrink-0" aria-hidden />
        {t('overview.tax.due', { date: fmt.date(tax.due_date) })} · {fmt.relDays(tax.due_date)}
      </p>
      {current.data && (
        <>
          <p className="mt-3 border-t pt-3 text-xs font-medium text-ink-2">{t('overview.tax.checklist', { period: tl(current.data.label) })}</p>
          <ul>
            {current.data.checklist.map((c) => (
              <li key={c.key}>
                {c.ok ? (
                  <span className="flex min-h-8 items-center gap-2 text-ink-2">
                    <Check className="size-4 shrink-0 text-ok" aria-hidden />
                    {tl(c.label)}: {t('tax.none')}
                  </span>
                ) : (
                  <Link to={c.href} className="flex min-h-10 items-center gap-2 rounded-md hover:bg-sunken md:min-h-8">
                    <span className="min-w-6 rounded-full bg-warn-soft px-1.5 text-center text-xs font-semibold text-warn tabular-nums">{c.count}</span>
                    <span className="underline decoration-dotted underline-offset-4">{tl(c.label)}</span>
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  )
}
