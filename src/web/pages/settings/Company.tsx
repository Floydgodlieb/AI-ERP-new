import { useState } from 'react'
import type { CompanyProfile } from '../../../shared/types'
import { EU_COUNTRIES } from '../../../shared/validators'
import type { CompanyView } from '../../../server/routes/settings'
import { Button, Card, ErrorState, Field, Select, Skeleton, TextInput, useToast } from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { LOCALE } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { REQUIRED, VAT_PERIODS, blankCompany, errorField, fieldMessage, missing, type CompanyField } from './logic'

type TextField = Exclude<CompanyField, 'legal_form' | 'country' | 'vat_period' | 'jurisdiction' | 'base_currency'>
const FIELDS: CompanyField[] = ['name', 'legal_form', 'company_no', 'vat_id', 'iban', 'email', 'phone', 'street', 'postal_code', 'city', 'country', 'vat_period']

/** The company's fields; `essential` leaves out what a first invoice does not need. The API's refusal shows under its field. */
export function CompanyFields({ value, onChange, pack, locked, essential, error }: {
  value: CompanyProfile
  onChange: (c: CompanyProfile) => void
  pack: CompanyView['pack']
  /** Legal form and country are fixed once anything is posted. */
  locked?: boolean
  essential?: boolean
  error?: unknown
}) {
  const { t, tl, lang } = useI18n()
  const regions = new Intl.DisplayNames(LOCALE[lang], { type: 'region' })
  const text = (field: TextField, extra?: { className?: string; hint?: string; type?: string }) => {
    const message = fieldMessage(error, field, lang)
    return (
      <Field label={t(`settings.company.${field}`)} required={REQUIRED.includes(field)} error={message} hint={extra?.hint} className={extra?.className}>
        <TextInput type={extra?.type} data-autofocus={(essential && field === 'name') || undefined} value={value[field]} aria-invalid={message ? true : undefined} onChange={(e) => onChange({ ...value, [field]: e.target.value })} />
      </Field>
    )
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {text('name')}
      <Field label={t('settings.company.legal_form')} required error={fieldMessage(error, 'legal_form', lang)} hint={locked ? t('settings.company.locked') : undefined}>
        <Select disabled={locked} value={value.legal_form} onChange={(legal_form) => onChange({ ...value, legal_form })} options={pack.legal_forms.map((f) => ({ value: f.code, label: tl(f.name) }))} />
      </Field>
      {text('company_no', { hint: t('settings.company.company_noHint') })}
      {text('vat_id', { hint: t('settings.company.vat_idHint') })}
      {text('iban', { hint: t('settings.company.ibanHint') })}
      <Field label={t('settings.company.vat_period')} required hint={t('settings.company.vat_periodHint')}>
        <Select value={value.vat_period} onChange={(vat_period) => onChange({ ...value, vat_period })} options={VAT_PERIODS.map((p) => ({ value: p, label: t(`settings.company.period.${p}`) }))} />
      </Field>
      {text('street', { className: 'md:col-span-2' })}
      {text('postal_code')}
      {text('city')}
      {!essential && (
        <>
          <Field label={t('settings.company.country')} hint={locked ? t('settings.company.locked') : undefined}>
            <Select disabled={locked} value={value.country} onChange={(country) => onChange({ ...value, country })} options={[...new Set([...EU_COUNTRIES, value.country])].map((c) => ({ value: c, label: regions.of(c) ?? c })).sort((a, b) => a.label.localeCompare(b.label, lang))} />
          </Field>
          {text('email', { type: 'email' })}
          {text('phone', { type: 'tel' })}
        </>
      )}
    </div>
  )
}

function CompanyForm({ view }: { view: CompanyView }) {
  const { t } = useI18n()
  const toast = useToast()
  const [form, setForm] = useState<CompanyProfile>(view.company ?? blankCompany(view.pack))
  const save = useApiMutation((c: CompanyProfile) => api.put<CompanyView>('/settings/company', c))
  const field = errorField(save.error)
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate(form, {
          onSuccess: (saved) => {
            if (saved.company) setForm(saved.company) // numbers come back tidied (no spaces, capitals)
            toast(t('settings.company.saved'))
          },
        })
      }}
    >
      <CompanyFields
        value={form}
        pack={view.pack}
        locked={view.locked}
        error={save.error}
        onChange={(c) => {
          setForm(c)
          if (save.isError) save.reset()
        }}
      />
      {/* a refusal that names no field on screen is shown whole */}
      {save.isError && !(field && FIELDS.includes(field as CompanyField)) && <ErrorState error={save.error} />}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={missing(form).length > 0}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  )
}

/** Bedrijfsgegevens: what appears on invoices and what the tax return is filed under. The form is keyed on the stored profile, so a reloaded demo or a fresh start shows the new company instead of what was typed before. */
export default function CompanyCard() {
  const { t } = useI18n()
  const q = useApiQuery<CompanyView>('/settings/company')
  return (
    <Card title={t('settings.company.title')}>
      <p className="mb-3 text-ink-2">{t('settings.company.text')}</p>
      {q.data ? <CompanyForm key={JSON.stringify(q.data.company)} view={q.data} /> : q.isPending ? <Skeleton className="h-72 w-full" /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
    </Card>
  )
}
