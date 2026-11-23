import { createContext, useContext } from 'react'
import type { GlQuery } from '../../../shared/types'

export interface Drill {
  /** Open the drawer on the journal lines behind a figure. `title` names the figure ("Omzet oktober 2026"). */
  openLines: (title: string, query: GlQuery) => void
  /** Open the drawer on one entry (journal_entries.id): its lines, who prepared it and its source document. */
  openEntry: (id: number) => void
}

// Without a DrillProvider (tests, isolated renders) both do nothing.
export const DrillContext = createContext<Drill>({ openLines: () => {}, openEntry: () => {} })

/** The universal drill-down: any figure → journal lines → entry → source document. */
export const useDrill = (): Drill => useContext(DrillContext)
