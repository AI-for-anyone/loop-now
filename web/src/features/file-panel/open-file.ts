import { createContext, useContext, type MouseEvent } from 'react'
import type { ReplyFolderContext } from '@/features/chat/local-images'
import { panelFile, type PanelFile } from './types'

export type OpenFile = (file: PanelFile) => void

export const OpenFileContext = createContext<OpenFile | null>(null)

// Opens a file in the panel; null where there is no panel, and then a card or link opens the browser.
export const useOpenFile = (): OpenFile | null => useContext(OpenFileContext)

// Only plain primary clicks are taken over by the panel; modifier and middle clicks keep the browser's default anchor behavior.
export function isPlainClick(event: MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

// What a click on a file a reply names does: open it in the panel. Undefined when the browser opens it, because there is no panel here or
// the panel has no viewer for the file.
export function panelClick(openFile: OpenFile | null, folder: ReplyFolderContext, path: string, suffix = ''): ((event: MouseEvent) => void) | undefined {
  const target = openFile && panelFile(folder, path, suffix)
  if (!openFile || !target) return undefined
  return (event) => {
    if (!isPlainClick(event)) return
    event.preventDefault()
    openFile(target)
  }
}
