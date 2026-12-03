import { createContext, useContext } from 'react'

// Whether ToolList rendered regular tool groups ahead of its `after` items in the default mono skin,
// so trailing background tool groups know whether to prefix a middle-dot separator.
export const ToolListLeadingContext = createContext(false)

export const useToolListLeading = () => useContext(ToolListLeadingContext)

// The background task a link in the running list just went to, provided around the reply that started it: its chip is marked for a moment.
export const LocatedTaskContext = createContext<string | null>(null)

export const useLocatedTask = () => useContext(LocatedTaskContext)
