// Quick fixes to a bill or invoice proposal before approving it: choices from lists, totals from the server.
// Anything more (extra lines, notes) is done in the draft that approval makes.
import { useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import type { InvoiceDisplay, ProposalView } from '../../../server/routes/ai'
import type { ContactRow } from '../../../server/routes/contacts'
import type { InvoiceDefaults, InvoicePreview } from '../../../server/routes/invoices'
import type { ItemRow } from '../../../server/routes/items'
import type { InvoiceProposalPayload } from '../../../shared/types'
import { Button, DateInput, ErrorState, Field, IconButton, MoneyInput, QtyInput, Select, TextInput } from '../../components/ui'
import { api, useApiQuery, type ApiFailure } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { patchLine, previewInput, setContact } from './logic'

const NEW_CONTACT = 0 // pick-list value for "create the contact read from the document"
const NO_ITEM = 0

export interface EditorProps {
  p: ProposalView
  display: InvoiceDisplay
  busy: boolean
  error: unknown
  onApprove: (payload: InvoiceProposalPayload) => void
  onCancel: () => void
}

export function Editor({ p, display, busy, error, onApprove, onCancel }: EditorProps) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const original = p.payload as InvoiceProposalPayload
  const [draft, setDraft] = useState(original)
  // fields holding something that is not a number yet ("12,"): the draft keeps its last good value, approving waits
  const [bad, setBad] = useState<Record<string, boolean>>({})
  const inv = draft.invoice
  const kind = inv.kind
  const named = (x: { name_nl: string; name_en: string }) => (lang === 'nl' ? x.name_nl : x.name_en)

  const contacts = useApiQuery<ContactRow[]>('/contacts', { kind: kind === 'sale' ? 'customer' : 'supplier', active: true })
  const items = useApiQuery<ItemRow[]>('/items', { active: true })
  const defaults = useApiQuery<InvoiceDefaults>('/invoices/defaults', { kind, contact_id: inv.contact_id })
  const input = previewInput(draft)
  const preview = useQuery<InvoicePreview, ApiFailure>({
    queryKey: ['/invoices/preview', input],
    queryFn: () => api.post<InvoicePreview>('/invoices/preview', input),
    enabled: input != null,
    placeholderData: keepPreviousData, // the old totals stay up while the new ones are computed
  })

  const line = (i: number, patch: Parameters<typeof patchLine>[2]) => setDraft((d) => patchLine(d, i, patch))
  const number = (key: string, apply: (v: number) => void) => (v: number | null) => {
    setBad((b) => ({ ...b, [key]: v == null || v === 0 }))
    if (v) apply(v)
  }
  const invalid = Object.values(bad).some(Boolean) || inv.lines.some((l) => !l.description.trim())
  const totals = input && !preview.isError ? preview.data : undefined
  const money = (c: number) => fmt.money(c, totals?.currency ?? display.currency)

  return (
    // container queries: the editor sits in half the screen next to the source file, so the viewport says nothing about its width
    <div className="@container space-y-4">
      <div className="grid gap-3 @xs:grid-cols-2 @2xl:grid-cols-4">
        <Field label={t(kind === 'purchase' ? 'inbox.draft.supplier' : 'inbox.draft.customer')} required error={inv.contact_id == null && !draft.new_contact ? t('inbox.draft.noContact') : null}>
          <Select
            value={inv.contact_id ?? (draft.new_contact ? NEW_CONTACT : null)}
            onChange={(id) => setDraft((d) => setContact(d, original, id === NEW_CONTACT ? null : id))}
            options={[
              ...(original.new_contact ? [{ value: NEW_CONTACT, label: t('inbox.edit.newContact', { name: original.new_contact.name }) }] : []),
              ...(contacts.data ?? []).map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
        </Field>
        <Field label={t('inbox.draft.date')} required>
          <DateInput value={inv.issue_date} onChange={(v) => v && setDraft((d) => ({ ...d, invoice: { ...d.invoice, issue_date: v } }))} />
        </Field>
        <Field label={t('inbox.draft.due')} hint={inv.due_date ? undefined : t('inbox.draft.dueByTerms')}>
          <DateInput value={inv.due_date ?? null} min={inv.issue_date} onChange={(v) => setDraft((d) => ({ ...d, invoice: { ...d.invoice, due_date: v } }))} />
        </Field>
        <Field label={t('inbox.draft.ref')}>
          <TextInput value={inv.external_ref ?? ''} maxLength={60} onChange={(e) => setDraft((d) => ({ ...d, invoice: { ...d.invoice, external_ref: e.target.value || null } }))} />
        </Field>
      </div>

      <ul className="space-y-3">
        {inv.lines.map((l, i) => (
          // the index is the key: lines have no id, and removing one remounts the rest with their own values
          <li key={`${i}/${inv.lines.length}`} className="grid gap-3 rounded-md border p-3 @xs:grid-cols-2 @3xl:grid-cols-6">
            <Field label={t('inbox.draft.description')} required className="@xs:col-span-2">
              <TextInput value={l.description} maxLength={300} aria-invalid={!l.description.trim() || undefined} onChange={(e) => line(i, { description: e.target.value })} />
            </Field>
            <Field label={t('inbox.edit.item')}>
              <Select
                value={l.item_id ?? NO_ITEM}
                onChange={(id) => line(i, { item_id: id === NO_ITEM ? null : id })}
                options={[{ value: NO_ITEM, label: t('inbox.draft.noItem') }, ...(items.data ?? []).map((it) => ({ value: it.id, label: `${it.sku} ${named(it)}` }))]}
              />
            </Field>
            <Field label={t('inbox.edit.qty')} required>
              <QtyInput value={l.qty_milli} onChange={number(`q${i}`, (v) => line(i, { qty_milli: v }))} />
            </Field>
            <Field label={t('inbox.edit.price')} required>
              <MoneyInput
                currency={display.currency}
                value={l.unit_price_fc}
                onChange={(v) => {
                  setBad((b) => ({ ...b, [`p${i}`]: v == null || v < 0 }))
                  if (v != null && v >= 0) line(i, { unit_price_fc: v })
                }}
              />
            </Field>
            <div className="flex items-end justify-between gap-2">
              <p className="pb-2 text-right font-medium tabular-nums">{totals?.lines[i] ? money(totals.lines[i].net_fc) : ''}</p>
              {inv.lines.length > 1 && (
                <IconButton
                  icon={Trash2}
                  label={t('inbox.edit.removeLine')}
                  onClick={() => {
                    setBad({})
                    setDraft((d) => ({ ...d, invoice: { ...d.invoice, lines: d.invoice.lines.filter((_, j) => j !== i) } }))
                  }}
                />
              )}
            </div>
            <Field label={t('inbox.edit.account')} hint={l.item_id != null ? t('inbox.edit.accountOfItem') : undefined} className="@3xl:col-span-3">
              <Select
                // no account chosen: show the one the server will use (the product's, else this contact's usual one)
                value={l.account_id ?? totals?.lines[i]?.account_id ?? display.lines[i]?.account?.id ?? null}
                onChange={(id) => line(i, { account_id: id })}
                options={(defaults.data?.accounts ?? []).map((a) => ({ value: a.id, label: `${a.code} ${named(a)}` }))}
              />
            </Field>
            <Field label={t('inbox.edit.tax')} className="@3xl:col-span-3">
              <Select value={l.tax_code_id} onChange={(id) => line(i, { tax_code_id: id })} options={(defaults.data?.tax_codes ?? []).map((x) => ({ value: x.id, label: named(x) }))} />
            </Field>
          </li>
        ))}
      </ul>

      {[contacts, items, defaults].map((q, i) => q.isError && <ErrorState key={i} error={q.error} onRetry={() => q.refetch()} />)}
      {input == null ? (
        <p className="text-ink-2">{t('inbox.edit.noPreview')}</p>
      ) : preview.isError ? (
        <ErrorState error={preview.error} />
      ) : (
        totals && (
          <div className="ml-auto max-w-xs space-y-0.5 tabular-nums">
            <div className="flex justify-between gap-6">
              <span className="text-ink-2">{t('inbox.draft.net')}</span>
              <span>{money(totals.net_fc)}</span>
            </div>
            <div className="flex justify-between gap-6">
              <span className="text-ink-2">{t('inbox.draft.tax')}</span>
              <span>{money(totals.tax_fc)}</span>
            </div>
            <div className="flex justify-between gap-6 border-t pt-1 font-semibold">
              <span>{t('inbox.draft.gross')}</span>
              <span>{money(totals.gross_fc)}</span>
            </div>
          </div>
        )
      )}
      {totals && totals.issues.length > 0 && (
        <ul className="space-y-1 rounded-md bg-warn-soft px-3 py-2">
          {totals.issues.map((issue) => (
            <li key={issue.code}>{tl(issue.text)}</li>
          ))}
        </ul>
      )}

      {error != null && <ErrorState error={error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" wrap loading={busy} disabled={invalid || (inv.contact_id == null && !draft.new_contact) || (input != null && (preview.isError || preview.isFetching))} onClick={() => onApprove(draft)}>
          {totals ? t('inbox.edit.approve', { gross: money(totals.gross_fc), tax: money(totals.tax_fc) }) : t('inbox.edit.approveNoTotal')}
        </Button>
      </div>
    </div>
  )
}
