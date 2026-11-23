import { useState } from 'react'
import { Pencil, Plus } from 'lucide-react'
import type { Account, AccountGroup, AccountType } from '../../../shared/types'
import type { AccountRow } from '../../../server/routes/ledger'
import { Badge, Button, Card, Dialog, ErrorState, Field, IconButton, Segmented, Select, Skeleton, Table, TextInput, Toggle, useToast, type Column } from '../../components/ui'
import { Drillable } from '../../features/drill'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { TYPE_GROUPS } from './logic'

const TYPES = Object.keys(TYPE_GROUPS) as AccountType[]
interface Form { code: string; name_nl: string; name_en: string; type: AccountType; grp: AccountGroup; active: boolean }

/** Add an account, or rename / regroup / switch off an existing one. The code never changes. */
function AccountForm({ account, onDone }: { account: AccountRow | null; onDone: (saved: Account) => void }) {
  const { t } = useI18n()
  const [form, setForm] = useState<Form>(
    account ? { code: account.code, name_nl: account.name_nl, name_en: account.name_en, type: account.type, grp: account.grp, active: !!account.active } : { code: '', name_nl: '', name_en: '', type: 'expense', grp: 'opex', active: true },
  )
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }))
  const save = useApiMutation((f: Form) => {
    if (!account) return api.post<Account>('/ledger/accounts', { code: f.code, name_nl: f.name_nl, name_en: f.name_en, type: f.type, grp: f.grp })
    // only what changed: type and group of an account in use are refused even when sent unchanged alongside a rename
    const patch: Partial<Form> = {}
    for (const k of ['name_nl', 'name_en', 'type', 'grp', 'active'] as const) if (f[k] !== (k === 'active' ? !!account.active : account[k])) Object.assign(patch, { [k]: f[k] })
    return api.patch<Account>(`/ledger/accounts/${account.id}`, patch)
  })
  const fixed = !!account?.locked
  const required = !!account && (account.role != null || account.control != null)
  const complete = form.code.trim() && form.name_nl.trim() && (!account || form.name_en.trim())
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (complete) save.mutate(form, { onSuccess: onDone })
      }}
    >
      <div className="grid gap-3 md:grid-cols-[8rem_1fr]">
        <Field label={t('books.col.code')} required hint={account ? t('books.account.codeFixed') : t('books.account.codeHint')}>
          <TextInput data-autofocus={!account || undefined} value={form.code} disabled={!!account} maxLength={20} inputMode="numeric" onChange={(e) => set({ code: e.target.value })} />
        </Field>
        <Field label={t('books.account.name')} required>
          <TextInput data-autofocus={!!account || undefined} value={form.name_nl} maxLength={120} onChange={(e) => set({ name_nl: e.target.value })} />
        </Field>
      </div>
      <Field label={t('books.account.nameEn')} required={!!account} hint={account ? undefined : t('books.account.nameEnHint')}>
        <TextInput value={form.name_en} maxLength={120} onChange={(e) => set({ name_en: e.target.value })} />
      </Field>
      <div className="grid gap-3 md:grid-cols-2">
        <Field label={t('books.account.type')} required hint={fixed ? t('books.account.locked') : undefined}>
          <Select<AccountType> value={form.type} disabled={fixed} onChange={(type) => set({ type, grp: TYPE_GROUPS[type][0] })} options={TYPES.map((type) => ({ value: type, label: t(`books.type.${type}`) }))} />
        </Field>
        <Field label={t('books.account.group')} required>
          <Select<AccountGroup> value={form.grp} disabled={fixed} onChange={(grp) => set({ grp })} options={TYPE_GROUPS[form.type].map((grp) => ({ value: grp, label: t(`books.grp.${grp}`) }))} />
        </Field>
      </div>
      {account && <Toggle checked={form.active} disabled={required} onChange={(active) => set({ active })} label={t('books.account.active')} hint={t(required ? 'books.account.required' : 'books.account.activeHint')} />}
      {save.isError && <ErrorState error={save.error} />}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!complete}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  )
}

/** Grootboekrekeningen: every account with its balance (drillable), add, rename and switch off. */
export default function AccountsTab() {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const q = useApiQuery<AccountRow[]>('/ledger/accounts')
  const [text, setText] = useState('')
  const [show, setShow] = useState<'active' | 'all'>('active')
  const [editing, setEditing] = useState<AccountRow | 'new' | null>(null)

  const name = (a: AccountRow) => (lang === 'nl' ? a.name_nl : a.name_en)
  const needle = text.trim().toLowerCase()
  const rows = (q.data ?? []).filter((a) => (show === 'all' || a.active) && (!needle || `${a.code} ${a.name_nl} ${a.name_en}`.toLowerCase().includes(needle)))
  const columns: Column<AccountRow>[] = [
    { key: 'code', header: t('books.col.code'), value: (a) => a.code, className: 'tabular-nums' },
    {
      key: 'name', header: t('books.col.account'), value: name, className: 'min-w-44',
      cell: (a) => (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {name(a)}
          {!a.active && <Badge>{t('books.account.off')}</Badge>}
          {(a.control != null || a.role != null) && <Badge tone="info" title={t('books.account.required')}>{t('books.account.system')}</Badge>}
        </span>
      ),
    },
    { key: 'type', header: t('books.account.type'), value: (a) => t(`books.type.${a.type}`) },
    { key: 'grp', header: t('books.account.group'), value: (a) => t(`books.grp.${a.grp}`) },
    {
      key: 'balance', header: t('books.account.balance'), value: (a) => a.balance_cents, format: 'money',
      cell: (a) => (a.postings ? <Drillable query={a.query} title={`${a.code} ${name(a)}`}>{fmt.sided(a.balance_cents)}</Drillable> : <span className="text-ink-3">{fmt.money(0)}</span>),
    },
    { key: 'ytd', header: t('books.account.ytd'), value: (a) => a.ytd_cents, format: 'money', cell: (a) => fmt.sided(a.ytd_cents) },
    { key: 'postings', header: t('books.account.postings'), value: (a) => a.postings, align: 'right', className: 'tabular-nums' },
    { key: 'edit', header: '', cell: (a) => <IconButton size="sm" icon={Pencil} label={t('common.edit')} onClick={() => setEditing(a)} /> },
  ]

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <TextInput className="w-full md:w-64" type="search" aria-label={t('common.search')} placeholder={t('books.account.search')} value={text} onChange={(e) => setText(e.target.value)} />
        <Segmented value={show} onChange={setShow} label={t('books.account.active')} options={[{ value: 'active', label: t('books.account.inUse') }, { value: 'all', label: t('common.all') }]} />
        <Button className="ml-auto" variant="primary" icon={Plus} onClick={() => setEditing('new')}>
          {t('books.account.new')}
        </Button>
      </div>
      <Card flush>
        {q.isPending ? (
          <Skeleton className="m-3 h-64" />
        ) : q.isError ? (
          <div className="p-3">
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : (
          <Table columns={columns} rows={rows} rowKey={(a) => a.id} csvName="grootboekrekeningen" empty={t('books.account.none')} />
        )}
      </Card>
      <p className="mt-2 text-xs text-ink-3">{t('books.account.balanceHint')}</p>
      <Dialog open={editing != null} onClose={() => setEditing(null)} title={editing === 'new' ? t('books.account.new') : editing ? `${editing.code} ${name(editing)}` : ''}>
        <AccountForm
          account={editing === 'new' ? null : editing}
          onDone={(saved) => {
            setEditing(null)
            toast(t('books.account.saved', { code: saved.code }))
          }}
        />
      </Dialog>
    </>
  )
}
