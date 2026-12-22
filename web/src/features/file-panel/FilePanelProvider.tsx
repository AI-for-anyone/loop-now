import type { ReactNode } from 'react'
import { OpenFileContext } from './open-file'

// Holds the open files for everything inside it. A stub: there is no panel yet, so files keep opening in the browser.
export function FilePanelProvider({ children }: { children: ReactNode }) {
  return <OpenFileContext.Provider value={null}>{children}</OpenFileContext.Provider>
}
