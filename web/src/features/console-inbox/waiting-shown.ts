import { createContext } from 'react'

// Whether the left side is in view: what waits for the person stands at its top, so no page lists it again.
export const WaitingShownContext = createContext(false)
