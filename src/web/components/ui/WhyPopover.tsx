import { useId, useRef, type ReactNode, type ToggleEvent } from 'react'
import { CircleQuestionMark } from 'lucide-react'
import { TOUCH, cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'

export interface WhyTerm {
  label: string
  /** Already formatted: "€ 1.210,00", "14 dagen". */
  value: string
  /** Shown before the label. '=' marks the outcome row (ruled off, bold). */
  op?: '+' | '−' | '×' | '÷' | '='
}

export interface WhyPopoverProps {
  /** The rule in words: "Nog te ontvangen = factuurbedrag − ontvangen". */
  formula: string
  /** The same rule with this figure's numbers filled in, one term per row. */
  terms: WhyTerm[]
  note?: string
  /** Below the sum, e.g. a link that drills down to the entries. */
  children?: ReactNode
  /** Trigger text. Default: "Waarom?". */
  label?: string
}

const WIDTH = 320

/** "Waarom?" next to a figure: opens the formula with the numbers filled in. */
export function WhyPopover({ formula, terms, note, children, label }: WhyPopoverProps) {
  const { t } = useI18n()
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)

  // The popover lives in the browser's top layer (never clipped by a card or a table), so it is placed by hand.
  // shortcut: it does not follow its button while the page scrolls; switch to CSS anchor positioning once every target browser has it.
  const place = (e: ToggleEvent<HTMLSpanElement>) => {
    if (e.newState !== 'open') return
    const r = button.current!.getBoundingClientRect()
    const s = e.currentTarget.style
    s.left = `${Math.max(8, Math.min(r.left, window.innerWidth - WIDTH - 8))}px`
    const above = r.bottom > window.innerHeight * 0.6
    s.top = above ? 'auto' : `${r.bottom + 6}px`
    s.bottom = above ? `${window.innerHeight - r.top + 6}px` : 'auto'
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        onClick={(e) => e.stopPropagation()} // inside a clickable row or tile, only open the explanation
        className={cx(TOUCH, 'inline-flex items-center gap-1 text-xs text-ink-3 underline decoration-dotted underline-offset-2 hover:text-ink')}
      >
        <CircleQuestionMark className="size-3.5" aria-hidden />
        {label ?? t('common.why')}
      </button>
      {/* spans only, so a "Waarom?" may sit inside a paragraph, heading or table cell */}
      <span
        id={id}
        popover="auto"
        onBeforeToggle={place}
        style={{ width: WIDTH }}
        className="inset-auto m-0 max-w-[calc(100vw-1rem)] rounded-lg border bg-surface p-3 text-left text-sm font-normal text-ink shadow-md"
      >
        <span className="block text-xs text-ink-2">{formula}</span>
        <span className="mt-2 block tabular-nums">
          {terms.map((term, i) => (
            <span key={i} className={cx('flex justify-between gap-3 py-0.5', term.op === '=' && 'mt-1 border-t pt-1.5 font-semibold')}>
              <span className="flex gap-2">
                <span className="w-3 text-ink-3">{term.op}</span>
                {term.label}
              </span>
              <span className="whitespace-nowrap">{term.value}</span>
            </span>
          ))}
        </span>
        {note && <span className="mt-2 block text-xs text-ink-3">{note}</span>}
        {children && <span className="mt-2 block">{children}</span>}
      </span>
    </>
  )
}
