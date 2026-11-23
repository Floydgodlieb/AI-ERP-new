// What the server made of a sentence, one branch per kind of outcome. It never commits anything: a draft is a
// pending proposal, a refusal points at the page where the person does it.
import type { ReactNode } from 'react'
import { Download, Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { CommandPicks } from '../../../server/ai/command'
import type { QueryRow } from '../../../server/ai/query'
import type { CommandResponse } from '../../../server/routes/ai'
import { Badge, Button, WhyPopover, downloadCsv, toCsv, type WhyTerm } from '../../components/ui'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { Drillable } from '../drill'
import { engineModel, understoodParts } from './ask'

const LINK = cx(TOUCH, 'font-medium text-brand underline underline-offset-2')

export interface AnswerProps {
  r: CommandResponse
  /** Follow an in-app link; the palette closes itself when the page changes. */
  onGo: (href: string) => void
  /** Answer a question back: the same text is sent again with these picks. */
  onPick: (picks: CommandPicks) => void
  /** Run one of the example sentences. */
  onExample: (text: string) => void
}

function Figure({ r }: { r: Extract<CommandResponse, { kind: 'answer' }> }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const show = (v: number) => (r.unit === 'cents' ? fmt.money(v) : fmt.qty(v))
  const span = (from: string | null, to: string) => (from ? `${fmt.date(from)} – ${fmt.date(to)}` : t('command.asOf', { date: fmt.date(to) }))
  const title = `${tl(r.label)}, ${span(r.from, r.to)}`
  const terms: WhyTerm[] = [...r.formula.map((x, i): WhyTerm => ({ label: tl(x.label), value: show(x.value), op: i > 0 ? '+' : undefined })), { label: tl(r.label), value: show(r.value), op: '=' }]
  const value = (row: Pick<QueryRow, 'label' | 'value' | 'drill'>): ReactNode =>
    row.drill ? <Drillable title={`${tl(r.label)}: ${tl(row.label)}, ${span(r.from, r.to)}`} query={row.drill}>{show(row.value)}</Drillable> : show(row.value)
  return (
    <div className="space-y-3">
      <p>{tl(r.sentence)}</p>
      <div>
        <p className="text-xs text-ink-2">{title}</p>
        <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-2xl font-semibold tracking-tight tabular-nums">
            {'gl' in r.drill ? <Drillable title={title} query={r.drill.gl}>{show(r.value)}</Drillable> : <Link to={r.drill.href} className={LINK}>{show(r.value)}</Link>}
          </span>
          {r.formula.length > 1 && (
            <WhyPopover formula={`${tl(r.label)} = ${r.formula.map((x) => tl(x.label)).join(' + ')}`} terms={terms}>
              {r.formula.filter((x) => x.drill).map((x, i) => (
                <span key={i} className="flex justify-between gap-3 py-0.5 text-xs">
                  {tl(x.label)}
                  {value(x)}
                </span>
              ))}
            </WhyPopover>
          )}
        </p>
        {r.share_bp != null && <p className="text-ink-2">{t('command.share', { pct: fmt.percent(r.share_bp, 1) })}</p>}
        {r.compare && <p className="text-ink-2">{t('command.compare', { period: span(r.compare.from, r.compare.to), value: show(r.compare.value) })}</p>}
      </div>
      {r.rows && r.rows.length > 0 && (
        <div>
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-ink-2">{t('command.breakdown')}</h3>
            <Button
              size="sm"
              variant="ghost"
              icon={Download}
              onClick={() => downloadCsv('antwoord', toCsv<QueryRow>([{ key: 'label', header: tl(r.label), value: (x) => tl(x.label) }, { key: 'value', header: t('command.value'), value: (x) => x.value, format: r.unit === 'cents' ? 'money' : 'qty' }], r.rows!, lang))}
            >
              {t('common.exportCsv')}
            </Button>
          </div>
          <ul className="divide-y rounded-md border">
            {r.rows.map((row) => (
              <li key={row.key} className="flex min-h-10 items-center justify-between gap-3 px-3 py-1.5">
                <span className="min-w-0 break-words">{row.href ? <Link to={row.href} className={LINK}>{tl(row.label)}</Link> : tl(row.label)}</span>
                <span className="shrink-0 tabular-nums">{value(row)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function Answer({ r, onGo, onPick, onExample }: AnswerProps) {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const model = engineModel(r.engine)
  const choice = 'flex min-h-10 w-full items-center rounded-md border px-3 py-1.5 text-left hover:border-line-strong hover:bg-sunken'
  let body: ReactNode
  switch (r.kind) {
    case 'answer':
      body = <Figure r={r} />
      break
    case 'draft':
      body = (
        <div className="space-y-3">
          <p className="font-semibold">{tl(r.title)}</p>
          <p>{tl(r.proposal?.consequence ?? r.consequence)}</p>
          <p className="text-ink-2">{t('command.draftMade')}</p>
          <Button variant="primary" onClick={() => onGo(r.href)}>{t('command.openInbox')}</Button>
        </div>
      )
      break
    case 'clarify':
      body = (
        <div className="space-y-2">
          <p className="font-semibold">{tl(r.question)}</p>
          {r.options.length === 0 && <p className="text-ink-2">{t('command.retype')}</p>}
          {r.options.map((o, i) => (
            <button key={i} type="button" className={choice} onClick={() => onPick(o.picks)}>{tl(o.label)}</button>
          ))}
        </div>
      )
      break
    case 'navigate': // followed at once by the palette; shown only if that did not happen
    case 'what_if':
      body = (
        <div className="space-y-3">
          <p>{tl(r.label)}</p>
          <Button variant="primary" onClick={() => onGo(r.href)}>{t(r.kind === 'what_if' ? 'command.openForecast' : 'command.open')}</Button>
        </div>
      )
      break
    case 'refused':
      body = (
        <div className="space-y-3">
          <p>{tl(r.reason)}</p>
          <Button variant="primary" onClick={() => onGo(r.href)}>{tl(r.label)}</Button>
        </div>
      )
      break
    case 'unknown':
      body = (
        <div className="space-y-2">
          <p className="font-semibold">{t('command.unknown')}</p>
          <p className="text-ink-2">{t('command.examples')}</p>
          {r.examples.map((x) => (
            <button key={x} type="button" className={choice} onClick={() => onExample(x)}>{x}</button>
          ))}
        </div>
      )
  }
  return (
    <div className="max-h-[70dvh] space-y-4 overflow-y-auto p-4">
      {body}
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t pt-3 text-xs text-ink-2">
        <span>{t('command.understood')}:</span>
        <span className="font-medium text-ink">{[t(`command.intent.${r.understood.intent}`), ...understoodParts(r.understood, fmt)].join(' · ')}</span>
        <Badge tone={model ? 'brand' : 'neutral'} icon={Sparkles}>{model ? t('command.engine.model', { model }) : t('command.engine.rules')}</Badge>
      </p>
    </div>
  )
}
