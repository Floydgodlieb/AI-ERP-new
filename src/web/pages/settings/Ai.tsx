import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { AiSettings } from '../../../shared/types'
import type { AiStatusView, AutopilotSettings } from '../../../server/routes/settings'
import { Badge, Button, Card, ErrorState, Field, MoneyInput, Select, Skeleton, TextInput, Toggle } from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { REMINDER_DAYS, fieldMessage } from './logic'

const AUTO = 'auto' // stands for model: null = Helder picks the best installed one ('' is the Select's own empty value)

/** AI: on or off, where the local model runs, which model, and what works without one. */
export function AiCard() {
  const { t, tl, lang } = useI18n()
  const settings = useApiQuery<AiSettings>('/settings/ai')
  const status = useApiQuery<AiStatusView>('/settings/ai/status')
  const save = useApiMutation((patch: Partial<AiSettings>) => api.put<AiSettings>('/settings/ai', patch))
  const [typedUrl, setUrl] = useState<string | null>(null)
  const s = settings.data
  const st = status.data
  if (!s) return <Card title={t('settings.ai.title')}>{settings.isPending ? <Skeleton className="h-48 w-full" /> : <ErrorState error={settings.error} onRetry={() => settings.refetch()} />}</Card>

  const url = typedUrl ?? s.base_url
  const urlError = fieldMessage(save.error, 'base_url', lang)
  const installed = st?.models ?? []
  const models = [
    { value: AUTO, label: t('settings.ai.modelAuto') },
    ...installed.map((m) => ({ value: m.name, label: m.vision ? t('settings.ai.modelVision', { name: m.name }) : m.name })),
    ...(s.model && !installed.some((m) => m.name === s.model) ? [{ value: s.model, label: t('settings.ai.modelMissing', { name: s.model }) }] : []),
  ]
  return (
    <Card title={t('settings.ai.title')} action={<Button size="sm" variant="ghost" icon={RefreshCw} loading={status.isFetching} onClick={() => status.refetch()}>{t('settings.ai.check')}</Button>}>
      <div className="space-y-4">
        <p className="text-ink-2">{t('settings.ai.text')}</p>
        <Toggle checked={s.enabled} disabled={save.isPending} onChange={(enabled) => save.mutate({ enabled })} label={t('settings.ai.enabled')} hint={t('settings.ai.enabledHint')} />
        <div role="status" className="rounded-md bg-sunken p-3">
          {status.isError ? (
            <ErrorState error={status.error} onRetry={() => status.refetch()} />
          ) : !st ? (
            <Skeleton className="h-5 w-48" />
          ) : !st.enabled ? (
            <p><Badge>{t('settings.ai.state.off')}</Badge> {t('settings.ai.state.offText')}</p>
          ) : !st.reachable ? (
            <p><Badge tone="warn">{t('settings.ai.state.unreachable')}</Badge> {t('settings.ai.state.unreachableText', { url: s.base_url })}</p>
          ) : (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone="ok">{t('settings.ai.state.on')}</Badge>
              {t('settings.ai.state.onText', { model: st.model ?? '' })}
              <Badge tone={st.vision ? 'ok' : 'neutral'}>{t(st.vision ? 'settings.ai.vision' : 'settings.ai.noVision')}</Badge>
            </p>
          )}
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <Field label={t('settings.ai.url')} error={urlError} hint={t('settings.ai.urlHint')}>
            <span className="flex gap-2">
              <TextInput value={url} inputMode="url" aria-invalid={urlError ? true : undefined} onChange={(e) => { setUrl(e.target.value); save.reset() }} />
              {url.trim() !== s.base_url && (
                <Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ base_url: url.trim() }, { onSuccess: () => setUrl(null) })}>
                  {t('common.save')}
                </Button>
              )}
            </span>
          </Field>
          <Field label={t('settings.ai.model')} hint={installed.length ? t('settings.ai.modelHint') : t('settings.ai.modelNone')}>
            <Select disabled={save.isPending} value={s.model ?? AUTO} onChange={(model) => save.mutate({ model: model === AUTO ? null : model })} options={models} />
          </Field>
        </div>
        {save.isError && !urlError && <ErrorState error={save.error} />}
        {st && (
          <div>
            <h3 className="mb-1 text-xs font-semibold tracking-wide text-ink-2 uppercase">{t('settings.ai.without')}</h3>
            <ul className="divide-y rounded-md border">
              {st.features.map((f) => (
                <li key={f.key} className="grid gap-x-3 px-3 py-2 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                  <span className="font-medium">{tl(f.label)}</span>
                  <span className="text-ink-2">{tl(f.without_model)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Card>
  )
}

/** Automatisch boeken: the one thing Helder may do without asking, off unless switched on, never above the cap. */
export function AutopilotCard() {
  const { t } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<AutopilotSettings>('/settings/autopilot')
  const save = useApiMutation((patch: Partial<AutopilotSettings>) => api.put<AutopilotSettings>('/settings/autopilot', patch))
  const [typedCap, setCap] = useState<number | null | undefined>(undefined) // undefined = as stored
  const a = q.data
  if (!a) return <Card title={t('settings.auto.title')}>{q.isPending ? <Skeleton className="h-40 w-full" /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}</Card>

  const cap = typedCap === undefined ? a.auto_book_max_cents : typedCap
  const days = [...new Set([...REMINDER_DAYS, a.reminder_after_days])].sort((x, y) => x - y)
  return (
    <Card title={t('settings.auto.title')} action={<Badge tone={a.auto_book_exact ? 'brand' : 'neutral'}>{t(a.auto_book_exact ? 'settings.auto.on' : 'settings.auto.off')}</Badge>}>
      <div className="space-y-4">
        <p className="text-ink-2">{t('settings.auto.text')}</p>
        <Toggle
          checked={a.auto_book_exact}
          disabled={save.isPending}
          onChange={(auto_book_exact) => save.mutate({ auto_book_exact })}
          label={t('settings.auto.exact')}
          hint={t(a.auto_book_exact ? 'settings.auto.exactOn' : 'settings.auto.exactHint', { amount: fmt.money(a.auto_book_max_cents) })}
        />
        <div className="grid gap-3 md:grid-cols-2">
          <Field label={t('settings.auto.cap')} hint={t('settings.auto.capHint')}>
            <span className="flex gap-2">
              <span className="min-w-0 flex-1">
                <MoneyInput value={cap} onChange={setCap} />
              </span>
              {cap != null && cap >= 0 && cap !== a.auto_book_max_cents && (
                <Button variant="primary" loading={save.isPending} onClick={() => save.mutate({ auto_book_max_cents: cap }, { onSuccess: () => setCap(undefined) })}>
                  {t('common.save')}
                </Button>
              )}
            </span>
          </Field>
          <Field label={t('settings.auto.reminder')} hint={t('settings.auto.reminderHint')}>
            <Select disabled={save.isPending} value={a.reminder_after_days} onChange={(reminder_after_days) => save.mutate({ reminder_after_days })} options={days.map((n) => ({ value: n, label: t('settings.auto.days', { n }) }))} />
          </Field>
        </div>
        {save.isError && <ErrorState error={save.error} />}
      </div>
    </Card>
  )
}

/** A money setting that is saved with its own button once it differs from what is stored. */
function MoneySetting({ label, hint, stored, saving, onSave }: { label: string; hint: string; stored: number; saving: boolean; onSave: (cents: number, done: () => void) => void }) {
  const { t } = useI18n()
  const [typed, setTyped] = useState<number | null | undefined>(undefined) // undefined = as stored
  const value = typed === undefined ? stored : typed
  return (
    <Field label={label} hint={hint}>
      <span className="flex gap-2">
        <span className="min-w-0 flex-1">
          <MoneyInput value={value} onChange={setTyped} />
        </span>
        {value != null && value >= 0 && value !== stored && (
          <Button variant="primary" loading={saving} onClick={() => onSave(value, () => setTyped(undefined))}>
            {t('common.save')}
          </Button>
        )}
      </span>
    </Field>
  )
}

/** Supplier invoices by amount: small faultless ones are accepted on their own (on by default), high ones are flagged. */
export function BillsCard() {
  const { t } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<AutopilotSettings>('/settings/autopilot')
  const save = useApiMutation((patch: Partial<AutopilotSettings>) => api.put<AutopilotSettings>('/settings/autopilot', patch))
  const a = q.data
  if (!a) return <Card title={t('settings.bills.title')}>{q.isPending ? <Skeleton className="h-40 w-full" /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}</Card>
  return (
    <Card title={t('settings.bills.title')} action={<Badge tone={a.auto_accept_bills ? 'brand' : 'neutral'}>{t(a.auto_accept_bills ? 'settings.auto.on' : 'settings.auto.off')}</Badge>}>
      <div className="space-y-4">
        <p className="text-ink-2">{t('settings.bills.text')}</p>
        <Toggle
          checked={a.auto_accept_bills}
          disabled={save.isPending}
          onChange={(auto_accept_bills) => save.mutate({ auto_accept_bills })}
          label={t('settings.bills.auto')}
          hint={a.auto_accept_bills ? t('settings.bills.autoOn', { amount: fmt.money(a.bill_auto_max_cents) }) : t('settings.bills.autoOff')}
        />
        <div className="grid gap-3 md:grid-cols-2">
          <MoneySetting label={t('settings.bills.max')} hint={t('settings.bills.maxHint')} stored={a.bill_auto_max_cents} saving={save.isPending} onSave={(bill_auto_max_cents, done) => save.mutate({ bill_auto_max_cents }, { onSuccess: done })} />
          <MoneySetting label={t('settings.bills.high')} hint={t('settings.bills.highHint')} stored={a.bill_high_cents} saving={save.isPending} onSave={(bill_high_cents, done) => save.mutate({ bill_high_cents }, { onSuccess: done })} />
        </div>
        {save.isError && <ErrorState error={save.error} />}
      </div>
    </Card>
  )
}
