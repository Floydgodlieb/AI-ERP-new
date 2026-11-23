import { createContext, useContext } from 'react'

export const CommandContext = createContext<{ open: () => void }>({ open: () => {} })

/** useCommand().open() shows the command palette (same as Ctrl+K). A no-op outside App's provider. */
export const useCommand = () => useContext(CommandContext)
