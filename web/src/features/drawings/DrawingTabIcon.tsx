import { FrameIcon, SquareKanbanIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

// A drawing's mark. The progress drawing of a project has one of its own: a board with cards in columns.
export function DrawingTabIcon({ progress = false, className }: { progress?: boolean; className?: string }) {
  const Icon = progress ? SquareKanbanIcon : FrameIcon
  return <Icon aria-hidden="true" data-progress-icon={progress ? '' : undefined} className={cn('shrink-0', className)} strokeWidth={1.75} />
}
