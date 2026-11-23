// What a proposal would make, and the file it was read from. Read-only: editing lives in Editor.tsx.
import type { ReactNode } from 'react'
import { CircleCheck, CircleX, ExternalLink, Info, TriangleExclamationPoint } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { DocumentDetail, ProposalDisplay, ProposalView } from '../../../server/routes/ai'
import type { Evidence, ReminderPayload } from '../../../shared/types'
import { Badge, Card, ErrorState, Skeleton } from '../../components/ui'
import { useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'

const LINK = cx(TOUCH, 'font-medium text-brand underline underline-offset-2')
const IMAGE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

/** The original next to the draft: a PDF in the browser's own viewer, a picture as a picture, anything else as the text that was read. */
export function Source({ doc }: { doc: NonNullable<ProposalView['document']> }) {
  const { t } = useI18n()
  const file = `/api/ai/documents/${doc.id}/file`
  const pdf = doc.mime === 'application/pdf' || /\.pdf$/i.test(doc.filename)
  const image = IMAGE.includes(doc.mime)
  const detail = useApiQuery<DocumentDetail>(`/ai/documents/${doc.id}`, undefined, { enabled: !pdf && !image })
  return (
    <Card
      flush
      title={<span className="break-all">{doc.filename}</span>}
      action={
        <a href={file} target="_blank" rel="noreferrer" className={cx(LINK, 'inline-flex shrink-0 items-center gap-1 text-xs')}>
          <ExternalLink className="size-3.5" aria-hidden />
          {t('inbox.source.open')}
        </a>
      }
    >
      {pdf ? (
        <iframe src={file} title={doc.filename} className="h-[60dvh] w-full rounded-b-lg xl:h-[calc(100dvh-13rem)]" />
      ) : image ? (
        <img src={file} alt={doc.filename} className="max-h-[70dvh] w-full rounded-b-lg object-contain" />
      ) : detail.isPending ? (
        <Skeleton className="m-4 h-40" />
      ) : detail.isError ? (
        <div className="p-4">
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
        </div>
      ) : (
        // the text as read, never as HTML: an e-mail or XML file cannot run anything here
        <pre className="max-h-[60dvh] overflow-auto p-4 font-mono text-xs break-words whitespace-pre-wrap xl:max-h-[calc(100dvh-13rem)]">{detail.data.text || t('inbox.source.noText')}</pre>
      )}
    </Card>
  )
}

const MARK = {
  check_ok: { icon: CircleCheck, color: 'text-ok' },
  check_failed: { icon: CircleX, color: 'text-danger' },
  warning: { icon: TriangleExclamationPoint, color: 'text-warn' },
  info: { icon: Info, color: 'text-ink-3' },
}

/** Every check in plain words: what failed first, then what needs a look, then what passed. */
export function Checks({ evidence }: { evidence: Evidence[] }) {
  const { t, tl } = useI18n()
  if (evidence.length === 0) return <p className="text-ink-3">{t('inbox.checks.none')}</p>
  const order = ['check_failed', 'warning', 'check_ok', 'info']
  return (
    <ul className="space-y-1.5">
      {[...evidence].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind)).map((e, i) => {
        const { icon: Icon, color } = MARK[e.kind]
        return (
          <li key={i} className="flex items-start gap-2">
            <Icon className={cx('mt-0.5 size-4 shrink-0', color)} aria-hidden />
            <span>
              <span className="sr-only">{t(`inbox.checks.${e.kind}`)}: </span>
              {tl(e.text)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className="font-medium break-words">{children}</dd>
    </div>
  )
}

function Lines({ rows }: { rows: { key: number; main: ReactNode; sub?: ReactNode; amount: ReactNode }[] }) {
  return (
    <ul className="divide-y rounded-md border">
      {rows.map((r) => (
        <li key={r.key} className="flex items-start justify-between gap-3 px-3 py-2">
          <div className="min-w-0">
            <p className="break-words">{r.main}</p>
            {r.sub && <p className="text-xs break-words text-ink-3">{r.sub}</p>}
          </div>
          <div className="shrink-0 text-right whitespace-nowrap tabular-nums">{r.amount}</div>
        </li>
      ))}
    </ul>
  )
}

function Total({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cx('flex justify-between gap-6 tabular-nums', strong && 'border-t pt-1 font-semibold')}>
      <span className={strong ? undefined : 'text-ink-2'}>{label}</span>
      <span>{value}</span>
    </div>
  )
}

/** The proposal's content, resolved by the server: names next to ids, totals computed by the core. */
export function Draft({ p }: { p: ProposalView }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const d: ProposalDisplay | null = p.display
  const named = (x: { name_nl: string; name_en: string } | null) => (x ? (lang === 'nl' ? x.name_nl : x.name_en) : null)
  const account = (a: { code: string; name_nl: string; name_en: string } | null) => (a ? `${a.code} ${named(a)}` : null)
  const item = (i: { sku: string; name_nl: string; name_en: string } | null) => (i ? `${i.sku} ${named(i)}` : t('inbox.draft.noItem'))
  if (!d) return <p className="text-danger">{tl(p.consequence)}</p>

  switch (d.type) {
    case 'invoice': {
      const money = (c: number | null) => (c == null ? '—' : fmt.money(c, d.currency))
      return (
        <div className="space-y-3">
          {/* two columns: next to the source document four would break names mid-word */}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <Fact label={t(p.kind === 'bill' ? 'inbox.draft.supplier' : 'inbox.draft.customer')}>
              {d.contact ? d.contact.name : <span className="text-danger">{t('inbox.draft.noContact')}</span>} {d.contact?.is_new && <Badge tone="info">{t('inbox.draft.newContact')}</Badge>}
            </Fact>
            <Fact label={t('inbox.draft.date')}>{fmt.date(d.issue_date)}</Fact>
            <Fact label={t('inbox.draft.due')}>{d.due_date ? fmt.date(d.due_date) : t('inbox.draft.dueByTerms')}</Fact>
            <Fact label={t('inbox.draft.ref')}>{d.external_ref ?? '—'}</Fact>
          </dl>
          <Lines
            rows={d.lines.map((l, i) => ({
              key: i,
              main: l.description,
              sub: [
                `${fmt.qty(l.qty_milli)} × ${fmt.money(l.unit_price_fc, d.currency)}${l.discount_bp ? ` − ${fmt.percent(l.discount_bp, 1)}` : ''}`,
                l.item && item(l.item),
                account(l.account),
                named(l.tax_code),
              ].filter(Boolean).join(' · '),
              amount: money(l.net_fc),
            }))}
          />
          <div className="ml-auto max-w-xs space-y-0.5">
            <Total label={t('inbox.draft.net')} value={money(d.net_fc)} />
            {d.tax_lines.map((x) => (
              <Total key={x.tax_code_id} label={named(x) ?? ''} value={money(x.tax_fc)} />
            ))}
            <Total strong label={t('inbox.draft.gross')} value={money(d.gross_fc)} />
          </div>
        </div>
      )
    }
    case 'bank_match':
      return (
        <div className="space-y-3">
          {d.bank_tx ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 xl:grid-cols-4">
              <Fact label={t('inbox.draft.date')}>{fmt.date(d.bank_tx.date)}</Fact>
              <Fact label={t('inbox.draft.amount')}>
                <Link to={`/bank?tx=${d.bank_tx.id}`} className={LINK}>{fmt.money(d.bank_tx.amount_cents)}</Link>
              </Fact>
              <Fact label={t('inbox.draft.counterparty')}>{d.bank_tx.counterparty_name ?? '—'}</Fact>
              <Fact label={t('inbox.draft.description')}>{d.bank_tx.description}</Fact>
            </dl>
          ) : (
            <p className="text-danger">{t('inbox.draft.bankGone')}</p>
          )}
          <Lines
            rows={d.allocations.map((a, i) => ({
              key: i,
              main: a.invoice ? (
                // shortcut: money going out means a bill; a refunded credit note links to the wrong list, fix when the API names the invoice kind
                <Link to={`/${d.bank_tx && d.bank_tx.amount_cents < 0 ? 'purchases' : 'sales'}/${a.invoice.id}`} className={LINK}>{t('inbox.draft.invoiceOf', { number: a.invoice.number ?? '', name: a.invoice.contact_name })}</Link>
              ) : (
                account(a.account) ?? '—'
              ),
              amount: fmt.money(a.amount_cents),
            }))}
          />
        </div>
      )
    case 'purchase_order':
      return (
        <div className="space-y-3">
          <dl>
            <Fact label={t('inbox.draft.supplier')}>{d.supplier?.name ?? '—'}</Fact>
          </dl>
          <Lines rows={d.lines.map((l, i) => ({ key: i, main: item(l.item), sub: `${fmt.qty(l.qty_milli)} × ${fmt.money(l.unit_price_fc, d.currency)}`, amount: fmt.money(l.net_fc, d.currency) }))} />
          <div className="ml-auto max-w-xs">
            <Total strong label={t('inbox.draft.net')} value={fmt.money(d.total_fc, d.currency)} />
          </div>
        </div>
      )
    case 'journal':
      return (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <Fact label={t('inbox.draft.date')}>{fmt.date(d.date)}</Fact>
            <Fact label={t('inbox.draft.description')}>{d.description}</Fact>
          </dl>
          <Lines
            rows={d.lines.map((l, i) => ({
              key: i,
              main: account(l.account) ?? '—',
              sub: l.memo,
              amount: l.debit_cents ? `${t('common.drill.debit')} ${fmt.money(l.debit_cents)}` : `${t('common.drill.credit')} ${fmt.money(l.credit_cents)}`,
            }))}
          />
        </div>
      )
    case 'contact':
      return (
        <dl>
          <Fact label={t('inbox.draft.name')}>{d.name}</Fact>
        </dl>
      )
    case 'reminder': {
      const text = p.payload as Partial<ReminderPayload> | null
      return (
        <div className="space-y-3">
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
            <Fact label={t('inbox.draft.customer')}>{d.contact ? <Link to={`/contacts/${d.contact.id}`} className={LINK}>{d.contact.name}</Link> : '—'}</Fact>
            <Fact label={t('inbox.draft.invoices')}>
              {d.invoices.map((inv, i) => (
                <span key={inv.id}>
                  {i > 0 && ', '}
                  <Link to={`/sales/${inv.id}`} className={LINK}>{inv.number ?? inv.id}</Link>
                </span>
              ))}
            </Fact>
          </dl>
          {text?.body && (
            <div>
              <p className="mb-1 text-xs text-ink-3">{t('inbox.draft.reminderText')}</p>
              <pre className="max-h-64 overflow-auto rounded-md border bg-canvas p-3 font-sans break-words whitespace-pre-wrap select-all">{`${tl(text.subject)}\n\n${tl(text.body)}`}</pre>
            </div>
          )}
        </div>
      )
    }
  }
}
