import type { ReactNode } from 'react'
import { DropdownMenu } from 'radix-ui'
import { CopyIcon, ExternalLinkIcon, HistoryIcon, LinkIcon, MoreHorizontal, PencilIcon, Trash2Icon, type LucideIcon } from 'lucide-react'
import { drawingPath, type Drawing } from '@/api/drawings'
import { drawingText } from '@/i18n/drawing-parts'
import { navMenuContentClass, navMenuItemClass } from '@/lib/nav-row'
import { useDrawingActions } from './actions'

const text = drawingText.menu

const icon = (Icon: LucideIcon) => <Icon aria-hidden="true" className="size-4 text-ink-500" strokeWidth={1.9} />
const separator = <DropdownMenu.Separator className="my-1 h-px bg-hairline" />

// The three dots of a drawing, the same wherever it is shown. onPage: on the drawing's own page there is no page to open.
export function DrawingMenu({
  drawing,
  label,
  className,
  iconClassName,
  open,
  onOpenChange,
  onPage = false,
}: {
  drawing: Drawing
  label: string
  className: string
  iconClassName: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onPage?: boolean
}) {
  const actions = useDrawingActions()
  const item = (Icon: LucideIcon, name: ReactNode, run: (drawing: Drawing) => void) => (
    <DropdownMenu.Item onSelect={() => run(drawing)} className={navMenuItemClass}>
      {icon(Icon)}
      <span>{name}</span>
    </DropdownMenu.Item>
  )
  return (
    <DropdownMenu.Root open={open} onOpenChange={onOpenChange}>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label={label} title={label} className={className}>
          <MoreHorizontal aria-hidden="true" className={iconClassName} strokeWidth={2} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content side="bottom" align="end" sideOffset={4} collisionPadding={8} className={navMenuContentClass}>
          {item(PencilIcon, text.rename, actions.rename)}
          {item(CopyIcon, text.duplicate, actions.duplicate)}
          {item(HistoryIcon, text.versions, actions.versions)}
          {separator}
          {!onPage && (
            <DropdownMenu.Item asChild className={navMenuItemClass}>
              <a href={drawingPath(drawing.id)} target="_blank" rel="noopener">
                {icon(ExternalLinkIcon)}
                <span>{text.openInBrowser}</span>
              </a>
            </DropdownMenu.Item>
          )}
          {item(LinkIcon, text.copyLink, actions.copyLink)}
          {separator}
          {item(Trash2Icon, text.delete, actions.remove)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
