import type { ReactNode } from 'react'
import { CircleCheck, CircleQuestionMark, Eye, Zap, type LucideIcon } from 'lucide-react'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'

export type Tone = 'neutral' | 'ok' | 'warn' | 'danger' | 'info' | 'brand'

const TONE: Record<Tone, string> = {
  neutral: 'bg-sunken text-ink-2',
  ok: 'bg-ok-soft text-ok',
  warn: 'bg-warn-soft text-warn',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-info-soft text-info',
  brand: 'bg-brand-soft text-brand',
}

export interface BadgeProps {
  tone?: Tone
  icon?: LucideIcon
  /** Tooltip. */
  title?: string
  children: ReactNode
}

/** Status label and reason chip in one: a small pill, optionally with an icon. */
export function Badge({ tone = 'neutral', icon: Icon, title, children }: BadgeProps) {
  return (
    <span title={title} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap', TONE[tone])}>
      {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
      {children}
    </span>
  )
}

/** How sure a proposal is, derived from which deterministic checks passed (never from a model's own confidence). */
export type Certainty = 'zeker' | 'controleer' | 'onzeker'

const CERTAINTY: Record<Certainty, { tone: Tone; icon: LucideIcon }> = {
  zeker: { tone: 'ok', icon: CircleCheck },
  controleer: { tone: 'warn', icon: Eye },
  onzeker: { tone: 'danger', icon: CircleQuestionMark },
}

export function CertaintyBadge({ level }: { level: Certainty }) {
  const { t } = useI18n()
  return (
    <Badge tone={CERTAINTY[level].tone} icon={CERTAINTY[level].icon}>
      {t(`common.certainty.${level}`)}
    </Badge>
  )
}

/** Marks something Helder booked on its own (the opt-in exact bank match). */
export function AutoBadge() {
  const { t } = useI18n()
  return (
    <Badge tone="brand" icon={Zap} title={t('common.autoHint')}>
      {t('common.auto')}
    </Badge>
  )
}
