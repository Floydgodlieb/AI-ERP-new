import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Building2, RotateCcw } from 'lucide-react'
import type { CompanyProfile, L10n, Meta } from '../../../shared/types'
import type { CompanyView } from '../../../server/routes/settings'
import { Button, Card, ConfirmStep, Dialog, ErrorState, Field, Skeleton, TextInput, useToast, type Issue } from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { translate, useI18n } from '../../lib/i18n'
import { CompanyFields } from './Company'
import { CONFIRM_WORD, blankCompany, missing, typedOk } from './logic'

const both = (key: string): L10n => ({ nl: translate('nl', key), en: translate('en', key) })

/** The typed word that unlocks the button, and the issue that keeps it locked until then. */
function useTyped(focus = false) {
  const { t, lang } = useI18n()
  const [typed, setTyped] = useState('')
  const word = CONFIRM_WORD[lang]
  const field = (
    <Field label={t('settings.over.type', { word })}>
      <TextInput data-autofocus={focus || undefined} value={typed} autoComplete="off" autoCapitalize="characters" className="md:w-48" onChange={(e) => setTyped(e.target.value)} />
    </Field>
  )
  // each language has its own word
  const text: L10n = { nl: translate('nl', 'settings.over.type', { word: CONFIRM_WORD.nl }), en: translate('en', 'settings.over.type', { word: CONFIRM_WORD.en }) }
  const issues: Issue[] = typedOk(typed, lang) ? [] : [{ severity: 'error', code: 'typed', text }]
  return { field, issues, quiet: typed === '' }
}

function ResetDemo({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n()
  const { field, issues, quiet } = useTyped(true)
  const reset = useApiMutation(() => api.post<Meta>('/settings/reset-demo', { confirm: true }))
  return (
    <ConfirmStep
      summary={
        <div className="space-y-3">
          <ul className="list-disc space-y-1.5 pl-5 text-ink-2">
            <li>{t('settings.over.erases')}</li>
            <li>{t('settings.demo.loads')}</li>
            <li>{t('settings.over.final')}</li>
          </ul>
          {field}
          {reset.isPending && <p role="status" className="font-medium">{t('settings.demo.busy')}</p>}
        </div>
      }
      issues={issues}
      quiet={quiet}
      confirmLabel={t('settings.demo.confirm')}
      busy={reset.isPending}
      error={reset.error}
      onConfirm={() => reset.mutate(undefined, { onSuccess: onDone })}
      onCancel={reset.isPending ? undefined : onCancel}
    />
  )
}

function StartFresh({ pack, onDone, onCancel }: { pack: CompanyView['pack']; onDone: (name: string) => void; onCancel: () => void }) {
  const { t } = useI18n()
  const { field, issues, quiet } = useTyped()
  const [company, setCompany] = useState<CompanyProfile>(() => blankCompany(pack))
  // the company's own account is its first bank account; more are added under Bankrekeningen
  const start = useApiMutation((c: CompanyProfile) => api.post<Meta>('/settings/start-fresh', { confirm: true, company: c, bank: { name: t('settings.fresh.bankName'), iban: c.iban } }))
  const incomplete: Issue[] = missing(company).length ? [{ severity: 'error', code: 'missing', text: both('settings.fresh.missing') }] : []
  return (
    <div className="space-y-4">
      <p className="text-ink-2">{t('settings.fresh.text')}</p>
      <CompanyFields
        essential
        value={company}
        pack={pack}
        error={start.error}
        onChange={(c) => {
          setCompany(c)
          if (start.isError) start.reset()
        }}
      />
      <ConfirmStep
        summary={
          <div className="space-y-3">
            <ul className="list-disc space-y-1.5 pl-5 text-ink-2">
              <li>{t('settings.over.erases')}</li>
              <li>{t('settings.fresh.starts')}</li>
              <li>{t('settings.over.final')}</li>
            </ul>
            {field}
          </div>
        }
        issues={[...incomplete, ...issues]}
        quiet={quiet}
        confirmLabel={t('settings.fresh.confirm', { name: company.name.trim() || t('settings.fresh.yourCompany') })}
        busy={start.isPending}
        error={start.error}
        onConfirm={() => start.mutate(company, { onSuccess: () => onDone(company.name.trim()) })}
        onCancel={start.isPending ? undefined : onCancel}
      />
    </div>
  )
}

/** Opnieuw beginnen: load the demo company again, or empty the books for a real company. Both erase everything. */
export default function StartOverCard() {
  const { t } = useI18n()
  const toast = useToast()
  const client = useQueryClient()
  const view = useApiQuery<CompanyView>('/settings/company')
  const [open, setOpen] = useState<'demo' | 'fresh' | null>(null)
  const done = (message: string) => {
    setOpen(null)
    toast(message)
    // the demo's documents are read just after the response: fetch once more for the proposals they become
    setTimeout(() => void client.invalidateQueries(), 2500)
  }
  return (
    <Card title={t('settings.over.title')}>
      <p className="mb-3 text-ink-2">{t('settings.over.text')}</p>
      <div className="flex flex-wrap gap-2">
        <Button icon={RotateCcw} onClick={() => setOpen('demo')}>
          {t('settings.demo.button')}
        </Button>
        <Button icon={Building2} onClick={() => setOpen('fresh')}>
          {t('settings.fresh.button')}
        </Button>
      </div>
      <Dialog open={open === 'demo'} onClose={() => setOpen(null)} title={t('settings.demo.button')}>
        <ResetDemo onCancel={() => setOpen(null)} onDone={() => done(t('settings.demo.done'))} />
      </Dialog>
      <Dialog size="lg" open={open === 'fresh'} onClose={() => setOpen(null)} title={t('settings.fresh.button')}>
        {view.data ? (
          <StartFresh pack={view.data.pack} onCancel={() => setOpen(null)} onDone={(name) => done(t('settings.fresh.done', { name }))} />
        ) : view.isPending ? (
          <Skeleton className="h-64 w-full" />
        ) : (
          <ErrorState error={view.error} onRetry={() => view.refetch()} />
        )}
      </Dialog>
    </Card>
  )
}
