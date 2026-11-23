// Developer page (/_kitchen): every design-system component and chart on one screen, to judge them together
// on a phone and on a wide screen. All numbers and texts are made-up demo data and live only here.
import { useState } from 'react'
import { FileText, Plus, Search, Send, Trash } from 'lucide-react'
import { AgingBars, BarSeries, ForecastBand, Legend, Sparkline, TrendArea, slotColor, type ForecastPoint } from '../../components/charts'
import {
  AutoBadge, Badge, Button, Card, CertaintyBadge, ConfirmStep, DateInput, Dialog, Drawer, DropZone, EmptyState, ErrorState, Field, IconButton,
  KpiTile, MoneyInput, PageHeader, QtyInput, Segmented, Select, Skeleton, Table, Tabs, TextInput, Toggle, WhyPopover, useToast, type Column,
} from '../../components/ui'
import { Drillable, useDrill } from '../../features/drill'
import { ApiFailure } from '../../lib/api'
import { useCommand } from '../../lib/command'
import { useFmt } from '../../lib/format'

const MONTHS = ['dec', 'jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov']
const REVENUE = [3842000, 4120500, 3695000, 4481200, 4713000, 4350800, 4992000, 5234500, 3971000, 5160300, 5521000, 4893500]
const REVENUE_LAST_YEAR = [3310000, 3586000, 3422500, 3790000, 4105000, 3987000, 4250000, 4412000, 3508000, 4391000, 4675000, 4530000]
const COSTS = [3105000, 3290000, 3410000, 3388000, 3562000, 3497000, 3701000, 3856000, 4120000, 3794000, 3902000, 3688000]
const months = MONTHS.map((x, i) => ({ x, revenue: REVENUE[i], costs: COSTS[i], result: REVENUE[i] - COSTS[i] }))

const SPEND = [
  { x: 'jun', inkoop: 1840000, personeel: 1250000, overig: 611000 },
  { x: 'jul', inkoop: 1962000, personeel: 1250000, overig: 644000 },
  { x: 'aug', inkoop: 2105000, personeel: 1375000, overig: 640000 },
  { x: 'sep', inkoop: 1811000, personeel: 1375000, overig: 608000 },
  { x: 'okt', inkoop: 1893000, personeel: 1375000, overig: 634000 },
  { x: 'nov', inkoop: 1706000, personeel: 1375000, overig: 607000 },
]

// bank balance per week: eight weeks back, thirteen ahead; "Tegenwind" dips below zero in January
const BALANCE: ForecastPoint[] = [
  ...[6120000, 5874000, 6433000, 5990000, 5212000, 5648000, 6071000].map((actual, i) => ({ date: ['2026-09-27', '2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08'][i], actual })),
  { date: '2026-11-15', actual: 5836000, forecast: 5836000, low: 5836000, high: 5836000, scenarios: { groei: 5836000, tegenwind: 5836000 } },
  ...[
    ['2026-11-22', 5510000, 400000, 5640000, 5150000],
    ['2026-11-29', 4985000, 650000, 5320000, 4310000],
    ['2026-12-06', 5342000, 820000, 5910000, 4120000],
    ['2026-12-13', 5106000, 980000, 5880000, 3490000],
    ['2026-12-20', 4420000, 1120000, 5390000, 2610000],
    ['2026-12-27', 3875000, 1260000, 5040000, 1730000],
    ['2027-01-03', 4230000, 1390000, 5610000, 1420000],
    ['2027-01-10', 4012000, 1500000, 5720000, 680000],
    ['2027-01-17', 3655000, 1620000, 5630000, -240000],
    ['2027-01-24', 3980000, 1730000, 6190000, -610000],
    ['2027-01-31', 2410000, 1840000, 4980000, -1480000],
    ['2027-02-07', 2890000, 1950000, 5760000, -920000],
    ['2027-02-14', 3305000, 2050000, 6480000, -350000],
  ].map(([date, forecast, spread, groei, tegenwind]) => ({
    date: String(date),
    forecast: Number(forecast),
    low: Number(forecast) - Number(spread),
    high: Number(forecast) + Number(spread),
    scenarios: { groei: Number(groei), tegenwind: Number(tegenwind) },
  })),
]

