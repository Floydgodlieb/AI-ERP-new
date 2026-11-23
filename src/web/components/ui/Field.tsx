import { useEffect, useState, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react'
import { parseAmount, parseQty } from '../../../shared/money'
import { cx } from '../../lib/cx'
import { LOCALE, decimalText, qtyText } from '../../lib/format'
import { useI18n } from '../../lib/i18n'

export interface FieldProps {
  label: string
  hint?: ReactNode
  /** Replaces the hint, in the danger colour. Also set aria-invalid on the control. */
  error?: string | null
  required?: boolean
  className?: string
  /** Exactly one control. */
  children: ReactNode
}

/** Label + control + hint or error. Wraps the control in a <label>, so no ids are needed. */
export function Field({ label, hint, error, required, className, children }: FieldProps) {
  return (
    <label className={cx('block', className)}>
      <span className="mb-1 block text-xs font-medium text-ink-2">
        {label}
        {required && <span className="text-danger"> *</span>}
      </span>
      {children}
      {error ? (
        <span role="alert" className="mt-1 block text-xs text-danger">
          {error}
        </span>
      ) : (
        hint && <span className="mt-1 block text-xs text-ink-3">{hint}</span>
      )}
    </label>
  )
}

/** The look of every text-like control; reuse it for a <textarea>. 16 px on phones so iOS does not zoom in on focus. */
export const inputClass =
  'block h-10 w-full rounded-md border border-line-strong bg-surface px-2.5 text-base text-ink placeholder:text-ink-3 disabled:bg-sunken disabled:text-ink-3 aria-invalid:border-danger md:h-9 md:text-sm'

export function TextInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input type="text" {...rest} className={cx(inputClass, className)} />
}

export interface SelectOption<V extends string | number> {
  value: V
  label: string
  disabled?: boolean
}
export interface SelectProps<V extends string | number> extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'> {
  options: SelectOption<V>[]
  /** null shows the placeholder. */
  value: V | null | undefined
  /** Receives the option's own value (a number stays a number). */
  onChange: (value: V) => void
  /** Default: "Kies…". For an optional choice, add an explicit "none" option instead. */
  placeholder?: string
}

export function Select<V extends string | number>({ options, value, onChange, placeholder, className, ...rest }: SelectProps<V>) {
  const { t } = useI18n()
  return (
    <select
      {...rest}
      value={value == null ? '' : String(value)}
      onChange={(e) => {
        const picked = options.find((o) => String(o.value) === e.target.value)
        if (picked) onChange(picked.value)
      }}
      className={cx(inputClass, className)}
    >
      <option value="" disabled hidden>
        {placeholder ?? t('common.choose')}
      </option>
      {options.map((o) => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

export interface NumberInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  /** The scaled integer (cents or thousandths); null = empty or not a number. */
  value: number | null
  onChange: (value: number | null) => void
}

function NumberInput({
  value,
  onChange,
  parse,
  format,
  before,
  after,
  className,
  onBlur,
  ...rest
}: NumberInputProps & { parse: (text: string) => number | null; format: (value: number) => string; before?: string; after?: string }) {
  const [text, setText] = useState(value == null ? '' : format(value))
  // a value set from outside (form reset, AI pre-fill) replaces the text; what the user is typing is left alone
  useEffect(() => {
    if (parse(text) !== value) setText(value == null ? '' : format(value))
  }, [value])
  return (
    <span className="relative block">
      {before && <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-ink-3">{before}</span>}
      <input
        aria-invalid={text.trim() !== '' && parse(text) == null ? true : undefined}
        {...rest}
        type="text"
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          onChange(parse(e.target.value))
        }}
        onBlur={(e) => {
          if (value != null) setText(format(value))
          onBlur?.(e)
        }}
        className={cx(inputClass, 'text-right tabular-nums', before && 'pl-9', className)}
        // room for the unit behind the number, however long it is ("%", "dozen")
        style={after ? { paddingRight: `calc(${after.length}ch + 1.25rem)` } : undefined}
      />
      {after && <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-ink-3">{after}</span>}
    </span>
  )
}

/** Amount field in integer cents. Accepts "1.234,56", "1,234.56", "12,5"; tidies to two decimals on blur. */
export function MoneyInput({ currency = 'EUR', ...rest }: NumberInputProps & { currency?: string }) {
  const { lang } = useI18n()
  const sign = new Intl.NumberFormat(LOCALE[lang], { style: 'currency', currency }).formatToParts(0).find((p) => p.type === 'currency')?.value
  return <NumberInput placeholder={decimalText(0, 2, lang)} {...rest} parse={parseAmount} format={(cents) => decimalText(cents, 2, lang)} before={sign} />
}

/** Quantity field in integer thousandths ("1,5" = 1500), with an optional unit behind it. */
export function QtyInput({ unit, ...rest }: NumberInputProps & { unit?: string }) {
  const { lang } = useI18n()
  return <NumberInput {...rest} parse={parseQty} format={(milli) => qtyText(milli, lang)} after={unit} />
}

export interface DateInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> {
  /** 'YYYY-MM-DD' or null. */
  value: string | null
  onChange: (iso: string | null) => void
}

/** Native date picker (it follows the browser's own date format, not the app language). */
export function DateInput({ value, onChange, className, ...rest }: DateInputProps) {
  return <input {...rest} type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} className={cx(inputClass, className)} />
}
