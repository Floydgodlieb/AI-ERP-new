// Small pieces the Boekhouding tabs share: period pickers, export buttons, a statement table and a pager.
import { ChevronLeft, ChevronRight, Download, Printer } from 'lucide-react'
import { Button, DateInput, Select, Table, downloadCsv, toCsv, type Column } from '../../components/ui'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { AS_OF_PRESETS, PERIOD_PRESETS, presetAsOf, presetPeriod, type AsOfPreset, type Period, type PeriodPreset } from './logic'

/** From/to with the usual periods one pick away; a date typed by hand shows as "Eigen periode". */
export function PeriodPicker({ value, onChange, today }: { value: Period; onChange: (p: Period) => void; today: string }) {
  const { t } = useI18n()
  const preset = PERIOD_PRESETS.find((p) => {
    const x = presetPeriod(p, today)
    return x.from === value.from && x.to === value.to
  })
  return (
    <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto">
      <Select<PeriodPreset | 'custom'>
        aria-label={t('books.period')}
        className="col-span-2 md:w-44"
        value={preset ?? 'custom'}
        onChange={(p) => p !== 'custom' && onChange(presetPeriod(p, today))}
        options={[...PERIOD_PRESETS.map((p) => ({ value: p, label: t(`books.preset.${p}`) })), { value: 'custom' as const, label: t('books.preset.custom'), disabled: true }]}
      />
      <DateInput aria-label={t('books.from')} title={t('books.from')} className="md:w-40" value={value.from} max={value.to} onChange={(from) => from && onChange({ ...value, from })} />
      <DateInput aria-label={t('books.to')} title={t('books.to')} className="md:w-40" value={value.to} min={value.from} onChange={(to) => to && onChange({ ...value, to })} />
    </div>
  )
}

/** One date ("stand per") with presets. */
export function AsOfPicker({ value, onChange, today }: { value: string; onChange: (d: string) => void; today: string }) {
  const { t } = useI18n()
  const preset = AS_OF_PRESETS.find((p) => presetAsOf(p, today) === value)
  return (
    <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto">
      <Select<AsOfPreset | 'custom'>
        aria-label={t('books.asOf')}
        className="md:w-44"
        value={preset ?? 'custom'}
        onChange={(p) => p !== 'custom' && onChange(presetAsOf(p, today))}
        options={[...AS_OF_PRESETS.map((p) => ({ value: p, label: t(`books.asOfPreset.${p}`) })), { value: 'custom' as const, label: t('books.preset.customDate'), disabled: true }]}
      />
      <DateInput aria-label={t('books.asOf')} className="md:w-40" value={value} onChange={(d) => d && onChange(d)} />
    </div>
  )
}

/** CSV of exactly what is on screen, and the browser's print dialog (see PRINT_CSS). */
export function ExportBar<T>({ name, columns, rows }: { name: string; columns: Column<T>[]; rows: T[] }) {
  const { t, lang } = useI18n()
  return (
    <div className="flex gap-1 print:hidden">
      <Button size="sm" variant="ghost" icon={Download} disabled={rows.length === 0} onClick={() => downloadCsv(name, toCsv(columns, rows, lang))}>
        {t('common.exportCsv')}
      </Button>
      <Button size="sm" variant="ghost" icon={Printer} onClick={() => window.print()}>
        {t('books.print')}
      </Button>
    </div>
  )
}

/** A statement reads top to bottom, so its Table gets the columns without `value`: no sorting. The CSV uses the full columns. */
export function StatementTable<T>({ columns, rows, rowKey }: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string | number }) {
  const fmt = useFmt()
  const shown = columns.map(({ value, ...c }): Column<T> => ({
    ...c,
    cell: c.cell ?? ((row) => {
      const v = value?.(row)
      return v == null ? '' : c.format === 'money' && typeof v === 'number' ? fmt.money(v) : v
    }),
  }))
  return <Table columns={shown} rows={rows} rowKey={rowKey} maxHeight="none" />
}

/** Previous / next for a list the API pages with limit and offset. */
export function Pager({ offset, shown, next, onChange, busy }: { offset: number; shown: number; next: number | null; onChange: (offset: number) => void; busy?: boolean }) {
  const { t } = useI18n()
  return (
    <div className="flex items-center justify-end gap-2 px-3 py-2 print:hidden">
      <span className="text-xs text-ink-2 tabular-nums">{shown ? t('books.pager', { from: offset + 1, to: offset + shown }) : ''}</span>
      <Button size="sm" icon={ChevronLeft} disabled={offset === 0 || busy} onClick={() => onChange(Math.max(0, offset - PAGE_SIZE))}>
        {t('books.prev')}
      </Button>
      <Button size="sm" icon={ChevronRight} disabled={next == null || busy} onClick={() => next != null && onChange(next)}>
        {t('books.next')}
      </Button>
    </div>
  )
}
export const PAGE_SIZE = 50

// The shell is a fixed-height frame that scrolls inside <main>: on paper only the page itself must remain, at full length.
export const PRINT_CSS = `@media print {
  :has(main) { display: block !important; height: auto !important; overflow: visible !important; }
  :has(> main) > :not(main), aside, dialog { display: none !important; }
  main { overflow: visible !important; }
  main * { overflow: visible !important; max-height: none !important; position: static !important; box-shadow: none !important; }
}`
