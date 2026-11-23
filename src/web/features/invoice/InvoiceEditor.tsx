import { useEffect, useRef, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Plus, Trash, UserPlus } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { ContactRow } from '../../../server/routes/contacts'
import type { InvoiceDefaults, InvoicePreview, InvoiceView } from '../../../server/routes/invoices'
import type { ItemRow } from '../../../server/routes/items'
import { addDays } from '../../../shared/dates'
import type { InvoiceInput } from '../../../shared/types'
import { Button, Card, DateInput, Dialog, ErrorState, Field, IconButton, MoneyInput, PageHeader, QtyInput, Select, Skeleton, TextInput, inputClass } from '../../components/ui'
import { api, useApiMutation, useApiQuery, type ApiFailure } from '../../lib/api'
import { cx } from '../../lib/cx'
import { decimalText, useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { ContactForm } from '../../pages/contacts/ContactForm'
import { baseRoute, blankDoc, blankLine, docGap, formOf, isBlank, issuePlace, lineGap, listRoute, pickItem, toInput, withDefaults, type DocForm, type Kind, type LineForm } from './model'
import { IssueList, PickList, useDebounced } from './parts'

// one line: a card of fields on a phone, one row on a wide screen (where the header row carries the labels)
const ROW =
  'grid grid-cols-2 gap-2 lg:grid-cols-[minmax(9rem,1.3fr)_minmax(10rem,1.7fr)_6rem_7.5rem_5rem_minmax(7.5rem,1fr)_minmax(8rem,1fr)_7rem_2.5rem] lg:items-start'
const LABEL = 'mb-1 block text-xs font-medium text-ink-2'

/** A new document, or a stored draft (`view`). Saves a draft; booking is a separate step on the detail page. */
export function InvoiceEditor({ kind, view }: { kind: Kind; view?: InvoiceView }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const meta = useMeta().data
  const base = meta?.company?.base_currency ?? 'EUR'

  const [form, setForm] = useState<DocForm>(() => (view ? formOf(view) : blankDoc(Number(params.get('contact')) || null)))
  const [d, setD] = useState<InvoiceDefaults>() // the last defaults that arrived: the pick-lists stay while the next contact's load
  const [adding, setAdding] = useState(false)
  const [tried, setTried] = useState(false) // gaps are only pointed out after a first attempt to save

  const defaults = useApiQuery<InvoiceDefaults>('/invoices/defaults', { kind, contact_id: form.contact_id })
  const items = useApiQuery<ItemRow[]>('/items', { active: true })
  const contacts = useApiQuery<ContactRow[]>('/contacts', { kind: kind === 'sale' ? 'customer' : 'supplier', active: true })

  const appliedFor = useRef<number | null | undefined>(undefined)
  useEffect(() => {
    const fresh = defaults.data
    if (!fresh || !items.data) return
    const retax = appliedFor.current !== undefined && appliedFor.current !== fresh.contact_id
    appliedFor.current = fresh.contact_id
    setD(fresh)
    setForm((f) => withDefaults(f, fresh, items.data, retax))
  }, [defaults.data, items.data])

  const currency = form.currency ?? d?.currency ?? base
  const foreign = currency !== base
  const tableRate = d?.currency === currency ? d.fx_rate_micro : null
  const rateMissing = foreign && form.fx_rate_micro == null && tableRate == null
  const gap = docGap(form)
  const out = rateMissing ? null : toInput(kind, form)

  // one string for the debounce and the query key; it carries the line keys so the answer is matched to the lines it was asked for
  const asked = useDebounced(out ? JSON.stringify(out) : null)
  const preview = useQuery<InvoicePreview & { keys: number[] }, ApiFailure>({
    queryKey: ['/invoices/preview', asked],
    queryFn: async () => {
      const { input, keys } = JSON.parse(asked!) as { input: InvoiceInput; keys: number[] }
      return { ...(await api.post<InvoicePreview>('/invoices/preview', input)), keys }
    },
    enabled: asked != null,
    placeholderData: keepPreviousData,
  })
  const p = out ? preview.data : undefined
  const netOf = (l: LineForm) => p?.lines[p.keys.indexOf(l.key)]?.net_fc
  const issues = p?.issues ?? []

  const save = useApiMutation((input: InvoiceInput) => (view ? api.put<InvoiceView>(`/invoices/${view.invoice.id}`, input) : api.post<InvoiceView>('/invoices', input)))
  const submit = (thenPost: boolean) => {
    setTried(true)
    if (out) save.mutate(out.input, { onSuccess: (v) => navigate(`${baseRoute(kind)}/${v.invoice.id}${thenPost ? '?post=1' : ''}`, { replace: !!view }) })
  }

  const setLine = (key: number, patch: Partial<LineForm>) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }))
  // a new contact brings its own currency, rate and payment term
  const setContact = (id: number | null) => setForm((f) => ({ ...f, contact_id: id, currency: null, fx_rate_micro: null, due_date: null }))

  const name = (x: { name_nl: string; name_en: string }) => (lang === 'nl' ? x.name_nl : x.name_en)
  const known = contacts.data ?? []
  const contactOptions = (view && !known.some((c) => c.id === view.contact.id) ? [view.contact, ...known] : known).map((c) => ({ id: c.id, label: c.name, hint: c.city ?? undefined }))
  const itemOptions = (items.data ?? []).map((i) => ({ id: i.id, label: name(i), hint: i.sku }))
  const taxOptions = (d?.tax_codes ?? []).map((c) => ({ value: c.id, label: name(c) }))
  const accountOptions = (d?.accounts ?? []).map((a) => ({ value: a.id, label: name(a) }))
  const back = view ? `${baseRoute(kind)}/${view.invoice.id}` : listRoute(kind)

  if (!d && defaults.isError) return <ErrorState error={defaults.error} onRetry={() => defaults.refetch()} />

  return (
    <>
      <PageHeader title={t(view ? `sales.edit.${kind}` : kind === 'sale' ? 'sales.new' : 'purchases.new')} back={back} />
      <div className="space-y-4">
        <Card>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <div className="md:col-span-2">
              <span className={LABEL}>
                {t(`sales.contact.${kind}`)}
                <span className="text-danger"> *</span>
              </span>
              <PickList
                label={t(`sales.contact.${kind}`)}
                options={contactOptions}
                value={form.contact_id}
                onChange={setContact}
                invalid={tried && gap === 'contact'}
                footer={(close) => (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={UserPlus}
                    className="w-full justify-start!"
                    onClick={() => {
                      close()
                      setAdding(true)
                    }}
                  >
                    {t(`sales.contact.add.${kind}`)}
                  </Button>
                )}
              />
              {tried && gap === 'contact' && <span className="mt-1 block text-xs text-danger">{t(`sales.gap.contact.${kind}`)}</span>}
              <IssueList issues={issues.filter((i) => issuePlace(i.code) === 'contact')} />
            </div>
            <Field label={t(`sales.date.${kind}`)} required error={tried && gap === 'date' ? t('sales.gap.date') : null}>
              <DateInput value={form.issue_date} min={meta?.lock_date ? addDays(meta.lock_date, 1) : undefined} onChange={(v) => setForm((f) => ({ ...f, issue_date: v }))} />
            </Field>
            <Field label={t('sales.col.due')} hint={form.due_date ? t('sales.due.own') : d && form.contact_id != null ? t('sales.due.term', { n: d.payment_terms_days }) : undefined}>
              <DateInput value={form.due_date ?? p?.due_date ?? null} min={form.issue_date ?? undefined} onChange={(v) => setForm((f) => ({ ...f, due_date: v }))} />
            </Field>
            <Field label={t(`sales.ref.${kind}`)} className="md:col-span-2" hint={kind === 'purchase' ? t('sales.ref.hint') : undefined}>
              <TextInput value={form.external_ref} maxLength={60} onChange={(e) => setForm((f) => ({ ...f, external_ref: e.target.value }))} />
            </Field>
            {foreign && (
              // shortcut: an own rate is typed with three decimals; widen the field when a currency needs more
              <Field
                label={t('sales.fx.label', { currency, base })}
                className="md:col-span-2"
                required={tableRate == null}
                error={tried && rateMissing ? t('sales.fx.missing') : null}
                hint={tableRate != null ? t('sales.fx.table', { rate: decimalText(tableRate, 6, lang) }) : t('sales.fx.missing')}
              >
                <QtyInput value={form.fx_rate_micro == null ? null : Math.round(form.fx_rate_micro / 1000)} onChange={(v) => setForm((f) => ({ ...f, fx_rate_micro: v && v > 0 ? v * 1000 : null }))} unit={base} />
              </Field>
            )}
          </div>
        </Card>

        <Card title={t('sales.lines')}>
          {!d ? (
            <Skeleton className="h-24 w-full" />
          ) : (
            <div className="space-y-3 lg:space-y-2">
              <div className={cx(ROW, 'hidden text-xs font-medium text-ink-2 lg:grid')} aria-hidden>
                <span>{t('sales.line.item')}</span>
                <span>{t('sales.line.description')}</span>
                <span className="text-right">{t('sales.line.qty')}</span>
                <span className="text-right">{t('sales.line.price')}</span>
                <span className="text-right">{t('sales.line.discount')}</span>
                <span>{t('sales.line.tax')}</span>
                <span>{t(`sales.line.account.${kind}`)}</span>
                <span className="text-right">{t('sales.line.net')}</span>
              </div>
              {form.lines.map((l, index) => {
                const missing = tried && !isBlank(l) ? lineGap(l) : null
                const net = netOf(l)
                return (
                  <div key={l.key} className={cx(ROW, 'rounded-md border p-2 lg:border-0 lg:p-0 lg:[&>*>span:first-child]:sr-only')}>
                    <div className="col-span-2 lg:col-span-1">
                      <span className={LABEL}>{t('sales.line.item')}</span>
                      <PickList
                        label={t('sales.line.item')}
                        placeholder={t('sales.line.free')}
                        clearable
                        options={itemOptions}
                        value={l.item_id}
                        onChange={(id) => {
                          const item = items.data?.find((i) => i.id === id)
                          setLine(l.key, item ? pickItem(l, item, d, lang, !foreign) : { item_id: null, unit: null, account_id: d.account_id })
                        }}
                      />
                    </div>
                    <Field label={t('sales.line.description')} className="col-span-2 lg:col-span-1">
                      <TextInput value={l.description} maxLength={300} aria-invalid={missing === 'description' || undefined} onChange={(e) => setLine(l.key, { description: e.target.value })} />
                    </Field>
                    <Field label={t('sales.line.qty')}>
                      <QtyInput value={l.qty_milli} aria-invalid={missing === 'qty' || undefined} unit={l.unit ? t(`sales.unit.${l.unit}`) : undefined} onChange={(v) => setLine(l.key, { qty_milli: v })} />
                    </Field>
                    <Field label={t('sales.line.price')}>
                      <MoneyInput value={l.unit_price_fc} currency={currency} aria-invalid={missing === 'price' || undefined} onChange={(v) => setLine(l.key, { unit_price_fc: v })} />
                    </Field>
                    <Field label={t('sales.line.discount')}>
                      {/* typed as a percentage (thousandths), stored as basis points */}
                      <QtyInput value={l.discount_bp * 10} unit="%" onChange={(v) => setLine(l.key, { discount_bp: Math.min(10_000, Math.max(0, Math.round((v ?? 0) / 10))) })} />
                    </Field>
                    <Field label={t('sales.line.tax')}>
                      <Select options={taxOptions} value={l.tax_code_id} aria-invalid={missing === 'tax' || undefined} onChange={(v) => setLine(l.key, { tax_code_id: v })} />
                    </Field>
                    <Field label={t(`sales.line.account.${kind}`)} className="col-span-2 lg:col-span-1">
                      {l.item_id == null ? (
                        <Select options={accountOptions} value={l.account_id} onChange={(v) => setLine(l.key, { account_id: v })} />
                      ) : (
                        <TextInput disabled value={t('sales.line.accountOfItem')} />
                      )}
                    </Field>
                    <div>
                      <span className={LABEL}>{t('sales.line.net')}</span>
                      <span className={cx('flex h-10 items-center justify-end tabular-nums md:h-9', preview.isPlaceholderData && 'text-ink-3')}>{net == null ? '—' : fmt.money(net, currency)}</span>
                    </div>
                    <div className="flex items-end justify-end lg:items-start">
                      <IconButton
                        icon={Trash}
                        label={t('sales.line.remove', { n: index + 1 })}
                        disabled={form.lines.length === 1 && isBlank(l)}
                        onClick={() => setForm((f) => ({ ...f, lines: f.lines.length === 1 ? [{ ...blankLine(), tax_code_id: l.tax_code_id, account_id: d.account_id }] : f.lines.filter((x) => x.key !== l.key) }))}
                      />
                    </div>
                    {missing && <p className="col-span-full text-xs text-danger">{t(`sales.gap.line.${missing}`)}</p>}
                  </div>
                )
              })}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <Button icon={Plus} disabled={form.lines.length >= 200} onClick={() => setForm((f) => withDefaults({ ...f, lines: [...f.lines, blankLine()] }, d, items.data ?? [], false))}>
                  {t('sales.line.add')}
                </Button>
                {d.usual_account && form.contact_id === d.contact_id && <p className="text-xs text-ink-3">{tl(d.usual_account.text)}</p>}
              </div>
              {tried && gap === 'lines' && <p className="text-xs text-danger">{t('sales.gap.lines')}</p>}
            </div>
          )}
        </Card>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
          <Card title={t('sales.notes')}>
            <textarea aria-label={t('sales.notes')} rows={4} maxLength={2000} className={cx(inputClass, 'h-auto py-2 md:h-auto')} value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} placeholder={t(`sales.notes.hint.${kind}`)} />
            {form.document_id != null && (
              <p className="mt-2 text-xs">
                <a className="text-brand underline" href={`/api/ai/documents/${form.document_id}/file`} target="_blank" rel="noreferrer">
                  {t('sales.source.open')}
                </a>
              </p>
            )}
          </Card>
          <Card title={t('sales.totals')}>
            {!out ? (
              <p className="text-ink-3">{rateMissing && !gap ? t('sales.fx.missing') : t(`sales.gap.preview.${kind}`)}</p>
            ) : preview.isError ? (
              <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
            ) : !p ? (
              <Skeleton className="h-20 w-full" />
            ) : (
              <div className={cx(preview.isPlaceholderData && 'opacity-60')} aria-live="polite">
                <dl className="space-y-1 tabular-nums">
                  <div className="flex justify-between gap-4">
                    <dt>{t('sales.total.net')}</dt>
                    <dd>{fmt.money(p.net_fc, p.currency)}</dd>
                  </div>
                  {p.taxLines.map((x) => {
                    const code = d?.tax_codes.find((c) => c.id === x.tax_code_id)
                    return (
                      <div key={x.tax_code_id} className="flex justify-between gap-4 text-ink-2">
                        <dt>{t('sales.total.taxOn', { name: code ? name(code) : fmt.percent(x.rate_bp), base: fmt.money(x.base_fc, p.currency) })}</dt>
                        <dd>{fmt.money(x.tax_fc, p.currency)}</dd>
                      </div>
                    )
                  })}
                  <div className="flex justify-between gap-4 border-t pt-1.5 text-base font-semibold">
                    <dt>{t('sales.total.toPay')}</dt>
                    <dd>{fmt.money(p.gross_fc, p.currency)}</dd>
                  </div>
                </dl>
                <IssueList issues={issues.filter((i) => issuePlace(i.code) === 'document')} />
              </div>
            )}
          </Card>
        </div>

        {save.isError && <ErrorState error={save.error} />}
        {tried && gap && <p className="text-right text-xs text-danger">{t('sales.gap.fix')}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={() => navigate(back)}>
            {t('common.cancel')}
          </Button>
          <Button loading={save.isPending} onClick={() => submit(false)}>
            {t('sales.save.draft')}
          </Button>
          <Button variant="primary" disabled={save.isPending} onClick={() => submit(true)}>
            {t('sales.save.thenPost')}
          </Button>
        </div>
        <p className="text-right text-xs text-ink-3">{t('sales.save.hint')}</p>
      </div>

      <Dialog open={adding} onClose={() => setAdding(false)} title={t(`sales.contact.add.${kind}`)}>
        <ContactForm
          essential
          kind={kind === 'sale' ? 'customer' : 'supplier'}
          onCancel={() => setAdding(false)}
          onSaved={(c) => {
            setAdding(false)
            setContact(c.id)
          }}
        />
      </Dialog>
    </>
  )
}
