import { useState } from 'react'
import { CircleCheck, Link2, Plus, Sparkles, Trash, Undo2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { BankTxDetail, BankTxOptions } from '../../../server/routes/bank'
import {
  Badge, Button, ConfirmStep, Dialog, EmptyState, ErrorState, Field, IconButton, MoneyInput, Select, Skeleton, TextInput, useToast,
} from '../../components/ui'
import { EntryView } from '../../features/drill'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { addSplit, allocated, fromProposal, remaining, toAllocations, togglePick, type Allocation, type Draft, type Split } from './logic'

/** One bank line: explain it while it is open, see and undo what it was booked to once it is processed. */
export function LineDialog({ id, onClose }: { id: number | null; onClose: () => void }) {
  const { t } = useI18n()
  return (
    <Dialog size="lg" open={id != null} onClose={onClose} title={t('bank.dlg.title')}>
      {id != null && <Body key={id} id={id} onClose={onClose} />}
    </Dialog>
  )
}

function Body({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<BankTxDetail>(`/bank/transactions/${id}`)
  if (q.isPending) return <Skeleton className="h-64 w-full" />
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  const { transaction: tx, account } = q.data
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="font-semibold">{tx.counterparty_name ?? tx.description}</p>
          <p className="text-ink-2">
            {fmt.date(tx.date, 'long')} · {account.name}
          </p>
          {tx.counterparty_iban && <p className="text-xs text-ink-3 tabular-nums">{tx.counterparty_iban}</p>}
          {tx.counterparty_name && tx.description && <p className="mt-1 break-words text-ink-2">{tx.description}</p>}
        </div>
        <p className={cx('text-xl font-semibold whitespace-nowrap tabular-nums', tx.amount_cents > 0 && 'text-ok')}>
          <span className="mr-1.5 text-xs font-medium text-ink-3">{t(tx.amount_cents > 0 ? 'bank.in' : 'bank.out')}</span>
          {fmt.money(Math.abs(tx.amount_cents))}
        </p>
      </div>
      {tx.status === 'reconciled' ? <Reconciled detail={q.data} onClose={onClose} /> : tx.manual ? <EmptyState title={t('bank.dlg.void')} /> : <Explain detail={q.data} onClose={onClose} />}
    </div>
  )
}

function Explain({ detail, onClose }: { detail: BankTxDetail; onClose: () => void }) {
  const q = useApiQuery<BankTxOptions>(`/bank/transactions/${detail.transaction.id}/options`)
  if (q.isPending) return <Skeleton className="h-48 w-full" />
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return <ExplainForm detail={detail} options={q.data} onClose={onClose} />
}

function ExplainForm({ detail, options, onClose }: { detail: BankTxDetail; options: BankTxOptions; onClose: () => void }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const tx = detail.transaction
  const bank = tx.amount_cents
  const base = detail.account.currency
  const [draft, setDraft] = useState<Draft>(() => fromProposal(detail.proposal?.payload, options.invoices.map((i) => i.invoice_id), options.accounts.map((a) => a.id)))
  const [prefilled] = useState(() => allocated(draft) > 0)
  const [find, setFind] = useState('')
  const reconcile = useApiMutation((allocations: Allocation[]) => api.post<BankTxDetail>(`/bank/transactions/${tx.id}/reconcile`, { allocations }))
  const link = useApiMutation((manual_tx_id: number) => api.post<BankTxDetail>(`/bank/transactions/${tx.id}/link`, { manual_tx_id }))

  const name = (x: { name_nl: string; name_en: string }) => (lang === 'nl' ? x.name_nl : x.name_en)
  const accountOptions = options.accounts.map((a) => ({ value: a.id, label: `${a.code} ${name(a)}` }))
  // shortcut: money in offers the sales situations, money out the purchase ones; a refund with btw (the other direction) needs a manual entry
  const taxOptions = [{ value: 0, label: t('bank.dlg.tax.none') }, ...options.tax_codes.filter((k) => k.direction === (bank > 0 ? 'sale' : 'purchase')).map((k) => ({ value: k.id, label: name(k) }))]
  const needle = find.trim().toLowerCase()
  const picked = (invoiceId: number) => draft.picks.find((p) => p.invoice_id === invoiceId)
  const invoices = options.invoices.filter((i) => !needle || picked(i.invoice_id) || `${i.number} ${i.external_ref ?? ''} ${i.contact_name}`.toLowerCase().includes(needle))
  const setSplit = (id: number, patch: Partial<Split>) => setDraft((d) => ({ ...d, splits: d.splits.map((s) => (s.id === id ? { ...s, ...patch } : s)) }))

  const rest = remaining(bank, draft)
  const allocations = toAllocations(draft, bank)
  const targets = [
    ...draft.picks.map((p) => t('bank.dlg.target.invoice', { number: options.invoices.find((i) => i.invoice_id === p.invoice_id)?.number ?? '' })),
    ...draft.splits.map((s) => accountOptions.find((a) => a.value === s.account_id)?.label ?? ''),
  ]

  return (
    <>
      {prefilled && (
        <p className="flex items-start gap-2 rounded-md bg-brand-soft px-3 py-2 text-brand">
          <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden />
          {t('bank.dlg.suggested')}
        </p>
      )}

      {options.manual_matches.length > 0 && (
        <section className="rounded-lg border border-line-strong p-3">
          <h3 className="font-semibold">{t('bank.dlg.manual.title')}</h3>
          <p className="text-ink-2">{t('bank.dlg.manual.text')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {options.manual_matches.map((m) => (
              <Button
                key={m.id}
                wrap
                icon={Link2}
                loading={link.isPending && link.variables === m.id}
                disabled={link.isPending || reconcile.isPending}
                onClick={() =>
                  link.mutate(m.id, {
                    onSuccess: () => {
                      onClose() // a toast sits under an open dialog
                      toast(t('bank.dlg.linked'))
                    },
                  })
                }
              >
                {t('bank.dlg.manual.link', { date: fmt.date(m.date) })}
                {m.description && ` · ${m.description}`}
              </Button>
            ))}
          </div>
          {link.isError && (
            <div className="mt-2">
              <ErrorState error={link.error} />
            </div>
          )}
        </section>
      )}

      <section>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t('bank.dlg.invoices')}</h3>
          {options.invoices.length > 8 && (
            <TextInput type="search" className="w-full md:w-56" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t('bank.dlg.invoices.search')} aria-label={t('bank.dlg.invoices.search')} />
          )}
        </div>
        {invoices.length === 0 ? (
          <p className="rounded-md border px-3 py-4 text-center text-ink-3">{t('bank.dlg.invoices.none')}</p>
        ) : (
          <ul className="max-h-72 overflow-y-auto rounded-md border">
            {invoices.map((i) => {
              const pick = picked(i.invoice_id)
              return (
                <li key={i.invoice_id} className={cx('flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 last:border-b-0', pick && 'bg-brand-soft/40')}>
                  <label className="flex min-h-10 min-w-0 flex-1 basis-56 cursor-pointer items-center gap-3">
                    <input
                      type="checkbox"
                      className="size-4 shrink-0 accent-brand"
                      checked={!!pick}
                      onChange={() => setDraft((d) => togglePick(d, { invoice_id: i.invoice_id, open_cents: i.open_cents, foreign: i.currency !== base }, bank))}
                    />
                    <span className="min-w-0">
                      <span className="font-medium tabular-nums">{i.number}</span> {i.contact_name}{' '}
                      {i.credit_note && <Badge>{t('bank.dlg.creditNote')}</Badge>}
                      <span className="block text-xs text-ink-2 tabular-nums">
                        {t('bank.dlg.invoice.meta', { due: fmt.date(i.due_date), open: fmt.money(i.open_fc, i.currency) })}
                        {i.currency !== base && ` ${t('bank.dlg.invoice.base', { amount: fmt.money(i.open_cents) })}`}
                      </span>
                      {i.reasons.length > 0 && (
                        <span className="flex items-start gap-1 text-xs text-ok">
                          <CircleCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                          {i.reasons.map((r) => tl(r.text)).join(' · ')}
                        </span>
                      )}
                    </span>
                  </label>
                  {pick && (
                    <div className="w-36">
                      <MoneyInput
                        currency={base}
                        aria-label={t('bank.dlg.amountFor', { number: i.number })}
                        value={pick.amount_cents}
                        onChange={(amount_cents) => setDraft((d) => ({ ...d, picks: d.picks.map((p) => (p.invoice_id === i.invoice_id ? { ...p, amount_cents } : p)) }))}
                      />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold">{t('bank.dlg.accounts')}</h3>
            <p className="text-xs text-ink-3">{t('bank.dlg.accounts.hint')}</p>
          </div>
          <Button size="sm" icon={Plus} onClick={() => setDraft((d) => addSplit(d, bank))}>
            {t('bank.dlg.addSplit')}
          </Button>
        </div>
        <div className="space-y-2">
          {draft.splits.map((s) => (
            <div key={s.id} className="grid grid-cols-2 items-end gap-2 rounded-md border p-2 md:grid-cols-[minmax(0,2fr)_9rem_minmax(0,1.5fr)_minmax(0,1.5fr)_auto]">
              <Field label={t('bank.dlg.account')} required className="col-span-2 md:col-span-1">
                <Select options={accountOptions} value={s.account_id} onChange={(account_id) => setSplit(s.id, { account_id })} />
              </Field>
              <Field label={t('bank.dlg.amount')} required>
                <MoneyInput currency={base} value={s.amount_cents} onChange={(amount_cents) => setSplit(s.id, { amount_cents })} />
              </Field>
              <Field label={t('bank.dlg.tax')}>
                <Select options={taxOptions} value={s.tax_code_id ?? 0} onChange={(v) => setSplit(s.id, { tax_code_id: v || null })} title={t('bank.dlg.tax.hint')} />
              </Field>
              <Field label={t('bank.dlg.memo')} className="col-span-2 md:col-span-1">
                <TextInput value={s.memo} maxLength={300} onChange={(e) => setSplit(s.id, { memo: e.target.value })} />
              </Field>
              <IconButton icon={Trash} label={t('bank.dlg.remove')} className="col-span-2 justify-self-end md:col-span-1" onClick={() => setDraft((d) => ({ ...d, splits: d.splits.filter((x) => x.id !== s.id) }))} />
            </div>
          ))}
          {draft.splits.some((s) => s.tax_code_id != null) && <p className="text-xs text-ink-3">{t('bank.dlg.tax.hint')}</p>}
        </div>
      </section>

      {/* stays in view under a long list of invoices */}
      <div className="sticky -bottom-4 -mx-4 -mb-4 space-y-2 border-t bg-surface px-4 py-3">
        {reconcile.isError && <ErrorState error={reconcile.error} />}
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p className="tabular-nums" aria-live="polite">
            {t('bank.dlg.sum', { done: fmt.money(allocated(draft)), total: fmt.money(Math.abs(bank)) })}
            <span className={cx('block font-medium', rest === 0 ? 'text-ok' : rest < 0 ? 'text-danger' : 'text-warn')}>
              {rest === 0 ? t('bank.dlg.exact') : rest > 0 ? t('bank.dlg.rest', { amount: fmt.money(rest) }) : t('bank.dlg.over', { amount: fmt.money(-rest) })}
            </span>
          </p>
          <Button
            variant="primary"
            wrap
            className="max-w-full"
            disabled={!allocations || link.isPending}
            loading={reconcile.isPending}
            onClick={() =>
              allocations &&
              reconcile.mutate(allocations, {
                onSuccess: () => {
                  onClose()
                  toast(t('bank.approved'))
                },
              })
            }
          >
            {allocations ? t('bank.dlg.confirm', { amount: fmt.money(Math.abs(bank)), targets: targets.join(', ') }) : t(rest === 0 ? 'bank.dlg.confirm.incomplete' : 'bank.dlg.confirm.idle')}
          </Button>
        </div>
      </div>
    </>
  )
}

function Reconciled({ detail, onClose }: { detail: BankTxDetail; onClose: () => void }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const [undoing, setUndoing] = useState(false)
  const tx = detail.transaction
  const undo = useApiMutation(() => api.post<BankTxDetail>(`/bank/transactions/${tx.id}/unreconcile`))
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="ok" icon={CircleCheck}>
          {t('bank.rec.status')}
        </Badge>
        {!!tx.manual && <Badge title={t('bank.manualHint')}>{t('bank.manual')}</Badge>}
      </div>
      {detail.payments.length > 0 && (
        <ul className="rounded-md border">
          {detail.payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 border-b px-3 py-2 last:border-b-0">
              <span>
                <span className="text-ink-2">{t('bank.rec.settles')} </span>
                <Link to={`/${p.invoice_kind === 'sale' ? 'sales' : 'purchases'}/${p.invoice_id}`} onClick={onClose} className={cx(TOUCH, 'font-medium text-brand underline underline-offset-2')}>
                  {p.invoice_number}
                </Link>{' '}
                {p.contact_name}
              </span>
              <span className="whitespace-nowrap tabular-nums">{fmt.money(Math.abs(p.amount_cents))}</span>
            </li>
          ))}
        </ul>
      )}
      {detail.journal_entry_id != null && <EntryView id={detail.journal_entry_id} onNavigate={onClose} />}
      {undoing ? (
        <ConfirmStep
          summary={t('bank.rec.undo.summary')}
          confirmLabel={t('bank.rec.undo.confirm', { amount: fmt.money(Math.abs(tx.amount_cents)) })}
          busy={undo.isPending}
          error={undo.error}
          onCancel={() => setUndoing(false)}
          onConfirm={() =>
            undo.mutate(undefined, {
              onSuccess: () => {
                onClose()
                toast(t('bank.undone'), { tone: 'info' })
              },
            })
          }
        />
      ) : (
        <div className="flex justify-end">
          <Button icon={Undo2} onClick={() => setUndoing(true)}>
            {t('bank.rec.undo')}
          </Button>
        </div>
      )}
    </>
  )
}
