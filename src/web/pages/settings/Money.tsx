import { useState } from 'react'
import { Plus } from 'lucide-react'
import { localToday } from '../../../shared/dates'
import type { BankAccountView, FxRate } from '../../../server/routes/settings'
import { Button, Card, DateInput, ErrorState, Field, Select, Skeleton, Table, TextInput, useToast, type Column } from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { CURRENCIES, parseRate, rateText } from './logic'

/** Bankrekeningen: the accounts bank files are imported for; each gets its own ledger account. */
export function BankAccountsCard() {
  const { t } = useI18n()
  const toast = useToast()
  const q = useApiQuery<BankAccountView[]>('/settings/bank-accounts')
  const [form, setForm] = useState({ name: '', iban: '' })
  const add = useApiMutation((f: typeof form) => api.post<BankAccountView>('/settings/bank-accounts', { name: f.name.trim(), iban: f.iban.trim() }))
  const columns: Column<BankAccountView>[] = [
    { key: 'name', header: t('settings.bank.name'), value: (b) => b.name },
    { key: 'iban', header: 'IBAN', value: (b) => b.iban, className: 'whitespace-nowrap tabular-nums' },
    { key: 'currency', header: t('settings.bank.currency'), value: (b) => b.currency },
    { key: 'account', header: t('settings.bank.ledger'), value: (b) => b.account_code, className: 'tabular-nums' },
  ]
  return (
    <Card flush title={t('settings.bank.title')}>
      {q.data ? (
        <Table columns={columns} rows={q.data} rowKey={(b) => b.id} csvName="bankrekeningen" maxHeight="none" empty={t('settings.bank.none')} />
      ) : q.isPending ? (
        <Skeleton className="m-3 h-20" />
      ) : (
        <div className="p-3">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      )}
      <form
        className="space-y-3 border-t p-4"
        onSubmit={(e) => {
          e.preventDefault()
          add.mutate(form, {
            onSuccess: (b) => {
              setForm({ name: '', iban: '' })
              toast(t('settings.bank.added', { name: b.name }))
            },
          })
        }}
      >
        <div className="grid items-end gap-3 md:grid-cols-[1fr_1fr_auto]">
          <Field label={t('settings.bank.name')}>
            <TextInput value={form.name} maxLength={80} placeholder={t('settings.bank.namePlaceholder')} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <Field label="IBAN">
            <TextInput value={form.iban} maxLength={40} onChange={(e) => setForm({ ...form, iban: e.target.value })} />
          </Field>
          <Button type="submit" icon={Plus} loading={add.isPending} disabled={!form.name.trim() || !form.iban.trim()}>
            {t('settings.bank.add')}
          </Button>
        </div>
        {add.isError && <ErrorState error={add.error} />}
      </form>
    </Card>
  )
}

/** Wisselkoersen: what one unit of a foreign currency is worth; an invoice uses the latest rate on or before its date. */
export function FxCard() {
  const { t, lang } = useI18n()
  const meta = useMeta().data
  const base = meta?.company?.base_currency ?? 'EUR'
  const q = useApiQuery<FxRate[]>('/settings/fx')
  const [form, setForm] = useState<{ currency: string | null; date: string | null; rate: string }>({ currency: null, date: null, rate: '' })
  const set = useApiMutation((r: FxRate) => api.put<FxRate[]>('/settings/fx', r))
  const date = form.date ?? meta?.today ?? localToday()
  const rate = parseRate(form.rate)
  const currencies = [...new Set([...CURRENCIES, ...(q.data ?? []).map((r) => r.currency)])].filter((c) => c !== base)
  const columns: Column<FxRate>[] = [
    { key: 'currency', header: t('settings.fx.currency'), value: (r) => r.currency },
    { key: 'date', header: t('settings.fx.date'), value: (r) => r.date, format: 'date' },
    { key: 'rate', header: t('settings.fx.rate', { base }), value: (r) => rateText(r.rate_micro, lang), align: 'right', className: 'tabular-nums', cell: (r) => `1 ${r.currency} = ${rateText(r.rate_micro, lang)} ${base}` },
  ]
  return (
    <Card flush title={t('settings.fx.title')}>
      <p className="px-4 pt-3 text-ink-2">{t('settings.fx.text')}</p>
      {q.data ? (
        <Table columns={columns} rows={q.data} rowKey={(r) => `${r.currency}|${r.date}`} csvName="wisselkoersen" maxHeight="20rem" empty={t('settings.fx.none')} />
      ) : q.isPending ? (
        <Skeleton className="m-3 h-20" />
      ) : (
        <div className="p-3">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      )}
      <form
        className="space-y-3 border-t p-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (form.currency && rate) set.mutate({ currency: form.currency, date, rate_micro: rate }, { onSuccess: () => setForm({ ...form, rate: '' }) })
        }}
      >
        <div className="grid grid-cols-2 items-end gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
          <Field label={t('settings.fx.currency')}>
            <Select value={form.currency} onChange={(currency) => setForm({ ...form, currency })} options={currencies.map((c) => ({ value: c, label: c }))} />
          </Field>
          <Field label={t('settings.fx.date')}>
            <DateInput value={date} onChange={(d) => setForm({ ...form, date: d })} />
          </Field>
          <Field label={t('settings.fx.worth', { currency: form.currency ?? '…', base })}>
            <TextInput className="text-right tabular-nums" inputMode="decimal" value={form.rate} placeholder={rateText(920_000, lang)} aria-invalid={form.rate.trim() !== '' && rate == null ? true : undefined} onChange={(e) => setForm({ ...form, rate: e.target.value })} />
          </Field>
          <Button type="submit" icon={Plus} loading={set.isPending} disabled={!form.currency || rate == null}>
            {t('settings.fx.add')}
          </Button>
        </div>
        {set.isError && <ErrorState error={set.error} />}
      </form>
    </Card>
  )
}
