import { useState } from 'react'
import type { ContactRow } from '../../../server/routes/contacts'
import type { ItemRow } from '../../../server/routes/items'
import type { Account, Item, ItemInput } from '../../../shared/types'
import { Button, Dialog, ErrorState, Field, MoneyInput, QtyInput, Segmented, Select, TextInput } from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { blankItem, itemFormOf, itemInput, type ItemForm } from './logic'

// the units the API knows (UNITS in shared/types); a type-only import keeps zod out of this file
const UNITS: Item['unit'][] = ['pc', 'hr', 'kg', 'box', 'day', 'mo']

export interface ItemDialogProps {
  open: boolean
  onClose: () => void
  /** The product to change; none = a new one. */
  item?: ItemRow
  onSaved: (item: ItemRow) => void
}

export function ItemDialog({ open, onClose, item, onSaved }: ItemDialogProps) {
  const { t } = useI18n()
  return (
    <Dialog size="lg" open={open} onClose={onClose} title={item ? t('inventory.form.editTitle') : t('inventory.form.newTitle')}>
      <ItemFormBody item={item} onClose={onClose} onSaved={onSaved} />
    </Dialog>
  )
}

function ItemFormBody({ item, onClose, onSaved }: Omit<ItemDialogProps, 'open'>) {
  const { t, lang } = useI18n()
  const meta = useMeta().data
  const suppliers = useApiQuery<ContactRow[]>('/contacts', { kind: 'supplier', active: 'true' })
  const [form, setForm] = useState<ItemForm>(() => (item ? itemFormOf(item) : blankItem(meta?.tax_codes ?? [])))
  const set = <K extends keyof ItemForm>(key: K, value: ItemForm[K]) => setForm((f) => ({ ...f, [key]: value }))
  const save = useApiMutation((body: ItemInput) => (item ? api.put<ItemRow>(`/items/${item.id}`, body) : api.post<ItemRow>('/items', body)))
  const input = itemInput(form)
  const stock = form.kind === 'stock'

  const name = (x: { name_nl: string; name_en: string }) => (lang === 'nl' ? x.name_nl : x.name_en)
  // situations in words, never the code; a situation that was switched off stays pickable on the product that has it
  const situations = (direction: 'sale' | 'purchase', current: number | null) =>
    (meta?.tax_codes ?? []).filter((c) => c.direction === direction && (c.active || c.id === current)).map((c) => ({ value: c.id, label: name(c) }))
  const accounts = (keep: (a: Account) => boolean) => [
    { value: 0, label: t('inventory.form.standardAccount') },
    ...(meta?.accounts ?? []).filter((a) => a.active && keep(a)).map((a) => ({ value: a.id, label: `${a.code} ${name(a)}` })),
  ]

  return (
    <div className="space-y-4">
      <Segmented
        label={t('inventory.form.kind')}
        value={form.kind}
        onChange={(kind) => set('kind', kind)}
        options={[
          { value: 'stock', label: t('inventory.kind.stock') },
          { value: 'service', label: t('inventory.kind.service') },
        ]}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('inventory.form.name')} required>
          <TextInput value={form.name_nl} maxLength={120} data-autofocus onChange={(e) => set('name_nl', e.target.value)} />
        </Field>
        <Field label={t('inventory.form.nameEn')} hint={t('inventory.form.nameEnHint')}>
          <TextInput value={form.name_en} maxLength={120} onChange={(e) => set('name_en', e.target.value)} />
        </Field>
        <Field label={t('inventory.form.sku')} hint={t('inventory.form.skuHint')} required>
          <TextInput value={form.sku} maxLength={40} onChange={(e) => set('sku', e.target.value)} />
        </Field>
        <Field label={t('inventory.form.category')}>
          <TextInput value={form.category} maxLength={60} onChange={(e) => set('category', e.target.value)} />
        </Field>
        <Field label={t('inventory.form.unit')} className="sm:col-span-2 sm:w-1/2 sm:pr-1.5">
          <Select options={UNITS.map((u) => ({ value: u, label: t(`inventory.unit.${u}`) }))} value={form.unit} onChange={(u) => set('unit', u)} />
        </Field>
        <Field label={t('inventory.form.salesPrice')} hint={t('inventory.form.exVat')}>
          <MoneyInput value={form.sales_price_cents} onChange={(v) => set('sales_price_cents', v)} />
        </Field>
        <Field label={t('inventory.form.salesTax')}>
          <Select options={situations('sale', form.sales_tax_code_id)} value={form.sales_tax_code_id} onChange={(v) => set('sales_tax_code_id', v)} />
        </Field>
        <Field label={t('inventory.form.purchasePrice')} hint={t('inventory.form.exVat')}>
          <MoneyInput value={form.purchase_price_cents} onChange={(v) => set('purchase_price_cents', v)} />
        </Field>
        <Field label={t('inventory.form.purchaseTax')}>
          <Select options={situations('purchase', form.purchase_tax_code_id)} value={form.purchase_tax_code_id} onChange={(v) => set('purchase_tax_code_id', v)} />
        </Field>
      </div>

      {stock && (
        <div className="border-t pt-3">
          <h3 className="mb-2 text-xs font-semibold text-ink-2">{t('inventory.form.ordering')}</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('inventory.form.supplier')}>
              <Select
                options={[{ value: 0, label: t('inventory.form.noSupplier') }, ...(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))]}
                value={form.supplier_id}
                onChange={(v) => set('supplier_id', v)}
              />
            </Field>
            <Field label={t('inventory.form.leadTime')} hint={t('inventory.form.leadTimeHint')}>
              <TextInput
                type="number"
                inputMode="numeric"
                min={0}
                max={365}
                value={form.lead_time_days ?? ''}
                onChange={(e) => set('lead_time_days', e.target.value === '' ? null : Number(e.target.value))}
              />
            </Field>
            <Field label={t('inventory.form.minOrder')}>
              <QtyInput unit={t(`inventory.unit.${form.unit}`)} value={form.min_order_qty_milli} onChange={(v) => set('min_order_qty_milli', v)} />
            </Field>
          </div>
        </div>
      )}

      <details className="border-t pt-3">
        <summary className="flex min-h-10 cursor-pointer items-center text-xs font-semibold text-ink-2 md:min-h-0">{t('inventory.form.books')}</summary>
        <div className="mt-2 grid gap-3 sm:grid-cols-3">
          <Field label={t('inventory.form.revenueAccount')}>
            <Select options={accounts((a) => a.type === 'revenue')} value={form.revenue_account_id} onChange={(v) => set('revenue_account_id', v)} />
          </Field>
          {stock && (
            <>
              <Field label={t('inventory.form.cogsAccount')}>
                <Select options={accounts((a) => a.grp === 'cogs')} value={form.cogs_account_id} onChange={(v) => set('cogs_account_id', v)} />
              </Field>
              <Field label={t('inventory.form.inventoryAccount')}>
                <Select options={accounts((a) => a.grp === 'inventory')} value={form.inventory_account_id} onChange={(v) => set('inventory_account_id', v)} />
              </Field>
            </>
          )}
        </div>
      </details>

      {save.isError && <ErrorState error={save.error} />}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!input && <p className="mr-auto text-xs text-ink-3">{t('inventory.form.incomplete')}</p>}
        <Button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button variant="primary" disabled={!input} loading={save.isPending} onClick={() => input && save.mutate(input, { onSuccess: onSaved })}>
          {t('common.save')}
        </Button>
      </div>
    </div>
  )
}