interface Invoice { id: number; number: string; customer: string; due: string; qty: number; gross: number; state: 'zeker' | 'controleer' | 'onzeker' }
const INVOICES: Invoice[] = [
  { id: 1, number: '2026-0187', customer: 'Bakkerij Jansen V.O.F.', due: '2026-11-30', qty: 12000, gross: 151250, state: 'zeker' },
  { id: 2, number: '2026-0186', customer: 'Installatiebedrijf De Vries B.V.', due: '2026-11-21', qty: 1500, gross: 1234567, state: 'controleer' },
  { id: 3, number: '2026-0183', customer: 'Fietsenmaker Van Dijk', due: '2026-10-12', qty: 3000, gross: 48400, state: 'onzeker' },
  { id: 4, number: '2026-0179', customer: 'Garage Bakker & Zn.', due: '2026-09-28', qty: 250, gross: -12100, state: 'zeker' },
]

export default function KitchenPage() {
  const fmt = useFmt()
  const toast = useToast()
  const drill = useDrill()
  const command = useCommand()
  const [tab, setTab] = useState('open')
  const [filter, setFilter] = useState<'all' | 'late'>('all')
  const [auto, setAuto] = useState(true)
  const [amount, setAmount] = useState<number | null>(121000)
  const [qty, setQty] = useState<number | null>(1500)
  const [date, setDate] = useState<string | null>('2026-11-16')
  const [vat, setVat] = useState<number | null>(null)
  const [dialog, setDialog] = useState(false)
  const [drawer, setDrawer] = useState(false)

  const columns: Column<Invoice>[] = [
    { key: 'number', header: 'Nummer', value: (r) => r.number },
    { key: 'customer', header: 'Klant', value: (r) => r.customer },
    { key: 'due', header: 'Vervalt', value: (r) => r.due, format: 'date' },
    { key: 'qty', header: 'Aantal', value: (r) => r.qty, format: 'qty' },
    { key: 'gross', header: 'Bedrag', value: (r) => r.gross, format: 'money', cell: (r) => <Drillable title={`Factuur ${r.number}`} query={{ source_type: 'invoice' }}>{fmt.money(r.gross)}</Drillable> },
    { key: 'state', header: 'Zekerheid', cell: (r) => <CertaintyBadge level={r.state} /> },
  ]

  return (
    <div className="space-y-6">
      <PageHeader
        title="Componenten"
        subtitle="Alle bouwstenen met demogegevens"
        actions={
          <>
            <Button icon={Search} onClick={command.open}>Zoekbalk</Button>
            <Button variant="primary" icon={Plus}>Nieuwe factuur</Button>
          </>
        }
      >
        <Tabs tabs={[{ id: 'open', label: 'Openstaand', count: 7 }, { id: 'paid', label: 'Betaald' }, { id: 'all', label: 'Alles' }]} active={tab} onChange={setTab} />
      </PageHeader>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <KpiTile label="Omzet deze maand" value={fmt.moneyCompact(4893500)} delta={{ bp: 802, label: 't.o.v. november 2025' }} sparkline={<Sparkline values={REVENUE} label="Omzet, laatste 12 maanden" />} to="/sales" />
        <KpiTile label="Kosten deze maand" value={fmt.moneyCompact(3688000)} delta={{ bp: -548, goodWhen: 'down', label: 't.o.v. oktober' }} sparkline={<Sparkline values={COSTS} label="Kosten, laatste 12 maanden" />} />
        <KpiTile label="Nog te ontvangen" value={<Drillable title="Nog te ontvangen" query={{ grp: 'receivables' }}>{fmt.money(2874350)}</Drillable>} delta={{ bp: 0, label: 'gelijk aan vorige week' }} />
        <KpiTile label="Banksaldo" value={fmt.money(5836000)} sparkline={<Sparkline values={BALANCE.flatMap((p) => (p.actual == null ? [] : [p.actual]))} label="Banksaldo, laatste 8 weken" />}>
          <WhyPopover
            formula="Runway = banksaldo ÷ gemiddelde netto-uitgaven per maand"
            terms={[
              { label: 'Banksaldo', value: fmt.money(5836000) },
              { label: 'Netto-uitgaven per maand', value: fmt.money(486300), op: '÷' },
              { label: 'Runway', value: '12 maanden', op: '=' },
            ]}
            note="Gemiddelde van de laatste 3 maanden."
          />
        </KpiTile>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Omzet per maand">
          <TrendArea label="Omzet" compareLabel="Vorig jaar" data={MONTHS.map((x, i) => ({ x, value: REVENUE[i], compare: REVENUE_LAST_YEAR[i] }))} />
        </Card>
        <Card title="Omzet, kosten en resultaat" action={<span className="text-xs text-ink-3">Klik op een staaf voor de boekingen</span>}>
          <BarSeries
            label="Omzet, kosten en resultaat per maand"
            data={months}
            series={[{ key: 'revenue', label: 'Omzet' }, { key: 'costs', label: 'Kosten' }]}
            onBarClick={(row, key) => drill.openLines(`${key === 'revenue' ? 'Omzet' : 'Kosten'} ${row.x}`, { type: key === 'revenue' ? 'revenue' : 'expense' })}
          />
        </Card>
        <Card title="Banksaldo: 13 weken vooruit">
          <ForecastBand label="Banksaldo, verwachting 13 weken" today="2026-11-16" data={BALANCE} scenarios={[{ key: 'groei', label: 'Groei' }, { key: 'tegenwind', label: 'Tegenwind' }]} />
          <p className="mt-2 text-xs text-ink-3">Afgelopen 3 maanden week dit model gemiddeld 8% af van het werkelijke saldo.</p>
        </Card>
        <Card title="Uitgaven naar soort">
          <BarSeries
            stacked
            label="Uitgaven per maand naar soort"
            data={SPEND}
            series={[{ key: 'inkoop', label: 'Inkoop', slot: 2 }, { key: 'personeel', label: 'Personeel', slot: 7 }, { key: 'overig', label: 'Overige kosten', slot: 3 }]}
          />
        </Card>
        <Card title="Resultaat per maand">
          <TrendArea label="Resultaat" data={months.map((m, i) => ({ x: m.x, value: i === 8 ? -149000 : m.result }))} height={200} />
        </Card>
        <Card title="Verkochte stuks per week">
          <BarSeries label="Verkochte stuks per week" unit="qty" height={200} data={[412500, 398000, 455250, 431000, 502750, 468000].map((sold, i) => ({ x: `wk ${41 + i}`, sold }))} series={[{ key: 'sold', label: 'Verkocht' }]} />
        </Card>
        <Card title={`Nog te ontvangen · ${fmt.money(2874350)}`}>
          <AgingBars
            label="Nog te ontvangen naar ouderdom"
            onBucketClick={(b) => toast(`${b.label}: ${fmt.money(b.cents)}`, { tone: 'info' })}
            buckets={[
              { key: 'current', label: 'Nog niet vervallen', cents: 1642100 },
              { key: 'd30', label: '1–30 dagen te laat', cents: 734250, tone: 'warn' },
              { key: 'd60', label: '31–60 dagen te laat', cents: 312000, tone: 'warn' },
              { key: 'd90', label: '61–90 dagen te laat', cents: 0, tone: 'danger' },
              { key: 'older', label: 'Ouder dan 90 dagen', cents: 186000, tone: 'danger' },
            ]}
          />
        </Card>
        <Card title="Legenda en kleuren">
          <Legend items={Array.from({ length: 8 }, (_, i) => ({ label: `Reeks ${i + 1}`, color: slotColor(i + 1), kind: 'rect' as const }))} />
          <Legend items={[{ label: 'Werkelijk', color: slotColor(1) }, { label: 'Verwacht', color: slotColor(1), kind: 'dash' }, { label: 'Onzekerheid', color: 'var(--color-chart-band)', kind: 'rect' }]} />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge>Concept</Badge>
            <Badge tone="info" icon={Send}>Verstuurd</Badge>
            <Badge tone="danger">Te laat</Badge>
            <Badge tone="ok">Betaald</Badge>
            <Badge tone="warn">Btw verlegd</Badge>
            <Badge tone="brand">IBAN + bedrag exact</Badge>
            <CertaintyBadge level="zeker" />
            <CertaintyBadge level="controleer" />
            <CertaintyBadge level="onzeker" />
            <AutoBadge />
          </div>
        </Card>
      </div>

      <Card title="Facturen" flush action={<Segmented label="Filter" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'Alle' }, { value: 'late', label: 'Te laat', count: 2 }]} />}>
        <Table
          columns={columns}
          rows={filter === 'late' ? INVOICES.filter((r) => r.due < '2026-11-16') : INVOICES}
          rowKey={(r) => r.id}
          csvName="facturen-demo"
          maxHeight="none"
          onRowClick={(r) => toast(`Factuur ${r.number} geopend`, { tone: 'info' })}
        />
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Formulier">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Klant" required><TextInput defaultValue="Bakkerij Jansen V.O.F." /></Field>
            <Field label="Btw" hint="Kies de situatie, niet de code">
              <Select<number> value={vat} onChange={setVat} options={[{ value: 1, label: '21%' }, { value: 2, label: '9%' }, { value: 3, label: 'Btw verlegd' }]} />
            </Field>
            <Field label="Bedrag excl. btw" error={amount == null ? 'Vul een bedrag in' : null}><MoneyInput value={amount} onChange={setAmount} /></Field>
            <Field label="Aantal"><QtyInput value={qty} onChange={setQty} unit="uur" /></Field>
            <Field label="Factuurdatum"><DateInput value={date} onChange={setDate} /></Field>
            <Toggle checked={auto} onChange={setAuto} label="Exacte bankmatches automatisch boeken" hint="Tot € 500 per regel, altijd terug te draaien" />
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="primary">Opslaan</Button>
            <Button>Annuleren</Button>
            <Button variant="ghost" icon={FileText}>Voorbeeld</Button>
            <Button variant="danger" icon={Trash}>Verwijderen</Button>
            <Button loading>Bezig</Button>
            <Button size="sm" disabled>Uitgeschakeld</Button>
            <IconButton icon={Trash} label="Verwijderen" />
          </div>
        </Card>
        <Card title="Jouw beslissing">
          <ConfirmStep
            summary="Factuur 2026-0188 aan Installatiebedrijf De Vries B.V. — 12 uur à € 85,00"
            confirmLabel="Boek € 1.234,20 op 8000 — btw € 214,20"
            issues={[{ severity: 'warning', text: { nl: 'Buitenlandse klant met een binnenlands tarief', en: 'Foreign customer with a domestic rate' } }]}
            onConfirm={() => toast('Factuur 2026-0188 geboekt', { tone: 'ok', undo: () => toast('Boeking teruggedraaid') })}
            onCancel={() => toast('Geannuleerd')}
          />
        </Card>
        <Card title="Meldingen en vensters">
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => toast('12 documenten: 9 geboekt, 3 wachten op jou', { tone: 'ok' })}>Melding</Button>
            <Button onClick={() => toast('Bankregel gekoppeld aan 2026-0187', { undo: () => toast('Koppeling ongedaan gemaakt', { tone: 'info' }) })}>Melding met ongedaan maken</Button>
            <Button onClick={() => toast('De bank is niet bereikbaar', { tone: 'danger' })}>Foutmelding</Button>
            <Button onClick={() => setDialog(true)}>Venster</Button>
            <Button onClick={() => setDrawer(true)}>Zijpaneel</Button>
            <Button onClick={() => drill.openLines('Omzet oktober 2026', { grp: 'revenue', from: '2026-10-01', to: '2026-10-31' })}>Boekingsregels</Button>
            <Button onClick={() => drill.openEntry(1)}>Boeking 1</Button>
          </div>
          <div className="mt-4"><DropZone onFiles={(files) => toast(`${files.length} bestand(en) ontvangen`, { tone: 'ok' })} accept=".pdf,.xml,.eml,.txt" /></div>
        </Card>
        <Card title="Lege, ladende en mislukte toestand">
          <div className="space-y-4">
            <EmptyState icon={FileText} title="Nog geen facturen" text="Maak je eerste factuur of sleep een pdf hierheen." action={<Button variant="primary" icon={Plus}>Nieuwe factuur</Button>} />
            <ErrorState error={new ApiFailure(409, { error: { code: 'PERIOD_LOCKED', message: { nl: 'Deze datum valt in een afgesloten periode', en: 'This date is in a closed period' } } })} onRetry={() => toast('Opnieuw geprobeerd')} />
          </div>
          <div className="mt-4 space-y-2">
            <Skeleton className="h-6 w-1/3" />
            <Skeleton className="h-20 w-full" />
          </div>
        </Card>
      </div>

      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title="Factuur verwijderen?"
        footer={
          <>
            <Button onClick={() => setDialog(false)}>Annuleren</Button>
            <Button variant="danger" onClick={() => setDialog(false)}>Verwijderen</Button>
          </>
        }
      >
        Concept 2026-0189 voor Fietsenmaker Van Dijk wordt verwijderd. Dit kan niet ongedaan worden gemaakt.
      </Dialog>
      <Drawer open={drawer} onClose={() => setDrawer(false)} title="Wat Helder weet over KPN B.V.">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt className="text-ink-2">Gebruikelijke rekening</dt><dd>4400 Telefoon en internet</dd>
          <dt className="text-ink-2">Btw</dt><dd>21%</dd>
          <dt className="text-ink-2">Gebruikelijk bedrag</dt><dd className="tabular-nums">{fmt.money(8470)} – {fmt.money(12100)}</dd>
          <dt className="text-ink-2">Betaalt na</dt><dd>gemiddeld 14 dagen</dd>
        </dl>
      </Drawer>
    </div>
  )
}
