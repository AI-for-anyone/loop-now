import type { Schemas } from '@/api/client'
import { cn } from '@/lib/utils'
import { ringPieces, type TaskRowState } from './row-state'

const current: Record<TaskRowState['tone'], string> = {
  wait: 'stroke-attention-text',
  busy: 'stroke-busy-text',
  fresh: 'stroke-busy-text',
  failed: 'stroke-red-text',
  rest: 'stroke-sidebar-group',
}

// A task's mark: one piece of a ring per step, so how far it is can be seen, not read.
export function StepRing({ steps, tone }: { steps: Schemas['TaskSummary']['steps']; tone: TaskRowState['tone'] }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" data-step-ring className="block size-8 shrink-0">
      <g transform="rotate(-90 16 16)" fill="none" strokeWidth={3}>
        {ringPieces(steps).map((piece, index) => (
          <circle
            key={index}
            data-piece={piece.state}
            cx={16}
            cy={16}
            r={12.5}
            strokeDasharray={piece.dash}
            strokeDashoffset={piece.offset}
            className={cn(piece.state === 'current' ? current[tone] : piece.state === 'todo' ? 'stroke-ring-rest' : tone === 'wait' ? '[stroke:color-mix(in_srgb,var(--attention-text)_38%,var(--sidebar-bg))]' : 'stroke-busy-soft')}
          />
        ))}
      </g>
    </svg>
  )
}
