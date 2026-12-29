import type { KeyboardEvent } from 'react'
import type { SidebarReorder } from './use-left-tree'

// Props for the link of a row in a list that can be reordered: ⌥↑ / ⌥↓ move the row by one place. The keys do nothing else there, also
// where the row cannot move: the browser would scroll by a page.
export function moveKeyProps(reorder: SidebarReorder, list: string, index: number) {
  return {
    'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      if (step === 0 || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
      event.preventDefault()
      if (reorder.canMove && !reorder.drag) reorder.moveByKey(list, index, index + step)
    },
  }
}
