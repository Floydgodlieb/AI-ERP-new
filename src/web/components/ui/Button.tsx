import type { ButtonHTMLAttributes } from 'react'
import { LoaderCircle, type LucideIcon } from 'lucide-react'
import { cx } from '../../lib/cx'

const VARIANT = {
  primary: 'border-transparent bg-brand text-on-brand hover:bg-brand-hover',
  secondary: 'border-line-strong bg-surface text-ink hover:bg-sunken',
  ghost: 'border-transparent text-ink-2 hover:bg-sunken hover:text-ink',
  danger: 'border-transparent bg-danger text-white hover:opacity-90',
}
// 40 px high on a phone (finger), denser from md up (mouse)
const SIZE = { sm: 'min-h-10 gap-1.5 px-2.5 text-xs md:min-h-8', md: 'min-h-10 gap-2 px-3.5 text-sm md:min-h-9' }

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof VARIANT
  size?: keyof typeof SIZE
  icon?: LucideIcon
  /** Shows a spinner and disables the button. */
  loading?: boolean
  /** Let a long label (an approve button stating its consequence) wrap instead of overflowing a phone screen. */
  wrap?: boolean
}

export function Button({ variant = 'secondary', size = 'md', icon, loading, wrap, disabled, className, children, ...rest }: ButtonProps) {
  const Glyph = loading ? LoaderCircle : icon
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center justify-center rounded-md border py-1 font-medium transition-colors disabled:opacity-50',
        wrap ? 'text-left' : 'shrink-0 whitespace-nowrap',
        VARIANT[variant],
        SIZE[size],
        className,
      )}
    >
      {Glyph && <Glyph className={cx('size-4 shrink-0', loading && 'animate-spin')} aria-hidden />}
      {children}
    </button>
  )
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon
  /** Accessible name and tooltip. */
  label: string
  size?: 'sm' | 'md'
}

export function IconButton({ icon: Icon, label, size = 'md', className, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-md text-ink-2 transition-colors hover:bg-sunken hover:text-ink disabled:opacity-50',
        size === 'sm' ? 'size-10 md:size-8' : 'size-10 md:size-9',
        className,
      )}
    >
      <Icon className="size-4" aria-hidden />
    </button>
  )
}
