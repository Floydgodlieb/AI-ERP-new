import { useState } from 'react'
import type { Contact } from '../../../shared/types'
import { Button, ErrorState, Field, Segmented, Select, TextInput, Toggle, inputClass } from '../../components/ui'
import { ApiFailure, api, useApiMutation } from '../../lib/api'
import { LOCALE } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { COUNTRIES, CURRENCIES, blankContact, contactFormOf, contactProblems, fieldOfError, termOptions, toContactInput, type ContactField, type ContactFormState, type ContactKind } from './form'

export interface ContactFormProps {
  /** Edit this contact; without it a new one is made. */
  contact?: Contact
  /** Kind of a new contact. */
  kind?: ContactKind
  /** Only what an invoice needs (name, country, btw number, e-mail): for adding a contact while writing one. */
  essential?: boolean
  onSaved: (contact: Contact) => void
  onCancel: () => void
}

/** New or edit. Messages of the server (a wrong IBAN, btw or KVK number) appear next to their field. */
export function ContactForm({ contact, kind = 'customer', essential, onSaved, onCancel }: ContactFormProps) {
  const { t, tl, lang } = useI18n()
  const meta = useMeta().data
  const [f, setF] = useState<ContactFormState>(() => (contact ? contactFormOf(contact) : blankContact(kind, meta?.company?.country ?? 'NL', meta?.company?.base_currency ?? 'EUR')))
  const [submitted, setSubmitted] = useState(false)
  const save = useApiMutation((input: ReturnType<typeof toContactInput>) => (contact ? api.put<Contact>(`/contacts/${contact.id}`, input) : api.post<Contact>('/contacts', input)))

  const problems = contactProblems(f)
  const refused = save.error instanceof ApiFailure ? fieldOfError(save.error.code, save.error.body.error.details) : null
  const error = (field: ContactField) => (submitted && problems[field] ? t(`contacts.error.${problems[field]}`) : refused === field ? tl(save.error!.body.error.message) : null)
  const set = <K extends keyof ContactFormState>(key: K, value: ContactFormState[K]) => {
    setF((prev) => ({ ...prev, [key]: value }))
    if (refused === key) save.reset()
  }
  const text = (field: Exclude<ContactField, 'country' | 'payment_terms_days' | 'currency' | 'default_tax_code_id' | 'default_account_id' | 'kind'>, extra?: { required?: boolean; className?: string; hint?: string; type?: string }) => (
    <Field label={t(`contacts.field.${field}`)} error={error(field)} required={extra?.required} className={extra?.className} hint={extra?.hint}>
      <TextInput type={extra?.type} data-autofocus={field === 'name' || undefined} value={f[field]} aria-invalid={error(field) ? true : undefined} onChange={(e) => set(field, e.target.value)} />
    </Field>
  )

  const regions = new Intl.DisplayNames(LOCALE[lang], { type: 'region' })
  const countries = [...new Set([...COUNTRIES, f.country])].map((c) => ({ value: c, label: regions.of(c) ?? c }))
  const name = (x: { name_nl: string; name_en: string }) => (lang === 'nl' ? x.name_nl : x.name_en)
  const taxCodes = (meta?.tax_codes ?? []).filter((c) => c.active && c.direction === (f.kind === 'supplier' ? 'purchase' : 'sale'))
  const accounts = (meta?.accounts ?? []).filter((a) => a.active && a.type === 'expense')
  const auto = { value: 0, label: t('contacts.field.auto') }

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        setSubmitted(true)
        if (Object.keys(problems).length === 0) save.mutate(toContactInput(f), { onSuccess: onSaved })
        else {
          // the form is long on a phone: go to the first field that needs attention (once it is marked)
          const form = e.currentTarget
          setTimeout(() => form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus())
        }
      }}
    >
      {!essential && (
        <Segmented label={t('contacts.field.kind')} value={f.kind} onChange={(v) => set('kind', v)} options={(['customer', 'supplier', 'both'] as const).map((k) => ({ value: k, label: t(`contacts.kind.${k}`) }))} />
      )}
      <div className="grid gap-3 md:grid-cols-2">
        {text('name', { required: true, className: 'md:col-span-2' })}
        {text('email', { type: 'email' })}
        {!essential && text('phone', { type: 'tel' })}
        {!essential && text('street', { className: 'md:col-span-2' })}
        {!essential && text('postal_code')}
        {!essential && text('city')}
        <Field label={t('contacts.field.country')} hint={t('contacts.field.countryHint')}>
          <Select options={countries} value={f.country} onChange={(v) => set('country', v)} />
        </Field>
        {text('vat_id', { hint: t('contacts.field.vatHint') })}
        {!essential && text('company_no')}
        {!essential && text('iban')}
        {!essential && (
          <>
            <Field label={t('contacts.field.payment_terms_days')}>
              <Select options={termOptions(f.payment_terms_days).map((d) => ({ value: d, label: t('contacts.field.days', { n: d }) }))} value={f.payment_terms_days} onChange={(v) => set('payment_terms_days', v)} />
            </Field>
            <Field label={t('contacts.field.currency')}>
              <Select options={[...new Set([...CURRENCIES, f.currency])].map((c) => ({ value: c, label: c }))} value={f.currency} onChange={(v) => set('currency', v)} />
            </Field>
            <Field label={t('contacts.field.default_tax_code_id')} hint={t('contacts.field.taxHint')}>
              <Select options={[auto, ...taxCodes.map((c) => ({ value: c.id, label: name(c) }))]} value={taxCodes.some((c) => c.id === f.default_tax_code_id) ? f.default_tax_code_id : 0} onChange={(v) => set('default_tax_code_id', v || null)} />
            </Field>
            {f.kind !== 'customer' && (
              <Field label={t('contacts.field.default_account_id')} hint={t('contacts.field.accountHint')}>
                <Select options={[auto, ...accounts.map((a) => ({ value: a.id, label: name(a) }))]} value={accounts.some((a) => a.id === f.default_account_id) ? f.default_account_id : 0} onChange={(v) => set('default_account_id', v || null)} />
              </Field>
            )}
            {text('einvoice_id', { hint: t('contacts.field.einvoiceHint') })}
            <Field label={t('contacts.field.notes')} className="md:col-span-2">
              <textarea rows={3} className={`${inputClass} h-auto py-2 md:h-auto`} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
            </Field>
          </>
        )}
      </div>
      {contact && <Toggle checked={f.active} onChange={(v) => set('active', v)} label={t('contacts.field.active')} hint={t('contacts.field.activeHint')} />}
      {save.isError && refused == null && <ErrorState error={save.error} />}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" variant="primary" loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  )
}
