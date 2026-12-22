import { createContext, useContext } from 'react'
import type { PanelFile } from './types'

export type OpenFile = (file: PanelFile) => void

export const OpenFileContext = createContext<OpenFile | null>(null)

// Opens a file in the panel; null where there is no panel, and then a card or link opens the browser.
export const useOpenFile = (): OpenFile | null => useContext(OpenFileContext)
