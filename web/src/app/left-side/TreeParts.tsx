import { DropdownMenu } from 'radix-ui'
import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react'
import { t } from '@/i18n'
import { navMenuItemClass } from '@/lib/nav-row'
import { isNoMove, type SidebarDrag } from '../sidebar-drag'
import type { SidebarReorder } from './use-left-tree'

const text = t.shell

// Where the dragged row would land: a line between two rows of its list (the list element is positioned).
export function DropLine({ drag, list }: { drag: SidebarDrag | null; list: string }) {
  if (!drag || drag.list !== list || isNoMove(drag)) return null
  return (
    <li
      aria-hidden="true"
      data-drop-line
      style={{ top: drag.lineTop - 1 }}
      className="pointer-events-none absolute inset-x-0.5 z-10 h-0.5 rounded-full bg-sidebar-fg before:absolute before:-top-[3px] before:-left-1 before:size-2 before:rounded-full before:border-2 before:border-sidebar-fg before:bg-sidebar-bg"
    />
  )
}

// Move up / Move down in a row's ⋯ menu, where a row cannot be dragged: on a phone and on any other touch screen.
export function MoveItems({ reorder, list, index, count }: { reorder: SidebarReorder; list: string; index: number; count: number }) {
  return (
    <>
      <DropdownMenu.Item disabled={!reorder.canMove || index <= 0} onSelect={() => reorder.move(list, index, index - 1)} className={navMenuItemClass}>
        <ArrowUpIcon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
        <span>{text.tree.moveUp}</span>
      </DropdownMenu.Item>
      <DropdownMenu.Item
        disabled={!reorder.canMove || index >= count - 1}
        onSelect={() => reorder.move(list, index, index + 1)}
        className={navMenuItemClass}
      >
        <ArrowDownIcon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
        <span>{text.tree.moveDown}</span>
      </DropdownMenu.Item>
    </>
  )
}
