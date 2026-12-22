import { createContext, useContext, type MouseEvent } from 'react'
import type { PanelFile } from './types'

export type OpenFile = (file: PanelFile) => void

export const OpenFileContext = createContext<OpenFile | null>(null)

// Opens a file in the panel; null where there is no panel, and then a card or link opens the browser.
export const useOpenFile = (): OpenFile | null => useContext(OpenFileContext)

// Only plain primary clicks are taken over by the panel; modifier and middle clicks keep the browser's default anchor behavior.
export function isPlainClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}
