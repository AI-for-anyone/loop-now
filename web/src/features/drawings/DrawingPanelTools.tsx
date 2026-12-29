import { ExternalLinkIcon, FrameIcon } from 'lucide-react'
import { drawingPath, type Drawing } from '@/api/drawings'
import { t } from '@/i18n'
import { cn } from '@/lib/utils'
import { DrawingMenu } from './DrawingMenu'
import { DrawingSaveNote } from './DrawingView'

export const DrawingTabIcon = ({ className }: { className?: string }) => <FrameIcon aria-hidden="true" className={cn('shrink-0', className)} strokeWidth={1.75} />

// The panel's line over a drawing, as high as the one over a file: where it is, whether something is not saved, and its tools.
export function DrawingPanelTools({ drawingId, drawing }: { drawingId: string; drawing: Drawing | null }) {
  const text = t.drawings
  return (
    <div data-file-tools="" className="flex h-10 items-center gap-2.5 border-b border-hairline pr-2.5 pl-4">
      <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-ink-500" title={drawing?.path}>
        {drawing?.path}
      </span>
      <DrawingSaveNote drawingId={drawingId} />
      {drawing && (
        <div className="flex shrink-0 items-center gap-0.5">
          <a
            href={drawingPath(drawing.id)}
            target="_blank"
            rel="noopener"
            className="inline-flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-[12px] font-medium text-ink-700 no-underline transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus"
          >
            <ExternalLinkIcon className="size-[15px]" strokeWidth={1.75} aria-hidden="true" />
            {text.menu.openInBrowser}
          </a>
          <DrawingMenu
            drawing={drawing}
            label={text.moreActions}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-[7px] text-ink-500 transition-colors outline-none hover:bg-surface-hover hover:text-ink focus-visible:shadow-focus"
            iconClassName="size-[15px]"
          />
        </div>
      )}
    </div>
  )
}
