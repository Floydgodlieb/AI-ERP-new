import type { ReactNode } from 'react'
import type { TooltipContentProps } from 'recharts'
import { Legend, type LegendItem } from './Legend'

export interface ChartFrameProps {
  /** Accessible name: what the chart shows ("Omzet per maand"). */
  label: string
  /** Shown when there are two or more series; one series is named by the card title. */
  legend?: LegendItem[]
  /** The same numbers as a table: header cells, then one array of cells per row. */
  table: { head: string[]; rows: ReactNode[][] }
  children: ReactNode
}

/** Shared shell of every chart: legend, the plot, and the figures as a table for screen readers and keyboards. */
export function ChartFrame({ label, legend, table, children }: ChartFrameProps) {
  return (
    // browsers ring a focused svg part after a mouse click too; keep the ring for the keyboard only
    <figure aria-label={label} className="relative m-0 min-w-0 tabular-nums [&_:focus:not(:focus-visible)]:outline-none">
      {legend && legend.length > 1 && <Legend items={legend} />}
      {children}
      {/* hidden from view, read by screen readers; it appears when a keyboard user tabs into it (drill-down buttons) */}
      {/* the wrapper does the hiding: a table itself ignores the 1 px box of sr-only and would widen the page */}
      <div className="sr-only focus-within:not-sr-only">
        <table className="mt-2 w-full text-xs">
          <thead>
            <tr>
              {table.head.map((h, i) => (
                <th key={i} scope="col" className={i ? 'px-2 py-1 text-right' : 'px-2 py-1 text-left'}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((cells, r) => (
              <tr key={r}>
                {cells.map((cell, i) => (i ? <td key={i} className="px-2 py-1 text-right">{cell}</td> : <th key={i} scope="row" className="px-2 py-1 text-left font-normal">{cell}</th>))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  )
}

export interface ChartTooltipProps extends Pick<TooltipContentProps, 'active' | 'payload' | 'label'> {
  /** Formats one number of the chart's unit. */
  value: (v: number) => string
  /** Turns the x value into the heading, e.g. an ISO date into "16 nov 2026". Default: the x value itself. */
  title?: (x: string) => string
  /** List the series drawn last (on top: the main line, the top of a stack) first. Default: drawing order. */
  topFirst?: boolean
}

/** One tooltip for every series at the pointer's x: the value leads, the series name follows. */
export function ChartTooltip({ active, payload, label, value, title, topFirst }: ChartTooltipProps) {
  const rows = payload.filter((p) => p.value != null)
  if (topFirst) rows.reverse()
  if (!active || rows.length === 0) return null
  return (
    <div className="rounded-md border bg-surface px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium text-ink-2">{title ? title(String(label)) : label}</p>
      {rows.map((p, i) => (
        <p key={i} className="flex items-center gap-2 py-0.5">
          <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: p.color }} />
          <span className="text-ink-2">{p.name}</span>
          <span className="ml-auto pl-4 font-semibold text-ink tabular-nums">
            {Array.isArray(p.value) ? `${value(Number(p.value[0]))} – ${value(Number(p.value[1]))}` : value(Number(p.value))}
          </span>
        </p>
      ))}
    </div>
  )
}
