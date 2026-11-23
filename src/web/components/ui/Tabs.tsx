import { cx } from '../../lib/cx'

export interface TabItem {
  id: string
  label: string
  /** Shown as a small counter when above zero. */
  count?: number
}

/** Controlled tab strip; scrolls sideways on a phone. Keep the active id in the URL (?tab=) so tabs can be linked to. */
export function Tabs({ tabs, active, onChange }: { tabs: TabItem[]; active: string; onChange: (id: string) => void }) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === active}
          onClick={() => onChange(tab.id)}
          className={cx(
            'flex min-h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 font-medium whitespace-nowrap',
            tab.id === active ? 'border-brand text-brand' : 'border-transparent text-ink-2 hover:text-ink',
          )}
        >
          {tab.label}
          {!!tab.count && <span className="rounded-full bg-sunken px-1.5 text-xs text-ink-2 tabular-nums">{tab.count}</span>}
        </button>
      ))}
    </div>
  )
}
